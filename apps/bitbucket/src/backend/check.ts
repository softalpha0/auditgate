import { compareSeverity } from "@auditgate/core";
import { computeDrift, fromBitbucketDiffstat, type BitbucketDiffstatEntry } from "@auditgate/drift";
import { evaluateGate } from "@auditgate/gate";
import {
  isReviewedCommit,
  signDrift,
  verifyProperty,
  type DriftProperty,
  type IssueProperty,
} from "@auditgate/jira";

/**
 * The AuditGate merge check. Reads the repository's findings from Jira, checks they were signed by
 * the AuditGate Jira app, compares the pull request with the audited commit and runs the same
 * gate as "Check a change" in Jira.
 *
 * It fails closed: if it can't reach Jira, can't verify the data or can't read the diff, the
 * check fails with a message that says what to fix. A gate that opens on errors isn't a gate.
 */

/** What a repository admin saves on the AuditGate settings page. Kept in encrypted storage. */
export interface JiraConfig {
  cloudId: string;
  email: string;
  token: string;
  signingSecret: string;
  /**
   * Record drift on the Jira issues. Off by default: it needs a token that can also write
   * (write:jira-work), and the merge check works without it.
   */
  writeBack?: boolean;
}

export interface FindingIssue {
  key: string;
  /** The issue's "auditgate" property as Jira returned it. Untrusted until verified. */
  property: unknown;
}

export interface Bitbucket {
  /** "workspace/slug" of the repository. */
  repoFullName(workspaceUuid: string, repoUuid: string): Promise<string>;
  /** Commit hash at the tip of the pull request's source branch. */
  sourceCommit(workspaceUuid: string, repoUuid: string, prId: number): Promise<string>;
  /** Files changed between two commits. Throws NotFound when a commit isn't in the repo. */
  diffstat(
    workspaceUuid: string,
    repoUuid: string,
    from: string,
    to: string,
  ): Promise<BitbucketDiffstatEntry[]>;
  /**
   * The newest commit at or before `head`, and after `since`, that touched `path`. Null when there
   * is none. Optional: the check works without it.
   */
  lastChange?(
    workspaceUuid: string,
    repoUuid: string,
    path: string,
    head: string,
    since: string,
  ): Promise<LastChange | null>;
}

/** A commit author as Bitbucket's API returns it. */
export interface CommitAuthor {
  raw?: string;
  user?: { display_name?: string };
}

/** The Bitbucket user's display name, or the git author name. Never the email address. */
export function authorName(author: CommitAuthor | undefined): string {
  const name =
    author?.user?.display_name?.trim() ||
    author?.raw
      ?.replace(/<[^>]*>/g, "")
      .replace(/\S+@\S+/g, "")
      .trim();
  return name ? name.slice(0, 60) : "an unknown author";
}

/** Who last changed a file. `author` is a display name, never an email address. */
export interface LastChange {
  commit: string;
  author: string;
}

export interface Jira {
  findingsForRepo(config: JiraConfig, repo: string): Promise<FindingIssue[]>;
  /** Saves a signed drift record on the issue. Throws CheckError when Jira refuses. */
  recordDrift(config: JiraConfig, issueKey: string, record: DriftProperty): Promise<void>;
}

/** How the last write-back went, shown on the settings page. */
export interface WriteBackStatus {
  at: string;
  prId: number;
  commit: string;
  written: string[];
  failed: string[];
  error?: string;
}

export interface CheckDeps {
  config(repoUuid: string): Promise<JiraConfig | undefined>;
  bitbucket: Bitbucket;
  jira: Jira;
  /** Remembers the last write-back result for the settings page. */
  saveWriteBack?(repoUuid: string, status: WriteBackStatus): Promise<void>;
  now?(): Date;
}

export interface MergeCheckEvent {
  workspace: { uuid: string };
  repository: { uuid: string };
  pullrequest: { id: number };
  trigger?: { type?: string };
}

export interface MergeCheckResult {
  success: boolean;
  message: string;
}

/** Thrown by a port when Bitbucket or Jira answers 404. */
export class NotFound extends Error {
  override readonly name = "NotFound";
}

/** Thrown by a port with a message that's safe and useful to show on the pull request. */
export class CheckError extends Error {
  override readonly name = "CheckError";
}

const SETTINGS_HINT = "A repository admin can fix this in Repository settings > AuditGate.";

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

export function unwrapUuid(uuid: string): string {
  return uuid.replace(/^\{|\}$/g, "");
}

function list(items: string[], max = 6): string {
  return items.length > max
    ? `${items.slice(0, max).join(", ")} and ${items.length - max} more`
    : items.join(", ");
}

export async function runMergeCheck(
  deps: CheckDeps,
  event: MergeCheckEvent,
): Promise<MergeCheckResult> {
  const ws = event.workspace.uuid;
  const repoUuid = event.repository.uuid;

  const config = await deps.config(unwrapUuid(repoUuid));
  if (!config) {
    return {
      success: false,
      message: `AuditGate isn't connected to Jira for this repository yet. ${SETTINGS_HINT}`,
    };
  }

  const repo = (await deps.bitbucket.repoFullName(ws, repoUuid)).toLowerCase();
  const issues = await deps.jira.findingsForRepo(config, repo);
  if (issues.length === 0) {
    return {
      success: true,
      message: `AuditGate: no audit in Jira covers ${repo}, so there is nothing to check.`,
    };
  }

  // Anyone who can edit a Jira issue can edit its properties. Only signed data counts, and one
  // bad signature fails the check: dropping a Critical's signature mustn't hide the Critical.
  const unverified = issues.filter(
    (i) => !isProperty(i.property) || !verifyProperty(i.property, config.signingSecret),
  );
  if (unverified.length) {
    return {
      success: false,
      message: `AuditGate can't verify the audit data on ${list(unverified.map((i) => i.key))} in Jira. In Jira, open AuditGate > Connect Bitbucket and click Sign issues. If that doesn't fix it, the signing secret saved here doesn't match Jira's. ${SETTINGS_HINT}`,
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

  const head = await deps.bitbucket.sourceCommit(ws, repoUuid, event.pullrequest.id);
  let entries: BitbucketDiffstatEntry[];
  try {
    entries = await deps.bitbucket.diffstat(ws, repoUuid, audit.auditedCommit, head);
  } catch (error) {
    if (error instanceof NotFound) {
      return {
        success: false,
        message: `AuditGate: the audited commit ${audit.auditedCommit.slice(0, 7)} of "${audit.name}" isn't in this repository, so the change can't be compared with the audit. Check the commit on the audit in Jira.`,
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
    changes: fromBitbucketDiffstat(entries),
  });
  // Data signed before sign-offs existed has no reviewedCommits; that means none.
  const reviewed = isReviewedCommit(audit.reviewedCommits ?? [], head);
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
    parts.push(`Changes up to ${head.slice(0, 7)} were signed off in a re-review.`);
  }
  if (!gate.pass && !reviewed && drift.changedFiles.length) {
    const changed = await lastChanges(
      deps,
      ws,
      repoUuid,
      drift.changedFiles.map((f) => f.path),
      head,
      audit.auditedCommit,
    );
    if (changed) parts.push(changed);
  }
  parts.push(`Compared with ${audit.auditedCommit.slice(0, 7)} ("${audit.name}").`);

  // A signed-off commit isn't drift any more, so there is nothing to record.
  if (config.writeBack && !reviewed && drift.driftedFindings.length) {
    const drifted = drift.driftedFindings.slice(0, MAX_WRITE_BACK).flatMap((d) => {
      const f = findings.find((x) => x.p.findingId === d.id);
      return f ? [{ key: f.key, d }] : [];
    });
    const at = (deps.now?.() ?? new Date()).toISOString();
    await writeBack(deps, unwrapUuid(repoUuid), config, {
      at,
      prId: event.pullrequest.id,
      commit: head,
      records: drifted.map(({ key, d }) => ({
        key,
        record: signDrift(
          {
            kind: "drift",
            v: 1,
            auditId: audit.id,
            findingId: d.id,
            externalId: d.externalId,
            repo,
            prId: event.pullrequest.id,
            commit: head.toLowerCase(),
            files: d.files.slice(0, 20),
            checkedAt: at,
          },
          config.signingSecret,
        ),
      })),
    });
  }
  return { success: gate.pass, message: parts.join(" ") };
}

/** Names the last committer for at most this many changed audited files. */
const MAX_LAST_CHANGED = 3;

/**
 * "Last changed: src/TokenVault.sol by Ada Lovelace in a0ec94d." Tells the reviewer whom to ask
 * about the change. Best effort: the gate's answer never depends on it, so errors are dropped.
 */
async function lastChanges(
  deps: CheckDeps,
  ws: string,
  repoUuid: string,
  paths: string[],
  head: string,
  since: string,
): Promise<string | undefined> {
  const lookup = deps.bitbucket.lastChange;
  if (!lookup) return undefined;
  const shown = paths.slice(0, MAX_LAST_CHANGED);
  const results = await Promise.allSettled(
    shown.map((path) => lookup.call(deps.bitbucket, ws, repoUuid, path, head, since)),
  );
  const found = results.flatMap((r, i) =>
    r.status === "fulfilled" && r.value
      ? [`${shown[i]} by ${r.value.author} in ${r.value.commit.slice(0, 7)}`]
      : [],
  );
  if (!found.length) return undefined;
  const more = paths.length - shown.length;
  return `Last changed: ${found.join("; ")}${more > 0 ? ` (and ${more} more file${more === 1 ? "" : "s"})` : ""}.`;
}

/** One check writes at most this many issues, so a huge pull request can't time the check out. */
const MAX_WRITE_BACK = 25;

/**
 * Best effort: the gate's answer never depends on it. A read-only token or a Jira hiccup is
 * recorded for the settings page and otherwise ignored.
 */
async function writeBack(
  deps: CheckDeps,
  repoUuid: string,
  config: JiraConfig,
  run: {
    at: string;
    prId: number;
    commit: string;
    records: { key: string; record: DriftProperty }[];
  },
): Promise<void> {
  const results = await Promise.allSettled(
    run.records.map(({ key, record }) => deps.jira.recordDrift(config, key, record)),
  );
  const written: string[] = [];
  const failed: string[] = [];
  let error: string | undefined;
  results.forEach((r, i) => {
    const key = run.records[i]!.key;
    if (r.status === "fulfilled") written.push(key);
    else {
      failed.push(key);
      error ??= r.reason instanceof Error ? r.reason.message : String(r.reason);
    }
  });
  const status: WriteBackStatus = {
    at: run.at,
    prId: run.prId,
    commit: run.commit,
    written,
    failed,
    ...(error ? { error } : {}),
  };
  try {
    await deps.saveWriteBack?.(repoUuid, status);
  } catch {
    // The status is only shown on the settings page. Losing it must not fail the check.
  }
}
