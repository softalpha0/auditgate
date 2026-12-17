# Demo video script

Final video, published 17 Dec: https://youtu.be/prIDf5uYcbo (4:44).

The narration below is what the video says, part by part. The voice is Kokoro (af_heart), generated locally. Subtitles are burned in; the same text is in a separate SRT file. Typing is sped up 2x (2.5x in the Claude part) to keep the video under 4:45. The email address and the Windows file dialog were cut.

## 1. Why AuditGate exists

In August 2022, the Nomad bridge lost about 190 million dollars. The code had been audited. But the code that was attacked had changed after the audit started. We call this audit drift. Today, audit findings live in PDFs and spreadsheets, far from the place where code gets merged. AuditGate fixes that. It's built on Atlassian Forge. It turns an audit report into Jira issues. It blocks a merge while a serious finding is still open, or while audited code changed without a re-review. It works in Bitbucket, GitHub and GitLab. And it checks that the contract you deployed is the code that was audited. Here's how it works.

## 2. Import an audit

A security lead opens AuditGate in a Jira project and creates a new audit. They upload the report, and AuditGate reads eleven findings. They pick the code host, here GitHub, then enter the repository, the exact commit the auditors reviewed, and the files in scope. One click creates the audit and eleven Jira issues. Each one has its severity, and a link to the exact lines at the audited commit. The release gate is already blocked: one Critical and three High findings are open, and the page shows who can unblock them.

## 3. Check a change before the pull request

Here is the same audit for a GitLab repository, with every finding and its Jira issue. A developer can ask what the gate would say before opening a pull request. Paste the changed files. Changing TokenVault would be blocked: four open findings, and one audited file changed without a re-review.

## 4. Findings are Jira issues

Each finding is an ordinary Jira issue, with the description, the recommendation, and labels. Teams assign it and move it like any other work. The location link opens the audited lines, at the audited commit.

## 5. The merge gate: GitHub, GitLab, Bitbucket

Now a developer changes TokenVault, and opens a pull request on GitHub. GitHub and GitLab can't run Forge apps, so AuditGate ships a small CI job that runs the same rules, from the same code. The check fails. The log names the open findings, their Jira issues, and who last changed the audited file. On GitLab, the same job fails the same way, on a merge request. In Bitbucket, AuditGate runs as a native merge check. The gate opens only when the findings are fixed, and someone signs off a re-review of that exact commit. This pull request passed after that.

## 6. After the merge: deployed code

An audit doesn't end at the merge. A project admin adds the audited build, from Foundry or Hardhat. Paste the bytecode that is deployed on chain, and AuditGate compares it with the audited build. This one matches. In Bitbucket, you can check a live address. This TokenVault on Base is not the audited build. Saved addresses are checked every day, and when one stops matching, AuditGate opens a Jira issue.

## 7. Ask Rovo or Claude

Release managers can just ask. The AuditGate Rovo agent answers from the same data: not safe to ship, four Critical or High findings open, with a link to each Jira issue. Ask who owns a finding, and it tells you. The same tools are available over MCP, so Claude can ask too, and it gets the same answer.

## 8. Close

AuditGate. Two Forge apps, one for Jira and one for Bitbucket, plus a CI check for GitHub and GitLab. An audit only protects you if it's the code you ship. AuditGate makes sure it is.
