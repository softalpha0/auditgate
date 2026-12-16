import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ISSUE_PROPERTY_KEY } from "@auditgate/jira";
import { CiError, MissingCommit, type CiDeps } from "./check";

const run = promisify(execFile);

/** git, with arguments passed as a list: nothing goes through a shell. */
export async function git(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await run("git", args, { maxBuffer: 20_000_000, ...(cwd ? { cwd } : {}) });
  return stdout;
}

const COMMIT = /^[0-9a-f]{7,40}$/i;

/** JQL string literal: quotes and backslashes escaped. */
function jqlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Jira and git for a real job. `cwd` is the checkout; `fetchImpl` is for tests. */
export function realDeps(cwd?: string, fetchImpl: typeof fetch = fetch): CiDeps {
  return {
    async findings(config) {
      const found: { key: string; property: unknown }[] = [];
      const auth = `Basic ${Buffer.from(`${config.email}:${config.token}`).toString("base64")}`;
      let nextPageToken: string | undefined;
      do {
        let res: Response;
        try {
          res = await fetchImpl(
            `https://api.atlassian.com/ex/jira/${encodeURIComponent(config.cloudId)}/rest/api/3/search/jql`,
            {
              method: "POST",
              headers: {
                Authorization: auth,
                Accept: "application/json",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                jql: `issue.property[${ISSUE_PROPERTY_KEY}].repo = ${jqlString(config.repo)}`,
                fields: ["summary"],
                properties: [ISSUE_PROPERTY_KEY],
                maxResults: 100,
                ...(nextPageToken ? { nextPageToken } : {}),
              }),
            },
          );
        } catch {
          throw new CiError("Couldn't reach Jira (api.atlassian.com). Re-run the job.");
        }
        if (res.status === 401 || res.status === 403) {
          throw new CiError(
            "Jira rejected AUDITGATE_JIRA_EMAIL and AUDITGATE_JIRA_TOKEN. Check that the token hasn't expired and can read Jira issues.",
          );
        }
        if (res.status === 404) throw new CiError("Jira couldn't find AUDITGATE_JIRA_SITE_ID.");
        if (!res.ok) throw new CiError(`Jira didn't answer the search (HTTP ${res.status}).`);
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

    async nameStatus(from, to) {
      for (const sha of [from, to]) {
        if (!COMMIT.test(sha)) throw new CiError(`"${sha}" isn't a commit hash.`);
        try {
          await git(["cat-file", "-e", `${sha}^{commit}`], cwd);
        } catch {
          if (sha === from) throw new MissingCommit(sha);
          throw new CiError(`The commit to check, ${sha.slice(0, 7)}, isn't in this checkout.`);
        }
      }
      return git(["diff", "--name-status", "-M", from, to, "--"], cwd);
    },

    async lastChange(path, head, since) {
      // %an is the author name; the email is never read.
      const out = await git(
        ["log", "-1", "--format=%H%x1f%an", head, `^${since}`, "--", path],
        cwd,
      );
      const [commit, author] = out.trim().split("\x1f");
      return commit ? { commit, author: (author || "an unknown author").slice(0, 60) } : null;
    },
  };
}
