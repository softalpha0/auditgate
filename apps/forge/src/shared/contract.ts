/**
 * The contract between the UI Kit frontends and the resolvers. Both sides import these types, so
 * a change here is checked on both. Import with `import type` only: nothing here may pull backend
 * code into a frontend bundle.
 */
import type { ContractFingerprint } from "@auditgate/bytecode";
import type { Audit, CodeHost, FindingStatus, HistoryEntry, Severity } from "@auditgate/core";
import type { ReportFormat, ReportMeta } from "@auditgate/parsers";

export type ImportState = "queued" | "running" | "done" | "failed";

export interface ImportStatus {
  state: ImportState;
  total: number;
  created: number;
  updated: number;
  failed: number;
  /** Plain-language lines for the user, newest last. */
  messages: string[];
  queuedAt: string;
  finishedAt?: string;
}

export interface AuditSettings {
  /** Block merges on any change to an audited file until it's re-reviewed. */
  blockOnUnreviewedChanges: boolean;
}

/** An audit as stored: the core Audit plus where it lives in Jira and its import state. */
/** A reviewer confirming every change since the audit, up to one commit. */
export interface ReviewSignOff {
  commit: string;
  /** Atlassian account ID. */
  by: string;
  at: string;
  note: string;
  /** External ids of the findings this sign-off moved from Fixed to Verified. */
  verified: string[];
}

export interface StoredAudit extends Audit {
  projectId: string;
  projectKey: string;
  createdBy: string;
  reportFormat: ReportFormat;
  settings: AuditSettings;
  import: ImportStatus;
  lastImport: ImportSummary;
  /** Re-review sign-offs, oldest first. */
  reviews?: ReviewSignOff[];
  /** The audited build's contracts, for checking deployed code. The code itself is stored apart. */
  build?: AuditBuild;
}

/** What AuditGate keeps about the audited build on the audit itself. */
export interface AuditBuild {
  fingerprints: ContractFingerprint[];
  updatedAt: string;
  /** Account ID of whoever last changed it. */
  by: string;
}

/** One contract of the audited build, as the audit page lists it. */
export interface BuildContractView {
  name: string;
  file: string;
  bytes: number;
  immutables: number;
}

export interface BuildView {
  contracts: BuildContractView[];
  updatedAt?: string;
  byName?: string;
}

/**
 * A Foundry artifact reduced in the browser to the fields AuditGate reads, so a large artifact
 * (Foundry includes the AST) fits in one request.
 */
/** A Foundry artifact reduced in the browser to the fields AuditGate reads. */
export interface ReducedArtifact {
  deployedBytecode?: { object?: unknown; linkReferences?: unknown; immutableReferences?: unknown };
  metadata?: { settings?: { compilationTarget?: unknown } };
}

/**
 * Contracts to add to the audited build, in one save. Foundry artifacts include the AST, so the
 * page sends only the fields AuditGate reads, to stay under Forge's request size limit.
 */
export interface BuildArtifactInput {
  auditId: string;
  artifacts: ReducedArtifact[];
}

export interface CheckDeploymentInput {
  auditId: string;
  contract: string;
  /** Deployed code: hex, the output of `cast code`, or a JSON-RPC response. */
  code: string;
}

export type { DeploymentCheck } from "@auditgate/bytecode";

export interface ImportSummary {
  added: string[];
  changed: string[];
  unchanged: string[];
  missing: string[];
  warnings: string[];
}

/** An uploaded report: file name plus the file picker's data string, or pasted text. */
export interface ReportUpload {
  fileName: string;
  data: string;
}

export interface ReportPreview {
  format: ReportFormat;
  total: number;
  bySeverity: Partial<Record<Severity, number>>;
  warnings: string[];
  meta: ReportMeta;
  /** Files the findings point at, for prefilling the scope field. */
  files: string[];
}

export interface CreateAuditInput {
  name: string;
  auditor: string;
  /** Where the code lives, for source links. Missing means Bitbucket. */
  host?: CodeHost;
  workspace: string;
  repoSlug: string;
  auditedCommit: string;
  /** One repo-relative path per entry. Empty means "use the report's scope". */
  scope: string[];
  report: ReportUpload;
  blockOnUnreviewedChanges: boolean;
}

export interface ReimportInput {
  auditId: string;
  report: ReportUpload;
}

export interface GateView {
  pass: boolean;
  message: string;
}

export interface AuditSummary {
  id: string;
  name: string;
  auditor: string;
  repo: string;
  auditedCommit: string;
  createdAt: string;
  total: number;
  bySeverity: Partial<Record<Severity, number>>;
  byStatus: Partial<Record<FindingStatus, number>>;
  gate: GateView;
  import: ImportStatus;
}

export interface FindingRow {
  id: string;
  externalId: string;
  severity: Severity;
  title: string;
  file: string;
  lines?: [number, number];
  status: FindingStatus;
  jiraKey?: string;
  sourceUrl?: string;
  lastChange?: string;
}

export interface AuditDetail {
  summary: AuditSummary;
  scope: string[];
  settings: AuditSettings;
  lastImport: ImportSummary;
  findings: FindingRow[];
  /** Newest first, with display names. */
  reviews: (ReviewSignOff & { byName: string })[];
  /** The audited build uploaded for deployment checks. Empty until someone adds a contract. */
  build: BuildView;
}

/** Who can unblock the release: blocking findings with their Jira assignee and Teamwork Graph teams. */
export interface BlockerOwners {
  owners: {
    findingId: string;
    jiraKey?: string;
    severity: Severity;
    title: string;
    /** Jira assignee's display name, or null when unassigned. */
    owner: string | null;
    /** The assignee's teams from Teamwork Graph, at most five. */
    teams: string[];
    /** How many more teams the assignee is in beyond those listed. */
    otherTeams?: number;
  }[];
  /** Blocking finding IDs per team, largest group first, at most five teams. */
  byTeam: { team: string; findings: string[] }[];
  /** How many more teams hold a blocker owner beyond those in byTeam. */
  otherTeams?: number;
  unassigned: string[];
  /** Whether team names came from Teamwork Graph on this call. */
  teamworkGraph: "ok" | "unavailable" | "not used";
  /** Plain-language reason when teams are missing. */
  note?: string;
}

export interface SignOffInput {
  auditId: string;
  commit: string;
  note: string;
}

export interface LocationLink {
  label: string;
  url: string;
}

export interface PanelView {
  finding: {
    externalId: string;
    severity: Severity;
    status: FindingStatus;
    title: string;
    contract?: string;
    fn?: string;
    recommendation?: string;
    source: string;
    locations: LocationLink[];
    history: HistoryEntry[];
  };
  audit: { id: string; name: string; auditor: string; auditedCommit: string; repo: string };
  /** Status changes a person can make from the panel. Drift and verification are automatic. */
  allowedTransitions: FindingStatus[];
  /** Set when the Bitbucket merge check recorded that a pull request changed this finding's code. */
  drift?: {
    prId: number;
    prUrl: string;
    commit: string;
    files: string[];
    checkedAt: string;
    /** True when that commit was later signed off in a re-review. */
    signedOff: boolean;
  };
}

export interface ChangeStatusInput {
  to: FindingStatus;
  note?: string;
  /** Account ID of the approver. Required for AcceptedRisk. */
  approver?: string;
}

export interface CheckChangeInput {
  auditId: string;
  /** Output of `git diff --name-status <audited-commit> HEAD`, or one path per line. */
  changedFiles: string;
}

export interface CheckedFile {
  path: string;
  status: "added" | "removed" | "modified" | "renamed";
  renamedTo?: string;
  /** External ids of findings located in this file. Empty for an audited file with no findings. */
  findings: string[];
}

export interface CheckChangeResult {
  /** The commit the change was compared against. */
  comparedTo: string;
  /** How many changed files were read from the input. */
  filesRead: number;
  gate: GateView & { blocking: string[]; accepted: string[]; unreviewedFiles: string[] };
  changedAuditedFiles: CheckedFile[];
  outOfScopeFiles: string[];
}

/** What a project admin pastes into the AuditGate Bitbucket app's repository settings. */
export interface BitbucketSetup {
  cloudId: string;
  siteUrl: string;
  /** Lets the Bitbucket app check that AuditGate data on issues wasn't edited by hand. */
  signingSecret: string;
  /** Repositories this project's audits cover, with their audits, newest first. */
  repos: { repo: string; audits: { id: string; name: string }[] }[];
}

/** Every resolver returns either data or a plain-language error. Never throws to the UI. */
export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

/** Resolver keys, so the frontend can't call a name that doesn't exist. */
export const RESOLVERS = {
  previewReport: "previewReport",
  createAudit: "createAudit",
  reimport: "reimport",
  listAudits: "listAudits",
  getAudit: "getAudit",
  getPanel: "getPanel",
  changeStatus: "changeStatus",
  checkChange: "checkChange",
  bitbucketSetup: "bitbucketSetup",
  signIssues: "signIssues",
  signOffReview: "signOffReview",
  blockerOwners: "blockerOwners",
  addBuildContracts: "addBuildContracts",
  removeBuildContract: "removeBuildContract",
  checkDeployment: "checkDeployment",
} as const;
