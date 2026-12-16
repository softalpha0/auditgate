import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FindingStatus } from "@auditgate/core";
import { issueProperty, signProperty } from "@auditgate/jira";
import { parseReport, toNewFindings } from "@auditgate/parsers";
import { beforeAll, describe, expect, it } from "vitest";
import { realDeps } from "../src/adapters";
import { CiError, runCiCheck, type CiConfig, type FindingIssue } from "../src/check";
import { readConfig } from "../src/env";

const md = readFileSync(
  new URL("../../../demo/reports/vault-v2-audit.md", import.meta.url),
  "utf8",
);
const SECRET = "ab".repeat(32);
const AUDITED_FILES = ["src/PriceOracle.sol", "src/RewardsDistributor.sol", "src/TokenVault.sol"];

/** A real git repository: the audited commit, then a pull request that changes TokenVault. */
let dir: string;
let audited: string;
let head: string;
let docsOnly: string;

function git(args: string[], author = "Grace Hopper") {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: "secret-email@example.com",
      GIT_COMMITTER_NAME: author,
      GIT_COMMITTER_EMAIL: "secret-email@example.com",
    },
  }).trim();
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "auditgate-ci-"));
  git(["init", "-q", "-b", "main"]);
  // Keep the files byte for byte as written, whatever the machine's line-ending setting.
  git(["config", "core.autocrlf", "false"]);
  mkdirSync(join(dir, "src"));
  for (const f of AUDITED_FILES) writeFileSync(join(dir, f), `// ${f}\n`);
  writeFileSync(join(dir, "README.md"), "vault\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "audited"]);
  audited = git(["rev-parse", "HEAD"]);

  writeFileSync(join(dir, "README.md"), "vault v2\n");
  git(["commit", "-qam", "docs"], "Grace Hopper");
  docsOnly = git(["rev-parse", "HEAD"]);

  writeFileSync(join(dir, "src/TokenVault.sol"), "// changed\n");
  git(["commit", "-qam", "change the vault"], "Ada Lovelace");
  head = git(["rev-parse", "HEAD"]);
});

function issues(
  statuses: Partial<Record<string, FindingStatus>> = {},
  opts: { reviewed?: string[]; commit?: string } = {},
): FindingIssue[] {
  const findings = toNewFindings(parseReport(md).findings, "a1");
  return findings.map((f, n) => ({
    key: `GH-${n + 1}`,
    property: signProperty(
      issueProperty(
        { ...f, status: statuses[f.externalId] ?? "Open" },
        {
          id: "a1",
          name: "Vault v2 audit",
          repo: { workspace: "SoftAlpha0", slug: "vault-v2" },
          auditedCommit: opts.commit ?? audited,
          auditedFiles: AUDITED_FILES,
          createdAt: "2026-11-02T09:00:00.000Z",
          settings: { blockOnUnreviewedChanges: true },
          reviews: (opts.reviewed ?? []).map((commit) => ({ commit })),
        },
      ),
      SECRET,
    ),
  }));
}

/** Jira's search API as fetch sees it. Records each request. */
function fakeJira(found: FindingIssue[] | number) {
  const requests: { url: string; body: { jql: string } }[] = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    requests.push({ url, body: JSON.parse(init.body) });
    if (typeof found === "number") return new Response("", { status: found });
    return Response.json({
      issues: found.map((i) => ({ key: i.key, properties: { auditgate: i.property } })),
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

const config = (over: Partial<CiConfig> = {}): CiConfig => ({
  cloudId: "9b0cbf4e-290f-4451-a764-48f8ce6d207f",
  email: "me@example.com",
  token: "tok",
  signingSecret: SECRET,
  repo: "softalpha0/vault-v2",
  head,
  ...over,
});

const ALL_SERIOUS_FIXED = {
  "C-01": "Verified",
  "H-01": "Verified",
  "H-02": "Verified",
  "H-03": "Verified",
} as const;

describe("AuditGate in GitHub Actions and GitLab CI", () => {
  it("blocks while serious findings are open, names the issues and who changed the file", async () => {
    const { fetchImpl, requests } = fakeJira(issues());
    const result = await runCiCheck(realDeps(dir, fetchImpl), config());
    expect(result.pass).toBe(false);
    expect(result.message).toMatch(/^Blocked by AuditGate: /);
    expect(result.message).toContain("C-01 GH-");
    expect(result.message).toContain(
      `Last changed: src/TokenVault.sol by Ada Lovelace in ${head.slice(0, 7)}.`,
    );
    expect(result.message).toContain(`Compared with ${audited.slice(0, 7)} ("Vault v2 audit").`);
    expect(result.message).not.toContain("secret-email");
    expect(requests[0]!.url).toBe(
      "https://api.atlassian.com/ex/jira/9b0cbf4e-290f-4451-a764-48f8ce6d207f/rest/api/3/search/jql",
    );
    expect(requests[0]!.body.jql).toBe('issue.property[auditgate].repo = "softalpha0/vault-v2"');
  });

  it("blocks an audited file changed without a re-review, even with every finding fixed", async () => {
    const { fetchImpl } = fakeJira(issues(ALL_SERIOUS_FIXED));
    const result = await runCiCheck(realDeps(dir, fetchImpl), config());
    expect(result.pass).toBe(false);
    expect(result.message).toContain("src/TokenVault.sol");
  });

  it("passes once the head commit is signed off in a re-review", async () => {
    const { fetchImpl } = fakeJira(issues(ALL_SERIOUS_FIXED, { reviewed: [head] }));
    const result = await runCiCheck(realDeps(dir, fetchImpl), config());
    expect(result.pass).toBe(true);
    expect(result.message).toContain(`Changes up to ${head.slice(0, 7)} were signed off`);
  });

  it("passes a change outside the audit scope", async () => {
    const { fetchImpl } = fakeJira(issues(ALL_SERIOUS_FIXED));
    const result = await runCiCheck(realDeps(dir, fetchImpl), config({ head: docsOnly }));
    expect(result.pass).toBe(true);
  });

  it("fails when one issue's signature doesn't check out", async () => {
    const found = issues(ALL_SERIOUS_FIXED, { reviewed: [head] });
    const tampered = found[0]!.property as { status: string };
    tampered.status = "Verified";
    found[0] = { key: found[0]!.key, property: { ...tampered, severity: "Low" } };
    const { fetchImpl } = fakeJira(found);
    const result = await runCiCheck(realDeps(dir, fetchImpl), config());
    expect(result.pass).toBe(false);
    expect(result.message).toMatch(/can't verify the audit data on GH-1/);
  });

  it("says to fetch the full history when the audited commit isn't in the checkout", async () => {
    const { fetchImpl } = fakeJira(issues({}, { commit: "f".repeat(40) }));
    const result = await runCiCheck(realDeps(dir, fetchImpl), config());
    expect(result.pass).toBe(false);
    expect(result.message).toMatch(/isn't in this checkout. Fetch the full history/);
  });

  it("passes with a note when no audit covers the repository", async () => {
    const { fetchImpl } = fakeJira([]);
    const result = await runCiCheck(realDeps(dir, fetchImpl), config());
    expect(result).toEqual({
      pass: true,
      message: expect.stringContaining("no audit in Jira covers softalpha0/vault-v2"),
    });
  });

  it("fails closed when Jira rejects the token", async () => {
    const { fetchImpl } = fakeJira(401);
    await expect(runCiCheck(realDeps(dir, fetchImpl), config())).rejects.toThrow(CiError);
    await expect(runCiCheck(realDeps(dir, fetchImpl), config())).rejects.toThrow(
      /rejected AUDITGATE_JIRA_EMAIL and AUDITGATE_JIRA_TOKEN/,
    );
  });

  it("fails and lists every missing setting before calling Jira", async () => {
    const { fetchImpl, requests } = fakeJira(issues());
    const result = await runCiCheck(
      realDeps(dir, fetchImpl),
      config({ cloudId: "", signingSecret: "x", head: "" }),
    );
    expect(result.pass).toBe(false);
    expect(result.message).toContain("AUDITGATE_JIRA_SITE_ID");
    expect(result.message).toContain("AUDITGATE_SIGNING_SECRET");
    expect(result.message).toContain("AUDITGATE_HEAD");
    expect(requests).toEqual([]);
  });
});

describe("reading the job settings", () => {
  const io = (files: Record<string, string> = {}) => ({
    readFile: (path: string) => files[path],
    gitHead: async () => "c".repeat(40),
  });

  it("GitHub: action inputs, the repository, and the pull request's own head commit", async () => {
    const env = {
      "INPUT_JIRA-SITE-ID": "9b0cbf4e-290f-4451-a764-48f8ce6d207f",
      "INPUT_JIRA-EMAIL": "me@example.com",
      "INPUT_JIRA-TOKEN": "tok",
      "INPUT_SIGNING-SECRET": SECRET,
      GITHUB_REPOSITORY: "SoftAlpha0/Vault-V2",
      GITHUB_SHA: "a".repeat(40),
      GITHUB_EVENT_PATH: "/event.json",
    };
    const cfg = await readConfig(
      env,
      io({ "/event.json": JSON.stringify({ pull_request: { head: { sha: "b".repeat(40) } } }) }),
    );
    expect(cfg).toEqual({
      cloudId: "9b0cbf4e-290f-4451-a764-48f8ce6d207f",
      email: "me@example.com",
      token: "tok",
      signingSecret: SECRET,
      repo: "softalpha0/vault-v2",
      head: "b".repeat(40),
    });
  });

  it("GitLab: AUDITGATE_* variables, the project path and the source branch commit", async () => {
    const cfg = await readConfig(
      {
        AUDITGATE_JIRA_SITE_ID: "id",
        AUDITGATE_JIRA_EMAIL: "e",
        AUDITGATE_JIRA_TOKEN: "t",
        AUDITGATE_SIGNING_SECRET: "s",
        CI_PROJECT_PATH: "acme/Vault",
        CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: "d".repeat(40),
        CI_COMMIT_SHA: "e".repeat(40),
      },
      io(),
    );
    expect(cfg.repo).toBe("acme/vault");
    expect(cfg.head).toBe("d".repeat(40));
  });

  it("AUDITGATE_REPO and AUDITGATE_HEAD win; git HEAD is the last resort", async () => {
    expect(
      await readConfig(
        { AUDITGATE_REPO: "ws/repo", AUDITGATE_HEAD: "1234567", GITHUB_REPOSITORY: "x/y" },
        io(),
      ),
    ).toMatchObject({ repo: "ws/repo", head: "1234567" });
    expect((await readConfig({}, io())).head).toBe("c".repeat(40));
  });
});
