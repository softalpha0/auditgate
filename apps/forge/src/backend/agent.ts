import {
  compareSeverity,
  isGatingSeverity,
  type FindingStatus,
  type Severity,
} from "@auditgate/core";
import { evaluateGate } from "@auditgate/gate";
import type { StoredFinding } from "@auditgate/jira";
import type { StoredAudit } from "../shared/contract";
import { UserError, needsUserConsent } from "./ports";
import { MAX_TEAMS_SHOWN, blockerOwners } from "./owners";
import { checkChange, type Deps } from "./service";

/**
 * The logic behind AuditGate's Rovo actions and MCP tools. Every action is read-only, answers
 * only about projects the calling user can browse, and returns small, plain JSON so the agent
 * can quote it. Nothing here changes a finding.
 */

/** What Rovo passes in. Inputs come from the model and are untrusted; context comes from Jira. */
export interface ActionPayload {
  projectKey?: string;
  audit?: string;
  severity?: string;
  finding?: string;
  changedFiles?: string;
  context?: {
    jira?: { projectKey?: string; projectId?: string | number; issueKey?: string | number };
  };
}

const OPEN_STATUSES: readonly FindingStatus[] = ["Open", "InFix", "FixedPendingRecheck", "Drifted"];
const MAX_LIST = 25;

const STATUS_WORDS: Record<FindingStatus, string> = {
  Open: "Open",
  InFix: "In fix",
  FixedPendingRecheck: "Fixed, awaiting re-check",
  Verified: "Verified",
  Drifted: "Drifted",
  AcceptedRisk: "Accepted risk",
};

function clean(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

interface Resolved {
  audit: StoredAudit;
  findings: StoredFinding[];
  project: { id: string; key: string; name: string };
  /** Other audits in the same project, so the agent can offer them. */
  otherAudits: string[];
  /** The Jira site's address, such as https://example.atlassian.net. Empty if Jira didn't say. */
  siteUrl: string;
}

/**
 * The agent writes links in its answers. Without a real address it makes one up, so every
 * finding carries its issue's URL, built from the site Jira reports.
 */
async function siteUrlOf(deps: Deps): Promise<string> {
  try {
    const url = (await deps.jira.siteUrl()) ?? "";
    return /^https:\/\/[^/]+$/.test(url) ? url : "";
  } catch {
    return ""; // Links are a nicety; never fail an answer over them.
  }
}

/**
 * Finds the audit an action is about. Order: the project from the input, else from the Jira
 * page the user is on. Within a project: the audit named in the input, else the newest. With no
 * project at all, the newest audit across every project the user can browse.
 */
export async function resolveAudit(deps: Deps, payload: ActionPayload): Promise<Resolved> {
  const requested = clean(payload.projectKey, 50).toUpperCase();
  const fromPage = payload.context?.jira?.projectKey ?? payload.context?.jira?.projectId;
  const projectRef = requested || (fromPage !== undefined ? String(fromPage) : "");

  let candidates: { audit: StoredAudit; project: Resolved["project"] }[] = [];
  if (projectRef) {
    const project = await deps.userJira.visibleProject(projectRef);
    if (!project) {
      throw new UserError(
        `I can't find a project "${projectRef}" that you have access to. Check the project key.`,
      );
    }
    candidates = (await deps.store.listAudits(project.id)).map((audit) => ({ audit, project }));
  } else {
    const all = await deps.store.listAllAudits();
    const visible = new Map<string, Resolved["project"] | null>();
    for (const audit of all) {
      if (!visible.has(audit.projectId)) {
        visible.set(audit.projectId, await deps.userJira.visibleProject(audit.projectId));
      }
      const project = visible.get(audit.projectId);
      if (project) candidates.push({ audit, project });
    }
  }

  if (candidates.length === 0) {
    throw new UserError(
      projectRef
        ? "This project has no AuditGate audits yet. Import a report from the AuditGate tab in the project."
        : "I can't find any AuditGate audits you have access to. Import a report from the AuditGate tab in a Jira project.",
    );
  }

  candidates.sort((a, b) => b.audit.createdAt.localeCompare(a.audit.createdAt));
  const wanted = clean(payload.audit, 120).toLowerCase();
  const match = wanted
    ? candidates.find((c) => c.audit.id === wanted || c.audit.name.toLowerCase().includes(wanted))
    : candidates[0];
  if (!match) {
    throw new UserError(
      `No audit matches "${payload.audit}". Audits you can see: ${candidates.map((c) => `${c.audit.name} (${c.project.key})`).join("; ")}.`,
    );
  }

  const [findings, siteUrl] = await Promise.all([
    deps.store.listFindings(match.audit.id),
    siteUrlOf(deps),
  ]);
  findings.sort(
    (a, b) => compareSeverity(a.severity, b.severity) || a.externalId.localeCompare(b.externalId),
  );
  return {
    audit: match.audit,
    findings,
    project: match.project,
    otherAudits: candidates
      .filter((c) => c !== match)
      .map((c) => `${c.audit.name} (${c.project.key})`),
    siteUrl,
  };
}

function auditInfo(r: Resolved) {
  return {
    name: r.audit.name,
    auditor: r.audit.auditor,
    project: r.project.key,
    repository: `${r.audit.repo.workspace}/${r.audit.repo.slug}`,
    auditedCommit: r.audit.auditedCommit,
    importedAt: r.audit.createdAt,
    ...(r.otherAudits.length ? { otherAuditsYouCanAskAbout: r.otherAudits } : {}),
  };
}

function brief(f: StoredFinding, siteUrl: string) {
  return {
    id: f.externalId,
    jiraKey: f.jiraKey ?? "not created yet",
    ...(f.jiraKey && siteUrl ? { jiraUrl: `${siteUrl}/browse/${f.jiraKey}` } : {}),
    severity: f.severity,
    status: STATUS_WORDS[f.status],
    title: f.title,
    file: f.file || "no location given",
  };
}

function countBy<K extends string>(items: StoredFinding[], pick: (f: StoredFinding) => K) {
  const out: Partial<Record<K, number>> = {};
  for (const f of items) out[pick(f)] = (out[pick(f)] ?? 0) + 1;
  return out;
}

/**
 * Owners of the blocking findings and their Teamwork Graph teams, shaped for the agent.
 * Never fails the answer: release readiness matters more than team names.
 */
async function ownersOrNote(deps: Deps, findings: StoredFinding[]) {
  try {
    const o = await blockerOwners(deps, findings);
    return {
      byFinding: o.owners.map((x) => ({
        id: x.findingId,
        jiraKey: x.jiraKey ?? "not created yet",
        owner: x.owner ?? "Unassigned in Jira",
        teams: x.teams.length ? x.teams : undefined,
        ...(x.otherTeams ? { otherTeams: x.otherTeams } : {}),
      })),
      byTeam: o.byTeam.length ? o.byTeam : undefined,
      ...(o.otherTeams ? { otherTeams: o.otherTeams } : {}),
      unassigned: o.unassigned.length ? o.unassigned : undefined,
      source: "Owners are Jira assignees. Teams come from Teamwork Graph.",
      ...(o.note ? { note: o.note } : {}),
    };
  } catch (error) {
    if (needsUserConsent(error)) throw error;
    return { note: "Couldn't look up who owns the blocking findings this time." };
  }
}

/** "Is this release safe to ship?" */
export async function releaseReadiness(deps: Deps, payload: ActionPayload) {
  const r = await resolveAudit(deps, payload);
  const gate = evaluateGate(r.findings);
  const byId = new Map(r.findings.map((f) => [f.externalId, f]));
  const owners = gate.pass ? undefined : await ownersOrNote(deps, r.findings);
  return {
    audit: auditInfo(r),
    safeToShip: gate.pass,
    gateMessage: gate.message,
    blocking: gate.blocking.map((id) => brief(byId.get(id) as StoredFinding, r.siteUrl)),
    ...(owners ? { whoCanUnblock: owners } : {}),
    acceptedRisks: gate.accepted.map((id) => brief(byId.get(id) as StoredFinding, r.siteUrl)),
    findingsBySeverity: countBy(r.findings, (f) => f.severity),
    findingsByStatus: countBy(r.findings, (f) => STATUS_WORDS[f.status]),
    codeChanges:
      "This answer covers finding status only. To include code changed since the audit, use the check-drift action with the list of changed files.",
  };
}

const SEVERITY_WORDS: Record<string, Severity> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  informational: "Informational",
  info: "Informational",
  gas: "Gas",
};

/** "Summarize open findings by severity", "List the open High findings". */
export async function listOpenFindings(deps: Deps, payload: ActionPayload) {
  const r = await resolveAudit(deps, payload);
  const severityWord = clean(payload.severity, 30).toLowerCase();
  const severity = severityWord ? SEVERITY_WORDS[severityWord] : undefined;
  if (severityWord && !severity) {
    throw new UserError(
      `"${payload.severity}" isn't a severity. Use Critical, High, Medium, Low, Informational or Gas.`,
    );
  }
  const open = r.findings.filter(
    (f) => OPEN_STATUSES.includes(f.status) && (!severity || f.severity === severity),
  );
  return {
    audit: auditInfo(r),
    filter: severity
      ? `${severity} findings that are not verified or accepted`
      : "findings that are not verified or accepted",
    openCount: open.length,
    openBySeverity: countBy(open, (f) => f.severity),
    blocksRelease: open.some((f) => isGatingSeverity(f.severity)),
    findings: open.slice(0, MAX_LIST).map((f) => brief(f, r.siteUrl)),
    ...(open.length > MAX_LIST
      ? { note: `Showing the ${MAX_LIST} most severe of ${open.length}.` }
      : {}),
  };
}

/** "Who owns H-03?", "What's the recommendation for KAN-2?" */
export async function getFinding(deps: Deps, payload: ActionPayload) {
  const wanted =
    clean(payload.finding, 40).toUpperCase() ||
    clean(String(payload.context?.jira?.issueKey ?? ""), 40).toUpperCase();
  if (!wanted)
    throw new UserError(
      "Say which finding: its audit ID such as H-03, or its Jira key such as KAN-3.",
    );
  const r = await resolveAudit(deps, payload);
  const finding = r.findings.find(
    (f) => f.externalId.toUpperCase() === wanted || f.jiraKey?.toUpperCase() === wanted,
  );
  if (!finding) {
    const ids = r.findings.map((f) => f.externalId);
    throw new UserError(
      `${wanted} isn't a finding in ${r.audit.name}. Its findings are ${ids.slice(0, 20).join(", ")}${ids.length > 20 ? ` and ${ids.length - 20} more` : ""}.`,
    );
  }

  const [assignees, names] = await Promise.all([
    finding.jiraKey
      ? deps.jira.getAssigneeAccounts([finding.jiraKey])
      : Promise.resolve({} as Awaited<ReturnType<Deps["jira"]["getAssigneeAccounts"]>>),
    deps.jira.getUserNames([
      ...new Set(finding.history.map((h) => h.by).filter((by) => by !== "auditgate")),
    ]),
  ]);
  const owner = finding.jiraKey ? assignees[finding.jiraKey] : null;
  let ownerTeams: string[] | undefined;
  let ownerOtherTeams = 0;
  if (owner && deps.graph) {
    try {
      const result = await deps.graph.teamsOf([owner.accountId]);
      const teams = result.teams[owner.accountId] ?? [];
      if (teams.length) ownerTeams = teams.slice(0, MAX_TEAMS_SHOWN);
      ownerOtherTeams = Math.max(0, teams.length - MAX_TEAMS_SHOWN);
    } catch (error) {
      if (needsUserConsent(error)) throw error;
      // Team names are extra; the finding answer stands without them.
    }
  }

  return {
    audit: auditInfo(r),
    finding: {
      ...brief(finding, r.siteUrl),
      lines: finding.lines ? `${finding.lines[0]}-${finding.lines[1]}` : undefined,
      code: [finding.contract, finding.fn].filter(Boolean).join(".") || undefined,
      owner: owner?.name ?? "Unassigned in Jira",
      ...(ownerTeams ? { ownerTeams } : {}),
      ...(ownerOtherTeams ? { ownerOtherTeams } : {}),
      recommendation: finding.recommendation?.slice(0, 600) ?? "The report gave no recommendation.",
      description: finding.description.slice(0, 600),
      blocksRelease: isGatingSeverity(finding.severity) && OPEN_STATUSES.includes(finding.status),
      history: finding.history.slice(-5).map((h) => ({
        when: h.at,
        who: h.by === "auditgate" ? "AuditGate" : (names[h.by] ?? "a Jira user"),
        from: STATUS_WORDS[h.from],
        to: STATUS_WORDS[h.to],
        ...(h.note ? { note: h.note.slice(0, 200) } : {}),
      })),
    },
  };
}

/** "What changed since the audit?", "Would this branch be blocked?" */
export async function checkDrift(deps: Deps, payload: ActionPayload) {
  const r = await resolveAudit(deps, payload);
  const files = clean(payload.changedFiles, 20_000);
  if (!files) {
    return {
      audit: auditInfo(r),
      needsInput: true,
      howToGetTheList: `AuditGate needs the list of files changed since the audited commit. In the repository, run: git diff --name-status ${r.audit.auditedCommit} HEAD — then paste the output.`,
      auditedFiles: r.audit.auditedFiles,
    };
  }
  const result = await checkChange(deps, r.project.id, {
    auditId: r.audit.id,
    changedFiles: files,
  });
  const byId = new Map(r.findings.map((f) => [f.externalId, f]));
  return {
    audit: auditInfo(r),
    comparedWithCommit: result.comparedTo,
    filesRead: result.filesRead,
    safeToMerge: result.gate.pass,
    gateMessage: result.gate.message,
    changedAuditedFiles: result.changedAuditedFiles.map((f) => ({
      file: f.path,
      change: f.renamedTo ? `renamed to ${f.renamedTo}` : f.status,
      affectedFindings: f.findings.map((id) => {
        const finding = byId.get(id);
        return finding
          ? `${id} (${finding.jiraKey ?? "no issue"}, ${finding.severity}, ${STATUS_WORDS[finding.status]})`
          : id;
      }),
    })),
    outOfScopeFiles: result.outOfScopeFiles.slice(0, 20),
  };
}
