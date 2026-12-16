import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BytecodeError,
  checkFingerprint,
  compareDeployment,
  fingerprint,
  minimalProxyTarget,
  parseDeployedCode,
  parseFoundryArtifact,
  splitMetadata,
  type AuditedContract,
} from "../src/index.js";

// Real solc 0.8.24 output for the demo contracts, with the settings in demo/contracts/foundry.toml
// (optimizer on, 200 runs), in the shape Foundry writes to out/. TokenVault.comment-only adds one
// comment to the source; TokenVault.changed fixes H-03 (tx.origin -> msg.sender).
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8");

const vault = parseFoundryArtifact(fixture("TokenVault"));

/** What the EVM stores at deploy: the runtime code with every immutable slot filled in. */
function deploy(contract: AuditedContract, runtime = contract.runtime): string {
  let hex = runtime;
  contract.ignored.forEach((r, i) => {
    const value = (i % 2 ? "ab" : "cd").repeat(r.length);
    hex = hex.slice(0, r.start * 2) + value + hex.slice((r.start + r.length) * 2);
  });
  return hex;
}

describe("reading a Foundry artifact", () => {
  it("finds the contract, its file and its immutable positions", () => {
    expect(vault).toMatchObject({ name: "TokenVault", file: "src/TokenVault.sol", immutables: 6 });
    expect(vault.runtime.length / 2).toBe(2318);
    expect(vault.ignored).toContainEqual({ start: 410, length: 32 });
    // Sorted, so masking works left to right.
    expect(vault.ignored.map((r) => r.start)).toEqual(
      [...vault.ignored.map((r) => r.start)].sort((a, b) => a - b),
    );
  });

  it("reads a contract with no immutables", () => {
    const oracle = parseFoundryArtifact(fixture("PriceOracle"));
    expect(oracle).toMatchObject({ name: "PriceOracle", immutables: 0, ignored: [] });
  });

  it("zeroes unlinked library placeholders and ignores them when comparing", () => {
    const data = JSON.parse(fixture("PriceOracle"));
    const code: string = data.deployedBytecode.object;
    const placeholder = "__$0123456789abcdef0123456789abcdef01$__";
    data.deployedBytecode.object = code.slice(0, 2 + 40) + placeholder + code.slice(2 + 80);
    data.deployedBytecode.linkReferences = {
      "src/Lib.sol": { Lib: [{ start: 20, length: 20 }] },
    };
    const linked = parseFoundryArtifact(data);
    expect(linked.runtime.slice(40, 80)).toBe("0".repeat(40));
    expect(linked.immutables).toBe(0);
    const deployed = linked.runtime.slice(0, 40) + "11".repeat(20) + linked.runtime.slice(80);
    expect(compareDeployment(linked, deployed).verdict).toBe("match");
  });

  it("says what's wrong with a file that isn't a Foundry contract artifact", () => {
    expect(() => parseFoundryArtifact("not json")).toThrow(BytecodeError);
    expect(() => parseFoundryArtifact("{}")).toThrow(/compilation target/);
    const iface = JSON.parse(fixture("PriceOracle"));
    iface.deployedBytecode.object = "0x";
    expect(() => parseFoundryArtifact(iface)).toThrow(/interface/);
    const bad = JSON.parse(fixture("TokenVault"));
    bad.deployedBytecode.immutableReferences = { "1": [{ start: 99999, length: 32 }] };
    expect(() => parseFoundryArtifact(bad)).toThrow(/past the end/);
  });
});

describe("reading pasted deployed code", () => {
  it("accepts hex, cast code output and a JSON-RPC response", () => {
    expect(parseDeployedCode("0x6080AB\n")).toBe("6080ab");
    expect(parseDeployedCode('"0x6080ab"')).toBe("6080ab");
    expect(parseDeployedCode('{"jsonrpc":"2.0","id":1,"result":"0x6080ab"}')).toBe("6080ab");
    expect(parseDeployedCode("0x")).toBe("");
  });

  it("rejects anything that isn't code", () => {
    expect(() => parseDeployedCode("0x123")).toThrow(BytecodeError);
    expect(() => parseDeployedCode("hello")).toThrow(/cast code/);
    expect(() => parseDeployedCode('{"error":{"message":"rate limited"}}')).toThrow(/result/);
  });
});

describe("comparing deployed code with the audited build", () => {
  it("matches the audited build, ignoring the values set at deploy", () => {
    const result = compareDeployment(vault, deploy(vault));
    expect(result).toMatchObject({ verdict: "match", sameCode: true, deployedBytes: 2318 });
    expect(result.message).toBe(
      "The deployed TokenVault is the audited build: the same 2,318 bytes of code. 6 immutable values were set at deploy and are not compared.",
    );
  });

  it("tells same code with other metadata apart from a match", () => {
    const commented = parseFoundryArtifact(fixture("TokenVault.comment-only"));
    expect(splitMetadata(commented.runtime).code).toBe(splitMetadata(vault.runtime).code);
    const result = compareDeployment(vault, deploy(vault, commented.runtime));
    expect(result).toMatchObject({ verdict: "same-code-other-metadata", sameCode: true });
    expect(result.message).toMatch(/metadata hash differs/);
  });

  it("catches code changed after the audit and says where", () => {
    const changed = parseFoundryArtifact(fixture("TokenVault.changed"));
    const result = compareDeployment(vault, deploy(changed));
    expect(result).toMatchObject({ verdict: "different", sameCode: false });
    expect(result.firstDifference).toBeGreaterThan(0);
    expect(result.message).toMatch(
      /^The deployed TokenVault is not the audited code\. It first differs/,
    );
  });

  it("catches a changed immutable layout, not just changed opcodes", () => {
    // Writing into bytes that aren't an immutable slot is a code change.
    const tampered = deploy(vault).slice(0, 200) + "ff" + deploy(vault).slice(202);
    expect(compareDeployment(vault, tampered).verdict).toBe("different");
  });

  it("reports an empty address and a minimal proxy instead of a mismatch", () => {
    expect(compareDeployment(vault, "").verdict).toBe("no-code");
    const target = "5fbdb2315678afecb367f032d93f642f64180aa3";
    const proxy = `363d3d373d3d3d363d73${target}5af43d82803e903d91602b57fd5bf3`;
    expect(minimalProxyTarget(proxy)).toBe(`0x${target}`);
    const result = compareDeployment(vault, proxy);
    expect(result).toMatchObject({ verdict: "proxy", implementation: `0x${target}` });
  });

  it("suggests a proxy when the deployed code is tiny", () => {
    const result = compareDeployment(vault, "6080604052" + "00".repeat(40));
    expect(result.verdict).toBe("different");
    expect(result.message).toMatch(/may be a proxy/);
  });
});

describe("checking from a fingerprint (what the Bitbucket app gets)", () => {
  const fp = fingerprint(vault);

  it("is small and has no code in it", () => {
    expect(JSON.stringify(fp).length).toBeLessThan(600);
    expect(fp).toMatchObject({ name: "TokenVault", bytes: 2318, immutables: 6 });
    expect(fp.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives the same verdicts as the full comparison", () => {
    const commented = parseFoundryArtifact(fixture("TokenVault.comment-only"));
    const changed = parseFoundryArtifact(fixture("TokenVault.changed"));
    for (const deployed of [deploy(vault), deploy(vault, commented.runtime), deploy(changed), ""]) {
      expect(checkFingerprint(fp, deployed).verdict).toBe(
        compareDeployment(vault, deployed).verdict,
      );
    }
  });
});
