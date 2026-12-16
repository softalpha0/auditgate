import Resolver from "@forge/resolver";
import type {
  AuditedBuild,
  CheckAddressInput,
  DeploymentCheck,
  Result,
  SaveSettingsInput,
  SaveSettingsResult,
  SettingsStatus,
  WatchedAddress,
} from "../shared/contract";
import { RESOLVERS } from "../shared/contract";
import { CheckError, runMergeCheck, type MergeCheckEvent } from "./check";
import { checkAddress, listBuilds, type DeploymentDeps } from "./deployments";
import {
  deleteConfig,
  forgeBitbucket,
  forgeJira,
  forgeJiraIssues,
  forgeRpc,
  forgeWatchStore,
  loadConfig,
  loadWriteBack,
  saveConfig,
  saveWriteBack,
} from "./forge";
import {
  SettingsError,
  disconnect,
  getSettings,
  resolveWhere,
  saveSettings,
  type PageContext,
  type SettingsDeps,
  type Where,
} from "./settings";
import {
  addWatch,
  listWatches,
  removeWatch,
  runAllWatches,
  runWatchesNow,
  type WatchDeps,
} from "./watch";

/** bitbucket:mergeCheck entry point. Any error fails the check, with a message saying why. */
export async function mergeCheck(event: MergeCheckEvent) {
  try {
    return await runMergeCheck(
      { config: loadConfig, bitbucket: forgeBitbucket, jira: forgeJira, saveWriteBack },
      event,
    );
  } catch (error) {
    if (error instanceof CheckError) {
      return { success: false, message: `AuditGate couldn't run: ${error.message}` };
    }
    console.error("AuditGate merge check failed", error);
    return {
      success: false,
      message:
        "AuditGate couldn't run because of an unexpected error. Re-run the check, and if it keeps failing, check the app logs.",
    };
  }
}

const settingsDeps: SettingsDeps = {
  load: loadConfig,
  save: saveConfig,
  remove: deleteConfig,
  lastWriteBack: loadWriteBack,
  jira: forgeJira,
};

const deploymentDeps: DeploymentDeps = { load: loadConfig, jira: forgeJira, rpc: forgeRpc };
const watchDeps: WatchDeps = { ...deploymentDeps, store: forgeWatchStore, issues: forgeJiraIssues };

/** scheduledTrigger entry point: the daily deployment check. */
export async function deployWatch() {
  try {
    const { repos, checked, opened } = await runAllWatches(watchDeps);
    console.log(
      `AuditGate daily deployment check: ${checked} address(es) in ${repos} repositories, opened ${opened.length ? opened.join(", ") : "no issues"}.`,
    );
  } catch (error) {
    console.error("AuditGate daily deployment check failed", error);
  }
}

function where(ctx: PageContext): Promise<Where> {
  return resolveWhere(ctx, forgeBitbucket);
}

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    if (error instanceof SettingsError) return { ok: false, error: error.message };
    console.error("AuditGate settings error", error);
    return { ok: false, error: "Something went wrong on our side. Try again in a moment." };
  }
}

export const settingsHandler = new Resolver()
  .define<void, Result<SettingsStatus>>(RESOLVERS.getSettings, ({ context }) =>
    run(async () => getSettings(settingsDeps, await where(context))),
  )
  .define<SaveSettingsInput, Result<SaveSettingsResult>>(
    RESOLVERS.saveSettings,
    ({ payload, context }) =>
      run(async () => saveSettings(settingsDeps, await where(context), payload)),
  )
  .define<void, Result<null>>(RESOLVERS.disconnect, ({ context }) =>
    run(async () => {
      await disconnect(settingsDeps, await where(context));
      return null;
    }),
  )
  .define<void, Result<AuditedBuild[]>>(RESOLVERS.listBuilds, ({ context }) =>
    run(async () => listBuilds(deploymentDeps, await where(context))),
  )
  .define<CheckAddressInput, Result<DeploymentCheck>>(
    RESOLVERS.checkAddress,
    ({ payload, context }) =>
      run(async () => checkAddress(deploymentDeps, await where(context), payload)),
  )
  .define<void, Result<WatchedAddress[]>>(RESOLVERS.listWatches, ({ context }) =>
    run(async () => listWatches(watchDeps, await where(context))),
  )
  .define<CheckAddressInput, Result<WatchedAddress[]>>(RESOLVERS.addWatch, ({ payload, context }) =>
    run(async () => addWatch(watchDeps, await where(context), payload)),
  )
  .define<{ id: string }, Result<WatchedAddress[]>>(RESOLVERS.removeWatch, ({ payload, context }) =>
    run(async () => removeWatch(watchDeps, await where(context), String(payload?.id ?? ""))),
  )
  .define<void, Result<WatchedAddress[]>>(RESOLVERS.runWatches, ({ context }) =>
    run(async () => runWatchesNow(watchDeps, await where(context))),
  )
  .getDefinitions();
