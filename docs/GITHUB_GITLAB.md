# AuditGate on GitHub and GitLab

The Bitbucket app is a Forge merge check. GitHub and GitLab can't run Forge apps, so AuditGate runs there as a CI job instead. It applies the same rules, from the same code (`packages/gate`, `packages/drift`, `packages/jira`):

- It fails while a Critical or High finding is open or drifted.
- It fails while an audited file changed and nobody signed off a re-review at this commit.
- It reads only finding data signed by the AuditGate Jira app. One bad signature fails the job.
- It names the Jira issues, and who last changed each audited file (git author name, never the email).
- It fails closed: if it can't reach Jira, verify the data or find the audited commit, the job fails and says why.

The job is one file, `apps/ci/auditgate-check.mjs` (about 20 KB, no dependencies). It talks only to `api.atlassian.com`, with the API token you give it, and reads the diff with `git` in the checkout.

## 1. In Jira

1. Open the project, then **AuditGate**, then **New audit**.
2. **Code host**: GitHub or GitLab. **GitHub owner** / **GitLab group**: e.g. `softalpha0` or `acme/contracts`. **Repository**: e.g. `vault-v2`. Source links on the issues then go to github.com or gitlab.com.
3. Upload the report and create the audit.
4. Open **Connect Bitbucket**. It shows the **Jira site ID** and the **signing secret**. The CI job needs both.
5. Create an API token at <https://id.atlassian.com/manage-profile/security/api-tokens>. Reading issues is all the job needs.

## 2a. GitHub Actions

In the repository, **Settings > Secrets and variables > Actions**:

| Kind     | Name                       | Value                          |
| -------- | -------------------------- | ------------------------------ |
| Variable | `AUDITGATE_JIRA_SITE_ID`   | The Jira site ID               |
| Variable | `AUDITGATE_JIRA_EMAIL`     | Your Atlassian account's email |
| Secret   | `AUDITGATE_JIRA_TOKEN`     | The API token                  |
| Secret   | `AUDITGATE_SIGNING_SECRET` | The signing secret from Jira   |

Add `.github/workflows/auditgate.yml`:

```yaml
name: AuditGate
on: pull_request

jobs:
  auditgate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0 # the audited commit must be in the checkout
      - uses: softalpha0/auditgate/apps/ci@main
        with:
          jira-site-id: ${{ vars.AUDITGATE_JIRA_SITE_ID }}
          jira-email: ${{ vars.AUDITGATE_JIRA_EMAIL }}
          jira-token: ${{ secrets.AUDITGATE_JIRA_TOKEN }}
          signing-secret: ${{ secrets.AUDITGATE_SIGNING_SECRET }}
```

The result shows in the job log, in the run summary and as an annotation on the pull request. To block merging, add the `auditgate` job as a required status check: **Settings > Rules > Rulesets** (or **Branches > Branch protection rules**) for `main`.

It checks the pull request's own head commit, not the merge commit GitHub builds, so a re-review signed off at that commit in Jira opens the gate.

Pull requests from forks don't get secrets, so the job fails there with a message saying what's missing. That is the safe direction.

## 2b. GitLab CI

In the project, **Settings > CI/CD > Variables**, add `AUDITGATE_JIRA_SITE_ID`, `AUDITGATE_JIRA_EMAIL`, `AUDITGATE_JIRA_TOKEN` and `AUDITGATE_SIGNING_SECRET`. Mark the token and the secret **Masked**.

In `.gitlab-ci.yml`:

```yaml
include:
  - remote: https://raw.githubusercontent.com/softalpha0/auditgate/main/apps/ci/gitlab-ci.yml
```

That adds an `auditgate` job to merge request pipelines (image `node:24`, `GIT_DEPTH: 0`). To block merging, turn on **Settings > Merge requests > Pipelines must succeed**. To pin a version, set `AUDITGATE_VERSION` to a commit of this repository.

## Settings

GitHub reads the action inputs; everywhere else the job reads these variables:

| Variable                   | Needed | Default                                                          |
| -------------------------- | ------ | ---------------------------------------------------------------- |
| `AUDITGATE_JIRA_SITE_ID`   | yes    |                                                                  |
| `AUDITGATE_JIRA_EMAIL`     | yes    |                                                                  |
| `AUDITGATE_JIRA_TOKEN`     | yes    |                                                                  |
| `AUDITGATE_SIGNING_SECRET` | yes    |                                                                  |
| `AUDITGATE_REPO`           | no     | `GITHUB_REPOSITORY` or `CI_PROJECT_PATH`, lowercase              |
| `AUDITGATE_HEAD`           | no     | The pull request's head commit, `CI_COMMIT_SHA`, then `git HEAD` |

Any other CI system works too: check out the full history, set the variables, and run `node auditgate-check.mjs`. Exit code 0 means the gate passed, 1 means blocked or couldn't check.

## What it doesn't do (yet)

- Nothing, on a new gitlab.com account, until the account is verified: GitLab.com fails pipelines from unverified accounts before any job starts. Verify at <https://gitlab.com/-/identity_verification>, then run the merge request's pipeline again.

- Record drift on the Jira issues. The Bitbucket app can; the CI job only reads.
- Run on GitHub Enterprise Server or self-managed GitLab with source links to them: the job itself works there, but source links on the issues point to github.com and gitlab.com.
