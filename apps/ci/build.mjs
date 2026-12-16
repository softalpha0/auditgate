// Bundles the CI check into one file that GitHub Actions and GitLab CI run with plain Node, no
// install step. The bundle is committed (GitHub runs actions from the repository as is), and CI
// fails if it is out of date: run `pnpm build` and commit apps/ci/auditgate-check.mjs.
import { build } from "rolldown";

await build({
  input: "src/main.ts",
  platform: "node",
  output: {
    file: "auditgate-check.mjs",
    format: "esm",
    banner: "// AuditGate CI check. Generated from apps/ci/src by `pnpm build`; don't edit.",
  },
});
