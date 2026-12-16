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

export async function connectedConfig(deps: DeploymentDeps, where: Where): Promise<JiraConfig> {
  const config = await deps.load(where.repoUuid);
  if (!config) throw new SettingsError("Connect this repository to Jira first.");
  return config;
}

/** An audited build, with one of its finding issues: new issues go in that issue's project. */
export interface SignedBuild extends AuditedBuild {
  issueKey: string;
}

/** The audited builds of the repository's audits, from issues whose signature checks out. */
export async function signedBuilds(
  deps: Pick<DeploymentDeps, "jira">,
  config: JiraConfig,
  repo: string,
): Promise<SignedBuild[]> {
  let issues;
  try {
    issues = await deps.jira.findingsForRepo(config, repo);
  } catch (error) {
    if (error instanceof CheckError) throw new SettingsError(error.message);
    throw error;
  }
  const builds = new Map<string, SignedBuild>();
  for (const issue of issues) {
    const property = issue.property as IssueProperty;
    if (!verifyProperty(property, config.signingSecret)) continue;
    const audit = property.audit;
    if (!audit.build?.length || builds.has(audit.id)) continue;
    builds.set(audit.id, {
      auditId: audit.id,
      auditName: audit.name,
      contracts: audit.build,
      issueKey: issue.key,
    });
  }
  return [...builds.values()].sort((a, b) => a.auditName.localeCompare(b.auditName));
}

export async function listBuilds(deps: DeploymentDeps, where: Where): Promise<AuditedBuild[]> {
  const builds = await signedBuilds(deps, await connectedConfig(deps, where), where.repo);
  return builds.map(({ auditId, auditName, contracts }) => ({ auditId, auditName, contracts }));
}

type Network = (typeof NETWORKS)[number];

/** Checks the network and address an admin typed. Throws SettingsError with what to fix. */
export function parseTarget(input: Pick<CheckAddressInput, "network" | "address">): {
  network: Network;
  address: string;
} {
  const network = NETWORKS.find((n) => n.id === input.network);
  if (!network) throw new SettingsError("Pick a network from the list.");
  const address = String(input.address ?? "").trim();
  if (!ADDRESS.test(address)) {
    throw new SettingsError("Enter the contract address: 0x and 40 characters, 0-9 and a-f.");
  }
  return { network, address };
}

/** The contract's fingerprint in a signed build, or a SettingsError saying it isn't there. */
export function findContract(
  builds: SignedBuild[],
  input: Pick<CheckAddressInput, "auditId" | "contract">,
): { build: SignedBuild; fp: ContractFingerprint } {
  const build = builds.find((b) => b.auditId === input.auditId);
  const fp = build?.contracts.find((c) => c.name === input.contract);
  if (!build || !fp) {
    throw new SettingsError(
      `${input.contract || "That contract"} isn't in a signed audited build for this repository. In Jira, add it to the audit's build, then reload this page.`,
    );
  }
  return { build, fp };
}

export async function checkAddress(
  deps: DeploymentDeps,
  where: Where,
  input: CheckAddressInput,
): Promise<DeploymentCheck> {
  const { network, address } = parseTarget(input);
  const builds = await signedBuilds(deps, await connectedConfig(deps, where), where.repo);
  const { fp } = findContract(builds, input);
  return compareAt(deps.rpc, network, address, fp);
}

/** Reads the code at the address and compares it with the fingerprint. */
export async function compareAt(
  rpc: Rpc,
  network: Network,
  address: string,
  fp: ContractFingerprint,
): Promise<DeploymentCheck> {
  let result: string;
  try {
    result = await rpc.getCode(network.host, address);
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
