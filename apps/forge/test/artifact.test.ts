import { readFileSync } from "node:fs";
import { compareDeployment, parseFoundryArtifact } from "@auditgate/bytecode";
import { describe, expect, it } from "vitest";
import { fileText, readArtifactFile } from "../src/frontend/artifact";

const fixture = (path: string) =>
  readFileSync(
    new URL(`../../../packages/bytecode/test/fixtures/${path}`, import.meta.url),
    "utf8",
  );

const foundry = fixture("TokenVault.json");
const buildInfo = fixture("hardhat/build-info.json");
const withAst = JSON.stringify({ ...JSON.parse(foundry), ast: { nodes: "x".repeat(600_000) } });

/** What the chain holds after deployment: the runtime code with immutables filled in. */
function deployed(object: string, immutables: Record<string, { start: number; length: number }[]>) {
  let hex = object.replace(/^0x/, "");
  for (const r of Object.values(immutables).flat()) {
    hex = hex.slice(0, r.start * 2) + "ab".repeat(r.length) + hex.slice((r.start + r.length) * 2);
  }
  return hex;
}

describe("reading the audited build in the browser", () => {
  it("reads a data URL, bare base64 and plain text", () => {
    const b64 = Buffer.from(foundry).toString("base64");
    expect(fileText(`data:application/json;base64,${b64}`)).toBe(foundry);
    expect(fileText(b64)).toBe(foundry);
    expect(fileText(foundry)).toBe(foundry.trim());
  });

  it("keeps only what the backend reads from a Foundry artifact", () => {
    const picked = readArtifactFile("TokenVault.json", withAst);
    expect(picked).toMatchObject({ ok: true, kind: "foundry" });
    if (!picked.ok) return;
    const [vault] = picked.contracts;
    expect(vault).toMatchObject({
      name: "TokenVault",
      file: "src/TokenVault.sol",
      suggested: true,
    });
    expect(JSON.stringify(vault!.artifact).length).toBeLessThan(20_000);
    // The reduced artifact gives the backend the same contract as the full one.
    expect(parseFoundryArtifact(vault!.artifact)).toEqual(parseFoundryArtifact(foundry));
  });

  it("lists every deployable contract in a Hardhat build-info file", () => {
    const picked = readArtifactFile("build-info.json", buildInfo);
    expect(picked).toMatchObject({ ok: true, kind: "hardhat" });
    if (!picked.ok) return;
    // IERC20 is an interface, so it has no runtime code and isn't listed.
    expect(picked.contracts.map((c) => c.key)).toEqual([
      "contracts/PriceOracle.sol:PriceOracle",
      "contracts/RewardsDistributor.sol:RewardsDistributor",
      "contracts/TokenVault.sol:TokenVault",
    ]);
  });

  it("keeps Hardhat's immutable positions, so a real deployment matches", () => {
    const picked = readArtifactFile("build-info.json", buildInfo);
    if (!picked.ok) throw new Error(picked.error);
    const vault = picked.contracts.find((c) => c.name === "TokenVault")!;
    const contract = parseFoundryArtifact(vault.artifact);
    expect(contract.immutables).toBe(6);

    const raw =
      JSON.parse(buildInfo).output.contracts["contracts/TokenVault.sol"].TokenVault.evm
        .deployedBytecode;
    const check = compareDeployment(contract, deployed(raw.object, raw.immutableReferences));
    expect(check.verdict).toBe("match");
  });

  it("starts dependencies, tests and mocks unticked", () => {
    const info = JSON.parse(buildInfo);
    const vault = info.output.contracts["contracts/TokenVault.sol"].TokenVault;
    info.output.contracts = {
      "contracts/TokenVault.sol": { TokenVault: vault },
      "@openzeppelin/contracts/token/ERC20/ERC20.sol": { ERC20: vault },
      "contracts/mocks/MockToken.sol": { MockToken: vault },
      "test/Vault.t.sol": { VaultTest: vault },
    };
    const picked = readArtifactFile("build-info.json", JSON.stringify(info));
    if (!picked.ok) throw new Error(picked.error);
    expect(picked.contracts.filter((c) => c.suggested).map((c) => c.name)).toEqual(["TokenVault"]);
  });

  it("reads Hardhat 3's separate output file and plain solc output", () => {
    const { output } = JSON.parse(buildInfo);
    const hh3 = readArtifactFile("x.output.json", JSON.stringify({ _format: "hh3", output }));
    const solc = readArtifactFile("solc.json", JSON.stringify(output));
    expect(hh3.ok && hh3.contracts.length).toBe(3);
    expect(solc.ok && solc.contracts.length).toBe(3);
  });

  it("explains files it can't use", () => {
    expect(readArtifactFile("a.json", "not json")).toMatchObject({ ok: false });
    expect(readArtifactFile("b.json", '{"abi":[]}')).toMatchObject({
      ok: false,
      error: expect.stringContaining("compilation target"),
    });
    // Hardhat's per-contract file has no immutable positions, so it would give wrong answers.
    expect(readArtifactFile("TokenVault.json", fixture("hardhat/TokenVault.json"))).toMatchObject({
      ok: false,
      error: expect.stringContaining("build-info"),
    });
  });
});
