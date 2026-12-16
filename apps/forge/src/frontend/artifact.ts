import type { ReducedArtifact } from "../shared/contract";

/** One picked file, reduced in the browser, or the reason it can't be used. */
export type PickedArtifact =
  | { fileName: string; ok: true; name: string; artifact: ReducedArtifact }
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

/**
 * Keeps only the fields AuditGate reads from a Foundry artifact. Foundry also writes the AST,
 * which can make one artifact larger than Forge's 500 KB request limit.
 */
export function reduceArtifact(fileName: string, data: string): PickedArtifact {
  const text = fileText(data);
  if (text === undefined) {
    return { fileName, ok: false, error: "This file isn't UTF-8 text." };
  }
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { fileName, ok: false, error: "This file isn't JSON." };
  }
  const raw = (json ?? {}) as {
    deployedBytecode?: {
      object?: unknown;
      linkReferences?: unknown;
      immutableReferences?: unknown;
    };
    metadata?: { settings?: { compilationTarget?: unknown } } | string;
  };
  // Some tools write metadata as a JSON string.
  let metadata = raw.metadata;
  if (typeof metadata === "string") {
    try {
      metadata = JSON.parse(metadata) as { settings?: { compilationTarget?: unknown } };
    } catch {
      metadata = undefined;
    }
  }
  const target = metadata?.settings?.compilationTarget;
  const name =
    target && typeof target === "object" ? Object.values(target as Record<string, unknown>)[0] : "";
  if (typeof name !== "string" || !name) {
    return {
      fileName,
      ok: false,
      error: "No compilation target. Use a per-contract file from Foundry's out/ folder.",
    };
  }
  const deployed = raw.deployedBytecode;
  if (!deployed || typeof deployed.object !== "string") {
    return { fileName, ok: false, error: `No deployedBytecode for ${name}.` };
  }
  return {
    fileName,
    ok: true,
    name,
    artifact: {
      deployedBytecode: {
        object: deployed.object,
        linkReferences: deployed.linkReferences,
        immutableReferences: deployed.immutableReferences,
      },
      metadata: { settings: { compilationTarget: target } },
    },
  };
}
