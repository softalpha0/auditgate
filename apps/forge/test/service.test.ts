import { readFileSync } from "node:fs";
import { signDrift, verifyProperty, type DriftProperty } from "@auditgate/jira";
import { describe, expect, it } from "vitest";
import type { CreateAuditInput } from "../src/shared/contract";
import {
  addBuildContracts,
  changeStatus,
  checkDeployment,
  removeBuildContract,
  checkChange,
  createAudit,
  getAudit,
  getBlockerOwners,
  getPanel,
  listAudits,
  manualTransitions,
  previewReport,
  bitbucketSetup,
  reimport,
  runImport,
  signIssues,
  signOffReview,
  type Caller,
} from "../src/backend/service";
import { makeDeps, TEST_SECRET } from "./fakes";

const report = (name: string) =>
  readFileSync(new URL(`../../../demo/reports/${name}`, import.meta.url), "utf8");
const md = report("vault-v2-audit.md");
const SHA = "3f1c2a9e0b7d4c6a8e5f1b2c3d4e5f6a7b8c9d0e";
const caller: Caller = { projectId: "10000", projectKey: "VAULT", accountId: "user-1" };

function input(overrides: Partial<CreateAuditInput> = {}): CreateAuditInput {
  return {
    name: "Vault v2 audit",
    auditor: "Internal",
    workspace: "auditgate-demo",
    repoSlug: "vault-v2",
    auditedCommit: SHA,
    scope: [],
    report: {
      fileName: "vault-v2-audit.md",
      data: `data:text/markdown;base64,${Buffer.from(md).toString("base64")}`,
    },
    blockOnUnreviewedChanges: true,
    ...overrides,
  };
}

async function importedAudit() {
  const ctx = makeDeps();
  const summary = await createAudit(ctx.deps, caller, input());
  await runImport(ctx.deps, ctx.jobs.shift()!);
  return { ...ctx, auditId: summary.id };
}

describe("previewReport", () => {
  it("summarises a report before anything is created", () => {
    const preview = previewReport({ fileName: "slither.json", data: report("slither.json") });
    expect(preview).toMatchObject({
      format: "slither",
      total: 21,
      bySeverity: { High: 6, Medium: 3, Low: 7, Informational: 1, Gas: 4 },
      warnings: [],
    });
    expect(preview.files).toEqual([
      "src/PriceOracle.sol",
      "src/RewardsDistributor.sol",
      "src/TokenVault.sol",
    ]);
  });

  it("explains unreadable files in plain words", () => {
    expect(() => previewReport({ fileName: "x.pdf", data: "%PDF-1.7 ..." })).toThrow(
      /can't read this file/,
    );
    expect(() => previewReport({ fileName: "", data: "" })).toThrow(/Choose a report file/);
  });
});

describe("createAudit", () => {
  it("rejects a short SHA and other bad input with every problem listed", async () => {
    const { deps } = makeDeps();
    await expect(
      createAudit(
        deps,
        caller,
        input({ name: " ", auditedCommit: "3f1c2a9", workspace: "has space" }),
      ),
    ).rejects.toThrow(/name.*Bitbucket workspace.*40-character SHA/s);
  });

  it("takes a GitHub audit, or a GitLab group with subgroups, and links to that host", async () => {
    const ctx = makeDeps();
    const gh = await createAudit(
      ctx.deps,
      caller,
      input({ host: "github", workspace: "softalpha0" }),
    );
    const detail = await getAudit(ctx.deps, "10000", gh.id);
    expect(detail.findings.find((f) => f.sourceUrl)?.sourceUrl).toMatch(
      /^https:\/\/github\.com\/softalpha0\/vault-v2\/blob\//,
    );
    await expect(
      createAudit(ctx.deps, caller, input({ host: "gitlab", workspace: "acme/contracts" })),
    ).resolves.toBeTruthy();
    await expect(createAudit(ctx.deps, caller, input({ host: "svn" as "github" }))).rejects.toThrow(
      /Pick Bitbucket, GitHub or GitLab/,
    );
  });

  it("refuses when the user can't create issues in the project", async () => {
    const { deps } = makeDeps({
      userJira: {
        canCreateIssues: async () => false,
        canAdministerProject: async () => false,
        visibleProject: async () => null,
      },
    });
    await expect(createAudit(deps, caller, input())).rejects.toThrow(/permission to create issues/);
  });

  it("stores the audit and findings, takes scope from the report, and queues the import", async () => {
    const { deps, store, jobs } = makeDeps();
    const summary = await createAudit(deps, caller, input());
    expect(summary).toMatchObject({
      total: 11,
      gate: { pass: false },
      import: { state: "queued", total: 11 },
    });
    expect(jobs).toEqual([{ projectId: "10000", auditId: summary.id }]);
    const audit = await store.getAudit("10000", summary.id);
    expect(audit?.auditedFiles).toEqual([
      "src/TokenVault.sol",
      "src/PriceOracle.sol",
      "src/RewardsDistributor.sol",
    ]);
    expect(audit?.settings.blockOnUnreviewedChanges).toBe(true);
    expect(store.findings.size).toBe(11);
  });
});

describe("runImport", () => {
  it("creates one issue per finding with labels, priority and the finding property", async () => {
    const { jira, store, auditId, deps } = await importedAudit();
    expect(jira.issues).toHaveLength(11);
    expect(jira.bulkCalls).toBe(1);
    expect(jira.issues.map((i) => i.property.externalId).slice(0, 4)).toEqual([
      "C-01",
      "H-01",
      "H-02",
      "H-03",
    ]);
    const c01 = jira.issues.find((i) => i.property.externalId === "C-01");
    expect(c01?.fields).toMatchObject({
      summary: "[C-01] Anyone can set the oracle price",
      labels: ["auditgate", "sev-critical", `audit-${auditId}`],
      priority: { id: "1" },
    });
    expect(store.links.size).toBe(11);
    const detail = await getAudit(deps, "10000", auditId);
    expect(detail.summary.import).toMatchObject({ state: "done", created: 11, failed: 0 });
    expect(detail.findings.every((f) => f.jiraKey)).toBe(true);
    expect(detail.findings.map((f) => f.externalId).slice(0, 4)).toEqual([
      "C-01",
      "H-01",
      "H-02",
      "H-03",
    ]);
  });

  it("is safe to run twice: the second run creates nothing", async () => {
    const { jira, deps, auditId } = await importedAudit();
    await runImport(deps, { projectId: "10000", auditId });
    expect(jira.issues).toHaveLength(11);
    expect(jira.updates).toEqual([]);
  });

  it("recovers after a crash between Jira creating issues and AuditGate saving the keys", async () => {
    const { deps, jira, jobs, store } = makeDeps();
    const { id } = await createAudit(deps, caller, input());
    jira.crashAfterCreate = true;
    await runImport(deps, jobs.shift()!);
    expect((await store.getAudit("10000", id))?.import.state).toBe("failed");
    expect(jira.issues).toHaveLength(11);

    await runImport(deps, { projectId: "10000", auditId: id }); // the platform's retry
    expect(jira.issues).toHaveLength(11);
    expect((await store.listFindings(id)).every((f) => f.jiraKey)).toBe(true);
    expect(store.links.size).toBe(11);
  });

  it("retries without labels and priority when the create screen doesn't have them", async () => {
    const { deps, jira, jobs, store } = makeDeps();
    jira.rejectLabels = true;
    jira.editablePriorities = undefined;
    const { id } = await createAudit(deps, caller, input());
    await runImport(deps, jobs.shift()!);
    expect(jira.issues).toHaveLength(11);
    expect(jira.issues.every((i) => !i.fields.labels)).toBe(true);
    const audit = await store.getAudit("10000", id);
    expect(audit?.import.state).toBe("done");
    expect(audit?.import.messages[0]).toMatch(/without labels or priority/);
  });

  it("sets priority after creating when the create screen has no Priority field", async () => {
    // Seen on a real team-managed project: Priority is missing on create but editable.
    const { deps, jira, jobs, store } = makeDeps();
    delete jira.context.priorities;
    const { id } = await createAudit(deps, caller, input());
    await runImport(deps, jobs.shift()!);

    const priorityOf = (externalId: string) =>
      jira.issues.find((i) => i.property.externalId === externalId)?.fields.priority?.id;
    expect(priorityOf("C-01")).toBe("1"); // Highest
    expect(priorityOf("H-01")).toBe("2"); // High
    expect(priorityOf("M-01")).toBe("3"); // Medium
    expect(priorityOf("L-01")).toBe("4"); // Low
    expect(priorityOf("G-01")).toBe("5"); // Lowest
    expect(jira.priorityEdits).toHaveLength(11);
    const audit = await store.getAudit("10000", id);
    expect(audit?.import).toMatchObject({ state: "done", created: 11, failed: 0 });
  });

  it("falls back to Jira's standard priorities when edit metadata doesn't list Priority", async () => {
    // Seen on softalpha-dev: Priority missing from create and edit metadata, but editable.
    const { deps, jira, jobs } = makeDeps();
    delete jira.context.priorities;
    jira.editablePriorities = undefined;
    await createAudit(deps, caller, input());
    await runImport(deps, jobs.shift()!);
    const priorityOf = (externalId: string) =>
      jira.issues.find((i) => i.property.externalId === externalId)?.fields.priority?.id;
    expect(priorityOf("C-01")).toBe("1");
    expect(priorityOf("G-01")).toBe("5");
    expect(jira.priorityEdits).toHaveLength(11);
  });

  it("still finishes the import when priority can't be set after creating", async () => {
    const { deps, jira, jobs, store } = makeDeps();
    delete jira.context.priorities;
    jira.rejectPriorityEdit = true;
    const { id } = await createAudit(deps, caller, input());
    await runImport(deps, jobs.shift()!);

    expect(jira.issues).toHaveLength(11);
    const audit = await store.getAudit("10000", id);
    expect(audit?.import.state).toBe("done");
    expect(audit?.import.messages).toContain(
      "Priority couldn't be set on 11 issues. The severity is still in the labels and the AuditGate panel.",
    );
  });

  it("doesn't touch priority after creating when the create screen already set it", async () => {
    const { jira } = await importedAudit();
    expect(jira.priorityEdits).toEqual([]);
  });

  it("splits large reports into batches of 50", async () => {
    const big = Array.from(
      { length: 120 },
      (_, i) =>
        `## [L-${i + 1}] Finding ${i + 1}\n### Severity: Low\n### Location: src/A.sol#L${i + 1}`,
    ).join("\n\n");
    const { deps, jira, jobs } = makeDeps();
    await createAudit(
      deps,
      caller,
      input({ report: { fileName: "big.md", data: `# Big\n\n${big}` } }),
    );
    await runImport(deps, jobs.shift()!);
    expect(jira.issues).toHaveLength(120);
    expect(jira.bulkCalls).toBe(3);
  });
});

describe("reimport", () => {
  it("does nothing for an identical report and says so", async () => {
    const { deps, jobs, auditId, jira } = await importedAudit();
    const summary = await reimport(deps, caller, {
      auditId,
      report: { fileName: "r.md", data: md },
    });
    expect(summary.import).toMatchObject({
      state: "done",
      messages: ["Nothing changed since the last import."],
    });
    expect(jobs).toEqual([]);
    expect(jira.issues).toHaveLength(11);
  });

  it("updates only the issues whose findings changed, and creates new ones", async () => {
    const { deps, jobs, auditId, jira, store } = await importedAudit();
    const edited =
      md.replace("Anyone can set the oracle price", "Oracle price can be set by anyone") +
      "\n\n## [M-04] Missing event on price change\n### Severity: Medium\n### Location: src/PriceOracle.sol#L21-L25\n";
    await reimport(deps, caller, { auditId, report: { fileName: "r.md", data: edited } });
    await runImport(deps, jobs.shift()!);

    expect(jira.issues).toHaveLength(12);
    expect(jira.updates).toEqual(["VAULT-1"]);
    expect(jira.issues[0]?.fields.summary).toBe("[C-01] Oracle price can be set by anyone");
    const audit = await store.getAudit("10000", auditId);
    expect(audit?.lastImport).toMatchObject({ added: ["M-04"], changed: ["C-01"], missing: [] });
    expect(audit?.import).toMatchObject({ state: "done", created: 1, updated: 1 });
  });

  it("won't start while an import is still running", async () => {
    const { deps } = makeDeps();
    const { id } = await createAudit(deps, caller, input());
    await expect(
      reimport(deps, caller, { auditId: id, report: { fileName: "r.md", data: md } }),
    ).rejects.toThrow(/still running/);
  });
});

describe("issue panel", () => {
  it("shows the finding with links to the audited commit", async () => {
    const { deps, jira } = await importedAudit();
    const view = await getPanel(deps, jira.issues[0]!.id);
    expect(view?.finding).toMatchObject({
      externalId: "C-01",
      severity: "Critical",
      status: "Open",
      contract: "PriceOracle",
      fn: "setPrice",
      locations: [
        {
          label: "src/PriceOracle.sol#L21-L25",
          url: expect.stringContaining(`/src/${SHA}/src/PriceOracle.sol#lines-21:25`),
        },
      ],
    });
    expect(view?.allowedTransitions).toEqual(["InFix", "AcceptedRisk"]);
    expect(await getPanel(deps, "99999")).toBeNull();
  });

  it("shows drift the Bitbucket merge check recorded, only when the record is signed", async () => {
    const { deps, jira } = await importedAudit();
    const issue = jira.issues[0]!;
    const record: DriftProperty = {
      kind: "drift",
      v: 1,
      auditId: issue.property.auditId,
      findingId: issue.property.findingId,
      externalId: issue.property.externalId,
      repo: issue.property.repo,
      prId: 3,
      commit: "a1b2c3d4e5f6",
      files: ["src/PriceOracle.sol"],
      checkedAt: "2026-11-24T21:00:00.000Z",
    };

    jira.driftRecords[issue.id] = signDrift(record, TEST_SECRET);
    const view = await getPanel(deps, issue.id);
    expect(view?.drift).toEqual({
      prId: 3,
      prUrl: `https://bitbucket.org/${issue.property.repo}/pull-requests/3`,
      commit: "a1b2c3d4e5f6",
      files: ["src/PriceOracle.sol"],
      checkedAt: "2026-11-24T21:00:00.000Z",
      signedOff: false,
    });

    // Hand-edited, signed with another secret, or meant for another finding: not shown.
    jira.driftRecords[issue.id] = { ...signDrift(record, TEST_SECRET), prId: 4 };
    expect((await getPanel(deps, issue.id))?.drift).toBeUndefined();
    jira.driftRecords[issue.id] = signDrift(record, "cd".repeat(32));
    expect((await getPanel(deps, issue.id))?.drift).toBeUndefined();
    jira.driftRecords[issue.id] = signDrift({ ...record, findingId: "other" }, TEST_SECRET);
    expect((await getPanel(deps, issue.id))?.drift).toBeUndefined();
  });

  it("changes status, records history and updates the issue property", async () => {
    const { deps, jira } = await importedAudit();
    const issue = jira.issues[1]!;
    const view = await changeStatus(deps, issue.id, "user-2", { to: "InFix", note: "PR #4" });
    expect(view.finding.status).toBe("InFix");
    expect(view.finding.history).toEqual([
      { at: expect.any(String), by: "user-2", from: "Open", to: "InFix", note: "PR #4" },
    ]);
    expect(view.allowedTransitions).toEqual(["FixedPendingRecheck"]);
    expect(issue.property.status).toBe("InFix");
  });

  it("needs a reason and an approver to accept a risk, and never offers Verified or Drifted", async () => {
    const { deps, jira } = await importedAudit();
    const id = jira.issues[0]!.id;
    await expect(changeStatus(deps, id, "u", { to: "AcceptedRisk", note: "fine" })).rejects.toThrow(
      /approver/,
    );
    await expect(changeStatus(deps, id, "u", { to: "Verified" })).rejects.toThrow(/can't move/);
    const accepted = await changeStatus(deps, id, "u", {
      to: "AcceptedRisk",
      note: "Multisig owner",
      approver: "lead",
    });
    expect(accepted.finding.status).toBe("AcceptedRisk");
    expect(manualTransitions("FixedPendingRecheck")).toEqual([]);
  });

  it("feeds the gate: accepting the Critical and fixing the Highs still blocks until re-checked", async () => {
    const { deps, jira } = await importedAudit();
    const byExt = (e: string) => jira.issues.find((i) => i.property.externalId === e)!.id;
    await changeStatus(deps, byExt("C-01"), "u", {
      to: "AcceptedRisk",
      note: "Owner-only in prod",
      approver: "lead",
    });
    for (const id of ["H-01", "H-02", "H-03"]) {
      await changeStatus(deps, byExt(id), "u", { to: "InFix" });
      await changeStatus(deps, byExt(id), "u", { to: "FixedPendingRecheck" });
    }
    const [summary] = await listAudits(deps, "10000");
    expect(summary?.gate.message).toBe(
      "Blocked by AuditGate: 3 awaiting re-check (H-01, H-02, H-03). Accepted risk: C-01.",
    );
  });
});

describe("checkChange (what the merge check would say, without Bitbucket)", () => {
  it("names drifted findings and blocks on an audited file changed without re-review", async () => {
    const { deps, auditId } = await importedAudit();
    const result = await checkChange(deps, "10000", {
      auditId,
      changedFiles: "M\tsrc/RewardsDistributor.sol\nM\tREADME.md\nA\ttest/New.t.sol",
    });
    expect(result.filesRead).toBe(3);
    expect(result.comparedTo).toBe(SHA);
    expect(result.changedAuditedFiles).toEqual([
      {
        path: "src/RewardsDistributor.sol",
        status: "modified",
        findings: ["M-02", "M-03", "L-01"],
      },
    ]);
    expect(result.outOfScopeFiles).toEqual(["README.md", "test/New.t.sol"]);
    expect(result.gate.pass).toBe(false);
    expect(result.gate.unreviewedFiles).toEqual(["src/RewardsDistributor.sol"]);
    expect(result.gate.message).toBe(
      "Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03), 1 audited file changed without re-review (src/RewardsDistributor.sol).",
    );
  });

  it("treats a verified finding whose file changed as drifted", async () => {
    const { deps, jira, auditId } = await importedAudit();
    const byExt = (e: string) => jira.issues.find((i) => i.property.externalId === e)!.id;
    for (const id of ["H-01", "H-02", "H-03"]) {
      await changeStatus(deps, byExt(id), "u", {
        to: "AcceptedRisk",
        note: "demo",
        approver: "lead",
      });
    }
    await changeStatus(deps, byExt("C-01"), "u", {
      to: "AcceptedRisk",
      note: "demo",
      approver: "lead",
    });
    const result = await checkChange(deps, "10000", {
      auditId,
      changedFiles: "src/PriceOracle.sol",
    });
    expect(result.gate.blocking).toEqual(["C-01"]);
    expect(result.gate.message).toMatch(/^Blocked by AuditGate: 1 drifted \(C-01\)/);
  });

  it("passes when nothing in scope changed and no serious finding is open", async () => {
    const { deps, jira, auditId } = await importedAudit();
    for (const issue of jira.issues.filter((i) => i.property.severityRank <= 1)) {
      await changeStatus(deps, issue.id, "u", {
        to: "AcceptedRisk",
        note: "demo",
        approver: "lead",
      });
    }
    const result = await checkChange(deps, "10000", { auditId, changedFiles: "M README.md" });
    expect(result.changedAuditedFiles).toEqual([]);
    expect(result.gate.pass).toBe(true);
  });

  it("explains how to get the file list when nothing is pasted", async () => {
    const { deps, auditId } = await importedAudit();
    await expect(
      checkChange(deps, "10000", { auditId, changedFiles: "  \n# nothing\n" }),
    ).rejects.toThrow(/git diff --name-status 3f1c2a9 HEAD/);
  });
});

describe("signed data for the Bitbucket merge check", () => {
  it("signs the AuditGate data on every created issue, with the audit's repo and commit", async () => {
    const { jira } = await importedAudit();
    const c01 = jira.issues.find((i) => i.property.externalId === "C-01")!;
    expect(verifyProperty(c01.property, TEST_SECRET)).toBe(true);
    expect(c01.property).toMatchObject({
      repo: "auditgate-demo/vault-v2",
      files: ["src/PriceOracle.sol"],
      audit: { auditedCommit: SHA, blockOnUnreviewedChanges: true },
    });
  });

  it("re-signs after a status change", async () => {
    const { deps, jira } = await importedAudit();
    const h01 = jira.issues.find((i) => i.property.externalId === "H-01")!;
    await changeStatus(deps, h01.id, "user-2", { to: "InFix", note: "PR #3" });
    expect(h01.property.status).toBe("InFix");
    expect(verifyProperty(h01.property, TEST_SECRET)).toBe(true);
  });

  it("signs issues created before signing existed", async () => {
    const { deps, jira, jobs, store, auditId } = await importedAudit();
    for (const issue of jira.issues) delete issue.property.sig; // as on a site from version 2.3
    await signIssues(deps, caller, { auditId });
    await runImport(deps, jobs.shift()!);
    expect(jira.issues.every((i) => verifyProperty(i.property, TEST_SECRET))).toBe(true);
    expect(jira.bulkCalls).toBe(1); // nothing was created again
    const audit = await store.getAudit("10000", auditId);
    expect(audit?.import.messages).toContain("Signed 11 issues for the Bitbucket merge check.");
  });

  it("shows the setup values only to project admins", async () => {
    const { deps, admin } = await importedAudit();
    const setup = await bitbucketSetup(deps, caller, {
      cloudId: "9b0cbf4e-290f-4451-a764-48f8ce6d207f",
      siteUrl: "https://softalpha-dev.atlassian.net",
    });
    expect(setup).toMatchObject({
      cloudId: "9b0cbf4e-290f-4451-a764-48f8ce6d207f",
      signingSecret: TEST_SECRET,
      repos: [{ repo: "auditgate-demo/vault-v2", audits: [{ name: "Vault v2 audit" }] }],
    });
    admin.value = false;
    await expect(bitbucketSetup(deps, caller, { cloudId: "x" })).rejects.toThrow(
      /Only a project admin/,
    );
  });
});

describe("re-review sign-off", () => {
  const REVIEWED = "4ee607f0123456789abcdef0123456789abcdef0";

  it("verifies fixed findings, records the commit and re-signs every issue", async () => {
    const { deps, jira, jobs, store, auditId } = await importedAudit();
    const h01 = jira.issues.find((i) => i.property.externalId === "H-01")!;
    await changeStatus(deps, h01.id, "user-2", { to: "InFix", note: "PR #1" });
    await changeStatus(deps, h01.id, "user-2", { to: "FixedPendingRecheck", note: "Merged" });

    const detail = await signOffReview(deps, caller, {
      auditId,
      commit: REVIEWED.toUpperCase(),
      note: "PR #1, fix for H-01",
    });
    expect(detail.reviews[0]).toMatchObject({
      commit: REVIEWED,
      by: "user-1",
      byName: "Ada Lovelace",
      verified: ["H-01"],
    });
    expect(detail.findings.find((f) => f.externalId === "H-01")?.status).toBe("Verified");

    await runImport(deps, jobs.shift()!);
    const after = jira.issues.find((i) => i.property.externalId === "H-01")!;
    expect(after.property).toMatchObject({
      status: "Verified",
      audit: { reviewedCommits: [REVIEWED] },
    });
    expect(jira.issues.every((i) => verifyProperty(i.property, TEST_SECRET))).toBe(true);
    const audit = await store.getAudit("10000", auditId);
    expect(audit?.import.state).toBe("done");
  });

  it("needs a full commit hash, a note and a project admin", async () => {
    const { deps, auditId, admin } = await importedAudit();
    await expect(
      signOffReview(deps, caller, { auditId, commit: "4ee607f", note: "" }),
    ).rejects.toThrow(/full 40-character commit.*Say what you reviewed/);
    admin.value = false;
    await expect(
      signOffReview(deps, caller, { auditId, commit: REVIEWED, note: "PR #1" }),
    ).rejects.toThrow(/Only a project admin/);
  });
});

describe("blocker owners for the audit page", () => {
  it("lists blocking findings with owners and teams, and rejects unknown audits", async () => {
    const { deps, jobs, jira, graph } = makeDeps();
    const created = await createAudit(deps, caller, input());
    await runImport(deps, jobs.shift()!);
    jira.assignees["VAULT-1"] = "Ada Lovelace";
    graph.teams["user-1"] = ["Payments"];
    const owners = await getBlockerOwners(deps, caller.projectId, created.id);
    expect(owners.owners.map((o) => o.findingId)).toEqual(["C-01", "H-01", "H-02", "H-03"]);
    expect(owners.owners[0]).toMatchObject({ owner: "Ada Lovelace", teams: ["Payments"] });
    expect(owners.byTeam).toEqual([{ team: "Payments", findings: ["C-01"] }]);
    expect(owners.teamworkGraph).toBe("ok");
    await expect(getBlockerOwners(deps, caller.projectId, "nope")).rejects.toThrow(/doesn't exist/);
  });
});

describe("deployment check: the audited build", () => {
  const artifact = (name: string) =>
    JSON.parse(
      readFileSync(
        new URL(`../../../packages/bytecode/test/fixtures/${name}.json`, import.meta.url),
        "utf8",
      ),
    );
  /** TokenVault as deployed: the runtime code with its immutable slots filled in. */
  function deployedVault(name = "TokenVault"): string {
    const a = artifact(name).deployedBytecode;
    let hex: string = a.object.slice(2);
    for (const positions of Object.values(a.immutableReferences) as {
      start: number;
      length: number;
    }[][]) {
      for (const r of positions) {
        hex =
          hex.slice(0, r.start * 2) + "ab".repeat(r.length) + hex.slice((r.start + r.length) * 2);
      }
    }
    return `0x${hex}`;
  }

  it("adds contracts from Foundry artifacts in one save, replacing by name", async () => {
    const { deps, auditId } = await importedAudit();
    // In one save, the later of two artifacts with the same name wins.
    const detail = await addBuildContracts(deps, caller, {
      auditId,
      artifacts: [artifact("TokenVault.changed"), artifact("PriceOracle"), artifact("TokenVault")],
    });
    expect(detail.build.contracts).toEqual([
      { name: "PriceOracle", file: "src/PriceOracle.sol", bytes: 423, immutables: 0 },
      { name: "TokenVault", file: "src/TokenVault.sol", bytes: 2318, immutables: 6 },
    ]);
    expect(detail.build.byName).toBe("Ada Lovelace");
    // The TokenVault that won is the audited one, so the real deployment matches.
    const check = await checkDeployment(deps, caller.projectId, {
      auditId,
      contract: "TokenVault",
      code: deployedVault(),
    });
    expect(check.verdict).toBe("match");
  });

  it("says when the deployed code isn't the audited code", async () => {
    const { deps, auditId } = await importedAudit();
    await addBuildContracts(deps, caller, { auditId, artifacts: [artifact("TokenVault")] });
    const check = await checkDeployment(deps, caller.projectId, {
      auditId,
      contract: "TokenVault",
      code: `{"jsonrpc":"2.0","id":1,"result":"${deployedVault("TokenVault.changed")}"}`,
    });
    expect(check).toMatchObject({ verdict: "different", sameCode: false });
  });

  it("explains bad input instead of failing", async () => {
    const { deps, auditId } = await importedAudit();
    await expect(
      checkDeployment(deps, caller.projectId, { auditId, contract: "TokenVault", code: "0x00" }),
    ).rejects.toThrow(/isn't in the audited build/);
    await addBuildContracts(deps, caller, { auditId, artifacts: [artifact("TokenVault")] });
    await expect(
      checkDeployment(deps, caller.projectId, { auditId, contract: "TokenVault", code: "nope" }),
    ).rejects.toThrow(/cast code/);
    await expect(addBuildContracts(deps, caller, { auditId, artifacts: [{}] })).rejects.toThrow(
      /compilation target/,
    );
    await expect(addBuildContracts(deps, caller, { auditId, artifacts: [] })).rejects.toThrow(
      /at least one/,
    );
  });

  it("signs the build fingerprints onto every issue for the Bitbucket app", async () => {
    const { deps, auditId, jobs, jira } = await importedAudit();
    await addBuildContracts(deps, caller, { auditId, artifacts: [artifact("TokenVault")] });
    expect(jobs).toHaveLength(1);
    await runImport(deps, jobs.shift()!);
    for (const issue of jira.issues) {
      expect(verifyProperty(issue.property, TEST_SECRET)).toBe(true);
      expect(issue.property.audit.build).toEqual([
        expect.objectContaining({ name: "TokenVault", bytes: 2318, immutables: 6 }),
      ]);
    }
    // Removing the last contract takes the build off the issues again.
    const detail = await removeBuildContract(deps, caller, { auditId, contract: "TokenVault" });
    expect(detail.build.contracts).toEqual([]);
    await runImport(deps, jobs.shift()!);
    expect(jira.issues.every((i) => i.property.audit.build === undefined)).toBe(true);
    expect(jira.issues.every((i) => verifyProperty(i.property, TEST_SECRET))).toBe(true);
  });

  it("lets only project admins change the build, but anyone check a deployment", async () => {
    const { deps, auditId, admin } = await importedAudit();
    await addBuildContracts(deps, caller, { auditId, artifacts: [artifact("TokenVault")] });
    admin.value = false;
    await expect(
      addBuildContracts(deps, caller, { auditId, artifacts: [artifact("PriceOracle")] }),
    ).rejects.toThrow(/Only a project admin can change the audited build/);
    await expect(
      removeBuildContract(deps, caller, { auditId, contract: "TokenVault" }),
    ).rejects.toThrow(/Only a project admin/);
    const check = await checkDeployment(deps, caller.projectId, {
      auditId,
      contract: "TokenVault",
      code: deployedVault(),
    });
    expect(check.verdict).toBe("match");
  });
});
