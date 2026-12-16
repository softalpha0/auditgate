import type { ContractFingerprint } from "@auditgate/bytecode";

/** Shapes passed between the settings page and its resolver. */

export interface SettingsStatus {
  /** "workspace/slug", lowercase. */
  repo: string;
  connected: boolean;
  cloudId?: string;
  email?: string;
  /** Whether the check records drift on the Jira issues. */
  writeBack?: boolean;
  /** How the last write-back went, if there was one. */
  lastWriteBack?: {
    at: string;
    prId: number;
    commit: string;
    written: string[];
    failed: string[];
    error?: string;
  };
}

export interface SaveSettingsInput {
  cloudId: string;
  email: string;
  /** Leave empty to keep the token already saved. */
  token: string;
  /** Leave empty to keep the secret already saved. */
  signingSecret: string;
  /** Record drift on the Jira issues. Needs a token with write:jira-work too. */
  writeBack?: boolean;
}

export interface SaveSettingsResult {
  findings: number;
  audits: string[];
}

/**
 * Networks the deployed-contract check can read from. Each host is also listed in the manifest's
 * external fetch permissions; the app can't reach any other RPC host.
 */
export const NETWORKS = [
  { id: "ethereum", name: "Ethereum", host: "ethereum-rpc.publicnode.com" },
  { id: "sepolia", name: "Ethereum Sepolia", host: "ethereum-sepolia-rpc.publicnode.com" },
  { id: "base", name: "Base", host: "base-rpc.publicnode.com" },
  { id: "base-sepolia", name: "Base Sepolia", host: "base-sepolia-rpc.publicnode.com" },
  { id: "arbitrum", name: "Arbitrum One", host: "arbitrum-one-rpc.publicnode.com" },
  { id: "optimism", name: "OP Mainnet", host: "optimism-rpc.publicnode.com" },
  { id: "polygon", name: "Polygon", host: "polygon-bor-rpc.publicnode.com" },
] as const;

export type NetworkId = (typeof NETWORKS)[number]["id"];

/** One audit's build, from signed Jira issues. */
export interface AuditedBuild {
  auditId: string;
  auditName: string;
  contracts: ContractFingerprint[];
}

export interface CheckAddressInput {
  auditId: string;
  contract: string;
  network: string;
  address: string;
}

export type { DeploymentCheck } from "@auditgate/bytecode";

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export const RESOLVERS = {
  getSettings: "getSettings",
  saveSettings: "saveSettings",
  disconnect: "disconnect",
  listBuilds: "listBuilds",
  checkAddress: "checkAddress",
} as const;
