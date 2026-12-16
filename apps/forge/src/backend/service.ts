import {
  TRANSITIONS,
  TransitionError,
  compareSeverity,
  transition,
  type Finding,
  type FindingStatus,
  type Severity,
} from "@auditgate/core";
import {
  BytecodeError,
  compareDeployment,
  fingerprint,
  parseDeployedCode,
  parseFoundryArtifact,
  type AuditedContract,
  type DeploymentCheck,
} from "@auditgate/bytecode";
import { computeDrift, parseChangedFiles } from "@auditgate/drift";
import { evaluateGate } from "@auditgate/gate";
import {
  MAX_BUILD_CONTRACTS,
  sourceUrl,
  contentHash,
  createIssueBody,
  isReviewedCommit,
  locationLabel,
  mergeImport,
  needsSync,
  pickPriorityId,
  updateIssueFields,
  verifyDrift,
  type CreateContext,
  type StoredFinding,
} from "@auditgate/jira";
import {
  ReportParseError,
  decodeUpload,
  normalizePath,
  parseReport,
  type ParseResult,
} from "@auditgate/parsers";
import type {
  AuditDetail,
  BitbucketSetup,
  BuildArtifactInput,
  BuildView,
  CheckDeploymentInput,
  BlockerOwners,
  ReviewSignOff,
  SignOffInput,
  AuditSummary,
  ChangeStatusInput,
  CheckChangeInput,
  CheckChangeResult,
  CreateAuditInput,
  FindingRow,
  ImportStatus,
  ImportSummary,
  PanelView,
  ReimportInput,
  ReportPreview,
  ReportUpload,
  StoredAudit,
} from "../shared/contract";
import {
  JiraError,
  UserError,
  type ImportJob,
  type ImportQueue,
  type Secrets,
  type IssueBody,
  type IssueLink,
  type Jira,
  type Store,
  type TeamGraph,
  type UserJira,
} from "./ports";
import { blockerOwners } from "./owners";

export type { ImportJob } from "./ports";

export interface Deps {
  store: Store;
  jira: Jira;
  userJira: UserJira;
  queue: ImportQueue;
  secrets: Secrets;
  /** Teamwork Graph, for the teams of people who own blocking findings. Optional. */
  graph?: TeamGraph;
  now: () => string;
  newId: () => string;
}

export interface Caller {
  projectId: string;
  projectKey: string;
  accountId: string;
}

const SHA = /^[0-9a-f]{40}$/;
const BITBUCKET_ID = /^[A-Za-z0-9_.-]{1,62}$/;
/** A Bitbucket workspace, a GitHub owner, or a GitLab group with subgroups (acme/contracts). */
const WORKSPACE = /^[A-Za-z0-9_.-]{1,62}(\/[A-Za-z0-9_.-]{1,62}){0,4}$/;
const BULK_LIMIT = 50;
const UPDATE_CONCURRENCY = 5;
const SOURCE_NAMES: Record<Finding["source"], string> = {
  slither: "Slither",
  aderyn: "Aderyn",
  markdown: "Markdown report",
};

function parseUpload(upload: ReportUpload): ParseResult {
  if (!upload?.data) throw new UserError("Choose a report file or paste the report first.");
  try {
    return parseReport(decodeUpload(upload.data), upload.fileName ?? "");
  } catch (error) {
    if (error instanceof ReportParseError) throw new UserError(error.message);
    throw error;
  }
}

function countBy<K extends string>(
  items: { [key: string]: unknown }[],
  key: string,
): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  for (const item of items) {
    const value = item[key] as K;
    out[value] = (out[value] ?? 0) + 1;
  }
  return out;
}

export function previewReport(upload: ReportUpload): ReportPreview {
  const result = parseUpload(upload);
  return {
    format: result.format,
    total: result.findings.length,
    bySeverity: countBy<Severity>(result.findings as never, "severity"),
    warnings: result.warnings,
    meta: result.meta,
    files: [...new Set(result.findings.map((f) => f.file).filter(Boolean))].sort(),
  };
}

function validateAuditInput(input: CreateAuditInput): void {
  const problems: string[] = [];
  if (!input.name?.trim()) problems.push("Give the audit a name.");
  if (input.name?.length > 120) problems.push("Keep the audit name under 120 characters.");
  if (!input.auditor?.trim()) problems.push('Say who did the audit, or write "Internal".');
  if (!WORKSPACE.test(input.workspace?.trim() ?? ""))
    problems.push(
      "Enter the Bitbucket workspace, GitHub owner or GitLab group, for example auditgate-demo.",
    );
  if (input.host !== undefined && !["bitbucket", "github", "gitlab"].includes(input.host))
    problems.push("Pick Bitbucket, GitHub or GitLab as the code host.");
  if (!BITBUCKET_ID.test(input.repoSlug?.trim() ?? ""))
    problems.push("Enter the repository slug, for example vault-v2.");
  if (!SHA.test(input.auditedCommit?.trim().toLowerCase() ?? "")) {
    problems.push(
      "The audited commit must be the full 40-character SHA. In the repo, run: git rev-parse HEAD",
    );
  }
  if (problems.length) throw new UserError(problems.join(" "));
}

function emptyImport(now: string, total: number): ImportStatus {
  return { state: "queued", total, created: 0, updated: 0, failed: 0, messages: [], queuedAt: now };
}

function importSummary(merge: ReturnType<typeof mergeImport>, warnings: string[]): ImportSummary {
  return {
    added: merge.added,
    changed: merge.changed,
    unchanged: merge.unchanged,
    missing: merge.missing,
    warnings,
  };
}

export async function createAudit(
  deps: Deps,
  caller: Caller,
  input: CreateAuditInput,
): Promise<AuditSummary> {
  validateAuditInput(input);
  const parsed = parseUpload(input.report);
  if (parsed.findings.length === 0)
    throw new UserError("The report has no findings, so there's nothing to import.");
  if (!(await deps.userJira.canCreateIssues(caller.projectId))) {
    throw new UserError(
      "You don't have permission to create issues in this project, so AuditGate can't import for you.",
    );
  }

  const id = deps.newId();
  const now = deps.now();
  const scopeInput = (input.scope ?? []).map(normalizePath).filter(Boolean);
  const scope = scopeInput.length
    ? scopeInput
    : (parsed.meta.scope ??
      [...new Set(parsed.findings.map((f) => f.file).filter(Boolean))].sort());

  const merge = mergeImport([], parsed.findings, id);
  const audit: StoredAudit = {
    id,
    name: input.name.trim(),
    auditor: input.auditor.trim(),
    repo: {
      workspace: input.workspace.trim(),
      slug: input.repoSlug.trim(),
      ...(input.host === "github" || input.host === "gitlab" ? { host: input.host } : {}),
    },
    auditedCommit: input.auditedCommit.trim().toLowerCase(),
    auditedFiles: [...new Set(scope)],
    createdAt: now,
    projectId: caller.projectId,
    projectKey: caller.projectKey,
    createdBy: caller.accountId,
    reportFormat: parsed.format,
    settings: { blockOnUnreviewedChanges: Boolean(input.blockOnUnreviewedChanges) },
    import: emptyImport(now, merge.findings.length),
    lastImport: importSummary(merge, parsed.warnings),
  };

  await deps.store.putFindings(merge.findings);
  await deps.store.putAudit(audit);
  await deps.queue.push({ projectId: caller.projectId, auditId: id });
  return summarize(audit, merge.findings);
}

export async function reimport(
  deps: Deps,
  caller: Caller,
  input: ReimportInput,
): Promise<AuditSummary> {
  const audit = await deps.store.getAudit(caller.projectId, input.auditId);
  if (!audit) throw new UserError("That audit doesn't exist in this project any more.");
  if (audit.import.state === "queued" || audit.import.state === "running") {
    throw new UserError(
      "An import for this audit is still running. Wait for it to finish, then try again.",
    );
  }
  const parsed = parseUpload(input.report);
  if (!(await deps.userJira.canCreateIssues(caller.projectId))) {
    throw new UserError(
      "You don't have permission to create issues in this project, so AuditGate can't import for you.",
    );
  }

  const existing = await deps.store.listFindings(audit.id);
  const merge = mergeImport(existing, parsed.findings, audit.id);
  const pending = merge.findings.filter(needsSync).length;
  const updated: StoredAudit = {
    ...audit,
    reportFormat: parsed.format,
    import: emptyImport(deps.now(), pending),
    lastImport: importSummary(merge, parsed.warnings),
  };
  if (pending === 0) {
    updated.import = {
      ...updated.import,
      state: "done",
      finishedAt: deps.now(),
      messages: ["Nothing changed since the last import."],
    };
  }

  await deps.store.putFindings(merge.findings);
  await deps.store.putAudit(updated);
  if (pending > 0) await deps.queue.push({ projectId: caller.projectId, auditId: audit.id });
  return summarize(updated, merge.findings);
}

/** Jira Cloud's default priority scheme. */
const STANDARD_PRIORITIES = ["Highest", "High", "Medium", "Low", "Lowest"].map((name, i) => ({
  id: String(i + 1),
  name,
}));

async function mapLimit<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The import job. Safe to run more than once for the same audit: each created issue's key is
 * saved straight after its batch, and before creating anything the job looks for issues that
 * already carry this audit's property, so a crash between "Jira created it" and "we saved the
 * key" can't produce a duplicate.
 */
export async function runImport(deps: Deps, job: ImportJob): Promise<void> {
  const audit = await deps.store.getAudit(job.projectId, job.auditId);
  if (!audit) return;

  const status: ImportStatus = {
    ...audit.import,
    state: "running",
    created: 0,
    updated: 0,
    failed: 0,
    messages: [],
  };
  const save = async () =>
    deps.store.putAudit({ ...audit, import: { ...status, messages: status.messages.slice(-20) } });
  await save();

  try {
    let ctx: CreateContext = await deps.jira.createContext(audit.projectId);
    const secret = await deps.secrets.signingSecret();
    const findings = await deps.store.listFindings(audit.id);
    const byId = new Map(findings.map((f) => [f.id, f]));

    // Team-managed projects often leave Priority off the create screen but allow it on edit.
    // Then the priority is set right after each issue is created. Looked up once per run.
    // Some projects leave Priority out of the edit metadata too, yet Jira still accepts it
    // (seen on a real team-managed project). Then try Jira Cloud's standard priorities; if
    // the site uses others, the edit fails and the import says so.
    let editPriorities: { id: string; name: string }[] | null = null;
    const prioritiesForEdit = async (issueKey: string) => {
      if (ctx.priorities) return ctx.priorities;
      if (editPriorities === null) {
        editPriorities =
          (await deps.jira.editPriorities(issueKey).catch(() => undefined)) ?? STANDARD_PRIORITIES;
      }
      return editPriorities;
    };

    // Recover keys of issues created by an earlier run that didn't get to save them.
    if (findings.some((f) => !f.jiraKey)) {
      const links: IssueLink[] = [];
      for (const issue of await deps.jira.findAuditIssues(audit.id)) {
        const finding = byId.get(issue.findingId);
        if (finding && !finding.jiraKey) {
          finding.jiraKey = issue.key;
          links.push({
            issueId: issue.id,
            issueKey: issue.key,
            projectId: audit.projectId,
            auditId: audit.id,
            findingId: finding.id,
          });
        }
      }
      if (links.length) {
        await deps.store.putFindings(
          findings.filter((f) => links.some((l) => l.findingId === f.id)),
        );
        await deps.store.putIssueLinks(links);
      }
    }

    // Most severe first, so C-01 gets the lowest issue number.
    const toCreate = findings
      .filter((f) => !f.jiraKey)
      .sort(
        (a, b) =>
          compareSeverity(a.severity, b.severity) || a.externalId.localeCompare(b.externalId),
      );
    const toUpdate = findings.filter((f) => f.jiraKey && needsSync(f));
    status.total = toCreate.length + toUpdate.length;

    for (const batch of chunk(toCreate, BULK_LIMIT)) {
      let result = await deps.jira.createIssues(
        batch.map((f) => createIssueBody(f, audit, ctx, secret) as IssueBody),
      );

      // Some projects keep labels or priority off the create screen. Retry those without them.
      if (result.failed.length && (ctx.labels || ctx.priorities)) {
        const retryIdx = result.failed.map((f) => f.index);
        const plain: CreateContext = {
          projectId: ctx.projectId,
          issueTypeId: ctx.issueTypeId,
          labels: false,
        };
        const retry = await deps.jira.createIssues(
          retryIdx.map(
            (i) => createIssueBody(batch[i] as StoredFinding, audit, plain, secret) as IssueBody,
          ),
        );
        if (retry.created.length) {
          status.messages.push(
            "Some issues were created without labels or priority because the project's create screen doesn't allow them.",
          );
          ctx = plain;
        }
        result = {
          created: [
            ...result.created,
            ...retry.created.map((c) => ({ ...c, index: retryIdx[c.index] as number })),
          ],
          failed: retry.failed.map((f) => ({ ...f, index: retryIdx[f.index] as number })),
        };
      }

      const saved: StoredFinding[] = [];
      const links: IssueLink[] = [];
      for (const created of result.created) {
        const finding = batch[created.index];
        if (!finding) continue;
        finding.jiraKey = created.key;
        finding.syncedHash = contentHash(finding);
        saved.push(finding);
        links.push({
          issueId: created.id,
          issueKey: created.key,
          projectId: audit.projectId,
          auditId: audit.id,
          findingId: finding.id,
        });
      }
      await deps.store.putFindings(saved);
      await deps.store.putIssueLinks(links);
      status.created += saved.length;

      if (!ctx.priorities && saved[0]?.jiraKey) {
        const allowed = await prioritiesForEdit(saved[0].jiraKey);
        let missed = 0;
        if (allowed) {
          await mapLimit(saved, UPDATE_CONCURRENCY, async (finding) => {
            const priorityId = pickPriorityId(finding.severity, allowed);
            if (!priorityId) return;
            await deps.jira
              .setPriority(finding.jiraKey as string, priorityId)
              .catch(() => void missed++);
          });
        }
        if (missed) {
          status.messages.push(
            `Priority couldn't be set on ${missed} issue${missed === 1 ? "" : "s"}. The severity is still in the labels and the AuditGate panel.`,
          );
        }
      }
      for (const failed of result.failed) {
        status.failed++;
        status.messages.push(
          `${batch[failed.index]?.externalId ?? "A finding"} wasn't created: ${failed.message}`,
        );
      }
      await save();
    }

    // Re-imports send priority in the same edit as the summary and description, so only use
    // priorities Jira listed. A guess that's wrong for this site would fail the whole update.
    const editCtx: CreateContext = { ...ctx };
    if (toUpdate[0]?.jiraKey && !ctx.priorities) {
      const allowed = await prioritiesForEdit(toUpdate[0].jiraKey);
      if (allowed !== STANDARD_PRIORITIES) editCtx.priorities = allowed;
    }
    await mapLimit(toUpdate, UPDATE_CONCURRENCY, async (finding) => {
      try {
        await deps.jira.updateIssue(
          finding.jiraKey as string,
          updateIssueFields(finding, audit, editCtx),
        );
        await deps.jira.setFindingProperty(
          finding.jiraKey as string,
          createIssueBody(finding, audit, ctx, secret).properties[0]!.value,
        );
        finding.syncedHash = contentHash(finding);
        await deps.store.putFindings([finding]);
        status.updated++;
      } catch (error) {
        status.failed++;
        status.messages.push(
          `${finding.externalId} (${finding.jiraKey}) wasn't updated: ${(error as Error).message}`,
        );
      }
    });

    // Re-sign the AuditGate data on every other issue, so the Bitbucket merge check can trust
    // it. Covers issues created before signing existed and a project's first Connect Bitbucket.
    const touched = new Set([...toCreate, ...toUpdate].map((f) => f.id));
    const toSign = findings.filter((f) => f.jiraKey && !touched.has(f.id));
    let signed = 0;
    await mapLimit(toSign, UPDATE_CONCURRENCY, async (finding) => {
      try {
        await deps.jira.setFindingProperty(
          finding.jiraKey as string,
          createIssueBody(finding, audit, ctx, secret).properties[0]!.value,
        );
        signed++;
      } catch (error) {
        status.failed++;
        status.messages.push(
          `${finding.externalId} (${finding.jiraKey}) wasn't signed for Bitbucket: ${(error as Error).message}`,
        );
      }
    });

    status.state = status.failed ? "failed" : "done";
    if (!status.failed) {
      status.messages.push(
        status.created + status.updated === 0 && signed > 0
          ? `Signed ${signed} issue${signed === 1 ? "" : "s"} for the Bitbucket merge check.`
          : `Created ${status.created} and updated ${status.updated} issue${status.created + status.updated === 1 ? "" : "s"}.`,
      );
    }
  } catch (error) {
    status.state = "failed";
    status.messages.push(
      error instanceof JiraError
        ? error.message
        : `The import stopped: ${(error as Error).message}`,
    );
  }
  status.finishedAt = deps.now();
  await save();
}

function rowFor(audit: StoredAudit, f: StoredFinding): FindingRow {
  const row: FindingRow = {
    id: f.id,
    externalId: f.externalId,
    severity: f.severity,
    title: f.title,
    file: f.file,
    status: f.status,
  };
  if (f.lines) row.lines = f.lines;
  if (f.jiraKey) row.jiraKey = f.jiraKey;
  if (f.file)
    row.sourceUrl = sourceUrl(audit, f.lines ? { file: f.file, lines: f.lines } : { file: f.file });
  const last = f.history[f.history.length - 1];
  if (last) row.lastChange = last.at;
  return row;
}

export function summarize(audit: StoredAudit, findings: StoredFinding[]): AuditSummary {
  const gate = evaluateGate(findings);
  return {
    id: audit.id,
    name: audit.name,
    auditor: audit.auditor,
    repo: `${audit.repo.workspace}/${audit.repo.slug}`,
    auditedCommit: audit.auditedCommit,
    createdAt: audit.createdAt,
    total: findings.length,
    bySeverity: countBy<Severity>(findings as never, "severity"),
    byStatus: countBy<FindingStatus>(findings as never, "status"),
    gate: { pass: gate.pass, message: gate.message },
    import: audit.import,
  };
}

async function requireProjectAdmin(
  deps: Deps,
  projectId: string,
  message = "Only a project admin can connect Bitbucket, because the setup shows the signing secret.",
): Promise<void> {
  if (!(await deps.userJira.canAdministerProject(projectId))) throw new UserError(message);
}

/** Values for the Bitbucket app's settings page. Project admins only. */
export async function bitbucketSetup(
  deps: Deps,
  caller: Caller,
  site: { cloudId?: string; siteUrl?: string },
): Promise<BitbucketSetup> {
  await requireProjectAdmin(deps, caller.projectId);
  if (!site.cloudId) throw new UserError("Jira didn't say which site this is. Reload the page.");
  const audits = (await deps.store.listAudits(caller.projectId)).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  const repos = new Map<string, { id: string; name: string }[]>();
  for (const audit of audits) {
    const repo = `${audit.repo.workspace}/${audit.repo.slug}`;
    repos.set(repo, [...(repos.get(repo) ?? []), { id: audit.id, name: audit.name }]);
  }
  return {
    cloudId: site.cloudId,
    siteUrl: site.siteUrl ?? "",
    signingSecret: await deps.secrets.signingSecret(),
    repos: [...repos].map(([repo, list]) => ({ repo, audits: list })),
  };
}

/**
 * Writes signed AuditGate data onto every issue of an audit, by running the import job with
 * nothing new to import. Needed once for issues created before signing existed.
 */
export async function signIssues(
  deps: Deps,
  caller: Caller,
  input: { auditId: string },
): Promise<AuditSummary> {
  await requireProjectAdmin(deps, caller.projectId);
  const audit = await deps.store.getAudit(caller.projectId, input.auditId);
  if (!audit) throw new UserError("That audit doesn't exist in this project any more.");
  if (audit.import.state === "queued" || audit.import.state === "running") {
    throw new UserError("An import for this audit is still running. Try again when it finishes.");
  }
  const findings = await deps.store.listFindings(audit.id);
  const updated: StoredAudit = {
    ...audit,
    import: emptyImport(deps.now(), findings.filter((f) => f.jiraKey).length),
  };
  await deps.store.putAudit(updated);
  await deps.queue.push({ projectId: caller.projectId, auditId: audit.id });
  return summarize(updated, findings);
}

export async function listAudits(deps: Deps, projectId: string): Promise<AuditSummary[]> {
  const audits = await deps.store.listAudits(projectId);
  const summaries = await Promise.all(
    audits.map(async (a) => summarize(a, await deps.store.listFindings(a.id))),
  );
  return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getAudit(
  deps: Deps,
  projectId: string,
  auditId: string,
): Promise<AuditDetail> {
  const audit = await deps.store.getAudit(projectId, auditId);
  if (!audit) throw new UserError("That audit doesn't exist in this project.");
  const findings = await deps.store.listFindings(auditId);
  findings.sort(
    (a, b) => compareSeverity(a.severity, b.severity) || a.externalId.localeCompare(b.externalId),
  );
  const reviews = [...(audit.reviews ?? [])].reverse();
  const people = [
    ...new Set([...reviews.map((r) => r.by), ...(audit.build ? [audit.build.by] : [])]),
  ];
  const names = people.length ? await deps.jira.getUserNames(people) : {};
  return {
    summary: summarize(audit, findings),
    scope: audit.auditedFiles,
    settings: audit.settings,
    lastImport: audit.lastImport,
    findings: findings.map((f) => rowFor(audit, f)),
    reviews: reviews.map((r) => ({ ...r, byName: names[r.by] ?? "A Jira user" })),
    build: buildView(audit, names),
  };
}

function buildView(audit: StoredAudit, names: Record<string, string>): BuildView {
  if (!audit.build?.fingerprints.length) return { contracts: [] };
  return {
    contracts: audit.build.fingerprints.map(({ name, file, bytes, immutables }) => ({
      name,
      file,
      bytes,
      immutables,
    })),
    updatedAt: audit.build.updatedAt,
    byName: names[audit.build.by] ?? "A Jira user",
  };
}

/** Who owns each finding blocking this audit's release, with their Teamwork Graph teams. */
export async function getBlockerOwners(
  deps: Deps,
  projectId: string,
  auditId: string,
): Promise<BlockerOwners> {
  const audit = await deps.store.getAudit(projectId, auditId);
  if (!audit) throw new UserError("That audit doesn't exist in this project.");
  return blockerOwners(deps, await deps.store.listFindings(auditId));
}

const FULL_SHA = /^[0-9a-f]{40}$/;

/**
 * A reviewer signs off every change since the audit, up to one commit: normally the head of the
 * pull request they reviewed. Findings marked fixed become Verified, and the merge check passes
 * for exactly that commit if no Critical or High finding is still open. The next commit that
 * touches audited code needs a new sign-off. Project admins only, like Connect Bitbucket.
 */
export async function signOffReview(
  deps: Deps,
  caller: Caller,
  input: SignOffInput,
): Promise<AuditDetail> {
  await requireProjectAdmin(deps, caller.projectId);
  const audit = await deps.store.getAudit(caller.projectId, input.auditId);
  if (!audit) throw new UserError("That audit doesn't exist in this project any more.");
  const commit = (input.commit ?? "").trim().toLowerCase();
  const note = (input.note ?? "").trim().slice(0, 500);
  const problems: string[] = [];
  if (!FULL_SHA.test(commit)) {
    problems.push(
      "Enter the full 40-character commit you reviewed. In the repo, run: git rev-parse HEAD",
    );
  }
  if (!note) problems.push("Say what you reviewed, for example the pull request.");
  if (problems.length) throw new UserError(problems.join(" "));
  if (audit.import.state === "queued" || audit.import.state === "running") {
    throw new UserError("An import for this audit is still running. Try again when it finishes.");
  }

  const at = deps.now();
  const findings = await deps.store.listFindings(audit.id);
  const verified: StoredFinding[] = [];
  for (const finding of findings) {
    if (finding.status !== "FixedPendingRecheck") continue;
    verified.push(
      transition(finding, {
        to: "Verified",
        by: caller.accountId,
        at,
        note: `Re-reviewed at ${commit.slice(0, 7)}: ${note}`.slice(0, 500),
      }) as StoredFinding,
    );
  }
  const review: ReviewSignOff = {
    commit,
    by: caller.accountId,
    at,
    note,
    verified: verified.map((f) => f.externalId),
  };
  const updated: StoredAudit = {
    ...audit,
    reviews: [...(audit.reviews ?? []), review].slice(-50),
    import: emptyImport(at, findings.filter((f) => f.jiraKey).length),
  };
  if (verified.length) await deps.store.putFindings(verified);
  await deps.store.putAudit(updated);
  // Re-sign every issue so the Bitbucket check sees the new statuses and the reviewed commit.
  await deps.queue.push({ projectId: caller.projectId, auditId: audit.id });
  return getAudit(deps, caller.projectId, audit.id);
}

/** Statuses a person can pick in the panel. Drifted comes from the drift check, Verified from Re-check. */
export function manualTransitions(from: FindingStatus): FindingStatus[] {
  return TRANSITIONS[from].filter((to) => to !== "Drifted" && to !== "Verified");
}

async function loadForIssue(deps: Deps, issueId: string) {
  const link = await deps.store.getIssueLink(issueId);
  if (!link) return undefined;
  const [audit, finding] = await Promise.all([
    deps.store.getAudit(link.projectId, link.auditId),
    deps.store.getFinding(link.auditId, link.findingId),
  ]);
  if (!audit || !finding) return undefined;
  return { link, audit, finding };
}

function panelView(audit: StoredAudit, finding: StoredFinding): PanelView {
  const locations = finding.file
    ? [
        finding.lines ? { file: finding.file, lines: finding.lines } : { file: finding.file },
        ...(finding.extraLocations ?? []),
      ]
    : [];
  const view: PanelView = {
    finding: {
      externalId: finding.externalId,
      severity: finding.severity,
      status: finding.status,
      title: finding.title,
      source: SOURCE_NAMES[finding.source],
      locations: locations.map((loc) => ({
        label: locationLabel(loc),
        url: sourceUrl(audit, loc),
      })),
      history: finding.history,
    },
    audit: {
      id: audit.id,
      name: audit.name,
      auditor: audit.auditor,
      auditedCommit: audit.auditedCommit,
      repo: `${audit.repo.workspace}/${audit.repo.slug}`,
    },
    allowedTransitions: manualTransitions(finding.status),
  };
  if (finding.contract) view.finding.contract = finding.contract;
  if (finding.fn) view.finding.fn = finding.fn;
  if (finding.recommendation) view.finding.recommendation = finding.recommendation;
  return view;
}

/**
 * Adds what the Bitbucket merge check last recorded on this issue. Only a record signed with this
 * site's secret, for this audit and finding, counts; anything else is ignored, not shown.
 */
async function withDrift(
  deps: Deps,
  issueId: string,
  audit: StoredAudit,
  finding: StoredFinding,
  view: PanelView,
): Promise<PanelView> {
  let record: unknown;
  try {
    record = await deps.jira.getDriftRecord(issueId);
  } catch {
    return view; // The panel still works without it.
  }
  if (!record) return view;
  const secret = await deps.secrets.signingSecret();
  if (!verifyDrift(record, secret)) return view;
  if (record.auditId !== audit.id || record.findingId !== finding.id) return view;
  const repo = `${audit.repo.workspace}/${audit.repo.slug}`.toLowerCase();
  const reviewed = (audit.reviews ?? []).map((r) => r.commit.toLowerCase());
  return {
    ...view,
    drift: {
      prId: record.prId,
      prUrl: `https://bitbucket.org/${repo}/pull-requests/${record.prId}`,
      commit: record.commit,
      files: record.files,
      checkedAt: record.checkedAt,
      signedOff: isReviewedCommit(reviewed, record.commit),
    },
  };
}

export async function getPanel(deps: Deps, issueId: string): Promise<PanelView | null> {
  const loaded = await loadForIssue(deps, issueId);
  if (!loaded) return null;
  const { audit, finding } = loaded;
  return withDrift(deps, issueId, audit, finding, panelView(audit, finding));
}

export async function changeStatus(
  deps: Deps,
  issueId: string,
  accountId: string,
  input: ChangeStatusInput,
): Promise<PanelView> {
  const loaded = await loadForIssue(deps, issueId);
  if (!loaded) throw new UserError("This issue isn't linked to an AuditGate finding.");
  const { audit, finding } = loaded;
  if (!manualTransitions(finding.status).includes(input.to)) {
    throw new UserError(
      `${finding.externalId} can't move from ${finding.status} to ${input.to} here.`,
    );
  }

  let next: StoredFinding;
  try {
    next = transition(finding, {
      to: input.to,
      by: accountId,
      at: deps.now(),
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      ...(input.approver ? { approver: input.approver } : {}),
    });
  } catch (error) {
    if (error instanceof TransitionError) throw new UserError(error.message);
    throw error;
  }

  await deps.store.putFindings([next]);
  if (next.jiraKey) {
    const ctx: CreateContext = { projectId: audit.projectId, issueTypeId: "", labels: false };
    await deps.jira.setFindingProperty(
      next.jiraKey,
      createIssueBody(next, audit, ctx, await deps.secrets.signingSecret()).properties[0]!.value,
    );
  }
  return withDrift(deps, issueId, audit, next, panelView(audit, next));
}

/**
 * "Check a change": what the merge check would say about a set of changed files, without
 * Bitbucket. Compares against the audited commit. Read-only; nothing is stored.
 */
export async function checkChange(
  deps: Deps,
  projectId: string,
  input: CheckChangeInput,
): Promise<CheckChangeResult> {
  const audit = await deps.store.getAudit(projectId, input.auditId);
  if (!audit) throw new UserError("That audit doesn't exist in this project.");
  const changes = parseChangedFiles(input.changedFiles ?? "");
  if (changes.length === 0) {
    throw new UserError(
      `Paste at least one changed file. In the repo, run: git diff --name-status ${audit.auditedCommit.slice(0, 7)} HEAD`,
    );
  }
  const findings = (await deps.store.listFindings(audit.id)).sort(
    (a, b) => compareSeverity(a.severity, b.severity) || a.externalId.localeCompare(b.externalId),
  );
  const drift = computeDrift({ auditedFiles: audit.auditedFiles, findings, changes });
  const gate = evaluateGate(findings, drift, {
    blockOnUnreviewedChanges: audit.settings.blockOnUnreviewedChanges,
  });
  const byFile = new Map<string, string[]>();
  for (const d of drift.driftedFindings) {
    for (const file of d.files) byFile.set(file, [...(byFile.get(file) ?? []), d.externalId]);
  }
  return {
    comparedTo: audit.auditedCommit,
    filesRead: changes.length,
    gate,
    changedAuditedFiles: drift.changedFiles.map((f) => ({
      path: f.path,
      status: f.status,
      ...(f.renamedTo ? { renamedTo: f.renamedTo } : {}),
      findings: byFile.get(f.path) ?? [],
    })),
    outOfScopeFiles: drift.outOfScopeFiles,
  };
}

// ---------- Deployment check: is the deployed code the audited code? ----------

/** The store keeps the build's code; one storage value holds at most 240 KiB. */
const MAX_BUILD_BYTES = 100_000;
/** Fingerprints ride on every issue property, and Jira caps one property at 32 KB. */
const MAX_FINGERPRINT_JSON = 16_000;

async function changeBuild(
  deps: Deps,
  caller: Caller,
  auditId: string,
  update: (contracts: AuditedContract[]) => AuditedContract[],
): Promise<AuditDetail> {
  await requireProjectAdmin(
    deps,
    caller.projectId,
    "Only a project admin can change the audited build, because deployment checks trust it.",
  );
  const audit = await deps.store.getAudit(caller.projectId, auditId);
  if (!audit) throw new UserError("That audit doesn't exist in this project any more.");
  if (audit.import.state === "queued" || audit.import.state === "running") {
    throw new UserError("An import for this audit is still running. Try again when it finishes.");
  }
  const contracts = update(await deps.store.getBuild(audit.id));
  if (contracts.length > MAX_BUILD_CONTRACTS) {
    throw new UserError(
      `An audit's build can hold ${MAX_BUILD_CONTRACTS} contracts. Remove one you don't deploy first.`,
    );
  }
  const total = contracts.reduce((n, c) => n + c.runtime.length / 2, 0);
  if (total > MAX_BUILD_BYTES) {
    throw new UserError(
      `The build's contracts add up to more than ${MAX_BUILD_BYTES.toLocaleString("en-US")} bytes of code. Keep only the contracts you deploy.`,
    );
  }
  let fingerprints;
  try {
    fingerprints = contracts.map(fingerprint);
  } catch (error) {
    if (error instanceof BytecodeError) throw new UserError(error.message);
    throw error;
  }
  if (JSON.stringify(fingerprints).length > MAX_FINGERPRINT_JSON) {
    throw new UserError(
      "These contracts have too many immutable and library positions to sign onto Jira issues. Keep only the contracts you deploy.",
    );
  }
  const at = deps.now();
  const findings = await deps.store.listFindings(audit.id);
  const updated: StoredAudit = {
    ...audit,
    build: { fingerprints, updatedAt: at, by: caller.accountId },
    import: emptyImport(at, findings.filter((f) => f.jiraKey).length),
  };
  await deps.store.putBuild(audit.id, contracts);
  await deps.store.putAudit(updated);
  // Re-sign every issue so the Bitbucket app gets the new build fingerprints.
  await deps.queue.push({ projectId: caller.projectId, auditId: audit.id });
  return getAudit(deps, caller.projectId, audit.id);
}

/**
 * Adds contracts of the audited build from their Foundry artifacts, replacing contracts with the
 * same name. All in one save, because each save re-signs the audit's issues. Project admins only:
 * a wrong build would make deployment checks pass.
 */
export async function addBuildContracts(
  deps: Deps,
  caller: Caller,
  input: BuildArtifactInput,
): Promise<AuditDetail> {
  const artifacts = Array.isArray(input.artifacts) ? input.artifacts : [];
  if (!artifacts.length) throw new UserError("Add at least one Foundry artifact.");
  if (artifacts.length > MAX_BUILD_CONTRACTS) {
    throw new UserError(`Add at most ${MAX_BUILD_CONTRACTS} contracts at a time.`);
  }
  const added: AuditedContract[] = [];
  for (const artifact of artifacts) {
    try {
      const contract = parseFoundryArtifact(artifact);
      added.splice(0, added.length, ...added.filter((c) => c.name !== contract.name), contract);
    } catch (error) {
      if (error instanceof BytecodeError) throw new UserError(error.message);
      throw error;
    }
  }
  const names = new Set(added.map((c) => c.name));
  return changeBuild(deps, caller, input.auditId, (contracts) => [
    ...contracts.filter((c) => !names.has(c.name)),
    ...added,
  ]);
}

export async function removeBuildContract(
  deps: Deps,
  caller: Caller,
  input: { auditId: string; contract: string },
): Promise<AuditDetail> {
  return changeBuild(deps, caller, input.auditId, (contracts) => {
    if (!contracts.some((c) => c.name === input.contract)) {
      throw new UserError(`${input.contract} isn't in the audited build.`);
    }
    return contracts.filter((c) => c.name !== input.contract);
  });
}

/**
 * "Check a deployment": compares pasted deployed code with a contract of the audited build.
 * Read-only; nothing is stored. Fetching code by address is done by the Bitbucket app, so the
 * Jira app keeps no egress.
 */
export async function checkDeployment(
  deps: Deps,
  projectId: string,
  input: CheckDeploymentInput,
): Promise<DeploymentCheck> {
  const audit = await deps.store.getAudit(projectId, input.auditId);
  if (!audit) throw new UserError("That audit doesn't exist in this project.");
  const contract = (await deps.store.getBuild(audit.id)).find((c) => c.name === input.contract);
  if (!contract) {
    throw new UserError(
      `${input.contract || "That contract"} isn't in the audited build. Add its Foundry artifact first.`,
    );
  }
  try {
    return compareDeployment(contract, parseDeployedCode(input.code ?? ""));
  } catch (error) {
    if (error instanceof BytecodeError) throw new UserError(error.message);
    throw error;
  }
}
