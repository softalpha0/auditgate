import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { git, realDeps } from "./adapters";
import { CiError, runCiCheck, type CiConfig } from "./check";
import { readConfig } from "./env";

function report(config: CiConfig | undefined, pass: boolean, message: string): void {
  console.log(message);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    appendFileSync(
      summary,
      `### AuditGate: ${pass ? "passed" : "blocked"}\n\n${message}\n\n${config ? `Repository ${config.repo}, commit ${config.head.slice(0, 7)}.\n` : ""}`,
    );
  }
  // GitHub turns this into an annotation on the run.
  if (!pass && process.env.GITHUB_ACTIONS) {
    console.log(`::error title=AuditGate::${message.replace(/%/g, "%25").replace(/\n/g, "%0A")}`);
  }
}

async function main(): Promise<number> {
  const config = await readConfig(process.env, {
    readFile: (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
    gitHead: async () => (await git(["rev-parse", "HEAD"])).trim(),
  });
  try {
    const result = await runCiCheck(realDeps(), config);
    report(config, result.pass, result.message);
    return result.pass ? 0 : 1;
  } catch (error) {
    const text =
      error instanceof CiError
        ? error.message
        : "an unexpected error. Re-run the job; if it keeps failing, open an issue with the log.";
    if (!(error instanceof CiError)) console.error(error);
    report(config, false, `AuditGate couldn't run: ${text}`);
    return 1;
  }
}

process.exitCode = await main();
