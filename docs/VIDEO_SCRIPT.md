# Demo video script

Final cut, 3:33, published at https://youtu.be/YaQvXCeqE2A. Re-cut on 17 Dec from the same 10 recordings. It puts the Bitbucket merge check first (it starts at 1:25) and gives GitHub and GitLab one short segment near the end. The earlier 4:44 cut is at https://youtu.be/prIDf5uYcbo.

The narration below is what the video says, part by part. The voice is Kokoro (af_heart), generated locally. Subtitles are burned in; the same text is in a separate SRT file. Typing is sped up (up to 5x in the Rovo and Claude parts) to keep the video short. The email address and the Windows file dialog were cut.

## 1. Why AuditGate exists (0:00)

In August 2022, the Nomad bridge lost about 190 million dollars. The code had been audited. But the code that was attacked had changed after the audit started. We call this audit drift. Today, audit findings live in PDFs and spreadsheets, far from the place where code gets merged. AuditGate fixes that. It's built on Atlassian Forge. It turns an audit report into Jira issues. It blocks a merge while a serious finding is still open, or while audited code changed without a re-review. And it checks that the contract you deployed is the code that was audited. Here's how it works.

## 2. Import an audit (0:41)

A security lead opens AuditGate in a Jira project and creates a new audit. They upload the report, and AuditGate reads eleven findings. They pick the code host, here GitHub, then enter the repository, the exact commit the auditors reviewed, and the files in scope. One click creates the audit and eleven Jira issues. Each one has its severity, and a link to the exact lines at the audited commit. The release gate is already blocked: one Critical and three High findings are open, and the page shows who can unblock them, from the Teamwork Graph.

## 3. The Bitbucket merge check (1:25)

Now a developer changes TokenVault, and opens a pull request in Bitbucket. AuditGate runs there as a native Forge merge check. It does not pass: four open findings, with their Jira issues, and one audited file changed without a re-review. The gate opens only when the findings are fixed, and someone signs off a re-review of that exact commit. This pull request then passed, and was merged.

## 4. Findings are Jira issues (1:51)

Each finding is an ordinary Jira issue, with the description, the recommendation, and labels. Teams assign it and move it like any other work. The location link opens the audited lines, at the audited commit.

## 5. After the merge: deployed code (2:05)

An audit doesn't end at the merge. A project admin adds the audited build, from Foundry or Hardhat. Paste the bytecode that is deployed on chain, and AuditGate compares it with the audited build. This one matches. In Bitbucket, you can check a live address. This TokenVault on Base is not the audited build. Saved addresses are checked every day, and when one stops matching, AuditGate opens a Jira issue.

## 6. Ask Rovo or Claude (2:32)

Release managers can just ask. The AuditGate Rovo agent answers from the same data: not safe to ship, four Critical or High findings open, with a link to each Jira issue. Ask who owns a finding, and it tells you. The same tools are available over MCP, so Claude can ask too, and it gets the same answer.

## 7. GitHub and GitLab (3:02)

It also works on GitHub and GitLab, through a CI job that runs the same rules, from the same code. The check fails the same way on a GitHub pull request, and on a GitLab merge request.

## 8. Close (3:17)

AuditGate. Two Forge apps, one for Jira and one for Bitbucket, plus a CI check for GitHub and GitLab. It gives teams the context to ship with confidence. An audit only protects you if it's the code you ship. AuditGate makes sure it is.
