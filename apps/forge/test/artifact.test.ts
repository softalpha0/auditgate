import { readFileSync } from "node:fs";
import { parseFoundryArtifact } from "@auditgate/bytecode";
import { describe, expect, it } from "vitest";
import { fileText, reduceArtifact } from "../src/frontend/artifact";

const raw = readFileSync(
  new URL("../../../packages/bytecode/test/fixtures/TokenVault.json", import.meta.url),
  "utf8",
);
const withAst = JSON.stringify({ ...JSON.parse(raw), ast: { nodes: "x".repeat(600_000) } });

describe("reducing a Foundry artifact in the browser", () => {
  it("reads a data URL, bare base64 and plain text", () => {
    const b64 = Buffer.from(raw).toString("base64");
    expect(fileText(`data:application/json;base64,${b64}`)).toBe(raw);
    expect(fileText(b64)).toBe(raw);
    expect(fileText(raw)).toBe(raw.trim());
  });

  it("keeps only what the backend reads, so a large artifact fits in one request", () => {
    const picked = reduceArtifact("TokenVault.json", withAst);
    expect(picked.ok).toBe(true);
    if (!picked.ok) return;
    expect(picked.name).toBe("TokenVault");
    expect(JSON.stringify(picked.artifact).length).toBeLessThan(20_000);
    // The reduced artifact gives the backend the same contract as the full one.
    expect(parseFoundryArtifact(picked.artifact)).toEqual(parseFoundryArtifact(raw));
  });

  it("explains files it can't use", () => {
    expect(reduceArtifact("a.json", "not json")).toMatchObject({ ok: false });
    expect(reduceArtifact("b.json", '{"abi":[]}')).toMatchObject({
      ok: false,
      error: expect.stringContaining("compilation target"),
    });
  });
});
