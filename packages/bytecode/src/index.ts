import { createHash } from "node:crypto";

/**
 * Is the contract at this address the code the auditor reviewed?
 *
 * Compares a contract's deployed (runtime) code with the build of the audited commit, as Foundry
 * writes it to `out/<File>.sol/<Contract>.json`. Two parts of deployed code legitimately differ
 * from the build, so they are left out of the comparison:
 *
 * - Immutable values. The compiler leaves 32 zero bytes for each and the constructor fills them in
 *   at deploy time. Their positions are in the artifact's `immutableReferences`.
 * - Library addresses, at the positions in `linkReferences`.
 *
 * The CBOR metadata at the end of the code is compared separately. It holds a hash of the source
 * files, so it changes when only a comment changes. Same code with different metadata is reported
 * as such, not as a match and not as different code.
 */

export interface ByteRange {
  start: number;
  length: number;
}

/** One contract of the audited build, reduced to what the comparison needs. */
export interface AuditedContract {
  name: string;
  /** Source file, e.g. "src/TokenVault.sol". */
  file: string;
  /** Runtime code as lowercase hex, no 0x prefix. Link placeholders are zeroed. */
  runtime: string;
  /** Byte ranges filled in at deploy time: immutable values and library addresses. */
  ignored: ByteRange[];
  /** How many immutable slots the contract has. */
  immutables: number;
}

export type DeploymentVerdict =
  "match" | "same-code-other-metadata" | "different" | "no-code" | "proxy";

export interface DeploymentCheck {
  verdict: DeploymentVerdict;
  /** True only for "match" and "same-code-other-metadata". */
  sameCode: boolean;
  contract: string;
  message: string;
  deployedBytes: number;
  auditedBytes: number;
  /** First byte where the code differs (outside ignored ranges and metadata). */
  firstDifference?: number;
  /** For a minimal proxy: the address it forwards to. */
  implementation?: string;
}

/** A problem with the input, with a message that's safe to show to the user. */
export class BytecodeError extends Error {
  override readonly name = "BytecodeError";
}

/** EIP-170 allows 24,576 bytes. This leaves room for larger limits on other chains. */
export const MAX_CODE_BYTES = 65_536;

const HEX = /^[0-9a-f]*$/;

interface FoundryArtifact {
  deployedBytecode?: {
    object?: unknown;
    linkReferences?: unknown;
    immutableReferences?: unknown;
  };
  metadata?: { settings?: { compilationTarget?: unknown } };
}

function ranges(value: unknown, what: string): ByteRange[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BytecodeError(`The artifact's ${what} isn't a list.`);
  return value.map((r: unknown) => {
    const { start, length } = (r ?? {}) as { start?: unknown; length?: unknown };
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(length) ||
      (start as number) < 0 ||
      (length as number) <= 0
    ) {
      throw new BytecodeError(`The artifact's ${what} has a position that isn't a whole number.`);
    }
    return { start: start as number, length: length as number };
  });
}

/**
 * Reads one Foundry artifact (`out/TokenVault.sol/TokenVault.json`). Hardhat artifacts from
 * `artifacts/build-info` aren't supported: they keep the runtime code in a different place.
 */
export function parseFoundryArtifact(json: string | unknown): AuditedContract {
  let data: FoundryArtifact;
  try {
    data = (typeof json === "string" ? JSON.parse(json) : json) as FoundryArtifact;
  } catch {
    throw new BytecodeError("That isn't valid JSON. Upload the file from Foundry's out/ folder.");
  }
  if (!data || typeof data !== "object") throw new BytecodeError("The artifact is empty.");

  const target = data.metadata?.settings?.compilationTarget;
  const [file, name] =
    target && typeof target === "object" ? (Object.entries(target)[0] ?? []) : [];
  if (typeof file !== "string" || typeof name !== "string" || !name) {
    throw new BytecodeError(
      "The artifact has no compilation target. Use the per-contract file Foundry writes, such as out/TokenVault.sol/TokenVault.json.",
    );
  }

  const deployed = data.deployedBytecode;
  if (!deployed || typeof deployed.object !== "string") {
    throw new BytecodeError(`The artifact for ${name} has no deployedBytecode.object.`);
  }
  let hex = deployed.object.trim().toLowerCase().replace(/^0x/, "");
  if (!hex) {
    throw new BytecodeError(
      `${name} has no runtime code. It's probably an interface or abstract contract.`,
    );
  }

  const links: ByteRange[] = [];
  const linkRefs = deployed.linkReferences;
  if (linkRefs && typeof linkRefs === "object") {
    for (const libs of Object.values(linkRefs as Record<string, unknown>)) {
      if (!libs || typeof libs !== "object") continue;
      for (const positions of Object.values(libs as Record<string, unknown>)) {
        links.push(...ranges(positions, "link references"));
      }
    }
  }
  // Unlinked library placeholders ("__$abc$__") aren't hex. Zero them so the code parses.
  for (const r of links) {
    if (r.start + r.length > hex.length / 2) {
      throw new BytecodeError(
        `The artifact for ${name} has a library reference past the end of the code.`,
      );
    }
    hex =
      hex.slice(0, r.start * 2) + "0".repeat(r.length * 2) + hex.slice((r.start + r.length) * 2);
  }
  if (hex.length % 2 || !HEX.test(hex)) {
    throw new BytecodeError(`The runtime code for ${name} isn't valid hex.`);
  }
  if (hex.length / 2 > MAX_CODE_BYTES) {
    throw new BytecodeError(`The runtime code for ${name} is larger than ${MAX_CODE_BYTES} bytes.`);
  }

  const immutables: ByteRange[] = [];
  const immutableRefs = deployed.immutableReferences;
  if (immutableRefs && typeof immutableRefs === "object") {
    for (const positions of Object.values(immutableRefs as Record<string, unknown>)) {
      immutables.push(...ranges(positions, "immutable references"));
    }
  }
  for (const r of immutables) {
    if (r.start + r.length > hex.length / 2) {
      throw new BytecodeError(
        `The artifact for ${name} has an immutable value past the end of the code.`,
      );
    }
  }

  return {
    name,
    file,
    runtime: hex,
    ignored: [...immutables, ...links].sort((a, b) => a.start - b.start),
    immutables: immutables.length,
  };
}

/**
 * Reads pasted deployed code: plain hex with or without 0x, the output of `cast code`, or a
 * JSON-RPC response such as {"jsonrpc":"2.0","id":1,"result":"0x6080..."}.
 */
export function parseDeployedCode(text: string): string {
  let value = text.trim();
  if (value.startsWith("{")) {
    try {
      const body = JSON.parse(value) as { result?: unknown };
      if (typeof body.result !== "string") throw new Error();
      value = body.result;
    } catch {
      throw new BytecodeError('That JSON has no "result" with the contract code.');
    }
  }
  const hex = value
    .replace(/^["']|["']$/g, "")
    .replace(/\s+/g, "")
    .toLowerCase()
    .replace(/^0x/, "");
  if (hex.length % 2 || !HEX.test(hex)) {
    throw new BytecodeError(
      "The deployed code isn't valid hex. Paste the output of cast code <address>.",
    );
  }
  if (hex.length / 2 > MAX_CODE_BYTES) {
    throw new BytecodeError(`The deployed code is larger than ${MAX_CODE_BYTES} bytes.`);
  }
  return hex;
}

/**
 * Splits off Solidity's CBOR metadata. The last 2 bytes give its length, and it starts with a CBOR
 * map (0xa1 to 0xa5). Code without that shape is returned whole.
 */
export function splitMetadata(hex: string): { code: string; metadata: string } {
  const bytes = hex.length / 2;
  if (bytes < 2) return { code: hex, metadata: "" };
  const length = parseInt(hex.slice(-4), 16);
  const start = bytes - 2 - length;
  if (length < 1 || start < 0) return { code: hex, metadata: "" };
  const first = parseInt(hex.slice(start * 2, start * 2 + 2), 16);
  if (first < 0xa1 || first > 0xa5) return { code: hex, metadata: "" };
  return { code: hex.slice(0, start * 2), metadata: hex.slice(start * 2) };
}

const MINIMAL_PROXY = /^363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/;

/** The implementation address of an EIP-1167 minimal proxy, or undefined. */
export function minimalProxyTarget(hex: string): string | undefined {
  const m = MINIMAL_PROXY.exec(hex);
  return m ? `0x${m[1]}` : undefined;
}

function mask(hex: string, ignored: ByteRange[]): string {
  let out = hex;
  for (const r of ignored) {
    if (r.start * 2 >= out.length) continue;
    const end = Math.min(out.length, (r.start + r.length) * 2);
    out = out.slice(0, r.start * 2) + "0".repeat(end - r.start * 2) + out.slice(end);
  }
  return out;
}

const fmt = (n: number) => n.toLocaleString("en-US");

function sha256(hex: string): string {
  return createHash("sha256").update(Buffer.from(hex, "hex")).digest("hex");
}

function sizeNote(deployedBytes: number, auditedBytes: number): string {
  const sizes =
    deployedBytes === auditedBytes
      ? ` Both are ${fmt(auditedBytes)} bytes.`
      : ` Deployed: ${fmt(deployedBytes)} bytes, audited: ${fmt(auditedBytes)} bytes.`;
  const proxy =
    deployedBytes < 300 && auditedBytes >= 300
      ? " The deployed code is very small, so this address may be a proxy. If it is, check its implementation address."
      : "";
  return sizes + proxy;
}

/** No code, or a minimal proxy: answers that don't need the audited code. */
function precheck(
  contract: AuditedContract,
  deployedHex: string,
  auditedBytes: number,
): DeploymentCheck | undefined {
  const base = { contract: contract.name, deployedBytes: deployedHex.length / 2, auditedBytes };
  if (deployedHex.length === 0) {
    return {
      ...base,
      verdict: "no-code",
      sameCode: false,
      message: "There is no contract code at this address. Check the address and the network.",
    };
  }
  const implementation = minimalProxyTarget(deployedHex);
  if (implementation) {
    return {
      ...base,
      verdict: "proxy",
      sameCode: false,
      implementation,
      message: `This address is a minimal proxy (EIP-1167). It runs the code at ${implementation}. Check that address instead.`,
    };
  }
  return undefined;
}

function sameCodeResult(
  contract: AuditedContract,
  deployedBytes: number,
  auditedBytes: number,
  sameMetadata: boolean,
): DeploymentCheck {
  const n = contract.immutables;
  const set = n
    ? ` ${fmt(n)} immutable ${n === 1 ? "value was" : "values were"} set at deploy and ${n === 1 ? "is" : "are"} not compared.`
    : "";
  const base = { contract: contract.name, deployedBytes, auditedBytes, sameCode: true };
  if (sameMetadata) {
    return {
      ...base,
      verdict: "match",
      message: `The deployed ${contract.name} is the audited build: the same ${fmt(auditedBytes)} bytes of code.${set}`,
    };
  }
  return {
    ...base,
    verdict: "same-code-other-metadata",
    message: `The deployed ${contract.name} runs the same code as the audited build, but its metadata hash differs. The source files changed in a way that doesn't change the code, such as a comment, or were compiled from other paths. To be sure, compare the verified source with the audited commit.${set}`,
  };
}

/** Compares deployed code (hex, no 0x) with one contract of the audited build. */
export function compareDeployment(contract: AuditedContract, deployedHex: string): DeploymentCheck {
  const deployedBytes = deployedHex.length / 2;
  const auditedBytes = contract.runtime.length / 2;
  const early = precheck(contract, deployedHex, auditedBytes);
  if (early) return early;

  const deployed = splitMetadata(deployedHex);
  const audited = splitMetadata(contract.runtime);
  const a = mask(audited.code, contract.ignored);
  const d = mask(deployed.code, contract.ignored);
  if (a === d) {
    return sameCodeResult(
      contract,
      deployedBytes,
      auditedBytes,
      audited.metadata === deployed.metadata,
    );
  }

  let firstDifference = 0;
  const shorter = Math.min(a.length, d.length) / 2;
  while (
    firstDifference < shorter &&
    a.slice(firstDifference * 2, firstDifference * 2 + 2) ===
      d.slice(firstDifference * 2, firstDifference * 2 + 2)
  ) {
    firstDifference++;
  }
  return {
    contract: contract.name,
    deployedBytes,
    auditedBytes,
    verdict: "different",
    sameCode: false,
    firstDifference,
    message: `The deployed ${contract.name} is not the audited code. It first differs from the audited build at byte ${fmt(firstDifference)}.${sizeNote(deployedBytes, auditedBytes)}`,
  };
}

/**
 * A small, signable summary of one audited contract: enough to check deployed code without the
 * full build. The Jira app copies it onto issues so the Bitbucket app can check deployments.
 */
export interface ContractFingerprint {
  name: string;
  file: string;
  bytes: number;
  /** SHA-256 of the code without metadata, with ignored ranges zeroed. */
  codeHash: string;
  /** SHA-256 of the CBOR metadata, or "" when the code has none. */
  metadataHash: string;
  /** [start, length] pairs, as in AuditedContract.ignored. */
  ignored: [number, number][];
  immutables: number;
}

/** Above this many ignored ranges a contract can't be fingerprinted compactly. */
const MAX_IGNORED = 200;

export function fingerprint(contract: AuditedContract): ContractFingerprint {
  if (contract.ignored.length > MAX_IGNORED) {
    throw new BytecodeError(
      `${contract.name} has more than ${MAX_IGNORED} immutable or library positions, too many to check.`,
    );
  }
  const { code, metadata } = splitMetadata(contract.runtime);
  return {
    name: contract.name,
    file: contract.file,
    bytes: contract.runtime.length / 2,
    codeHash: sha256(mask(code, contract.ignored)),
    metadataHash: metadata ? sha256(metadata) : "",
    ignored: contract.ignored.map((r) => [r.start, r.length]),
    immutables: contract.immutables,
  };
}

/**
 * Same verdicts as compareDeployment, from a fingerprint. It can't say where the code differs,
 * only that it does.
 */
export function checkFingerprint(fp: ContractFingerprint, deployedHex: string): DeploymentCheck {
  const contract: AuditedContract = {
    name: fp.name,
    file: fp.file,
    runtime: "",
    ignored: fp.ignored.map(([start, length]) => ({ start, length })),
    immutables: fp.immutables,
  };
  const deployedBytes = deployedHex.length / 2;
  const early = precheck(contract, deployedHex, fp.bytes);
  if (early) return early;
  const deployed = splitMetadata(deployedHex);
  const sameCode = sha256(mask(deployed.code, contract.ignored)) === fp.codeHash;
  const sameMetadata = (deployed.metadata ? sha256(deployed.metadata) : "") === fp.metadataHash;
  if (sameCode) return sameCodeResult(contract, deployedBytes, fp.bytes, sameMetadata);
  return {
    contract: fp.name,
    deployedBytes,
    auditedBytes: fp.bytes,
    verdict: "different",
    sameCode: false,
    message: `The deployed ${fp.name} is not the audited code.${sizeNote(deployedBytes, fp.bytes)}`,
  };
}
