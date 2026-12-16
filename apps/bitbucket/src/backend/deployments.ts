import {
  BytecodeError,
  checkFingerprint,
  parseDeployedCode,
  type ContractFingerprint,
  type DeploymentCheck,
} from "@auditgate/bytecode";
import { verifyProperty, type IssueProperty } from "@auditgate/jira";
import { NETWORKS, type AuditedBuild, type CheckAddressInput } from "../shared/contract";
import { CheckError, type JiraConfig } from "./check";
import { SettingsError, type SettingsDeps, type Where } from "./settings";

/**
 * "Check a deployed contract" on the repository settings page. Reads the audited build's
 * fingerprints from the signed Jira issues, fetches the deployed code from a fixed public RPC
 * host and compares the two. Nothing is stored.
 *
 * The RPC hosts are fixed in the manifest and in NETWORKS. A user can't point the app at
 * another host.
 */

export interface Rpc {
  /** eth_getCode at the latest block. Returns the JSON-RPC result string. */
  getCode(host: string, address: string): Promise<string>;
}

export interface DeploymentDeps extends Pick<SettingsDeps, "load" | "jira"> {
  rpc: Rpc;
}

const ADDRESS = /^0x[0-9a-f]{40}$/i;

async function connectedConfig(deps: DeploymentDeps, where: Where): Promise<JiraConfig> {
  const config = await deps.load(where.repoUuid);
  if (!config) throw new SettingsError("Connect this repository to Jira first.");
  return config;
}

/** The audited builds of the repository's audits, from issues whose signature checks out. */
async function signedBuilds(deps: DeploymentDeps, where: Where): Promise<AuditedBuild[]> {
  const config = await connectedConfig(deps, where);
  let issues;
  try {
    issues = await deps.jira.findingsForRepo(config, where.repo);
  } catch (error) {
    if (error instanceof CheckError) throw new SettingsError(error.message);
    throw error;
  }
  const builds = new Map<string, AuditedBuild & { signedAt: string }>();
  for (const issue of issues) {
    const property = issue.property as IssueProperty;
    if (!verifyProperty(property, config.signingSecret)) continue;
    const audit = property.audit;
    if (!audit.build?.length || builds.has(audit.id)) continue;
    builds.set(audit.id, {
      auditId: audit.id,
      auditName: audit.name,
      signedAt: audit.createdAt,
      contracts: audit.build,
    });
  }
  return [...builds.values()]
    .sort((a, b) => a.auditName.localeCompare(b.auditName))
    .map(({ auditId, auditName, contracts }) => ({ auditId, auditName, contracts }));
}

export async function listBuilds(deps: DeploymentDeps, where: Where): Promise<AuditedBuild[]> {
  return signedBuilds(deps, where);
}

export async function checkAddress(
  deps: DeploymentDeps,
  where: Where,
  input: CheckAddressInput,
): Promise<DeploymentCheck> {
  const network = NETWORKS.find((n) => n.id === input.network);
  if (!network) throw new SettingsError("Pick a network from the list.");
  const address = String(input.address ?? "").trim();
  if (!ADDRESS.test(address)) {
    throw new SettingsError("Enter the contract address: 0x and 40 characters, 0-9 and a-f.");
  }

  const build = (await signedBuilds(deps, where)).find((b) => b.auditId === input.auditId);
  const fp: ContractFingerprint | undefined = build?.contracts.find(
    (c) => c.name === input.contract,
  );
  if (!fp) {
    throw new SettingsError(
      `${input.contract || "That contract"} isn't in a signed audited build for this repository. In Jira, add it to the audit's build, then reload this page.`,
    );
  }

  let result: string;
  try {
    result = await deps.rpc.getCode(network.host, address);
  } catch (error) {
    if (error instanceof CheckError) throw new SettingsError(error.message);
    throw error;
  }
  try {
    const check = checkFingerprint(fp, parseDeployedCode(result));
    return { ...check, message: `${network.name}, ${address}: ${check.message}` };
  } catch (error) {
    if (error instanceof BytecodeError) {
      throw new SettingsError(
        `${network.name} returned code AuditGate can't read. ${error.message}`,
      );
    }
    throw error;
  }
}
