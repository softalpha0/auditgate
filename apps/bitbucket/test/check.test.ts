import { readFileSync } from "node:fs";
import type { Finding, FindingStatus } from "@auditgate/core";
import { issueProperty, signProperty, verifyDrift, type DriftProperty } from "@auditgate/jira";
import { parseReport, toNewFindings } from "@auditgate/parsers";
import { describe, expect, it } from "vitest";
import {
  NotFound,
  authorName,
  runMergeCheck,
  type CheckDeps,
  type FindingIssue,
  type JiraConfig,
  type MergeCheckEvent,
  type WriteBackStatus,
} from "../src/backend/check";

const md = readFileSync(
  new URL("../../../demo/reports/vault-v2-audit.md", import.meta.url),
  "utf8",
);
const SHA = "3f1c2a9e0b7d4c6a8e5f1b2c3d4e5f6a7b8c9d0e";
const HEAD = "a1b2c3d4e5f6";
const SECRET = "ab".repeat(32);
const config: JiraConfig = { cloudId: "c", email: "e@x.io", token: "t", signingSecret: SECRET };
const event: MergeCheckEvent = {
  workspace: { uuid: "{ws}" },
  repository: { uuid: "{repo-uuid}" },
  pullrequest: { id: 7 },
  trigger: { type: "on-code-pushed" },
};

function auditIssues(
  statuses: Partial<Record<string, FindingStatus>> = {},
  audit: { id?: string; name?: string; createdAt?: string; reviewed?: string[] } = {},
): FindingIssue[] {
  const id = audit.id ?? "a1";
  const findings = toNewFindings(parseReport(md).findings, id);
  const ordered = [...findings].sort((a, b) => a.externalId.localeCompare(b.externalId));
  return ordered.map((f: Finding, n) => ({
    key: `KAN-${n + 1}`,
    property: signProperty(
      issueProperty(
        { ...f, status: statuses[f.externalId] ?? "Open" },
        {
          id,
          name: audit.name ?? "Vault v2 audit",
          repo: { workspace: "AuditGate-Demo", slug: "vault-v2" },
          auditedCommit: SHA,
          auditedFiles: ["src/PriceOracle.sol", "src/RewardsDistributor.sol", "src/TokenVault.sol"],
          createdAt: audit.createdAt ?? "2026-11-02T09:00:00.000Z",
          settings: { blockOnUnreviewedChanges: true },
          reviews: (audit.reviewed ?? []).map((commit) => ({ commit })),
        },
      ),
      SECRET,
    ),
  }));
}

const keyOf = (issues: FindingIssue[], externalId: string) =>
  issues.find((i) => (i.property as { externalId: string }).externalId === externalId)!.key;

function deps(
  issues: FindingIssue[],
  changed: string[] = ["README.md"],
  overrides: Partial<CheckDeps> = {},
) {
  const calls = {
    diffstat: [] as string[][],
    repo: [] as string[],
    drift: [] as { key: string; record: DriftProperty }[],
    status: [] as WriteBackStatus[],
  };
  const d: CheckDeps = {
    config: async (uuid) => (uuid === "repo-uuid" ? config : undefined),
    bitbucket: {
      repoFullName: async () => "auditgate-demo/vault-v2",
      sourceCommit: async () => HEAD,
      diffstat: async (_ws, _repo, from, to) => {
        calls.diffstat.push([from, to]);
        return changed.map((path) => ({ status: "modified", old: { path }, new: { path } }));
      },
    },
    jira: {
      findingsForRepo: async (_config, repo) => {
        calls.repo.push(repo);
        return issues;
      },
      recordDrift: async (_config, key, record) => {
        calls.drift.push({ key, record });
      },
    },
    saveWriteBack: async (_uuid, status) => {
      calls.status.push(status);
    },
    now: () => new Date("2026-11-24T21:00:00.000Z"),
    ...overrides,
  };
  return { d, calls };
}

const fixed = {
  "C-01": "Verified",
  "H-01": "Verified",
  "H-02": "AcceptedRisk",
  "H-03": "Verified",
} as const;

describe("merge check", () => {
  it("blocks while Critical and High findings are open, and names their Jira issues", async () => {
    const issues = auditIssues();
    const { d, calls } = deps(issues);
    const result = await runMergeCheck(d, event);
    expect(result.success).toBe(false);
    expect(result.message).toContain("Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03).");
    expect(result.message).toContain(`C-01 ${keyOf(issues, "C-01")}`);
    expect(result.message).toContain('Compared with 3f1c2a9 ("Vault v2 audit").');
    expect(calls.repo).toEqual(["auditgate-demo/vault-v2"]);
    expect(calls.diffstat).toEqual([[SHA, HEAD]]);
  });

  it("passes when serious findings are fixed and no audited file changed", async () => {
    const { d } = deps(auditIssues(fixed), ["README.md", "docs/intro.md"]);
    const result = await runMergeCheck(d, event);
    expect(result).toEqual({
      success: true,
      message:
        'AuditGate: no open Critical or High findings. Accepted risk: H-02. Compared with 3f1c2a9 ("Vault v2 audit").',
    });
  });

  it("blocks a change to audited code nobody re-reviewed, even with every finding fixed", async () => {
    const { d } = deps(auditIssues(fixed), ["src/TokenVault.sol"]);
    const result = await runMergeCheck(d, event);
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/drifted \(H-01, H-02, H-03\)/);
    expect(result.message).toMatch(
      /1 audited file changed without re-review \(src\/TokenVault\.sol\)/,
    );
  });

  it("fails when someone edits the AuditGate data on an issue to open the gate", async () => {
    const issues = auditIssues();
    const c01 = issues.find((i) => (i.property as { externalId: string }).externalId === "C-01")!;
    c01.property = { ...(c01.property as object), status: "Verified" };
    const result = await runMergeCheck(deps(issues).d, event);
    expect(result.success).toBe(false);
    expect(result.message).toContain(`can't verify the audit data on ${c01.key}`);
  });

  it("fails when the data was signed with another secret, or not at all", async () => {
    const unsigned = auditIssues().map((i) => ({
      ...i,
      property: { ...(i.property as object), sig: undefined },
    }));
    expect((await runMergeCheck(deps(unsigned).d, event)).success).toBe(false);
    const other = { ...config, signingSecret: "cd".repeat(32) };
    const { d } = deps(auditIssues(), [], { config: async () => other });
    expect((await runMergeCheck(d, event)).message).toMatch(/Sign issues/);
  });

  it("fails, with the fix, when the repository isn't connected to Jira", async () => {
    const { d } = deps([], [], { config: async () => undefined });
    expect(await runMergeCheck(d, event)).toEqual({
      success: false,
      message:
        "AuditGate isn't connected to Jira for this repository yet. A repository admin can fix this in Repository settings > AuditGate.",
    });
  });

  it("passes when no audit covers the repository", async () => {
    const result = await runMergeCheck(deps([]).d, event);
    expect(result).toMatchObject({ success: true });
    expect(result.message).toMatch(/no audit in Jira covers auditgate-demo\/vault-v2/);
  });

  it("says so when the audited commit isn't in the repository", async () => {
    const { d } = deps(auditIssues(), [], {});
    d.bitbucket.diffstat = async () => {
      throw new NotFound("no such commit");
    };
    const result = await runMergeCheck(d, event);
    expect(result.success).toBe(false);
    expect(result.message).toMatch(
      /audited commit 3f1c2a9 of "Vault v2 audit" isn't in this repository/,
    );
  });

  it("uses the newest audit when a repository has several", async () => {
    const v1 = auditIssues(
      {},
      { id: "old", name: "Vault v1 audit", createdAt: "2026-01-01T00:00:00Z" },
    );
    const v2 = auditIssues(fixed, { id: "new", name: "Vault v2 audit" });
    const result = await runMergeCheck(deps([...v1, ...v2]).d, event);
    expect(result.success).toBe(true);
    expect(result.message).toContain('"Vault v2 audit"');
  });

  it("passes a change to audited code once it is signed off at exactly that commit", async () => {
    const head = `${HEAD}0123456789abcdef0123456789`;
    const verified = {
      "C-01": "Verified",
      "H-01": "Verified",
      "H-02": "Verified",
      "H-03": "Verified",
    } as const;
    const signed = auditIssues(verified, { reviewed: [head] });
    const result = await runMergeCheck(deps(signed, ["src/TokenVault.sol"]).d, event);
    expect(result.success).toBe(true);
    expect(result.message).toContain("Changes up to a1b2c3d were signed off in a re-review.");

    const otherCommit = auditIssues(verified, { reviewed: ["f".repeat(40)] });
    const blocked = await runMergeCheck(deps(otherCommit, ["src/TokenVault.sol"]).d, event);
    expect(blocked.success).toBe(false);
    expect(blocked.message).toMatch(/drifted/);
  });

  it("still blocks open serious findings after a sign-off", async () => {
    const head = `${HEAD}0123456789abcdef0123456789`;
    const result = await runMergeCheck(
      deps(auditIssues({}, { reviewed: [head] }), ["src/TokenVault.sol"]).d,
      event,
    );
    expect(result.success).toBe(false);
    expect(result.message).toContain("4 open (C-01, H-01, H-02, H-03)");
  });

  describe("recording drift in Jira", () => {
    const writing = { ...config, writeBack: true };
    const withWriteBack = (issues: FindingIssue[], changed: string[]) =>
      deps(issues, changed, { config: async () => writing });

    it("writes nothing unless the admin turned it on", async () => {
      const { d, calls } = deps(auditIssues(), ["src/TokenVault.sol"]);
      await runMergeCheck(d, event);
      expect(calls.drift).toEqual([]);
      expect(calls.status).toEqual([]);
    });

    it("saves a signed record on each drifted finding's issue, and the verdict is unchanged", async () => {
      const issues = auditIssues();
      const plain = await runMergeCheck(deps(issues, ["src/TokenVault.sol"]).d, event);
      const { d, calls } = withWriteBack(issues, ["src/TokenVault.sol"]);
      const result = await runMergeCheck(d, event);
      expect(result).toEqual(plain);

      expect(calls.drift.length).toBeGreaterThan(0);
      for (const { record } of calls.drift) {
        expect(verifyDrift(record, SECRET)).toBe(true);
        expect(record).toMatchObject({
          kind: "drift",
          auditId: "a1",
          repo: "auditgate-demo/vault-v2",
          prId: 7,
          commit: HEAD,
          files: ["src/TokenVault.sol"],
          checkedAt: "2026-11-24T21:00:00.000Z",
        });
      }
      const h02 = calls.drift.find((c) => c.record.externalId === "H-02");
      expect(h02?.key).toBe(keyOf(issues, "H-02"));
      expect(calls.status).toEqual([
        expect.objectContaining({
          prId: 7,
          written: calls.drift.map((c) => c.key),
          failed: [],
        }),
      ]);
    });

    it("rejects a tampered record", async () => {
      const { d, calls } = withWriteBack(auditIssues(), ["src/TokenVault.sol"]);
      await runMergeCheck(d, event);
      const record = { ...calls.drift[0]!.record, prId: 99 };
      expect(verifyDrift(record, SECRET)).toBe(false);
      expect(verifyDrift(calls.drift[0]!.record, "cd".repeat(32))).toBe(false);
    });

    it("keeps the verdict when Jira refuses the write, and says why on the settings page", async () => {
      const issues = auditIssues();
      const { d, calls } = withWriteBack(issues, ["src/TokenVault.sol"]);
      d.jira.recordDrift = async () => {
        throw new Error("Jira didn't let the saved API token write to issues.");
      };
      const result = await runMergeCheck(d, event);
      expect(result.success).toBe(false);
      expect(result.message).toContain("4 open");
      expect(calls.status[0]?.written).toEqual([]);
      expect(calls.status[0]?.failed.length).toBeGreaterThan(0);
      expect(calls.status[0]?.error).toMatch(/write to issues/);
    });

    it("records nothing at a signed-off commit", async () => {
      const head = `${HEAD}0123456789abcdef0123456789`;
      const { d, calls } = withWriteBack(auditIssues({}, { reviewed: [head] }), [
        "src/TokenVault.sol",
      ]);
      await runMergeCheck(d, event);
      expect(calls.drift).toEqual([]);
    });

    it("records nothing when no finding's code changed", async () => {
      const { d, calls } = withWriteBack(auditIssues(), ["README.md"]);
      await runMergeCheck(d, event);
      expect(calls.drift).toEqual([]);
    });
  });
});

describe("who last changed the audited code", () => {
  const withHistory = (
    changed: string[],
    lastChange: NonNullable<CheckDeps["bitbucket"]["lastChange"]>,
    statuses: Partial<Record<string, FindingStatus>> = fixed,
    reviewed: string[] = [],
  ) => {
    const asked: string[][] = [];
    const { d } = deps(auditIssues(statuses, { reviewed }), changed);
    d.bitbucket = {
      ...d.bitbucket,
      lastChange: async (ws, repo, path, head, since) => {
        asked.push([path, head, since]);
        return lastChange(ws, repo, path, head, since);
      },
    };
    return { d, asked };
  };

  it("names the last author of each changed audited file, not of other files", async () => {
    const { d, asked } = withHistory(["README.md", "src/TokenVault.sol"], async () => ({
      commit: "a0ec94d1234567",
      author: "Ada Lovelace",
    }));
    const result = await runMergeCheck(d, event);
    expect(result.success).toBe(false);
    expect(asked).toEqual([["src/TokenVault.sol", HEAD, SHA]]);
    expect(result.message).toContain(
      "Last changed: src/TokenVault.sol by Ada Lovelace in a0ec94d.",
    );
    // The comparison line stays last.
    expect(result.message.endsWith('Compared with 3f1c2a9 ("Vault v2 audit").')).toBe(true);
  });

  it("names every changed audited file, in path order", async () => {
    const files = ["src/TokenVault.sol", "src/PriceOracle.sol", "src/RewardsDistributor.sol"];
    const { d, asked } = withHistory(files, async (_ws, _repo, path) => ({
      commit: "b".repeat(40),
      author: `Dev of ${path}`,
    }));
    const result = await runMergeCheck(d, event);
    expect(asked).toHaveLength(3);
    expect(result.message).toContain(
      "Last changed: src/PriceOracle.sol by Dev of src/PriceOracle.sol in bbbbbbb; src/RewardsDistributor.sol by Dev of src/RewardsDistributor.sol in bbbbbbb; src/TokenVault.sol by Dev of src/TokenVault.sol in bbbbbbb.",
    );
  });

  it("never changes the verdict when Bitbucket can't answer", async () => {
    const plain = await runMergeCheck(deps(auditIssues(fixed), ["src/TokenVault.sol"]).d, event);
    const { d } = withHistory(["src/TokenVault.sol"], async () => {
      throw new Error("HTTP 500");
    });
    const result = await runMergeCheck(d, event);
    expect(result).toEqual(plain);
    expect(result.message).not.toContain("Last changed");
  });

  it("asks nothing when the change was signed off at this commit", async () => {
    const head = `${HEAD}0123456789abcdef0123456789`;
    const { d, asked } = withHistory(
      ["src/TokenVault.sol"],
      async () => ({ commit: "c".repeat(40), author: "Ada" }),
      fixed,
      [head],
    );
    const result = await runMergeCheck(d, event);
    expect(result.message).not.toContain("Last changed");
    expect(asked).toEqual([]);
  });

  it("shows a display name, never an email address", () => {
    expect(authorName({ raw: "Ada Lovelace <ada@example.com>" })).toBe("Ada Lovelace");
    expect(authorName({ raw: "<ada@example.com>" })).toBe("an unknown author");
    expect(authorName({ raw: "ada@example.com" })).toBe("an unknown author");
    expect(authorName({ raw: "x <ada@example.com>", user: { display_name: "Ada L" } })).toBe(
      "Ada L",
    );
    expect(authorName(undefined)).toBe("an unknown author");
  });
});
