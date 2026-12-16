import type { CiConfig } from "./check";

/**
 * Reads the job settings. GitHub passes action inputs as INPUT_<NAME> variables; GitLab and
 * plain runs use AUDITGATE_* variables. The repository and the commit come from the CI system.
 */

export interface EnvIo {
  readFile(path: string): string | undefined;
  gitHead(): Promise<string>;
}

type Env = Record<string, string | undefined>;

function pick(env: Env, input: string, name: string): string {
  return (env[`INPUT_${input}`] || env[name] || "").trim();
}

/** The pull request's own head commit, not the merge commit GitHub checks out. */
function githubHead(env: Env, io: EnvIo): string | undefined {
  const path = env.GITHUB_EVENT_PATH;
  if (!path) return undefined;
  try {
    const event = JSON.parse(io.readFile(path) ?? "{}") as {
      pull_request?: { head?: { sha?: string } };
    };
    return event.pull_request?.head?.sha;
  } catch {
    return undefined;
  }
}

export async function readConfig(env: Env, io: EnvIo): Promise<CiConfig> {
  const repo = (
    pick(env, "REPO", "AUDITGATE_REPO") ||
    env.GITHUB_REPOSITORY ||
    env.CI_PROJECT_PATH ||
    ""
  ).toLowerCase();
  let head =
    pick(env, "HEAD", "AUDITGATE_HEAD") ||
    githubHead(env, io) ||
    env.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA ||
    env.GITHUB_SHA ||
    env.CI_COMMIT_SHA ||
    "";
  if (!head) {
    try {
      head = await io.gitHead();
    } catch {
      head = "";
    }
  }
  return {
    cloudId: pick(env, "JIRA-SITE-ID", "AUDITGATE_JIRA_SITE_ID"),
    email: pick(env, "JIRA-EMAIL", "AUDITGATE_JIRA_EMAIL"),
    token: pick(env, "JIRA-TOKEN", "AUDITGATE_JIRA_TOKEN"),
    signingSecret: pick(env, "SIGNING-SECRET", "AUDITGATE_SIGNING_SECRET"),
    repo,
    head: head.trim(),
  };
}
