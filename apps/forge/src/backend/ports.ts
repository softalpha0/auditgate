import type { AuditedContract } from "@auditgate/bytecode";
import type { CreateContext, IssueFields, IssueProperty, StoredFinding } from "@auditgate/jira";
import type { StoredAudit } from "../shared/contract";

/** Reverse link from a Jira issue to the finding it tracks. */
export interface IssueLink {
  issueId: string;
  issueKey: string;
  projectId: string;
  auditId: string;
  findingId: string;
}

/** Everything AuditGate keeps in Forge storage. */
export interface Store {
  getAudit(projectId: string, auditId: string): Promise<StoredAudit | undefined>;
  listAudits(projectId: string): Promise<StoredAudit[]>;
  /** Every audit on the site, across projects. Callers must filter by what the user can see. */
  listAllAudits(): Promise<StoredAudit[]>;
  putAudit(audit: StoredAudit): Promise<void>;
  listFindings(auditId: string): Promise<StoredFinding[]>;
  getFinding(auditId: string, findingId: string): Promise<StoredFinding | undefined>;
  putFindings(findings: StoredFinding[]): Promise<void>;
  getIssueLink(issueId: string): Promise<IssueLink | undefined>;
  putIssueLinks(links: IssueLink[]): Promise<void>;
  /** The audited build's contracts, with their code. Kept apart from the audit for size. */
  getBuild(auditId: string): Promise<AuditedContract[]>;
  putBuild(auditId: string, contracts: AuditedContract[]): Promise<void>;
}

export interface CreatedIssue {
  /** Position in the request. */
  index: number;
  id: string;
  key: string;
}

export interface FailedIssue {
  index: number;
  message: string;
}

export interface IssueBody {
  fields: IssueFields;
  properties: { key: string; value: IssueProperty }[];
}

export interface Jira {
  /**
   * What the app can set when creating issues in the project. Throws JiraError with a
   * plain-language message when the project can't take issues.
   */
  createContext(projectId: string): Promise<CreateContext>;
  /** Up to 50 issues per call. */
  createIssues(bodies: IssueBody[]): Promise<{ created: CreatedIssue[]; failed: FailedIssue[] }>;
  updateIssue(issueKey: string, fields: IssueFields): Promise<void>;
  /**
   * Priorities that can be set on this issue by editing it, or undefined when priority isn't
   * editable. Team-managed projects often hide Priority on the create screen but allow it here.
   */
  editPriorities(issueKey: string): Promise<{ id: string; name: string }[] | undefined>;
  setPriority(issueKey: string, priorityId: string): Promise<void>;
  setFindingProperty(issueKey: string, value: IssueProperty): Promise<void>;
  /** The drift record the Bitbucket merge check saved on the issue, unverified, if any. */
  getDriftRecord(issueId: string): Promise<unknown>;
  /** Issues already carrying this audit's property. Used to recover after a crash mid-import. */
  findAuditIssues(auditId: string): Promise<{ id: string; key: string; findingId: string }[]>;
  /** Display name of each issue's assignee, or null when unassigned. */
  getAssignees(issueKeys: string[]): Promise<Record<string, string | null>>;
  /** Each issue's assignee with their Atlassian account ID, or null when unassigned. */
  getAssigneeAccounts(issueKeys: string[]): Promise<Record<string, Assignee | null>>;
  /** The site's address, such as https://example.atlassian.net, or undefined if Jira didn't say. */
  siteUrl(): Promise<string | undefined>;
  /** Display names for Atlassian account IDs. Unknown IDs are left out. */
  getUserNames(accountIds: string[]): Promise<Record<string, string>>;
}

export interface Assignee {
  accountId: string;
  name: string;
}

/** What Teamwork Graph knows about people. Always read as the current user. */
export interface TeamGraph {
  /**
   * Team names for each Atlassian account ID. Accounts with no teams map to []. When the graph
   * can't be read, `problem` says why in plain words and `teams` is empty.
   */
  teamsOf(accountIds: string[]): Promise<{ teams: Record<string, string[]>; problem?: string }>;
}

/** The user-facing check: can this person create issues in the project? */
export interface UserJira {
  canCreateIssues(projectId: string): Promise<boolean>;
  /** True when the current user has Administer Projects on this project. */
  canAdministerProject(projectId: string): Promise<boolean>;
  /** The project as the current user sees it, or null if it doesn't exist or they can't browse it. */
  visibleProject(projectIdOrKey: string): Promise<{ id: string; key: string; name: string } | null>;
}

/** The secret that signs AuditGate data on issues. Created on first use, kept in encrypted storage. */
export interface Secrets {
  signingSecret(): Promise<string>;
}

export interface ImportQueue {
  push(job: ImportJob): Promise<void>;
}

export interface ImportJob {
  projectId: string;
  auditId: string;
}

/**
 * Forge throws this when the user hasn't yet allowed the app to act as them, for example after
 * a new version adds scopes. It must reach Forge unchanged, so Jira or Rovo can show the
 * "Allow access" prompt. Never turn it into a friendly error.
 */
export function needsUserConsent(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === "NEEDS_AUTHENTICATION_ERR";
}

export class JiraError extends Error {
  override readonly name = "JiraError";
}

export class UserError extends Error {
  override readonly name = "UserError";
}
