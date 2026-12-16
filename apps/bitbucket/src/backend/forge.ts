import api, { assumeTrustedRoute, route } from "@forge/api";
import { kvs, WhereConditions } from "@forge/kvs";
import type { BitbucketDiffstatEntry } from "@auditgate/drift";
import { DRIFT_PROPERTY_KEY, ISSUE_PROPERTY_KEY } from "@auditgate/jira";
import { NETWORKS } from "../shared/contract";
import type { Rpc } from "./deployments";
import type { JiraIssues, WatchRecord, WatchStore } from "./watch";
import {
  CheckError,
  NotFound,
  type Bitbucket,
  type FindingIssue,
  type Jira,
  authorName,
  type CommitAuthor,
  type JiraConfig,
  type LastChange,
  type WriteBackStatus,
} from "./check";

const configKey = (repoUuid: string) => `jira-config:${repoUuid}`;
const writeBackKey = (repoUuid: string) => `write-back:${repoUuid}`;
const WATCH_PREFIX = "watch:";
const watchKey = (repoUuid: string) => `${WATCH_PREFIX}${repoUuid}`;

export async function loadWriteBack(repoUuid: string): Promise<WriteBackStatus | undefined> {
  return kvs.get<WriteBackStatus>(writeBackKey(repoUuid));
}

export async function saveWriteBack(repoUuid: string, status: WriteBackStatus): Promise<void> {
  await kvs.set(writeBackKey(repoUuid), status);
}

export async function loadConfig(repoUuid: string): Promise<JiraConfig | undefined> {
  return kvs.getSecret<JiraConfig>(configKey(repoUuid));
}

export async function saveConfig(repoUuid: string, config: JiraConfig): Promise<void> {
  await kvs.setSecret(configKey(repoUuid), config);
}

export async function deleteConfig(repoUuid: string): Promise<void> {
  await kvs.deleteSecret(configKey(repoUuid));
  await kvs.delete(writeBackKey(repoUuid));
  await kvs.delete(watchKey(repoUuid));
}

export const forgeWatchStore: WatchStore = {
  load: (repoUuid) => kvs.get<WatchRecord>(watchKey(repoUuid)),
  save: (repoUuid, record) => kvs.set(watchKey(repoUuid), record),
  async all() {
    const out: { repoUuid: string; record: WatchRecord }[] = [];
    let cursor: string | undefined;
    do {
      let query = kvs.query().where("key", WhereConditions.beginsWith(WATCH_PREFIX)).limit(100);
      if (cursor) query = query.cursor(cursor);
      const page = await query.getMany<WatchRecord>();
      for (const r of page.results) {
        if (r.value.watches?.length) {
          out.push({ repoUuid: r.key.slice(WATCH_PREFIX.length), record: r.value });
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  },
};

async function bitbucketJson<T>(path: ReturnType<typeof route>, what: string): Promise<T> {
  const res = await api.asApp().requestBitbucket(path, { headers: { Accept: "application/json" } });
  if (res.status === 404) throw new NotFound(`Bitbucket couldn't find ${what}.`);
  if (!res.ok) throw new CheckError(`Bitbucket refused to ${what} (HTTP ${res.status}).`);
  return (await res.json()) as T;
}

/** Most diffs fit on one page. This is a guard against a runaway loop, not a real limit. */
const MAX_DIFFSTAT_PAGES = 20;

export const forgeBitbucket: Bitbucket = {
  async repoFullName(ws, repo) {
    const body = await bitbucketJson<{ full_name?: string }>(
      route`/2.0/repositories/${ws}/${repo}`,
      "read the repository",
    );
    if (!body.full_name) throw new CheckError("Bitbucket didn't return the repository name.");
    return body.full_name;
  },

  async sourceCommit(ws, repo, prId) {
    const body = await bitbucketJson<{ source?: { commit?: { hash?: string } } }>(
      route`/2.0/repositories/${ws}/${repo}/pullrequests/${prId}`,
      "read the pull request",
    );
    const hash = body.source?.commit?.hash;
    if (!hash) throw new CheckError("Bitbucket didn't return the pull request's latest commit.");
    return hash;
  },

  async diffstat(ws, repo, from, to) {
    // Bitbucket's spec is "<new>..<old>", the reverse of git diff. topic=false gives a plain
    // two-dot diff between the two commits instead of a merge-base diff. The ".." sits in the
    // template because route() rejects it inside a parameter.
    for (const sha of [from, to]) {
      if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new CheckError(`"${sha}" isn't a commit hash.`);
    }
    const values: BitbucketDiffstatEntry[] = [];
    let page = await bitbucketJson<{ values?: BitbucketDiffstatEntry[]; next?: string }>(
      route`/2.0/repositories/${ws}/${repo}/diffstat/${to}..${from}?topic=false&pagelen=500`,
      "compare the pull request with the audited commit",
    );
    for (let n = 1; ; n++) {
      values.push(...(page.values ?? []));
      if (!page.next || n >= MAX_DIFFSTAT_PAGES) break;
      const next = new URL(page.next);
      if (next.hostname !== "api.bitbucket.org" || !next.pathname.startsWith("/2.0/")) break;
      page = await bitbucketJson(
        assumeTrustedRoute(next.pathname + next.search),
        "read the next page of the diff",
      );
    }
    return values;
  },

  async lastChange(ws, repo, path, head, since) {
    for (const sha of [head, since]) {
      if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new CheckError(`"${sha}" isn't a commit hash.`);
    }
    const body = await bitbucketJson<{ values?: BitbucketCommit[] }>(
      route`/2.0/repositories/${ws}/${repo}/commits/${head}?path=${path}&exclude=${since}&pagelen=1`,
      "read the file's history",
    );
    const commit = body.values?.[0];
    if (!commit?.hash) return null;
    return { commit: commit.hash, author: authorName(commit.author) } satisfies LastChange;
  },
};

interface BitbucketCommit {
  hash?: string;
  author?: CommitAuthor;
}

/** Largest eth_getCode response read: 64 KiB of code is 128 KiB of hex, plus the envelope. */
const MAX_RPC_RESPONSE = 200_000;

export const forgeRpc: Rpc = {
  async getCode(host, address) {
    if (!NETWORKS.some((n) => n.host === host))
      throw new CheckError("That RPC host isn't allowed.");
    let res;
    try {
      res = await api.fetch(`https://${host}/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_getCode",
          params: [address, "latest"],
        }),
      });
    } catch {
      throw new CheckError(`Couldn't reach ${host}. Try again in a moment.`);
    }
    if (!res.ok) throw new CheckError(`${host} didn't answer (HTTP ${res.status}).`);
    const text = await res.text();
    if (text.length > MAX_RPC_RESPONSE) {
      throw new CheckError("The deployed code is larger than any contract AuditGate checks.");
    }
    return text;
  },
};

function jiraBase(config: JiraConfig): string {
  return `https://api.atlassian.com/ex/jira/${encodeURIComponent(config.cloudId)}`;
}

function basicAuth(config: JiraConfig): string {
  return `Basic ${Buffer.from(`${config.email}:${config.token}`).toString("base64")}`;
}

/** JQL string literal: quotes and backslashes escaped. */
function jqlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export const forgeJira: Jira = {
  async findingsForRepo(config, repo) {
    const found: FindingIssue[] = [];
    let nextPageToken: string | undefined;
    do {
      const res = await api.fetch(`${jiraBase(config)}/rest/api/3/search/jql`, {
        method: "POST",
        headers: {
          Authorization: basicAuth(config),
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jql: `issue.property[${ISSUE_PROPERTY_KEY}].repo = ${jqlString(repo)}`,
          fields: ["summary"],
          properties: [ISSUE_PROPERTY_KEY],
          maxResults: 100,
          ...(nextPageToken ? { nextPageToken } : {}),
        }),
      });
      if (res.status === 401 || res.status === 403) {
        throw new CheckError(
          "Jira rejected the email and API token saved for AuditGate. Check that the token hasn't expired and has the read:jira-work scope.",
        );
      }
      if (res.status === 404) {
        throw new CheckError("Jira couldn't find the site ID saved for AuditGate.");
      }
      if (!res.ok) throw new CheckError(`Jira didn't answer the search (HTTP ${res.status}).`);
      const page = (await res.json()) as {
        issues?: { key: string; properties?: Record<string, unknown> }[];
        nextPageToken?: string;
      };
      for (const issue of page.issues ?? []) {
        found.push({ key: issue.key, property: issue.properties?.[ISSUE_PROPERTY_KEY] });
      }
      nextPageToken = page.nextPageToken;
    } while (nextPageToken);
    return found;
  },

  async recordDrift(config, issueKey, record) {
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) {
      throw new CheckError(`"${issueKey}" isn't a Jira issue key.`);
    }
    const res = await api.fetch(
      `${jiraBase(config)}/rest/api/3/issue/${issueKey}/properties/${DRIFT_PROPERTY_KEY}`,
      {
        method: "PUT",
        headers: { Authorization: basicAuth(config), "Content-Type": "application/json" },
        body: JSON.stringify(record),
      },
    );
    if (res.status === 401 || res.status === 403) {
      throw new CheckError(
        "Jira didn't let the saved API token write to issues. Give it the write:jira-work scope, or turn off recording drift.",
      );
    }
    if (!res.ok)
      throw new CheckError(`Jira didn't save the drift on ${issueKey} (HTTP ${res.status}).`);
  },
};

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

/** Plain text as Atlassian Document Format: one paragraph per item. */
function adf(paragraphs: string[]) {
  return {
    type: "doc",
    version: 1,
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  };
}

/** Jira's own reason for a 400, e.g. a field the project requires. */
async function jiraReason(res: { json(): Promise<unknown> }): Promise<string> {
  try {
    const body = (await res.json()) as {
      errorMessages?: string[];
      errors?: Record<string, string>;
    };
    return [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].join(" ");
  } catch {
    return "";
  }
}

function writeRefused(status: number): CheckError | undefined {
  if (status === 401 || status === 403) {
    return new CheckError(
      "Jira didn't let the saved API token create issues. Give it the write:jira-work scope.",
    );
  }
  return undefined;
}

export const forgeJiraIssues: JiraIssues = {
  async openIssueLike(config, likeKey, issue) {
    if (!ISSUE_KEY.test(likeKey)) throw new CheckError(`"${likeKey}" isn't a Jira issue key.`);
    const like = await api.fetch(
      `${jiraBase(config)}/rest/api/3/issue/${likeKey}?fields=project,issuetype`,
      { headers: { Authorization: basicAuth(config), Accept: "application/json" } },
    );
    if (!like.ok) {
      throw (
        writeRefused(like.status) ??
        new CheckError(`Jira didn't return ${likeKey} (HTTP ${like.status}).`)
      );
    }
    const fields = (
      (await like.json()) as {
        fields?: { project?: { id?: string }; issuetype?: { id?: string } };
      }
    ).fields;
    if (!fields?.project?.id || !fields.issuetype?.id) {
      throw new CheckError(`Jira didn't say which project ${likeKey} is in.`);
    }
    const res = await api.fetch(`${jiraBase(config)}/rest/api/3/issue`, {
      method: "POST",
      headers: {
        Authorization: basicAuth(config),
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          project: { id: fields.project.id },
          issuetype: { id: fields.issuetype.id },
          summary: issue.summary.slice(0, 250),
          description: adf(issue.paragraphs),
        },
      }),
    });
    if (!res.ok) {
      throw (
        writeRefused(res.status) ??
        new CheckError(
          `Jira didn't create the issue (HTTP ${res.status}). ${await jiraReason(res)}`.trim(),
        )
      );
    }
    const key = ((await res.json()) as { key?: string }).key;
    if (!key || !ISSUE_KEY.test(key)) throw new CheckError("Jira didn't return the new issue key.");
    return key;
  },

  async comment(config, issueKey, text) {
    if (!ISSUE_KEY.test(issueKey)) throw new CheckError(`"${issueKey}" isn't a Jira issue key.`);
    const res = await api.fetch(`${jiraBase(config)}/rest/api/3/issue/${issueKey}/comment`, {
      method: "POST",
      headers: {
        Authorization: basicAuth(config),
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ body: adf([text]) }),
    });
    if (!res.ok) {
      throw (
        writeRefused(res.status) ??
        new CheckError(`Jira didn't save the comment (HTTP ${res.status}).`)
      );
    }
  },
};
