import { readFileSync } from "node:fs";
import { fingerprint, parseFoundryArtifact } from "@auditgate/bytecode";
import { issueProperty, signProperty } from "@auditgate/jira";
import { parseReport, toNewFindings } from "@auditgate/parsers";
import { describe, expect, it } from "vitest";
import { CheckError, type FindingIssue, type JiraConfig } from "../src/backend/check";
import {
  addWatch,
  listWatches,
  removeWatch,
  runAllWatches,
  runWatchesNow,
  type NewIssue,
  type WatchDeps,
  type WatchRecord,
} from "../src/backend/watch";
import { MAX_WATCHES } from "../src/shared/contract";

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../packages/bytecode/test/fixtures/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
const md = readFileSync(
  new URL("../../../demo/reports/vault-v2-audit.md", import.meta.url),
  "utf8",
);
const SECRET = "ab".repeat(32);
const where = { repoUuid: "r1", repo: "auditgate-demo/vault-v2" };
const config: JiraConfig = {
  cloudId: "9b0cbf4e-290f-4451-a764-48f8ce6d207f",
  email: "me@example.com",
  token: "tok",
  signingSecret: SECRET,
};
const VAULT = "0x" + "11".repeat(20);
const input = { auditId: "a1", contract: "TokenVault", network: "base", address: VAULT };

/** Deployed code: the audited TokenVault (or another build) with immutables filled in. */
function deployed(name = "TokenVault"): string {
  const a = fixture(name).deployedBytecode;
  let hex: string = a.object.slice(2);
  for (const positions of Object.values(a.immutableReferences) as {
    start: number;
    length: number;
  }[][]) {
    for (const r of positions) {
      hex = hex.slice(0, r.start * 2) + "cd".repeat(r.length) + hex.slice((r.start + r.length) * 2);
    }
  }
  return `0x${hex}`;
}

function signedIssues(): FindingIssue[] {
  const build = { fingerprints: [fingerprint(parseFoundryArtifact(fixture("TokenVault")))] };
  return toNewFindings(parseReport(md).findings, "a1").map((f, n) => ({
    key: `KAN-${n + 13}`,
    property: signProperty(
      issueProperty(f, {
        id: "a1",
        name: "Vault v2 audit",
        repo: { workspace: "auditgate-demo", slug: "vault-v2" },
        auditedCommit: "3f1c2a9e0b7d4c6a8e5f1b2c3d4e5f6a7b8c9d0e",
        auditedFiles: [],
        createdAt: "2026-11-02T09:00:00Z",
        build,
      }),
      SECRET,
    ),
  }));
}

function fake() {
  const stored = new Map<string, WatchRecord>();
  const opened: { likeKey: string; issue: NewIssue }[] = [];
  const comments: { key: string; text: string }[] = [];
  const state = { code: deployed(), connected: true, jiraDown: false, issueError: "" };
  let next = 100;
  const deps: WatchDeps = {
    load: async () => (state.connected ? config : undefined),
    jira: {
      findingsForRepo: async () => {
        if (state.jiraDown) throw new CheckError("Jira didn't answer the search (HTTP 503).");
        return signedIssues();
      },
      recordDrift: async () => {},
    },
    rpc: { getCode: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: state.code }) },
    store: {
      load: async (id) => structuredClone(stored.get(id)),
      save: async (id, record) => void stored.set(id, structuredClone(record)),
      all: async () => [...stored].map(([repoUuid, record]) => ({ repoUuid, record })),
    },
    issues: {
      openIssueLike: async (_config, likeKey, issue) => {
        if (state.issueError) throw new CheckError(state.issueError);
        opened.push({ likeKey, issue });
        return `KAN-${next++}`;
      },
      comment: async (_config, key, text) => void comments.push({ key, text }),
    },
    now: () => new Date("2026-12-17T06:00:00Z"),
  };
  return { deps, state, stored, opened, comments };
}

describe("daily deployment check (Bitbucket)", () => {
  it("watches an address and checks it once, without opening an issue", async () => {
    const { deps, opened } = fake();
    const watches = await addWatch(deps, where, input);
    expect(watches).toEqual([
      expect.objectContaining({
        contract: "TokenVault",
        auditName: "Vault v2 audit",
        network: "base",
        address: VAULT,
        last: expect.objectContaining({ verdict: "match", at: "2026-12-17T06:00:00.000Z" }),
      }),
    ]);
    expect(await listWatches(deps, where)).toEqual(watches);
    expect(opened).toEqual([]);
  });

  it("opens one Jira issue when the code stops matching, in the findings' project", async () => {
    const { deps, state, opened } = fake();
    await addWatch(deps, where, input);
    expect((await runAllWatches(deps)).opened).toEqual([]);

    state.code = deployed("TokenVault.changed");
    const run = await runAllWatches(deps);
    expect(run).toEqual({ repos: 1, checked: 1, opened: ["KAN-100"] });
    expect(opened).toHaveLength(1);
    expect(opened[0]!.likeKey).toMatch(/^KAN-\d+$/);
    expect(opened[0]!.issue.summary).toBe("Deployed TokenVault is not the audited build (Base)");
    expect(opened[0]!.issue.paragraphs[0]).toContain(`${VAULT} on Base`);
    expect(opened[0]!.issue.paragraphs[1]).toMatch(
      /^The deployed TokenVault is not the audited code/,
    );
    expect(opened[0]!.issue.paragraphs.join(" ")).toContain("auditgate-demo/vault-v2");

    // The next day it still doesn't match: no second issue.
    expect((await runAllWatches(deps)).opened).toEqual([]);
    expect(opened).toHaveLength(1);
    expect((await listWatches(deps, where))[0]).toMatchObject({
      issueKey: "KAN-100",
      last: { verdict: "different" },
    });
  });

  it("comments when the code matches again, then can open a new issue later", async () => {
    const { deps, state, opened, comments } = fake();
    await addWatch(deps, where, input);
    state.code = deployed("TokenVault.changed");
    await runAllWatches(deps);

    state.code = deployed();
    await runAllWatches(deps);
    expect(comments).toEqual([
      { key: "KAN-100", text: expect.stringContaining("is the audited build again") },
    ]);
    expect((await listWatches(deps, where))[0]!.issueKey).toBeUndefined();

    state.code = "0x";
    await runAllWatches(deps);
    expect(opened.map((o) => o.issue.summary)).toEqual([
      "Deployed TokenVault is not the audited build (Base)",
      "No contract code at the watched TokenVault address (Base)",
    ]);
  });

  it("opens the issue on the first run when the address never matched", async () => {
    const { deps, state } = fake();
    state.code = deployed("TokenVault.changed");
    const watches = await addWatch(deps, where, input);
    expect(watches[0]!.last?.verdict).toBe("different");
    expect(watches[0]!.issueKey).toBeUndefined();
    const now = await runWatchesNow(deps, where);
    expect(now[0]!.issueKey).toBe("KAN-100");
  });

  it("keeps the mismatch and retries the issue when Jira refuses it", async () => {
    const { deps, state, opened } = fake();
    await addWatch(deps, where, input);
    state.code = deployed("TokenVault.changed");
    state.issueError = "Jira didn't let the saved API token create issues.";
    const [w] = await runWatchesNow(deps, where);
    expect(w!.issueKey).toBeUndefined();
    expect(w!.last).toMatchObject({
      verdict: "different",
      jiraError: expect.stringContaining("couldn't open a Jira issue"),
    });

    state.issueError = "";
    expect((await runWatchesNow(deps, where))[0]!.issueKey).toBe("KAN-100");
    expect(opened).toHaveLength(1);
  });

  it("records an error instead of opening an issue when it can't check", async () => {
    const { deps, state, opened } = fake();
    await addWatch(deps, where, input);
    state.code = deployed("TokenVault.changed");
    state.jiraDown = true;
    await runAllWatches(deps);
    expect((await listWatches(deps, where))[0]!.last).toMatchObject({
      verdict: "error",
      message: expect.stringContaining("HTTP 503"),
    });

    state.jiraDown = false;
    state.connected = false;
    await runAllWatches(deps);
    expect((await listWatches(deps, where))[0]!.last?.message).toMatch(/isn't connected to Jira/);
    expect(opened).toEqual([]);
  });

  it("refuses duplicates, unknown contracts, bad input and more than the limit", async () => {
    const { deps } = fake();
    await addWatch(deps, where, input);
    await expect(
      addWatch(deps, where, { ...input, address: VAULT.toUpperCase().replace("0X", "0x") }),
    ).rejects.toThrow(/already watched/);
    await expect(addWatch(deps, where, { ...input, contract: "Nope" })).rejects.toThrow(
      /isn't in a signed audited build/,
    );
    await expect(addWatch(deps, where, { ...input, network: "evil" })).rejects.toThrow(
      /Pick a network/,
    );
    for (let n = 2; n <= MAX_WATCHES; n++) {
      await addWatch(deps, where, { ...input, address: "0x" + n.toString(16).padStart(40, "0") });
    }
    await expect(
      addWatch(deps, where, { ...input, address: "0x" + "ff".repeat(20) }),
    ).rejects.toThrow(/at most 10/);
  });

  it("refuses a minimal proxy and points at the implementation", async () => {
    const { deps, state } = fake();
    state.code = `0x363d3d373d3d3d363d73${"22".repeat(20)}5af43d82803e903d91602b57fd5bf3`;
    await expect(addWatch(deps, where, input)).rejects.toThrow(/0x2{40}.*Watch that address/);
  });

  it("removes a watched address", async () => {
    const { deps } = fake();
    const [w] = await addWatch(deps, where, input);
    expect(await removeWatch(deps, where, w!.id)).toEqual([]);
    expect((await runAllWatches(deps)).checked).toBe(0);
  });
});
