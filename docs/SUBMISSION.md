# Devpost submission

Rewritten 20 Nov 2026 and updated 25 Nov from what runs on softalpha-dev and the auditgate-demo Bitbucket workspace. Every section is ready to paste. Updated 15 Dec with the video, both install links and the Marketplace submission, 16 Dec with Teamwork Graph, and 17 Dec with the final video, the live GitHub, GitLab and deployment results, and a tagline and Inspiration built around the Codegeist theme. No placeholders remain. Facts about Nomad come from `RESEARCH.md`.

## Project name

AuditGate

## Tagline (Devpost "elevator pitch", 200 characters max)

AuditGate gives smart contract teams the context to ship with confidence: which audited code changed, which audit findings block the release, and who in the Teamwork Graph can unblock it.

## Category and bonus prizes

- Category: Apps for Specialized Industries (finance and Web3)
- Bonus prize: Best Marketplace published app. The Devpost form takes one pick. AuditGate also meets the rules for Best Agents, Best app with Atlassian MCP and Best Teamwork Graph integration, and the write-ups for all four are below.

## Inspiration

Codegeist asks for apps that give teams the context to ship with confidence. For a smart contract team, that context is three answers before every release: which audited code changed, which audit findings still block the release, and who can unblock them. Today those answers sit in a PDF, a diff and someone's memory. AuditGate answers all three where the team already works: in Jira, in the merge check, and from the Teamwork Graph.

The cost of a wrong answer is real. Nomad's token bridge was audited in June 2022. Two months later it lost about $190 million through code that, according to the auditor, was changed after the audit began (Zellic, Quantstamp).

This gap has a name: audit drift. The code that ships is not the code that was reviewed. An audit arrives as a PDF. Someone copies the findings into tickets by hand. The code keeps changing. A fix review checks that the findings were fixed. Nobody checks what else changed in the audited files before release.

We wanted the audit to stay attached to the code until release, inside the tools teams already use to ship.

## What it does

AuditGate is two Forge apps that work together: one in Jira, one in Bitbucket.

1. **Import.** Upload a Markdown audit report, Slither JSON or Aderyn JSON. Each finding becomes a Jira issue with its severity, priority, description, recommendation and a link to the exact lines at the audited commit. Re-importing a newer report updates the existing issues instead of duplicating them.
2. **Track.** Each issue has an AuditGate panel with the finding's status and history: Open, In fix, Fixed (awaiting re-check), Verified, Drifted, Accepted risk. Accepting a risk needs a written reason and a named approver.
3. **Check a change.** Paste the output of `git diff --name-status` into the AuditGate tab. It lists which audited files changed since the audited commit, which findings they touch, and whether the release would be blocked.
4. **Block the merge.** The Bitbucket merge check runs on every push to a pull request and on merge. It reads the repository's findings from Jira and compares the pull request with the audited commit. It fails while a Critical or High finding is open or drifted, or while an audited file changed without a re-review. The message names every blocking finding and its Jira issue. On a real pull request it said:

   > Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03), 1 audited file changed without re-review (src/TokenVault.sol). Jira: C-01 KAN-12, H-01 KAN-13, H-02 KAN-14, H-03 KAN-15. Compared with 16b9a19 ("Vault v2 audit").

5. **Record drift in Jira.** Optionally, the merge check marks each affected finding's Jira issue with the pull request, commit and changed files. The issue panel shows "A pull request changed this finding's code", and JQL finds them all: `auditgateDriftPr = 1`.
6. **Clear the gate.** A project admin signs off a re-review at a specific commit, normally the head of the pull request. Findings marked fixed become Verified, and the merge check passes for exactly that commit if no Critical or High finding is still open. The next commit that touches audited code needs a new sign-off. On the same pull request, after sign-off, the check said:

   > AuditGate: no open Critical or High findings. Changes up to a0ec94d were signed off in a re-review. Compared with 16b9a19 ("Vault v2 audit").

7. **Rovo agent.** An AuditGate agent with four read-only actions: release readiness, open findings, one finding's details and history, and drift for a list of changed files. It answers only from action results and cites Jira keys.
8. **MCP tools.** The same four actions are exposed as `rovo:mcp` tools for Rovo Studio agents and outside MCP clients, with an open-source `skill.md` that teaches an agent when to use them.
9. **Who can unblock this.** For a blocked release, the audit page lists each blocking finding's Jira assignee and the teams that person belongs to in Teamwork Graph, grouped by team, so a release manager knows whom to ask. The release-readiness action returns the same owners to the Rovo agent and MCP clients.

10. **Who changed it.** When the merge check blocks on drift, it names who last changed each audited file and in which commit, for up to three files, so the reviewer knows whom to ask.
11. **Check a deployment.** A project admin adds the audited build: Foundry's `out/` files, or Hardhat's build-info file, which lists every contract and where its immutables sit. Anyone on the project can paste `cast code` output on the audit page; in the Bitbucket app a repository admin enters a network and an address instead. AuditGate says whether the deployed code is the audited build. It ignores values set in the constructor and compiler metadata, and recognises minimal proxies.
12. **Check it every day.** In the Bitbucket app, a repository admin saves the address. Once a day a Forge scheduled trigger reads the code again. When it isn't the audited build, AuditGate opens one Jira issue in the audit's project, with the address, the audit and the result, and opens no other until the code matches again. Then it comments on that issue.
13. **GitHub and GitLab.** The same gate runs as a GitHub Action or a GitLab CI job: one bundled Node file with no dependencies. It reads the signed findings from Jira with an API token, runs `git diff` against the audited commit, and fails the pull request while a Critical or High finding is open or audited code changed without a re-review. On the New audit form, pick GitHub or GitLab as the code host and the issues link to the exact lines there.

## How we built it

- **Two Forge apps**, because one Forge app can't span Jira and Bitbucket. The Jira app uses `jira:projectPage`, `jira:issuePanel`, `jira:entityProperty`, a queue `consumer`, `rovo:agent`, `action` and `rovo:mcp`. The Bitbucket app uses `bitbucket:mergeCheck`, `bitbucket:repoSettingsMenuPage` and a `scheduledTrigger` for the daily deployment check.
- **Shared logic in plain TypeScript packages:** report parsers, drift, the gate, the Jira mapping, and bytecode comparison. Both apps and the GitHub/GitLab job run the same gate code, so "Check a change" in Jira, the merge check in Bitbucket and the CI job always agree. 288 tests, run against real Slither and Aderyn output and real Foundry and Hardhat builds from a demo repo with 11 planted bugs. Five exploit tests prove the worst of them, including C-01 and H-01.
- **Imports run on a Forge queue.** Up to 50 issues per bulk call, ordered by severity so C-01 gets the first issue number. Retries are safe: before creating anything, the job adopts issues Jira already created.
- **Signed finding data.** The Bitbucket app can only read Jira, not the Jira app's storage, so each issue carries its finding as an indexed issue property. Anyone who can edit an issue can edit its properties, so the Jira app signs each one with HMAC-SHA256. The merge check fails if any signature doesn't match. Editing an issue property by hand can't open the gate.
- **Least access.** The Jira app has no egress and qualifies for Runs on Atlassian: to check a deployment there, the user pastes the code. The Bitbucket app calls `api.atlassian.com` with a scoped API token, and 7 fixed public RPC hosts, one per supported network, sending only the contract address. The token needs `read:jira-work`, plus `write:jira-work` only if an admin turns on recording drift or watches a deployed address. Its only writes to Jira are a signed `auditgate-drift` property and the deployment issue.
- CI validates both manifests and bundles both apps with the Forge CLI's own tooling on every push.

## Challenges we ran into

- **One product, two apps.** Forge apps can't span Jira and Bitbucket or share storage. We made Jira the single source of truth and had the Bitbucket app read it over the REST API with a read-only token.
- **Trusting data anyone can edit.** Issue properties are editable by any user with edit rights. Signing them, and failing the check on any bad signature, closed that hole.
- **Measuring "fixed" against the right commit.** Every fix changes an audited file, so measured from the audit commit, a fix always looks like drift. A fixed finding counts as Verified only after someone confirms it, and AuditGate blocks unreviewed changes to audited files on purpose.
- **Comparing deployed code fairly.** Deployed code differs from the compiled build wherever the constructor set an immutable value, and in the compiler metadata at the end. AuditGate reads the immutable positions from the build, masks them, and compares the metadata separately. Hardhat's per-contract artifact has no immutable positions, so AuditGate takes Hardhat's build-info file instead and says so when given the wrong one.
- **Jira projects differ.** On our team-managed test project, Priority was missing from both the create screen and the edit metadata, yet Jira accepted it on edit. We found this by checking the live issues through the Atlassian MCP server, then fixed the import to set priority after creating and to fall back to Jira's standard priorities.
- **Platform details that only show up live.** Forge's `route` helper rejects `..` inside a parameter, which Bitbucket's diff API needs. A settings page resolver gets the workspace and repository IDs but not the page URL. Hard blocking needs Bitbucket Premium; on other plans the check shows a fail but can't stop the merge. On GitLab.com, pipelines from unverified accounts fail before any job runs.

## Accomplishments that we're proud of

- The full loop on a real pull request: blocked by findings that live in Jira, drift recorded on 7 Jira issues, four findings fixed, a re-review signed off at the exact commit, and the same check passing on merge.
- The same gate failing the same way on a real GitHub pull request and a real GitLab merge request, from findings in Jira.
- A contract on Base caught as not the audited build (1,852 bytes deployed, 2,318 audited), with a Jira issue, KAN-23, opened by the daily check.
- The gate sits where teams already work. Nobody has to open a new tool or remember to ask a chat window before merging.
- A tamper-evident link between two Forge apps. The Bitbucket app can't change findings; its only writes are an optional signed drift record and the deployment issue.
- The Rovo agent and the MCP tools, tested live on a fresh Codegeist development site, with the Jira app flagged as eligible for Runs on Atlassian.
- The Jira app submitted to the Atlassian Marketplace as a free Cloud app.
- 288 automated tests, and CI that builds both Forge apps with the Forge CLI's own tooling.

## What we learned

- Forge's Bitbucket support is strong enough for a real release gate: merge check triggers, repository settings pages, scheduled triggers and encrypted storage.
- Keeping the rules in plain packages paid off. GitHub and GitLab support took a small CI wrapper, not a second implementation.- Test on a real site early. Several problems, the hidden Priority field, the settings page context and GitLab's account check, only showed up live, and each was found and fixed the same day.
- The Atlassian MCP server is a good debugging tool. It let us read issue properties and edit metadata directly, without screenshots.

## What's next

- Checking contracts behind upgradeable (EIP-1967) proxies, not only minimal proxies.
- Linking the deployment issue to the findings in the contract that changed.
- Recording drift on Jira issues from GitHub and GitLab, as the Bitbucket app does.

## How it meets the main technology requirement

AuditGate is built entirely on Forge. The Jira app adds a project page (`jira:projectPage`), an issue panel (`jira:issuePanel`), searchable finding data (`jira:entityProperty`), a background import queue (`consumer`), a Rovo agent with four actions (`rovo:agent`, `action`), the same actions as MCP tools (`rovo:mcp`), and Teamwork Graph reads that show which teams own the findings blocking a release. The Bitbucket app adds a custom merge check (`bitbucket:mergeCheck`), a repository settings page (`bitbucket:repoSettingsMenuPage`) and a daily deployment check (`scheduledTrigger`). Both use UI Kit and Forge storage. GitHub and GitLab can't run Forge apps, so for them the same gate code ships as a CI job that reads the Jira app's signed data through the Jira REST API.

## Bonus prize write-ups

**Best Agents.** The app ships a `rovo:agent`, four `action` modules and a `rovo:skill` (`auditgate-release-check`) that tells the agent which action to use and how to read its results. The AuditGate agent answers release questions from live data: "Is the latest release safe to ship?", "Summarize open audit findings by severity", "What changed since the audit?", "Who owns H-03?". Its four actions are read-only, check that the user can browse the project before answering, and return small, plain results. The prompt tells the agent to answer only from action results, to cite Jira keys, and never to call a finding Verified. When a question needs the list of changed files, the agent asks for it and gives the exact `git diff` command. We tested it on a fresh Codegeist development site: asked "Is the latest release safe to ship?", it answered "Not safe to ship: 4 Critical or High findings are open" and linked each blocking finding to its issue. Each action returns the issue's real URL, and the prompt forbids building links, after an early run invented a site address.

**Best app with Atlassian MCP.** The four actions are exposed through `rovo:mcp`, so Rovo Studio agents and outside MCP clients can ask the same questions. The repository includes `skills/auditgate/SKILL.md`, which tells an agent when to call each tool. We connected the tools to Claude as a custom connector (`https://mcp.atlassian.com/forge/<app id>`) on the same development site: `release-readiness`, `check-drift` and `get-finding` all answered from live Jira data. We also used the Atlassian MCP server during the build, to read issue properties and edit metadata on the live site. That is how we found and fixed the priority bug.

**Best Teamwork Graph integration.** AuditGate consumes the Teamwork Graph API to answer the question every blocked release raises: who can unblock this? For each blocking Critical or High finding it takes the Jira assignee, then reads that person's teams with the curated `atlassianUserInTeams` query, batched for up to 10 people in one request. The audit page groups the blockers by team ("payments: C-01, H-03"), and the release-readiness action returns the same owners, so the Rovo agent and MCP clients can answer "Who owns H-03?" with a team, not just a name. It is read-only and runs as the current user (`read:graph:user:atlassian`, `read:graph:team:atlassian`), so people only see teams they are allowed to see. When the graph has no teams for someone, or an admin hasn't granted the scopes yet, the page says so instead of showing an empty list. When someone is in many teams, it lists five, shared teams first, and counts the rest. Tested live on a fresh Codegeist site: asked "Who owns H-03?", the get-finding action answered softalpha, in payments and four other teams, plus 16 more. Release readiness grouped C-01 and H-03 under payments and flagged H-01 and H-02 as unassigned.

**Best Marketplace published app.** The Jira app is submitted to the Atlassian Marketplace as a free Cloud app from the softalpha0 vendor: https://marketplace.atlassian.com/apps/271859879. It was submitted for listing on 15 Dec 2026, which the rules accept for this prize, with the listing or review-ticket link. The listed copy is a separate Forge app, so the judges' install link above keeps working.

## Installation and testing

Short version of `docs/JUDGES.md` and `docs/BITBUCKET.md`:

There are two install links, because one Forge app can't run in both Jira and Bitbucket.

1. Install AuditGate in Jira with the first link below.
2. In a Jira project, open the AuditGate tab, click New audit and upload `demo/reports/vault-v2-audit.md` from the repository. It creates 11 issues.
3. Open any issue to see the AuditGate panel. Use "Check a change" on the audit page to see the gate without Bitbucket.
4. For the merge check, install AuditGate for Bitbucket on a shared workspace with the second link, then follow `docs/BITBUCKET.md`. On Premium, set the check to Required so it blocks the merge.
5. For the MCP tools, turn them on under Apps > Sites > your site > Connected apps > AuditGate.

Pull request #1 in the public demo repo shows both results without any setup: blocked on push, passed on merge after sign-off.

## Links

- Video: https://youtu.be/YaQvXCeqE2A
- Repository: https://github.com/softalpha0/auditgate
- Install link (Jira): https://developer.atlassian.com/console/install/dc6e5d7c-6f3b-4766-af94-425ef105f7a4?signature=AYABeP9N1I0PHoOKkBdvJQWPZhgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBotNKxLyvp9Uqo9XPMjPVxgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDEGXfNCm%2ByvcXd0ZlgIBEIA7B0dqL8NGa5tlvgi%2B0LO1ZPNUy8VV1My7exrT4JAo4bqRw1Xq25OyE8OFA6pX%2BYSv%2BrhYxe%2BnlmfN0TcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGKBlPlYBd7PCc%2B00etVIhaAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMLsGKG4GMoJzNUf0uAgEQgDvXSTHzusftEU1%2Fxc1h8G12xoybvWP49PgV7HC6T6Uk%2B%2B1yykpE6Z9CnMPD5pAbFtXyp%2F0DUbPklKmmIgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQyqKkk8behv5Fp0hSgBqSUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwvgp3UqfQOepZkyggCARCAO1LcWluC9oJ2CnkT0CgGtGeVJ9kkL3wrrRciufzhMxeIFs0MDeH55KZh132JXagog1NeSxu8%2FgM6KdKWAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKkTrw1mExz%2B8wtnWEqTph3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLi35T5rYapU0iwGGqkQyi8%2BAUlF%2B5lBQ%2FmmkEpG%2FjKhme%2BG3YLqCbmm87aRjEVCucVW7uiSKAo2qAwTVL6lOb0I3o%3D&product=jira
- Install link (Bitbucket): https://developer.atlassian.com/console/install/8c28da68-7ae4-4c36-ac6f-1499fee85676?signature=AYABeAp8p3C3ClRgJ1wiF3WtEegAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBd6TX7j%2BfeNuKzSA%2BT4dY4QAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDCK6pC0FDeOegsM0ZQIBEIA7nLK6X%2B8HYv4HTwaG33QAn8rLg0bqGkWUStHagcReDbha1gUYr7gIf8F8wlj2KFS2X14kSpBi0eiIfi8AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHXEubTzoCVjm25sxVbjJ7jAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMEuoTyJ1JqkQoAc1RAgEQgDtXdW3wA1E3TL%2FmvXVhofkH1m%2BnjimvTmqbY1PbKvoqMsAY3%2BeT4cQWVQ0OkfCquwBGRU8g8r%2FDMSEXjgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAeC1xRqLcn88V44JIfUuNq4AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzp%2BqUB4QtfZ5n6iLYCARCAO0LCRrY8RZ%2FEBmzz3xe%2FJpoC%2BMf%2FpLbgknCs46dKN4259hH9om00WkBo9wyn04KjNrSir4sNCEKk4Yh8AgAAAAAMAAAQAAAAAAAAAAAAAAAAAKuialsqoj1SdFGmyschWnP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADI2mO7j2EOANohpg8pjxGPls%2FuV9avqEkMkZiCLabd2Slelhb8Q8BKEDwOv3LOrcF6ysHh%2F4QYCaRJ6WBrbEa0mx0I%3D&product=bitbucket
- Marketplace: https://marketplace.atlassian.com/apps/271859879 (submitted for listing 15 Dec 2026)

## Built with

forge, jira, bitbucket, rovo, mcp, typescript, react, ui-kit, node.js, solidity, foundry, hardhat, slither, aderyn, github-actions, gitlab-ci

## AI use

Built with Claude Code as a coding assistant. Every change was reviewed, tested and deployed by the author. The tests and CI are in the repository.
