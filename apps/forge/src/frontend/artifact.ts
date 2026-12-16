import type { ReducedArtifact } from "../shared/contract";

/** One contract found in a picked file, reduced to what AuditGate reads. */
export interface PickedContract {
  /** "source:name", unique across picked files. */
  key: string;
  name: string;
  file: string;
  artifact: ReducedArtifact;
  /** Ticked by default: the project's own contracts, not dependencies, tests or mocks. */
  suggested: boolean;
}

/** One picked file and the contracts in it, or the reason it can't be used. */
export type PickedFile =
  | { fileName: string; ok: true; kind: "foundry" | "hardhat"; contracts: PickedContract[] }
  | { fileName: string; ok: false; error: string };

function utf8FromBase64(base64: string): string | undefined {
  try {
    const binary = atob(base64.replace(/\s+/g, ""));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The file picker hands over a data URL, bare base64 or plain text. Returns the text. */
export function fileText(data: string): string | undefined {
  if (typeof data !== "string" || !data.trim()) return undefined;
  const dataUrl = /^data:[^,]*?(;base64)?,(.*)$/s.exec(data);
  if (dataUrl) {
    if (dataUrl[1]) return utf8FromBase64(dataUrl[2] ?? "");
    try {
      return decodeURIComponent(dataUrl[2] ?? "");
    } catch {
      return undefined;
    }
  }
  const trimmed = data.trim();
  if (trimmed.startsWith("{")) return trimmed;
  return utf8FromBase64(trimmed);
}

/** Sources that are usually not the audited code: dependencies, tests, scripts and mocks. */
const NOT_SUGGESTED =
  /^(@|node_modules\/|lib\/|hardhat\/|forge-std\/|script\/|scripts\/|test\/)|(^|\/)(tests?|mocks?)\//i;

interface DeployedBytecode {
  object?: unknown;
  linkReferences?: unknown;
  immutableReferences?: unknown;
}

function reduced(
  file: string,
  name: string,
  deployed: DeployedBytecode | undefined,
): ReducedArtifact | undefined {
  const object = typeof deployed?.object === "string" ? deployed.object : "";
  if (!object.replace(/^0x/, "")) return undefined; // interfaces and abstract contracts
  return {
    deployedBytecode: {
      object,
      linkReferences: deployed?.linkReferences,
      immutableReferences: deployed?.immutableReferences,
    },
    metadata: { settings: { compilationTarget: { [file]: name } } },
  };
}

/**
 * Hardhat's build-info file (artifacts/build-info/<id>.json, or <id>.output.json in Hardhat 3)
 * and plain solc standard-JSON output both hold every contract of a compilation, with the
 * immutable positions that Hardhat's per-contract files leave out.
 */
function fromCompilerOutput(fileName: string, contracts: unknown): PickedFile {
  const found: PickedContract[] = [];
  for (const [file, byName] of Object.entries((contracts ?? {}) as Record<string, unknown>)) {
    if (!byName || typeof byName !== "object") continue;
    for (const [name, contract] of Object.entries(byName as Record<string, unknown>)) {
      const evm = (contract as { evm?: { deployedBytecode?: DeployedBytecode } })?.evm;
      const artifact = reduced(file, name, evm?.deployedBytecode);
      if (!artifact) continue;
      found.push({
        key: `${file}:${name}`,
        name,
        file,
        artifact,
        suggested: !NOT_SUGGESTED.test(file),
      });
    }
  }
  if (!found.length) {
    return {
      fileName,
      ok: false,
      error: "No deployable contracts in this file. Compile the project first.",
    };
  }
  found.sort((a, b) => a.key.localeCompare(b.key));
  return { fileName, ok: true, kind: "hardhat", contracts: found };
}

/**
 * Reads a picked file: a Foundry artifact (out/X.sol/X.json) or a Hardhat build-info file.
 * Keeps only the fields AuditGate reads, so a large file fits in Forge's 500 KB request limit.
 */
export function readArtifactFile(fileName: string, data: string): PickedFile {
  const text = fileText(data);
  if (text === undefined) return { fileName, ok: false, error: "This file isn't UTF-8 text." };
  let json: Record<string, unknown>;
  try {
    json = (JSON.parse(text.replace(/^\uFEFF/, "")) ?? {}) as Record<string, unknown>;
  } catch {
    return { fileName, ok: false, error: "This file isn't JSON." };
  }

  const output = json.output as { contracts?: unknown } | undefined;
  if (output && typeof output === "object" && output.contracts) {
    return fromCompilerOutput(fileName, output.contracts);
  }
  if (json.contracts && typeof json.contracts === "object" && !json.deployedBytecode) {
    return fromCompilerOutput(fileName, json.contracts);
  }
  if (
    String(json._format ?? "").startsWith("hh") ||
    (typeof json.deployedBytecode === "string" && "deployedLinkReferences" in json)
  ) {
    return {
      fileName,
      ok: false,
      error:
        "Hardhat's per-contract file doesn't say where immutable values sit. Upload the build-info file from artifacts/build-info/ instead.",
    };
  }

  // Foundry: one contract per file.
  let metadata = json.metadata as { settings?: { compilationTarget?: unknown } } | string;
  if (typeof metadata === "string") {
    try {
      metadata = JSON.parse(metadata) as { settings?: { compilationTarget?: unknown } };
    } catch {
      metadata = {};
    }
  }
  const target = metadata?.settings?.compilationTarget;
  const [file, name] =
    target && typeof target === "object"
      ? (Object.entries(target as Record<string, unknown>)[0] ?? [])
      : [];
  if (typeof file !== "string" || typeof name !== "string" || !name) {
    return {
      fileName,
      ok: false,
      error:
        "No compilation target. Use a per-contract file from Foundry's out/ folder, or Hardhat's build-info file.",
    };
  }
  const deployed = json.deployedBytecode as DeployedBytecode | undefined;
  if (!deployed || typeof deployed.object !== "string") {
    return { fileName, ok: false, error: `No deployedBytecode for ${name}.` };
  }
  const artifact = reduced(file, name, deployed);
  if (!artifact) {
    return {
      fileName,
      ok: false,
      error: `${name} has no runtime code. It's probably an interface or abstract contract.`,
    };
  }
  return {
    fileName,
    ok: true,
    kind: "foundry",
    contracts: [{ key: `${file}:${name}`, name, file, artifact, suggested: true }],
  };
}
