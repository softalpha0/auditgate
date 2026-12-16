import { readFileSync } from "node:fs";
import { fingerprint, parseFoundryArtifact } from "@auditgate/bytecode";
import { issueProperty, signProperty } from "@auditgate/jira";
import { parseReport, toNewFindings } from "@auditgate/parsers";
import { describe, expect, it } from "vitest";
import { CheckError, type FindingIssue, type JiraConfig } from "../src/backend/check";
import { checkAddress, listBuilds, type DeploymentDeps } from "../src/backend/deployments";
import { NETWORKS } from "../src/shared/contract";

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

/** The audited TokenVault as deployed: immutables filled in by the constructor. */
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

function signedIssues(secret = SECRET, withBuild = true): FindingIssue[] {
  const build = withBuild
    ? { fingerprints: [fingerprint(parseFoundryArtifact(fixture("TokenVault")))] }
    : undefined;
  return toNewFindings(parseReport(md).findings, "a1").map((f, n) => ({
    key: `KAN-${n + 1}`,
    property: signProperty(
      issueProperty(f, {
        id: "a1",
        name: "Vault v2 audit",
        repo: { workspace: "auditgate-demo", slug: "vault-v2" },
        auditedCommit: "3f1c2a9e0b7d4c6a8e5f1b2c3d4e5f6a7b8c9d0e",
        auditedFiles: [],
        createdAt: "2026-11-02T09:00:00Z",
        ...(build ? { build } : {}),
      }),
      secret,
    ),
  }));
}

function fake(issues = signedIssues(), code = deployed()) {
  const calls: { host: string; address: string }[] = [];
  const deps: DeploymentDeps = {
    load: async () => config,
    jira: { findingsForRepo: async () => issues, recordDrift: async () => {} },
    rpc: {
      getCode: async (host, address) => {
        calls.push({ host, address });
        return JSON.stringify({ jsonrpc: "2.0", id: 1, result: code });
      },
    },
  };
  return { deps, calls };
}

const input = { auditId: "a1", contract: "TokenVault", network: "base", address: VAULT };

describe("check a deployed contract (Bitbucket settings page)", () => {
  it("lists the audited build from signed issues", async () => {
    const builds = await listBuilds(fake().deps, where);
    expect(builds).toEqual([
      {
        auditId: "a1",
        auditName: "Vault v2 audit",
        contracts: [expect.objectContaining({ name: "TokenVault", bytes: 2318 })],
      },
    ]);
  });

  it("ignores a build on issues signed with another secret", async () => {
    const { deps } = fake(signedIssues("cd".repeat(32)));
    expect(await listBuilds(deps, where)).toEqual([]);
    await expect(checkAddress(deps, where, input)).rejects.toThrow(
      /isn't in a signed audited build/,
    );
  });

  it("says the deployed code is the audited build, and asks only the fixed host", async () => {
    const { deps, calls } = fake();
    const check = await checkAddress(deps, where, input);
    expect(check.verdict).toBe("match");
    expect(check.message).toMatch(/^Base, 0x1{40}: /);
    expect(calls).toEqual([{ host: "base-rpc.publicnode.com", address: VAULT }]);
  });

  it("says when the deployed code is not the audited build", async () => {
    const check = await checkAddress(
      fake(signedIssues(), deployed("TokenVault.changed")).deps,
      where,
      input,
    );
    expect(check.verdict).toBe("different");
    expect(check.sameCode).toBe(false);
  });

  it("says when there is no contract at the address", async () => {
    const check = await checkAddress(fake(signedIssues(), "0x").deps, where, input);
    expect(check.verdict).toBe("no-code");
  });

  it("refuses unknown networks and bad addresses before any fetch", async () => {
    const { deps, calls } = fake();
    await expect(checkAddress(deps, where, { ...input, network: "evil" })).rejects.toThrow(
      /Pick a network/,
    );
    await expect(checkAddress(deps, where, { ...input, address: "0x123" })).rejects.toThrow(
      /contract address/,
    );
    expect(calls).toEqual([]);
  });

  it("explains an RPC failure", async () => {
    const { deps } = fake();
    deps.rpc.getCode = async () => {
      throw new CheckError("Couldn't reach base-rpc.publicnode.com. Try again in a moment.");
    };
    await expect(checkAddress(deps, where, input)).rejects.toThrow(/Couldn't reach/);
  });

  it("can reach only the hosts the manifest allows", () => {
    const manifest = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8");
    const allowed = [...manifest.matchAll(/- address: (\S+)/g)].map((m) => m[1]);
    for (const n of NETWORKS) expect(allowed).toContain(n.host);
  });
});
