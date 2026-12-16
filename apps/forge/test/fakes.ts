import type { AuditedContract } from "@auditgate/bytecode";
import type { CreateContext, IssueFields, IssueProperty, StoredFinding } from "@auditgate/jira";
import type { StoredAudit } from "../src/shared/contract";
import type { ImportJob, IssueBody, IssueLink, Jira, Store } from "../src/backend/ports";
import type { Deps } from "../src/backend/service";

const clone = <T>(v: T): T => structuredClone(v);

/** In-memory Store. Values are cloned in and out, like real storage. */
export class MemoryStore implements Store {
  audits = new Map<string, StoredAudit>();
  findings = new Map<string, StoredFinding>();
  links = new Map<string, IssueLink>();
  builds = new Map<string, AuditedContract[]>();

  async getBuild(auditId: string) {
    return clone(this.builds.get(auditId) ?? []);
  }
  async putBuild(auditId: string, contracts: AuditedContract[]) {
    this.builds.set(auditId, clone(contracts));
  }

  async getAudit(projectId: string, auditId: string) {
    const a = this.audits.get(`${projectId}:${auditId}`);
    return a && clone(a);
  }
  async listAudits(projectId: string) {
    return [...this.audits.values()].filter((a) => a.projectId === projectId).map(clone);
  }
  async listAllAudits() {
    return [...this.audits.values()].map(clone);
  }
  async putAudit(audit: StoredAudit) {
    this.audits.set(`${audit.projectId}:${audit.id}`, clone(audit));
  }
  async listFindings(auditId: string) {
    return [...this.findings.values()].filter((f) => f.auditId === auditId).map(clone);
  }
  async getFinding(auditId: string, findingId: string) {
    const f = this.findings.get(`${auditId}:${findingId}`);
    return f && clone(f);
  }
  async putFindings(findings: StoredFinding[]) {
    for (const f of findings) this.findings.set(`${f.auditId}:${f.id}`, clone(f));
  }
  async getIssueLink(issueId: string) {
    const l = this.links.get(issueId);
    return l && clone(l);
  }
  async putIssueLinks(links: IssueLink[]) {
    for (const l of links) this.links.set(l.issueId, clone(l));
  }
}

export interface FakeIssue {
  id: string;
  key: string;
  fields: IssueFields;
  property: IssueProperty;
}

/** In-memory Jira with switches for the failure modes the importer has to handle. */
export class FakeJira implements Jira {
  issues: FakeIssue[] = [];
  bulkCalls = 0;
  updates: string[] = [];
  /** Reject any create that sets labels, like a project whose create screen has no Labels field. */
  rejectLabels = false;
  /** Throw on the next createIssues call after Jira has created the issues: a crash before we save. */
  crashAfterCreate = false;
  context: CreateContext = {
    projectId: "10000",
    issueTypeId: "10001",
    labels: true,
    priorities: ["Highest", "High", "Medium", "Low", "Lowest"].map((name, i) => ({
      id: String(i + 1),
      name,
    })),
  };

  async createContext() {
    return clone(this.context);
  }

  async createIssues(bodies: IssueBody[]) {
    if (bodies.length > 50) throw new Error("Jira bulk create takes at most 50 issues");
    this.bulkCalls++;
    const created: { index: number; id: string; key: string }[] = [];
    const failed: { index: number; message: string }[] = [];
    bodies.forEach((body, index) => {
      if (this.rejectLabels && body.fields.labels) {
        failed.push({
          index,
          message: "labels: Field 'labels' cannot be set. It is not on the appropriate screen.",
        });
        return;
      }
      const n = this.issues.length + 1;
      const issue = {
        id: String(20000 + n),
        key: `VAULT-${n}`,
        fields: clone(body.fields),
        property: clone(body.properties[0]!.value),
      };
      this.issues.push(issue);
      created.push({ index, id: issue.id, key: issue.key });
    });
    if (this.crashAfterCreate) {
      this.crashAfterCreate = false;
      throw new Error("connection reset");
    }
    return { created, failed };
  }

  async updateIssue(issueKey: string, fields: IssueFields) {
    const issue = this.issues.find((i) => i.key === issueKey);
    if (!issue) throw new Error(`no issue ${issueKey}`);
    issue.fields = { ...issue.fields, ...clone(fields) };
    this.updates.push(issueKey);
  }

  /** Priorities allowed on edit; undefined when priority can't be edited either. */
  editablePriorities: { id: string; name: string }[] | undefined = this.context.priorities;
  /** Reject setPriority, like a project that blocks the edit. */
  rejectPriorityEdit = false;
  priorityEdits: string[] = [];

  async editPriorities() {
    return this.editablePriorities && clone(this.editablePriorities);
  }

  async setPriority(issueKey: string, priorityId: string) {
    if (this.rejectPriorityEdit) throw new Error("priority can't be edited");
    const issue = this.issues.find((i) => i.key === issueKey);
    if (!issue) throw new Error(`no issue ${issueKey}`);
    issue.fields = { ...issue.fields, priority: { id: priorityId } };
    this.priorityEdits.push(issueKey);
  }

  async setFindingProperty(issueKey: string, value: IssueProperty) {
    const issue = this.issues.find((i) => i.key === issueKey);
    if (!issue) throw new Error(`no issue ${issueKey}`);
    issue.property = clone(value);
  }

  /** Drift records by issue ID, as the Bitbucket merge check would save them. */
  driftRecords: Record<string, unknown> = {};

  async getDriftRecord(issueId: string) {
    return clone(this.driftRecords[issueId]);
  }

  /** Assignee display names by issue key; unassigned when missing. */
  assignees: Record<string, string> = {};
  users: Record<string, string> = { "user-1": "Ada Lovelace", "user-2": "Grace Hopper" };

  async getAssignees(issueKeys: string[]) {
    return Object.fromEntries(issueKeys.map((k) => [k, this.assignees[k] ?? null]));
  }

  /** Account ID for each assignee name, derived from `users`, else made up from the name. */
  async getAssigneeAccounts(issueKeys: string[]) {
    return Object.fromEntries(
      issueKeys.map((k) => {
        const name = this.assignees[k];
        if (!name) return [k, null];
        const accountId =
          Object.entries(this.users).find(([, n]) => n === name)?.[0] ??
          `acct-${name.toLowerCase().replace(/\W+/g, "-")}`;
        return [k, { accountId, name }];
      }),
    );
  }

  site: string | undefined = "https://example.atlassian.net";
  async siteUrl() {
    return this.site;
  }

  async getUserNames(accountIds: string[]) {
    return Object.fromEntries(
      accountIds.filter((id) => this.users[id]).map((id) => [id, this.users[id] as string]),
    );
  }

  async findAuditIssues(auditId: string) {
    return this.issues
      .filter((i) => i.property.auditId === auditId)
      .map((i) => ({ id: i.id, key: i.key, findingId: i.property.findingId }));
  }
}

/** Teamwork Graph stand-in: team names per account ID, or a problem to report. */
export class FakeGraph {
  teams: Record<string, string[]> = {};
  problem: string | undefined;
  calls: string[][] = [];

  async teamsOf(accountIds: string[]) {
    this.calls.push([...accountIds]);
    if (this.problem) return { teams: {}, problem: this.problem };
    return {
      teams: Object.fromEntries(accountIds.map((id) => [id, this.teams[id] ?? []])),
    };
  }
}

export const TEST_SECRET = "test-signing-secret";

/** Projects the fake user can browse. Tests delete entries to hide a project. */
export const visibleProjects = (): Record<string, { id: string; key: string; name: string }> => ({
  "10000": { id: "10000", key: "VAULT", name: "Vault" },
  VAULT: { id: "10000", key: "VAULT", name: "Vault" },
  "20000": { id: "20000", key: "BRIDGE", name: "Bridge" },
  BRIDGE: { id: "20000", key: "BRIDGE", name: "Bridge" },
});

export function makeDeps(overrides: Partial<Deps> = {}) {
  const projects = visibleProjects();
  const store = new MemoryStore();
  const jira = new FakeJira();
  const jobs: ImportJob[] = [];
  const graph = new FakeGraph();
  /** Tests flip this to act as a user without Administer Projects. */
  const admin = { value: true };
  let clock = 0;
  let ids = 0;
  const deps: Deps = {
    store,
    jira,
    userJira: {
      canCreateIssues: async () => true,
      canAdministerProject: async () => admin.value,
      visibleProject: async (ref: string) => projects[ref] ?? null,
    },
    queue: { push: async (job) => void jobs.push(job) },
    secrets: { signingSecret: async () => TEST_SECRET },
    graph,
    now: () => new Date(Date.UTC(2026, 10, 2, 9, 0, clock++)).toISOString(),
    newId: () => `a${String(++ids).padStart(9, "0")}`,
    ...overrides,
  };
  return { deps, store, jira, jobs, projects, admin, graph };
}
