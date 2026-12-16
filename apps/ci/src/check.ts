import { compareSeverity } from "@auditgate/core";
import { computeDrift, parseChangedFiles } from "@auditgate/drift";
import { evaluateGate } from "@auditgate/gate";
import { isReviewedCommit, verifyProperty, type IssueProperty } from "@auditgate/jira";

/**
 * The AuditGate check for GitHub Actions and GitLab CI. Same rules as the Bitbucket merge check:
 * it reads the repository's findings from Jira, accepts only data signed by the AuditGate Jira
 * app, compares the commit with the audited commit using git, and runs the same gate.
 *
 * It fails closed. If it can't reach Jira, verify the data or read the diff, the job fails with a
 * message that says what to fix.
 */

export interface CiConfig {
  cloudId: string;
  email: string;
  token: string;
  signingSecret: string;
  /** "owner/name" on GitHub, "group/name" on GitLab, lowercase. */
  repo: string;
  /** The commit being checked: the pull or merge request's head commit. */
  head: string;
}

export interface FindingIssue {
  key: string;
  /** The issue's "auditgate" property as Jira returned it. Untrusted until verified. */
  property: unknown;
}

export interface CiDeps {
  findings(config: CiConfig): Promise<FindingIssue[]>;
  /** `git diff --name-status` between two commits. Throws MissingCommit if one isn't there. */
  nameStatus(from: string, to: string): Promise<string>;
  /** The newest commit after `since`, up to `head`, that touched `path`. Optional. */
  lastChange?(path: string, head: string, since: string): Promise<LastChange | null>;
}

/** Who last changed a file. `author` is the git author name, never an email address. */
export interface LastChange {
  commit: string;
  author: string;
}

export interface CiResult {
  pass: boolean;
  message: string;
}

/** A problem with a message that's safe and useful to show in the job log. */
export class CiError extends Error {
  override readonly name = "CiError";
}

/** The audited commit isn't in the checkout. */
export class MissingCommit extends Error {
  override readonly name = "MissingCommit";
}

function isProperty(value: unknown): value is IssueProperty {
  const p = value as Partial<IssueProperty> | null;
  return (
    !!p &&
    typeof p === "object" &&
    typeof p.externalId === "string" &&
    typeof p.audit === "object" &&
    p.audit !== null &&
    typeof p.audit.id === "string"
  );
}

function list(items: string[], max = 6): string {
  return items.length > max
    ? `${items.slice(0, max).join(", ")} and ${items.length - max} more`
    : items.join(", ");
}

const SECRET = /^[0-9a-f]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What's missing from the job's settings, in words a CI admin can act on. */
export function configProblems(config: Partial<CiConfig>): string[] {
  const problems: string[] = [];
  if (!UUID.test(config.cloudId ?? "")) {
    problems.push(
      "Set AUDITGATE_JIRA_SITE_ID to your Jira site ID, e.g. 9b0cbf4e-290f-4451-a764-48f8ce6d207f.",
    );
  }
  if (!config.email) problems.push("Set AUDITGATE_JIRA_EMAIL to the Atlassian account's email.");
  if (!config.token) problems.push("Set AUDITGATE_JIRA_TOKEN to an Atlassian API token.");
  if (!SECRET.test(config.signingSecret ?? "")) {
    problems.push(
      "Set AUDITGATE_SIGNING_SECRET to the 64-character secret from Jira: AuditGate > Connect Bitbucket.",
    );
  }
  if (!config.repo) problems.push("Set AUDITGATE_REPO to owner/name.");
  if (!/^[0-9a-f]{7,40}$/i.test(config.head ?? "")) {
    problems.push("Couldn't tell which commit to check. Set AUDITGATE_HEAD to a commit hash.");
  }
  return problems;
}

export async function runCiCheck(deps: CiDeps, config: CiConfig): Promise<CiResult> {
  const problems = configProblems(config);
  if (problems.length) {
    return { pass: false, message: `AuditGate isn't set up for this job. ${problems.join(" ")}` };
  }

  const issues = await deps.findings(config);
  if (issues.length === 0) {
    return {
      pass: true,
      message: `AuditGate: no audit in Jira covers ${config.repo}, so there is nothing to check. In Jira, the audit's workspace and repository must be ${config.repo}.`,
    };
  }

  // Anyone who can edit a Jira issue can edit its properties. Only signed data counts, and one
  // bad signature fails the check: dropping a Critical's signature mustn't hide the Critical.
  const unverified = issues.filter(
    (i) => !isProperty(i.property) || !verifyProperty(i.property, config.signingSecret),
  );
  if (unverified.length) {
    return {
      pass: false,
      message: `AuditGate can't verify the audit data on ${list(unverified.map((i) => i.key))} in Jira. In Jira, open AuditGate > Connect Bitbucket and click Sign issues. If that doesn't fix it, AUDITGATE_SIGNING_SECRET doesn't match Jira's.`,
    };
  }

  // A repo can have several audits (v1, v2...). The newest one is the one that counts.
  const verified = issues.map((i) => ({ key: i.key, p: i.property as IssueProperty }));
  const newest = verified.reduce((a, b) => (b.p.audit.createdAt > a.p.audit.createdAt ? b : a));
  const audit = newest.p.audit;
  const findings = verified
    .filter((f) => f.p.audit.id === audit.id)
    .sort(
      (a, b) =>
        compareSeverity(a.p.severity, b.p.severity) || a.p.externalId.localeCompare(b.p.externalId),
    );

  let text: string;
  try {
    text = await deps.nameStatus(audit.auditedCommit, config.head);
  } catch (error) {
    if (error instanceof MissingCommit) {
      return {
        pass: false,
        message: `AuditGate: the audited commit ${audit.auditedCommit.slice(0, 7)} of "${audit.name}" isn't in this checkout. Fetch the full history (GitHub: fetch-depth: 0, GitLab: GIT_DEPTH: 0), and check the commit on the audit in Jira.`,
      };
    }
    throw error;
  }

  const drift = computeDrift({
    auditedFiles: audit.auditedFiles,
    findings: findings.map((f) => ({
      id: f.p.findingId,
      externalId: f.p.externalId,
      file: f.p.file,
      extraLocations: f.p.files.filter((file) => file !== f.p.file).map((file) => ({ file })),
    })),
    changes: parseChangedFiles(text),
  });
  const reviewed = isReviewedCommit(audit.reviewedCommits ?? [], config.head);
  const gate = evaluateGate(
    findings.map((f) => ({
      id: f.p.findingId,
      externalId: f.p.externalId,
      severity: f.p.severity,
      status: f.p.status,
    })),
    drift,
    { blockOnUnreviewedChanges: audit.blockOnUnreviewedChanges, changesReviewed: reviewed },
  );

  const keyOf = new Map(findings.map((f) => [f.p.externalId, f.key]));
  const parts = [gate.message];
  if (gate.blocking.length) {
    parts.push(`Jira: ${list(gate.blocking.map((id) => `${id} ${keyOf.get(id) ?? ""}`.trim()))}.`);
  }
  if (reviewed && drift.changedFiles.length) {
    parts.push(`Changes up to ${config.head.slice(0, 7)} were signed off in a re-review.`);
  }
  if (!gate.pass && !reviewed && drift.changedFiles.length) {
    const changed = await lastChanges(
      deps,
      drift.changedFiles.map((f) => f.path),
      config.head,
      audit.auditedCommit,
    );
    if (changed) parts.push(changed);
  }
  parts.push(`Compared with ${audit.auditedCommit.slice(0, 7)} ("${audit.name}").`);
  return { pass: gate.pass, message: parts.join(" ") };
}

const MAX_LAST_CHANGED = 3;

/** "Last changed: src/TokenVault.sol by Ada Lovelace in a0ec94d." Best effort. */
async function lastChanges(
  deps: CiDeps,
  paths: string[],
  head: string,
  since: string,
): Promise<string | undefined> {
  const lookup = deps.lastChange;
  if (!lookup) return undefined;
  const shown = paths.slice(0, MAX_LAST_CHANGED);
  const results = await Promise.allSettled(shown.map((path) => lookup(path, head, since)));
  const found = results.flatMap((r, i) =>
    r.status === "fulfilled" && r.value
      ? [`${shown[i]} by ${r.value.author} in ${r.value.commit.slice(0, 7)}`]
      : [],
  );
  if (!found.length) return undefined;
  const more = paths.length - shown.length;
  return `Last changed: ${found.join("; ")}${more > 0 ? ` (and ${more} more file${more === 1 ? "" : "s"})` : ""}.`;
}
