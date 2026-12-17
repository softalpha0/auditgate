# Testing AuditGate (for judges)

About 10 minutes for Jira, 15 more for Bitbucket. You need a Jira Cloud site where you're an admin. Sections 1 to 5 work on any site. Section 6 needs a Bitbucket workspace, and section 7 needs Rovo, which your test sites have.

AuditGate is two Forge apps, because one Forge app can't run in both Jira and Bitbucket: **AuditGate** for Jira and **AuditGate for Bitbucket**. Both install links are in the Devpost submission.

## 1. Install

1. Open the install link: [**Install AuditGate for Jira**](https://developer.atlassian.com/console/install/dc6e5d7c-6f3b-4766-af94-425ef105f7a4?signature=AYABeP9N1I0PHoOKkBdvJQWPZhgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBotNKxLyvp9Uqo9XPMjPVxgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDEGXfNCm%2ByvcXd0ZlgIBEIA7B0dqL8NGa5tlvgi%2B0LO1ZPNUy8VV1My7exrT4JAo4bqRw1Xq25OyE8OFA6pX%2BYSv%2BrhYxe%2BnlmfN0TcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGKBlPlYBd7PCc%2B00etVIhaAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMLsGKG4GMoJzNUf0uAgEQgDvXSTHzusftEU1%2Fxc1h8G12xoybvWP49PgV7HC6T6Uk%2B%2B1yykpE6Z9CnMPD5pAbFtXyp%2F0DUbPklKmmIgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQyqKkk8behv5Fp0hSgBqSUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwvgp3UqfQOepZkyggCARCAO1LcWluC9oJ2CnkT0CgGtGeVJ9kkL3wrrRciufzhMxeIFs0MDeH55KZh132JXagog1NeSxu8%2FgM6KdKWAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKkTrw1mExz%2B8wtnWEqTph3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLi35T5rYapU0iwGGqkQyi8%2BAUlF%2B5lBQ%2FmmkEpG%2FjKhme%2BG3YLqCbmm87aRjEVCucVW7uiSKAo2qAwTVL6lOb0I3o%3D&product=jira)
2. Choose your site and **Jira**, then approve the permissions. AuditGate asks to read and create issues in projects you use it in, and to store its own data in Forge storage. It sends nothing outside your Atlassian site.

## 2. Create a project and import an audit

1. In Jira, create a project. Any template works. Example: name `Vault`, key `VAULT`.
2. Open the project and click **AuditGate** in the project navigation (or under **Apps**).
3. Click **New audit**.
4. Download the sample audit report: <https://raw.githubusercontent.com/softalpha0/auditgate/main/demo/reports/vault-v2-audit.md> (right-click, **Save as**). Upload it with the file picker, or open it, copy everything and use **Paste the report instead**.
5. You'll see "11 findings found" with the count by severity. Nothing has been created yet.
6. Fill in:
   - Bitbucket workspace: `auditgate-demo`
   - Repository: `vault-v2`
   - Audited commit: `16b9a19b8abb41043380cdb80719b67e949b7aa1` (the real commit in the public demo repo, so the source links on each issue open the audited lines)
   - Leave the scope and the toggle as they are.
7. Click **Create audit and 11 issues**. Within about 20 seconds the page shows all 11 issues, and the gate says **blocked**, because 1 Critical and 3 High findings are open.

## 3. Open a finding

Open any issue, for example `[C-01] Anyone can set the oracle price`. The first time, click the **Apps** button under the issue title (the hexagon icon), then **AuditGate finding**. The panel then stays on the issue. It shows:

- severity, status and where the finding came from;
- a link to the exact lines at the audited commit;
- the recommendation;
- status actions: **Start fix**, **Mark as fixed**, **Accept risk** (needs a reason and an approver);
- full history.

Try **Start fix**, then **Mark as fixed**. Go back to the audit page: the gate message now says that finding is awaiting re-check.

## 4. Check a change (the drift check)

This shows what the release gate would say about a pull request, without setting up Bitbucket.

1. On the audit page, find **Check a change**.
2. Paste:

   ```
   M	src/RewardsDistributor.sol
   M	README.md
   ```

3. Click **Check**. AuditGate reports that `src/RewardsDistributor.sol` was in the audit scope and changed, names the findings in it (M-02, M-03, L-01), says `README.md` is out of scope, and blocks the release: an audited file changed without re-review.
   The **Fill in an example** button pastes these two lines for you.
4. Try a file with an accepted or verified Critical or High finding in it, such as `src/PriceOracle.sol` after accepting C-01's risk. The finding counts as **drifted**, because the code the risk was accepted for has changed.

## 4a. Check a deployment

1. Clone the repo. The demo build's Foundry artifacts are in `packages/bytecode/test/fixtures/`.
2. On the audit page, under **Check a deployment**, add `TokenVault.json` and `PriceOracle.json` (you need to be a project admin) and click **Add**. The table lists both, with their size and the values set at deploy.
3. Pick **TokenVault** and paste the contents of `deployedBytecode.object` from `TokenVault.json`. Click **Check**: "This is the audited build".
4. Paste `deployedBytecode.object` from `TokenVault.changed.json` (the H-03 fix) instead: "This is not the audited build", with the first differing byte.

**Hardhat.** Add `packages/bytecode/test/fixtures/hardhat/build-info.json` instead. The page lists PriceOracle, RewardsDistributor and TokenVault, ticked. Pick TokenVault and paste `output.contracts["contracts/TokenVault.sol"].TokenVault.evm.deployedBytecode.object` from that file, with `0x` in front: "This is the audited build", 2,375 bytes, 6 immutables not compared.

In the Bitbucket app, **Repository settings** > **AuditGate** has **Check a deployed contract**: pick a contract, a network and an address, and AuditGate reads the code from a public RPC node.

**Daily check.** After a check, click **Check this address every day**, then **Check these addresses now** to run the daily job at once. With TokenVault, Base and `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (USDC, so it can't match), AuditGate opened KAN-23, "Deployed TokenVault is not the audited build (Base)". Running it again opens no second issue.

## 5. Re-import

Upload the same report again under **Re-import the report**. AuditGate reports "Nothing changed since the last import" and creates no duplicates. Edit one finding's title in the file and re-import: only that issue updates.

## 6. The Bitbucket merge check

**See it without setting anything up.** Pull request #1 in the demo repo went through the whole loop on 24 and 25 November 2026: <https://bitbucket.org/auditgate-demo/vault-v2/pull-requests/1>. In the right sidebar, click each **AuditGate** result.

1. On each push, the check failed:

   > Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03), 1 audited file changed without re-review (src/TokenVault.sol). Jira: C-01 KAN-12, H-01 KAN-13, H-02 KAN-14, H-03 KAN-15. Compared with 16b9a19 ("Vault v2 audit").

2. The check also recorded the drift on the 7 affected Jira issues. Their AuditGate panel said "A pull request changed this finding's code", with the pull request and commit.
3. The four serious findings were marked fixed in Jira, and a project admin signed off a re-review at the pull request's head commit, `a0ec94d`.
4. On merge, the check passed:

   > AuditGate: no open Critical or High findings. Changes up to a0ec94d were signed off in a re-review. Compared with 16b9a19 ("Vault v2 audit").

Our workspace is on the Free plan, so Bitbucket labels the check "recommended". On a Premium workspace with the check set to **Required**, the first result blocks the Merge button.

**Run it yourself.** [Install AuditGate for Bitbucket](https://developer.atlassian.com/console/install/8c28da68-7ae4-4c36-ac6f-1499fee85676?signature=AYABeAp8p3C3ClRgJ1wiF3WtEegAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBd6TX7j%2BfeNuKzSA%2BT4dY4QAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDCK6pC0FDeOegsM0ZQIBEIA7nLK6X%2B8HYv4HTwaG33QAn8rLg0bqGkWUStHagcReDbha1gUYr7gIf8F8wlj2KFS2X14kSpBi0eiIfi8AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHXEubTzoCVjm25sxVbjJ7jAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMEuoTyJ1JqkQoAc1RAgEQgDtXdW3wA1E3TL%2FmvXVhofkH1m%2BnjimvTmqbY1PbKvoqMsAY3%2BeT4cQWVQ0OkfCquwBGRU8g8r%2FDMSEXjgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAeC1xRqLcn88V44JIfUuNq4AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzp%2BqUB4QtfZ5n6iLYCARCAO0LCRrY8RZ%2FEBmzz3xe%2FJpoC%2BMf%2FpLbgknCs46dKN4259hH9om00WkBo9wyn04KjNrSir4sNCEKk4Yh8AgAAAAAMAAAQAAAAAAAAAAAAAAAAAKuialsqoj1SdFGmyschWnP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADI2mO7j2EOANohpg8pjxGPls%2FuV9avqEkMkZiCLabd2Slelhb8Q8BKEDwOv3LOrcF6ysHh%2F4QYCaRJ6WBrbEa0mx0I%3D&product=bitbucket) on a shared (team) workspace and follow [`BITBUCKET.md`](BITBUCKET.md), about 15 minutes. In short:

1. Push the demo contracts to a repo and create the audit in Jira with that commit.
2. In Jira, AuditGate tab, click **Connect Bitbucket** and copy the site ID and signing secret.
3. In the repo, **Repository settings** > **AuditGate**: paste them with your email and an API token that has only `read:jira-work`, then **Check and save**.
4. Turn on **Custom merge checks** for the workspace and add the AuditGate check to the repo. On Premium, tick **Required** so a failing check blocks the merge.
5. Open a pull request that edits `src/TokenVault.sol`. The check fails and names the blocking findings.

By default the Bitbucket app reads Jira and never writes to it. To see drift recorded on the issues, tick **Record drift on Jira issues** in the settings and use a token that also has `write:jira-work`; after the next push to the pull request, open KAN-14 and the AuditGate panel shows the pull request and commit. It rejects finding data that has been edited by hand, because the Jira app signs it.

**Clear the gate.** In Jira, move C-01 and H-01 to H-03 to **Mark as fixed** (or accept a risk with a reason and an approver). Then, on the audit page, use **Re-review sign-off** with the pull request's head commit (in Bitbucket, the PR's latest commit, all 40 characters) and a note. Those findings become Verified. Push any small commit to the pull request, or click **Merge** to re-run the check: it passes for the signed-off commit and says the changes were signed off in a re-review.

## 6a. GitHub Actions and GitLab CI

See it without setting anything up: pull request #1 in <https://github.com/softalpha0/vault-v2/pull/1> changes `src/TokenVault.sol`. Open **Checks**, then **AuditGate / auditgate**. The job failed with "Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03)", read from the Jira audit on softalpha-dev (KAN-24 to KAN-34).

The same check on GitLab: merge request !1 in <https://gitlab.com/softalpha/vault-v-2/-/merge_requests/1>. Open **Pipelines**, then the latest pipeline and the **auditgate** job. It failed with "Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03), 1 audited file changed without re-review (src/TokenVault.sol)", read from a second Jira audit with GitLab as the code host (KAN-35 to KAN-45, whose source links go to gitlab.com).

To run it yourself, follow [`GITHUB_GITLAB.md`](GITHUB_GITLAB.md): pick GitHub as the code host on the New audit form, add two variables and two secrets to the repository, and add one workflow file. About 10 minutes.

## 7. Rovo agent and MCP tools

These need Rovo. We tested both on a fresh Codegeist development site (`forge site provision`) on 14 and 15 December 2026, following this guide.

**Rovo agent.** Click **Ask Rovo**, pick the **AuditGate** agent and try a conversation starter: "Is the latest release safe to ship?", "Summarize open audit findings by severity" or "Who owns H-03?". The agent answers only from its four read-only actions and cites Jira keys. For "What changed since the audit?" it asks for the changed files and gives the `git diff` command. On our test site it answered: "Not safe to ship: 4 Critical or High findings are open", then listed C-01 and H-01 to H-03, each linked to its issue.

**MCP tools.** External MCP access is off by default.

1. In Atlassian Administration, go to **Apps > Sites > your site > Connected apps > AuditGate > View app details**. At the bottom of **Details**, under **Tools**, turn on **Expose tools to MCP-compatible apps**.
2. Add `https://mcp.atlassian.com/forge/dc6e5d7c-6f3b-4766-af94-425ef105f7a4` as a remote MCP server in your client (Claude, Claude Code, Cursor and others), and approve access for your site.
3. Ask the same questions. `skills/auditgate/SKILL.md` in the repository tells an agent when to use each tool. We connected it to Claude as a custom connector; `release-readiness`, `check-drift` and `get-finding` all answered with the site's real issue links.

## Known limitations

- In Bitbucket, a custom merge check can block a merge only on the Premium plan, with the check set to Required. On Free and Standard it runs and shows the full result, but Bitbucket doesn't stop the merge.
- The Rovo agent and MCP tools need a site with Rovo. Developer sites from go.atlassian.com/cloud-dev don't have it; Codegeist development sites do.
- The check runs on new pushes to a pull request and on merge. A pull request opened from a branch that already existed gets its first result on the next push or merge attempt.
- Each new commit that touches audited code needs its own re-review sign-off. That is deliberate: a sign-off covers exactly the code someone reviewed.
- Supported report formats: Markdown in the template at `demo/reports/TEMPLATE.md`, Slither JSON, and Aderyn JSON. No PDF import.
