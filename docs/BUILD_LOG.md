# Build log

Codegeist 2026 deadline: **Tuesday 22 Dec 2026, 12:00 PT**. We aim to submit by **Mon 21 Dec**.

## Schedule

The live schedule, risks and self-score are in [`PLAN.md`](PLAN.md). Re-planned on 2 Nov after checking the project against _Hackathon 101_ ([`GUIDE_CHECK.md`](GUIDE_CHECK.md)): the Bitbucket spike moved to week 2, feature freeze is Thu 3 Dec, the video is 2:50.

## Week 1

### 29 Oct: Phase 0

Done:

- pnpm monorepo: TypeScript 6.0, ESLint 10 with `typescript-eslint`, Prettier, Vitest 5. GitHub Actions CI runs lint, format check, typecheck, tests, build, plus `forge build` and `forge test` for the demo contracts.
- `packages/core`: the data model from the brief and the finding lifecycle as a transition table. 31 tests.
- `demo/contracts`: Foundry project "vault-v2" with 11 planted findings (1 Critical, 3 High, 3 Medium, 3 Low, 1 Gas) across 3 in-scope contracts. 5 exploit tests prove C-01, H-01, H-02, M-01 and L-01. All pass.
- `demo/reports`: real output from Slither 0.11.6 (21 results) and Aderyn 0.6.8 (3 high, 8 low), a report template, and the full Markdown audit report.
- Spike: one Forge app can't cover Jira and Bitbucket. Options and a recommendation are in `ARCHITECTURE.md`.
- Docs checked against the brief. Differences are listed in `ARCHITECTURE.md` section 5.
- Evidence: `evidence/phase-0/` has the forge test, Slither, Aderyn and Vitest output.

Findings worth keeping for the pitch:

- Slither and Aderyn both miss C-01 and H-02 (missing access control). Tool output alone isn't an audit, which is why Markdown import matters.
- The two tools disagree on severity: Slither calls unchecked transfers High, Aderyn calls them Low. AuditGate keeps each tool's own rating and says where it came from.

Notes:

- The Forge MCP server (`https://mcp.atlassian.com/v1/forge/mcp`) answers without auth. I called it directly for module lists, doc search and API specs. The ADS MCP server and the Forge AI plugin skills aren't connected in this environment; I'll use the `atlassian-design-tokens` tool on the Forge MCP server for tokens.
- Custom merge checks block merges only on Bitbucket Premium. See `ARCHITECTURE.md` 2a.

Waiting on the owner:

- Decision on the state-sharing option (A, B or C) and on the baseline-commit proposal.
- Steps in `SETUP.md`: Forge login, dev site, Bitbucket workspace + demo repo push (send me the commit SHA), `forge create` x2, GitHub repo.

### 29 Oct (later): Phase 1 parsers, plus Phase 2 pure logic

Done:

- `packages/parsers`: Slither, Aderyn and Markdown parsers, plus format detection from content. Tested on the committed real outputs.
  - Slither: 21 of 21 results kept. Ids hash the detector and every element's position, so two unchecked transfers in the same function stay separate. Optimization maps to Gas.
  - Aderyn: one finding per issue per file (16 from the demo), because drift works per file. Aderyn has no Medium bucket; it ships High and Low only.
  - Markdown: all 11 findings from `vault-v2-audit.md`, the header (name, auditor, commit, scope), multiple locations, unknown fields kept in the description, code blocks ignored. Every problem becomes a plain-language warning, not a silent drop. A finding with no location is still imported, with a warning, because dropping a Critical finding is the exact failure AuditGate exists to stop.
  - Re-import is idempotent: same input gives the same ids, even with results in a different order. Markdown ids depend on the finding ID only, so editing a title updates the issue instead of making a new one.
- `packages/drift`: file-level drift with tests for unchanged, modified, renamed, deleted, re-added and out-of-scope files. Converts Bitbucket diffstat (statuses `added`, `removed`, `modified`, `renamed`, checked against the OpenAPI spec). Unknown statuses count as modified, which is the safe side.
- `packages/gate`: the gate rule from the brief, the merge check message, and an optional `blockOnUnreviewedChanges` rule for decision 3. A Verified or Accepted finding whose file changed counts as drifted even if the stored status hasn't caught up.
- One end-to-end test runs the real audit report through import, fix, drift and gate.
- 102 tests in total. Output in `evidence/phase-1/vitest.txt`.

Notes:

- The brief's sample merge message lists a drifted M-02. Under the gate rule, Medium findings never block, so the real message would leave it out. The code follows the rule.
- The baseline-commit question (ARCHITECTURE.md section 3) is still open. The drift package takes changes from any baseline, so either answer works without rewriting it.

Next, blocked on the owner: `forge create` for the Jira app, then the New audit form, bulk issue creation and the issue panel.

### 30 Oct: Phase 1, the Jira app

Went ahead with the recommended defaults on the three open decisions (Option A, baseline commits, per-audit strict mode on by default) so the work wasn't blocked. All three can still change before Phase 2; nothing built so far depends on Option A.

Done:

- `apps/forge`: the AuditGate Jira app, UI Kit.
  - Project page: list of audits with their gate state; **New audit** form with file upload or paste, a preview of what the report contains before anything is created, fields prefilled from the report header; audit page with severity counts, gate message, findings table linked to the source at the audited commit and to each Jira issue, live import progress, and **Re-import**.
  - Issue panel, shown only on AuditGate issues: severity and status, source links at the audited commit, recommendation, the status actions a person may take (Start fix, Mark as fixed, Accept risk with reason and approver), and full history.
  - Import runs on a Forge queue consumer: bulk create in batches of 50 with the finding stored as an issue property in the same call; only changed findings are updated on re-import; a retry after a crash adopts issues Jira already created instead of duplicating them; labels and priority are dropped and retried if the project's create screen rejects them.
  - Issue property `auditgate` indexed for JQL: `auditgateStatus`, `auditgateSeverity`, `auditgateRank`, `auditgateFinding`, `auditgateAudit`, `auditgateFile`.
- `packages/jira`: findings to Jira fields, a Markdown to ADF converter for descriptions, source links to Bitbucket at the audited commit, re-import merging by content hash.
- `parsers`: `decodeUpload` for the file picker's data (data URL, base64 or plain text) with a 350 KB cap.
- `scripts/forge-check.cjs`: validates the manifest and bundles the backend and both UI entries with the Forge CLI's own validator and webpack config. Needs no login, so it runs in CI as a new job.
- 146 tests (was 102). Service tests run the whole import, re-import, crash recovery and panel flow against in-memory fakes of Jira and storage.

Verified here (evidence in `evidence/phase-1/`):

- Manifest valid and app bundles under Forge CLI 15.0.0 (`forge-check.txt`). I confirmed the validator catches errors by feeding it a broken manifest.
- The bundle check caught a real deploy blocker before you hit it: `noEmit` in the app's `tsconfig.json` made Forge's TypeScript loader emit nothing. Fixed.

Not verified yet, needs your Atlassian login:

- `forge register`, `forge deploy`, `forge install`, and the app running on a real site. The first real run is the next step (SETUP.md step 6).
- Whether the UI Kit file picker's `data` is base64 or text in practice. Both are handled, and paste is the fallback.

Notes:

- UI Kit instead of Custom UI. Reasons in ARCHITECTURE.md section 6.
- Found while reading the docs: any user who can edit an issue can edit its properties through the REST API. AuditGate never trusts the property; KVS is the source of truth. For Option A, the Bitbucket app will verify an HMAC on the property (ARCHITECTURE.md section 4).

## Week 2

### 2 Nov: checked against Hackathon 101

Went through the guide chapter by chapter (`GUIDE_CHECK.md`) and re-read the official rules.

Added:

- `RULES.md`: decoded rules, submission checklist, judging criteria mapped to our status, bonus requirements, four questions for the organizers.
- `RESEARCH.md`: sourced evidence. Zellic calls the problem "audit drift"; Nomad lost about $190M through code changed after its audit began; Quantstamp and Hashlock on audit scope and fix reviews; competitors (Zellic's tracker works after deployment, AuditGate before merge); patterns in Codegeist 2025 winners.
- `PLAN.md`: goals, five-question test, done statement, MoSCoW, three user journeys, risks ranked, schedule planned backwards, self-score, parking lot.
- `USER_INTERVIEWS.md`: script and log for 5 conversations by 15 Nov.
- `SUBMISSION.md` and `VIDEO_SCRIPT.md`: early drafts.
- `AGENTS.md` at the repo root, and `.env.example`.

Changed:

- Video target is 2:50, because judges don't have to watch past 3:00.
- Bitbucket spike (R2) moved to this week; it's the riskiest unbuilt part.
- New Should-have: a "Check a change" panel so judges can test drift and the gate without Bitbucket.
- Block on unreviewed changes stays on by default, backed by a published fix-review statement.

Self-score today: technical 5, design 4, impact 4, innovation 7, presentation 1. Weakest: presentation and impact.

### 4 Nov: Check a change, and a first-version submission plan

- `packages/drift`: `parseChangedFiles` reads `git diff --name-status` output or bare paths.
- Jira app: **Check a change** on the audit page. Paste changed files; see which audited files changed, the findings they affect, out-of-scope files, and what the release gate would say. Read-only. Uses the same drift and gate code the merge check will use.
- 154 tests (was 146). Manifest valid and app bundles under Forge CLI 15.0.0.
- `JUDGES.md`: test steps for the first version. `FAST_SUBMIT.md`: two-day path to a first Devpost submission, then keep editing until 21 Dec.

## Week 3

### 9 Nov: priority fix, found on the real site

Using the Atlassian MCP connector on softalpha-dev: all 11 imported issues had Medium priority. The team-managed project's create screen has no Priority field, so AuditGate left it out, but Jira accepts it on edit. The import now sets priority right after creating when the create screen lacks it (read from editmeta, `read:jira-work`). The 11 live issues were corrected through the connector. Deployed as 2.3.0.

### 17 Nov: the Bitbucket merge check

Built `apps/bitbucket` (merge check plus a repository settings page) and the Jira side it needs: signed issue data, a `repo` index and the Connect Bitbucket page. Design in `ARCHITECTURE.md` section 2b, setup in `BITBUCKET.md`. 194 tests pass. Both manifests and bundles pass the offline Forge check. Not yet run on a real Bitbucket workspace.

### 24 Nov: re-review sign-off, Rovo skill, drift recorded in Jira

Re-review sign-off, the `auditgate-release-check` Rovo skill and the Marketplace pack were deployed (Jira app and Bitbucket app 2.2.0). Then optional drift write-back: with "Record drift on Jira issues" on and a token that can write, the merge check saves a signed `auditgate-drift` property on each drifted finding's issue. The Jira issue panel shows it only when the signature, audit and finding match, and JQL can search it (`auditgateDriftPr`, `auditgateDriftCommit`, `auditgateDriftAt`). The merge check's verdict never depends on the write. 211 tests pass.

### 25 Nov: the full loop, live

On pull request #1 in auditgate-demo/vault-v2: the merge check blocked on push and recorded drift on 7 Jira issues (KAN-13 to 16, 19, 20, 22; checked with JQL `auditgateDriftPr = 1` through the Atlassian MCP server). C-01 and H-01 to H-03 were marked fixed, a re-review was signed off at `a0ec94d`, the signed issue data picked up the reviewed commit, and the check passed on merge. Rovo agents and the external MCP tools switch aren't available on softalpha-dev, so those stay untested live; the Codegeist team confirmed judges' sites have Rovo. The signing secret field on the Bitbucket settings page is now plain text, because Chrome filled a saved password into it.

### 14 and 15 Dec: Rovo and MCP, live, and a fresh-site judge test

Provisioned a Codegeist development site (`forge site provision`) and followed `JUDGES.md` as a judge would. The install link, import, Check a change and the issue panel all worked. Two guide fixes: the sample report still carried a placeholder commit (now the real one), and the guide never said that the issue panel is opened from the Apps button the first time (now it does). The AuditGate Rovo agent answered "Not safe to ship" correctly but invented the site in its links, so each action now returns the issue URL from Jira's serverInfo and the prompt forbids building links (2.10.0). Forge asked for `app.rovo` metadata, required for rovo:skill and rovo:mcp from 5 Jan 2027; added. External MCP access was turned on under Connected apps > AuditGate > Tools, and Claude called `release-readiness`, `check-drift` and `get-finding` through `mcp.atlassian.com/forge/<app id>` with correct links. Deploys needed Node 24: Forge CLI 16 fails to package on Node 26.

### 15 and 16 Dec: Teamwork Graph, live

Added "Who can unblock this release": for each blocking finding, the Jira assignee and that person's teams from Teamwork Graph (curated `atlassianUserInTeams` query, run as the user, scopes `read:graph:user:atlassian` and `read:graph:team:atlassian`). The new scopes made it a major version, 3.0.0. After the upgrade every action returned "couldn't answer": Forge raised `NEEDS_AUTHENTICATION_ERR`, and our error wrapper swallowed it, so Jira never showed "Allow access". Consent errors now pass through. On the Codegeist site, with C-01 and H-03 assigned to the site owner, the page listed 21 teams, because the dev site puts that account in 21 teams. Correct, but it doesn't help anyone pick a team, so the page, the agent and the MCP tools now list at most five teams, shared teams first, and count the rest. Live result: `get-finding` for H-03 returned owner softalpha, teams payments, Team Pulse, Team Echo, Team Atlas, Team Vault and 16 more; `release-readiness` grouped C-01 and H-03 under payments and listed H-01 and H-02 as unassigned. CI pinned Forge CLI 15.0.0, whose schema doesn't know `app.rovo`, so the Forge job had failed since 14 Dec; it now uses 16.1.0 and notes keys that only Forge's servers check. 226 tests pass, CI is green.

### 16 Dec: who changed it, and Check a deployment

Two items from "What's next". The merge check now names who last changed each drifted audited file, from Bitbucket's commit history with the existing `read:repository` scope ("Last changed: src/TokenVault.sol by Ada Lovelace in a0ec94d."). It shows display names, never emails, and a failed lookup never changes the verdict.

New package `packages/bytecode` compares deployed code with the audited build: immutables and library addresses are masked, compiler metadata is compared apart, and EIP-1167 minimal proxies are recognised. Tests use real solc 0.8.24 output for the demo contracts, including a build with the H-03 fix that must not match. The Jira app stores the build (project admins only) and signs per-contract fingerprints onto the issues; the user pastes `cast code` output, so the Jira app keeps no egress. The Bitbucket app fetches code by address from 7 fixed public RPC hosts and checks it against the signed fingerprints; that permission change made it a major version. Live on 16 Dec (Jira app 3.4.0, Bitbucket app 3.0.0): on the Codegeist site, pasting TokenVault's runtime code gave "This is the audited build" (6 immutables not compared) and the H-03 fix gave "not the audited build", first difference at byte 1,632. softalpha-dev needed `forge install --upgrade` to get off the 2.x major version. From the Bitbucket settings page, USDC on Base came back `different` (1,852 vs 2,318 bytes) and `0x…dEaD` came back `no-code`. On pull request #2 the merge check said "Last changed: src/TokenVault.sol by softalpha in f9e8a83." 261 tests pass. Design in `ARCHITECTURE.md` section 8.

### 16 Dec, evening: Hardhat and the daily check

Two more items from "What's next". The Jira app now takes Hardhat's build-info file as the audited build. Hardhat's per-contract artifact has no immutable positions, so the page refuses it and says which file to use. The fixture is real Hardhat 2.22.17 output for the demo contracts (solc 0.8.24); read from it, TokenVault keeps the same 6 immutables as from Foundry. The Bitbucket app got a daily scheduled trigger that re-checks saved addresses and opens a Jira issue when one isn't the audited build, with no duplicates until the code matches again. No new hosts or scopes, so it shipped as a minor version.

Live on 16 Dec (Jira app 3.6.0, Bitbucket app 3.1.0): on the Codegeist site, the build-info file listed PriceOracle (432 bytes), RewardsDistributor (1,169 bytes, 2 immutables) and TokenVault (2,375 bytes, 6 immutables), and pasting TokenVault's code from it gave "This is the audited build". Checking it against PriceOracle gave "not the audited build" at byte 5, as it should. In Bitbucket, USDC on Base was added to the daily check and **Check these addresses now** opened KAN-23 on softalpha-dev, "Deployed TokenVault is not the audited build (Base)", with the address, audit, result and repository in the description. 274 tests pass. Design in `ARCHITECTURE.md` section 8.

### 16 Dec, night: GitHub and GitLab

The last code item from "What's next". GitHub and GitLab can't run Forge apps, so the gate now also ships as a CI job: one bundled Node file, used as a GitHub Action or a GitLab CI include. It reads the same signed findings from Jira and runs the same gate and drift code as the Bitbucket merge check. The New audit form got a **Code host** field, so issues link to the exact lines on github.com or gitlab.com. The CI job's tests run against a real temporary git repository; on Windows, git made the setup take about 17 seconds, so those tests got a 60-second timeout.

Live on 16 Dec (Jira app 3.7.0): a GitHub copy of the demo repository, softalpha0/vault-v2, with an audit on softalpha-dev created from the New audit form (GitHub, commit f2611e7, KAN-24 to KAN-34). A pull request that changed `src/TokenVault.sol` failed the AuditGate check with "Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03)". On 17 Dec the same check ran on GitLab: a copy at gitlab.com/softalpha/vault-v-2 with its own audit (GitLab, KAN-35 to KAN-45), and a merge request that changed `src/TokenVault.sol`. The `auditgate` job failed with "Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03), 1 audited file changed without re-review (src/TokenVault.sol)", the four Jira keys, who last changed the file and in which commit, and "Compared with f2611e7". The first two pipelines never started: GitLab.com runs pipelines only for verified accounts. 288 tests pass.

### 17 Dec: the demo video

Recorded in 10 clips on the live sites: importing an audit, the GitHub and GitLab checks, Bitbucket, the deployment check, Rovo and Claude over MCP. Cut to 4:44 with ffmpeg. ElevenLabs and HeyGen had no credits left, so the narration is Kokoro, a free model run locally. The first cut had the voice drift away from the screen; the final one places each sentence at the start of the clip it describes and holds the last frame when speech runs longer. Subtitles are burned in. The email address and a Windows file dialog were cut. Published at https://youtu.be/prIDf5uYcbo. Narration in `VIDEO_SCRIPT.md`.

The same evening it was re-cut to 3:33 from the same clips, with new narration: the Bitbucket merge check now comes first, at 1:25, and GitHub and GitLab get one short segment near the end. "Check a change" was dropped to save time. Published at https://youtu.be/YaQvXCeqE2A.
