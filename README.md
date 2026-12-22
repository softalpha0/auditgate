# AuditGate

**Smart contract audit findings become Jira issues, and a merge check in Bitbucket, GitHub or GitLab blocks pull requests that change audited code while serious findings are open.**

[![CI](https://github.com/softalpha0/auditgate/actions/workflows/ci.yml/badge.svg)](https://github.com/softalpha0/auditgate/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Built on Forge for Atlassian Codegeist 2026, category Apps for Specialized Industries.

[Demo video](https://youtu.be/YaQvXCeqE2A) · [Test steps for judges](docs/JUDGES.md) · [Marketplace listing](https://marketplace.atlassian.com/apps/271859879) · [Demo pull request](https://bitbucket.org/auditgate-demo/vault-v2/pull-requests/1)

| 288 tests passing | 11 planted bugs, 5 exploit tests | Merge check failed on a live pull request, then passed after sign-off | 3 products: Jira, Bitbucket, Rovo |
| :---------------: | :------------------------------: | :-------------------------------------------------------------------: | :-------------------------------: |

> "We don't edit any smart contract code without another audit… It's a good tool to have. It doesn't necessarily have to block; the user could decide what should happen if a PR edits audited code."
>
> — Matt, founder of Spicenet

![The AuditGate release gate in Jira: a blocked release with its open Critical and High findings](docs/marketplace/screenshot-1-release-gate.png)

## The problem

A team pays $20k to $200k for an audit and gets a PDF. Someone copies the findings into tickets by hand and misses a few. The code keeps changing after the audit, so the team can ship code the auditor never read. This is audit drift.

Nomad's bridge was audited in June 2022. Two months later it lost about $190 million through code that, according to the auditor, changed after the audit began.

## What it does

AuditGate is two Forge apps: one in Jira, one in Bitbucket. Jira holds the findings. Bitbucket enforces them.

| Feature                      | What happens                                                                                                                                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Import findings**          | Upload a Markdown audit report, Slither JSON or Aderyn JSON. Each finding becomes a Jira issue with severity, priority and a link to the exact lines. Re-importing updates, never duplicates.                                                                              |
| **Track each finding**       | An issue panel shows the status and history: Open, In fix, Fixed (awaiting re-check), Verified, Drifted, Accepted risk. Accepting a risk needs a reason and a named approver.                                                                                              |
| **Check a change**           | Paste `git diff --name-status` on the audit page. It lists the audited files that changed, the findings they touch, and whether the release is blocked.                                                                                                                    |
| **Block the merge**          | A Bitbucket merge check fails while a Critical or High finding is open or drifted, or an audited file changed without a re-review. The message names each finding, its Jira key, and who last changed each audited file.                                                   |
| **Record drift**             | Optionally, the merge check marks affected Jira issues with the pull request and changed files. JQL finds them: `auditgateDriftPr = 1`.                                                                                                                                    |
| **Sign off a re-review**     | A project admin signs off at a specific commit. Fixed findings become Verified, and the gate passes for exactly that commit.                                                                                                                                               |
| **Who can unblock this**     | For a blocked release, each blocker's Jira assignee and their teams from Teamwork Graph, grouped by team.                                                                                                                                                                  |
| **Check a deployment**       | A project admin adds the audited build: Foundry's `out/` files or Hardhat's build-info file. Paste `cast code` output on the audit page, or enter an address in the Bitbucket app, and AuditGate says whether the deployed code is the audited build.                      |
| **Check it every day**       | In the Bitbucket app, save the address. Once a day AuditGate checks it again and opens one Jira issue when the code there isn't the audited build.                                                                                                                         |
| **GitHub and GitLab**        | A CI job for GitHub Actions and GitLab CI runs the same gate as the Bitbucket merge check. It reads the signed findings from Jira, fails the pull request while a Critical or High finding is open or audited code changed without a re-review, and names the Jira issues. |
| **Rovo agent and MCP tools** | Four read-only actions: release readiness, open findings, one finding, and drift. Available to the AuditGate Rovo agent and as `rovo:mcp` tools for Rovo Studio and outside clients.                                                                                       |

![The AuditGate merge check failing on a Bitbucket pull request, naming each finding and its Jira issue](docs/marketplace/screenshot-3-merge-check.png)

On the demo pull request, the merge check said:

> Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03), 1 audited file changed without re-review (src/TokenVault.sol).

After the fixes and a signed re-review, the same check passed on merge.

## Try it

1. Install [AuditGate for Jira](https://developer.atlassian.com/console/install/dc6e5d7c-6f3b-4766-af94-425ef105f7a4?signature=AYABeP9N1I0PHoOKkBdvJQWPZhgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBotNKxLyvp9Uqo9XPMjPVxgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDEGXfNCm%2ByvcXd0ZlgIBEIA7B0dqL8NGa5tlvgi%2B0LO1ZPNUy8VV1My7exrT4JAo4bqRw1Xq25OyE8OFA6pX%2BYSv%2BrhYxe%2BnlmfN0TcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGKBlPlYBd7PCc%2B00etVIhaAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMLsGKG4GMoJzNUf0uAgEQgDvXSTHzusftEU1%2Fxc1h8G12xoybvWP49PgV7HC6T6Uk%2B%2B1yykpE6Z9CnMPD5pAbFtXyp%2F0DUbPklKmmIgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQyqKkk8behv5Fp0hSgBqSUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwvgp3UqfQOepZkyggCARCAO1LcWluC9oJ2CnkT0CgGtGeVJ9kkL3wrrRciufzhMxeIFs0MDeH55KZh132JXagog1NeSxu8%2FgM6KdKWAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKkTrw1mExz%2B8wtnWEqTph3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLi35T5rYapU0iwGGqkQyi8%2BAUlF%2B5lBQ%2FmmkEpG%2FjKhme%2BG3YLqCbmm87aRjEVCucVW7uiSKAo2qAwTVL6lOb0I3o%3D&product=jira).
2. In a Jira project, open the **AuditGate** tab, click **New audit** and upload [`demo/reports/vault-v2-audit.md`](demo/reports/vault-v2-audit.md). It creates 11 issues.
3. Open any issue to see the AuditGate panel. Use **Check a change** on the audit page to see the gate without Bitbucket.
4. Ask Rovo: "Is the latest release safe to ship?"

For the Bitbucket merge check, see [`docs/BITBUCKET.md`](docs/BITBUCKET.md). Full steps are in [`docs/JUDGES.md`](docs/JUDGES.md).

## How it works

```
 Audit report ──► Jira app ──► Jira issues + signed issue properties
 (MD, Slither,     │                    │
  Aderyn)          │                    ▼ read-only API token
                   │            Bitbucket app ──► merge check on every push
                   ▼
   Rovo agent, MCP tools, Teamwork Graph (who owns each blocker)
```

- **One source of truth.** Findings live in Jira. The Bitbucket app reads them with a scoped token that needs only `read:jira-work`.
- **Tamper-evident.** Each issue carries its finding as an indexed issue property signed with HMAC-SHA256. A hand-edited property fails the merge check instead of opening it.
- **Same gate code in both apps.** "Check a change" in Jira and the merge check in Bitbucket run the same package, so they always agree.
- **Least access.** The Jira app has no egress and is eligible for Runs on Atlassian. The Bitbucket app calls `api.atlassian.com` for findings, and 7 fixed public RPC hosts only when a repository admin checks a deployed contract.

More detail in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## What it refuses

Every row is checked by an automated test.

| Attempt                                               | What AuditGate does                                                               |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| Hand-edit a finding's issue property to mark it fixed | The HMAC signature no longer matches, so the merge check fails instead of opening |
| Change an audited file after a risk was accepted      | The finding becomes Drifted and blocks again                                      |
| Change an audited file with no re-review              | Blocked, naming the file and the findings in it                                   |
| Sign off a re-review, then push another commit        | The sign-off covers that exact commit only, so the new commit is checked again    |
| Re-import the same report                             | Nothing is created twice                                                          |
| Accept a risk without a reason or an approver         | Refused                                                                           |
| A non-admin changes the audited build                 | Refused: deployment checks trust the build                                        |
| Hand-edit the build fingerprints on an issue          | The signature no longer matches, so the Bitbucket app ignores that build          |
| Point the deployment check at another RPC host        | Refused: only the 7 hosts in the manifest are reachable                           |
| Add Hardhat's per-contract artifact as the build      | Refused: it doesn't say where immutables sit. The build-info file does            |
| Watch a minimal proxy                                 | Refused, with the implementation address to watch instead                         |
| The daily check finds the same mismatch again         | No second Jira issue until the code matches again                                 |

## Forge modules

| App       | Modules                                                                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Jira      | `jira:projectPage`, `jira:issuePanel`, `jira:entityProperty`, `consumer` (import queue), `rovo:agent`, `action`, `rovo:skill`, `rovo:mcp` |
| Bitbucket | `bitbucket:mergeCheck`, `bitbucket:repoSettingsMenuPage`                                                                                  |

## Project layout

```
apps/
  forge/       Jira app (UI Kit): audit page, issue panel, import queue, Rovo agent, MCP tools
  bitbucket/   Bitbucket app: merge check and repository settings page
packages/      Plain TypeScript, shared by both apps
  core/        Data model and finding lifecycle
  parsers/     Slither JSON, Aderyn JSON, Markdown report -> findings
  drift/       Changed audited files and the findings they affect
  gate/        Findings + drift -> merge check verdict and message
  jira/        Findings -> Jira issue fields, Markdown -> ADF, re-import merging
  bytecode/    Deployed code vs. the audited build (immutables, libraries, metadata, proxies)
skills/        skill.md that teaches an MCP client when to use each tool
scripts/       forge-check.cjs: validate the manifests and bundle both apps offline
demo/
  contracts/   Foundry project with 11 planted bugs; 5 exploit tests prove the worst
  reports/     Real Slither and Aderyn output, plus a Markdown audit report
docs/          Judges' guide, architecture, Bitbucket setup, build log
evidence/      Test output, screenshots and logs
```

## Run it yourself

```bash
corepack enable
pnpm install
pnpm check
```

`pnpm check` runs lint, format check, typecheck and 288 tests. CI also validates and bundles both Forge apps with the Forge CLI, and runs the Foundry exploit tests for the demo contracts.

To deploy your own copy, see [`docs/SETUP.md`](docs/SETUP.md). To use AuditGate on GitHub or GitLab, see [`docs/GITHUB_GITLAB.md`](docs/GITHUB_GITLAB.md).

## Status

Both apps are deployed to production and tested on live sites. The Jira app is submitted to the Atlassian Marketplace and pending review. The build log is in [`docs/BUILD_LOG.md`](docs/BUILD_LOG.md).

Next: checking contracts behind upgradeable (EIP-1967) proxies, and recording drift on Jira issues from GitHub and GitLab.

## License

MIT. See [LICENSE](LICENSE).
