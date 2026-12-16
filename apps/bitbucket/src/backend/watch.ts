import type { DeploymentCheck } from "@auditgate/bytecode";
import {
  MAX_WATCHES,
  NETWORKS,
  type CheckAddressInput,
  type WatchedAddress,
} from "../shared/contract";
import { CheckError, type JiraConfig } from "./check";
import {
  compareAt,
  connectedConfig,
  findContract,
  parseTarget,
  signedBuilds,
  type DeploymentDeps,
  type SignedBuild,
} from "./deployments";
import { SettingsError, type Where } from "./settings";

/**
 * The daily deployment check. A repository admin watches an address from the settings page.
 * Once a day, a Forge scheduled trigger reads the code at each watched address and compares it
 * with the signed audited build. When it isn't the audited build, AuditGate opens one Jira issue
 * in the project of the audit's findings, and no other until the code matches again. Then it
 * comments on that issue.
 */

export interface WatchRecord {
  /** "workspace/slug", for the Jira search. The scheduled run has no page to read it from. */
  repo: string;
  watches: WatchedAddress[];
}

export interface WatchStore {
  load(repoUuid: string): Promise<WatchRecord | undefined>;
  save(repoUuid: string, record: WatchRecord): Promise<void>;
  /** Every repository with watched addresses, for the scheduled run. */
  all(): Promise<{ repoUuid: string; record: WatchRecord }[]>;
}

export interface NewIssue {
  summary: string;
  /** One paragraph each. */
  paragraphs: string[];
}

export interface JiraIssues {
  /** Opens an issue in the same project, with the same issue type, as `likeKey`. Returns its key. */
  openIssueLike(config: JiraConfig, likeKey: string, issue: NewIssue): Promise<string>;
  comment(config: JiraConfig, issueKey: string, text: string): Promise<void>;
}

export interface WatchDeps extends DeploymentDeps {
  store: WatchStore;
  issues: JiraIssues;
  now?: () => Date;
}

const watchId = (input: CheckAddressInput) =>
  [input.auditId, input.contract, input.network, input.address.trim().toLowerCase()].join(":");

const networkName = (id: string) => NETWORKS.find((n) => n.id === id)?.name ?? id;

export async function listWatches(deps: WatchDeps, where: Where): Promise<WatchedAddress[]> {
  return (await deps.store.load(where.repoUuid))?.watches ?? [];
}

/**
 * Adds an address to the daily check and checks it once, so the list shows where it stands.
 * Adding opens no issue: the next run does, if the code isn't the audited build.
 */
export async function addWatch(
  deps: WatchDeps,
  where: Where,
  input: CheckAddressInput,
): Promise<WatchedAddress[]> {
  const { network, address } = parseTarget(input);
  const config = await connectedConfig(deps, where);
  const builds = await signedBuilds(deps, config, where.repo);
  const { build, fp } = findContract(builds, input);

  const record = (await deps.store.load(where.repoUuid)) ?? { repo: where.repo, watches: [] };
  const id = watchId({ ...input, address });
  if (record.watches.some((w) => w.id === id)) {
    throw new SettingsError(`${fp.name} at ${address} on ${network.name} is already watched.`);
  }
  if (record.watches.length >= MAX_WATCHES) {
    throw new SettingsError(
      `AuditGate watches at most ${MAX_WATCHES} addresses per repository. Remove one first.`,
    );
  }

  const check = await compareAt(deps.rpc, network, address, fp);
  if (check.verdict === "proxy") {
    throw new SettingsError(`${check.message} Watch that address instead.`);
  }
  const at = (deps.now?.() ?? new Date()).toISOString();
  record.repo = where.repo;
  record.watches.push({
    id,
    auditId: build.auditId,
    auditName: build.auditName,
    contract: fp.name,
    network: network.id,
    address,
    addedAt: at,
    last: { at, verdict: check.verdict, message: check.message },
  });
  await deps.store.save(where.repoUuid, record);
  return record.watches;
}

export async function removeWatch(
  deps: WatchDeps,
  where: Where,
  id: string,
): Promise<WatchedAddress[]> {
  const record = await deps.store.load(where.repoUuid);
  if (!record) return [];
  record.watches = record.watches.filter((w) => w.id !== id);
  await deps.store.save(where.repoUuid, record);
  return record.watches;
}

/** "Check watched addresses now" on the settings page: the daily run, for this repository. */
export async function runWatchesNow(deps: WatchDeps, where: Where): Promise<WatchedAddress[]> {
  await connectedConfig(deps, where);
  const record = await deps.store.load(where.repoUuid);
  if (!record?.watches.length) return [];
  return runRepo(deps, where.repoUuid, { ...record, repo: where.repo });
}

/** The scheduled trigger: every watched address in this installation. */
export async function runAllWatches(
  deps: WatchDeps,
): Promise<{ repos: number; checked: number; opened: string[] }> {
  const opened: string[] = [];
  let checked = 0;
  const all = await deps.store.all();
  for (const { repoUuid, record } of all) {
    const before = new Set(record.watches.map((w) => w.issueKey).filter(Boolean));
    const after = await runRepo(deps, repoUuid, record);
    checked += after.length;
    for (const w of after) if (w.issueKey && !before.has(w.issueKey)) opened.push(w.issueKey);
  }
  return { repos: all.length, checked, opened };
}

function errorText(error: unknown): string | undefined {
  if (error instanceof SettingsError || error instanceof CheckError) return error.message;
  return undefined;
}

async function runRepo(
  deps: WatchDeps,
  repoUuid: string,
  record: WatchRecord,
): Promise<WatchedAddress[]> {
  const at = (deps.now?.() ?? new Date()).toISOString();
  const updated = await checkRepo(deps, repoUuid, record, at);

  // Save onto what is stored now, so an address added or removed during the run stays so.
  const fresh = (await deps.store.load(repoUuid)) ?? record;
  const byId = new Map(updated.map((w) => [w.id, w]));
  fresh.watches = fresh.watches.map((w) => byId.get(w.id) ?? w);
  await deps.store.save(repoUuid, fresh);
  return fresh.watches;
}

async function checkRepo(
  deps: WatchDeps,
  repoUuid: string,
  record: WatchRecord,
  at: string,
): Promise<WatchedAddress[]> {
  const fail = (message: string) =>
    record.watches.map((w) => ({ ...w, last: { at, verdict: "error" as const, message } }));
  const config = await deps.load(repoUuid);
  if (!config) {
    return fail("This repository isn't connected to Jira, so AuditGate couldn't check it.");
  }
  let builds: SignedBuild[];
  try {
    builds = await signedBuilds(deps, config, record.repo);
  } catch (error) {
    const text = errorText(error);
    if (!text) throw error;
    return fail(text);
  }
  const out: WatchedAddress[] = [];
  for (const watch of record.watches) {
    out.push(await runOne(deps, config, builds, record.repo, watch, at));
  }
  return out;
}

async function runOne(
  deps: WatchDeps,
  config: JiraConfig,
  builds: SignedBuild[],
  repo: string,
  watch: WatchedAddress,
  at: string,
): Promise<WatchedAddress> {
  let check: DeploymentCheck;
  let build: SignedBuild;
  try {
    const target = parseTarget(watch);
    const found = findContract(builds, watch);
    build = found.build;
    check = await compareAt(deps.rpc, target.network, target.address, found.fp);
  } catch (error) {
    const text = errorText(error);
    if (!text) throw error;
    return { ...watch, last: { at, verdict: "error", message: text } };
  }

  const last: NonNullable<WatchedAddress["last"]> = {
    at,
    verdict: check.verdict,
    message: check.message,
  };
  const next: WatchedAddress = { ...watch, last };
  if (!check.sameCode && !watch.issueKey) {
    try {
      next.issueKey = await deps.issues.openIssueLike(
        config,
        build.issueKey,
        mismatchIssue(watch, check, repo),
      );
    } catch (error) {
      const text = errorText(error);
      if (!text) throw error;
      last.jiraError = `AuditGate couldn't open a Jira issue: ${text}`;
    }
  } else if (check.sameCode && watch.issueKey) {
    try {
      await deps.issues.comment(
        config,
        watch.issueKey,
        `AuditGate's daily deployment check: the code at ${watch.address} on ${networkName(watch.network)} is the audited build again. ${check.message}`,
      );
      delete next.issueKey;
    } catch (error) {
      const text = errorText(error);
      if (!text) throw error;
      last.jiraError = `AuditGate couldn't comment on ${watch.issueKey}: ${text}`;
    }
  }
  return next;
}

function mismatchIssue(watch: WatchedAddress, check: DeploymentCheck, repo: string): NewIssue {
  const network = networkName(watch.network);
  const what =
    check.verdict === "no-code"
      ? `No contract code at the watched ${watch.contract} address`
      : `Deployed ${watch.contract} is not the audited build`;
  // check.message starts with "Network, address: "; the first paragraph already says both.
  const result = check.message.replace(/^[^:]+, 0x[0-9a-fA-F]{40}: /, "");
  return {
    summary: `${what} (${network})`,
    paragraphs: [
      `AuditGate's daily deployment check read the code at ${watch.address} on ${network} and compared it with the audited build of "${watch.auditName}", signed in Jira.`,
      result,
      `Repository: ${repo}. The address was added to the daily check on ${watch.addedAt.slice(0, 10)}.`,
      "AuditGate won't open another issue for this address until the code there matches the audited build again. It will comment here when it does.",
    ],
  };
}
