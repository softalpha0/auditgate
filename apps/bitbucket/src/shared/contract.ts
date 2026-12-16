import type { ContractFingerprint, DeploymentVerdict } from "@auditgate/bytecode";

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

/**
 * An address the daily check watches. When the code there isn't the audited build, AuditGate
 * opens one Jira issue, and no other until the code matches again.
 */
export interface WatchedAddress {
  /** auditId, contract, network and lowercase address, joined. */
  id: string;
  auditId: string;
  auditName: string;
  contract: string;
  network: NetworkId;
  address: string;
  addedAt: string;
  /** The most recent check, daily or "Check watched addresses now". */
  last?: {
    at: string;
    verdict: DeploymentVerdict | "error";
    message: string;
    /** Why Jira refused the issue or comment, if it did. */
    jiraError?: string;
  };
  /** The issue opened for the current mismatch. Cleared when the code matches again. */
  issueKey?: string;
}

/** At most this many watched addresses per repository: the daily run checks them one by one. */
export const MAX_WATCHES = 10;

export type { DeploymentCheck, DeploymentVerdict } from "@auditgate/bytecode";

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export const RESOLVERS = {
  getSettings: "getSettings",
  saveSettings: "saveSettings",
  disconnect: "disconnect",
  listBuilds: "listBuilds",
  checkAddress: "checkAddress",
  listWatches: "listWatches",
  addWatch: "addWatch",
  removeWatch: "removeWatch",
  runWatches: "runWatches",
} as const;
