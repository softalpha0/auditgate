import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkDrift, getFinding, listOpenFindings, releaseReadiness } from "../src/backend/agent";
import { changeStatus, createAudit, runImport, type Caller } from "../src/backend/service";
import type { CreateAuditInput } from "../src/shared/contract";
import { makeDeps } from "./fakes";

const md = readFileSync(
  new URL("../../../demo/reports/vault-v2-audit.md", import.meta.url),
  "utf8",
);
const SHA = "3f1c2a9e0b7d4c6a8e5f1b2c3d4e5f6a7b8c9d0e";
const vault: Caller = { projectId: "10000", projectKey: "VAULT", accountId: "user-1" };

function input(name = "Vault v2 audit"): CreateAuditInput {
  return {
    name,
    auditor: "Internal",
    workspace: "auditgate-demo",
    repoSlug: "vault-v2",
    auditedCommit: SHA,
    scope: [],
    report: { fileName: "r.md", data: md },
    blockOnUnreviewedChanges: true,
  };
}

async function setup() {
  const ctx = makeDeps();
  await createAudit(ctx.deps, vault, input());
  await runImport(ctx.deps, ctx.jobs.shift()!);
  return ctx;
}

describe("release-readiness", () => {
  it("says the release is blocked and names the blocking findings with Jira keys", async () => {
    const { deps } = await setup();
    const answer = await releaseReadiness(deps, { projectKey: "vault" });
    expect(answer.safeToShip).toBe(false);
    expect(answer.gateMessage).toBe("Blocked by AuditGate: 4 open (C-01, H-01, H-02, H-03).");
    expect(answer.blocking.map((b) => `${b.id}=${b.jiraKey}`)).toEqual([
      "C-01=VAULT-1",
      "H-01=VAULT-2",
      "H-02=VAULT-3",
      "H-03=VAULT-4",
    ]);
    expect(answer.audit).toMatchObject({
      name: "Vault v2 audit",
      project: "VAULT",
      auditedCommit: SHA,
    });
    expect(answer.findingsBySeverity).toEqual({ Critical: 1, High: 3, Medium: 3, Low: 3, Gas: 1 });
  });

  it("uses the project of the Jira page the user is on when no key is given", async () => {
    const { deps } = await setup();
    const answer = await releaseReadiness(deps, { context: { jira: { projectId: 10000 } } });
    expect(answer.audit.project).toBe("VAULT");
  });

  it("finds the user's only audit when no project is mentioned at all", async () => {
    const { deps } = await setup();
    expect((await releaseReadiness(deps, {})).audit.name).toBe("Vault v2 audit");
  });

  it("never answers about a project the user can't browse", async () => {
    const { deps, projects } = await setup();
    delete projects["10000"];
    delete projects.VAULT;
    await expect(releaseReadiness(deps, { projectKey: "VAULT" })).rejects.toThrow(
      /can't find a project "VAULT"/,
    );
    await expect(releaseReadiness(deps, {})).rejects.toThrow(
      /can't find any AuditGate audits you have access to/,
    );
  });

  it("picks the audit by name and lists the others", async () => {
    const { deps, jobs } = await setup();
    await createAudit(deps, vault, input("Vault v3 audit"));
    await runImport(deps, jobs.shift()!);
    expect((await releaseReadiness(deps, { projectKey: "VAULT" })).audit).toMatchObject({
      name: "Vault v3 audit",
      otherAuditsYouCanAskAbout: ["Vault v2 audit (VAULT)"],
    });
    expect((await releaseReadiness(deps, { projectKey: "VAULT", audit: "v2" })).audit.name).toBe(
      "Vault v2 audit",
    );
    await expect(releaseReadiness(deps, { projectKey: "VAULT", audit: "v9" })).rejects.toThrow(
      /No audit matches "v9"/,
    );
  });

  it("links each finding to its issue on the real site, and leaves the link out when Jira won't say", async () => {
    const { deps, jira } = await setup();
    const answer = await releaseReadiness(deps, { projectKey: "vault" });
    const c01 = answer.blocking.find((f) => f.id === "C-01")!;
    expect(c01.jiraUrl).toBe(`https://example.atlassian.net/browse/${c01.jiraKey}`);

    jira.site = undefined;
    const noSite = await releaseReadiness(deps, { projectKey: "vault" });
    expect(noSite.blocking[0]).not.toHaveProperty("jiraUrl");
    expect(noSite.blocking[0]!.jiraKey).toMatch(/^VAULT-\d+$/);

    jira.site = "javascript:alert(1)";
    const bad = await releaseReadiness(deps, { projectKey: "vault" });
    expect(bad.blocking[0]).not.toHaveProperty("jiraUrl");
  });
});

describe("list-open-findings", () => {
  it("summarises open findings by severity, most severe first", async () => {
    const { deps } = await setup();
    const answer = await listOpenFindings(deps, { projectKey: "VAULT" });
    expect(answer.openCount).toBe(11);
    expect(answer.openBySeverity).toEqual({ Critical: 1, High: 3, Medium: 3, Low: 3, Gas: 1 });
    expect(answer.findings[0]).toMatchObject({ id: "C-01", jiraKey: "VAULT-1", status: "Open" });
    expect(answer.blocksRelease).toBe(true);
  });

  it("filters by severity and leaves out accepted risks", async () => {
    const { deps, jira } = await setup();
    const h02 = jira.issues.find((i) => i.property.externalId === "H-02")!;
    await changeStatus(deps, h02.id, "user-2", {
      to: "AcceptedRisk",
      note: "Owner is a multisig",
      approver: "user-1",
    });
    const answer = await listOpenFindings(deps, { projectKey: "VAULT", severity: "high" });
    expect(answer.findings.map((f) => f.id)).toEqual(["H-01", "H-03"]);
    await expect(listOpenFindings(deps, { severity: "urgent" })).rejects.toThrow(
      /isn't a severity/,
    );
  });
});

describe("get-finding", () => {
  it("answers who owns a finding, by audit ID or Jira key, with readable history", async () => {
    const { deps, jira } = await setup();
    jira.assignees["VAULT-4"] = "Ada Lovelace";
    const h03 = jira.issues.find((i) => i.property.externalId === "H-03")!;
    await changeStatus(deps, h03.id, "user-2", { to: "InFix", note: "PR #12" });

    const byId = await getFinding(deps, { projectKey: "VAULT", finding: "h-03" });
    expect(byId.finding).toMatchObject({
      id: "H-03",
      jiraKey: "VAULT-4",
      owner: "Ada Lovelace",
      status: "In fix",
      code: "TokenVault.emergencyWithdraw",
      lines: "69-72",
      blocksRelease: true,
      history: [{ who: "Grace Hopper", from: "Open", to: "In fix", note: "PR #12" }],
    });
    const byKey = await getFinding(deps, { projectKey: "VAULT", finding: "VAULT-1" });
    expect(byKey.finding).toMatchObject({ id: "C-01", owner: "Unassigned in Jira" });
  });

  it("explains what to ask for when the finding is missing or unknown", async () => {
    const { deps } = await setup();
    await expect(getFinding(deps, { projectKey: "VAULT" })).rejects.toThrow(/Say which finding/);
    await expect(getFinding(deps, { projectKey: "VAULT", finding: "H-99" })).rejects.toThrow(
      /Its findings are C-01, H-01, H-02, H-03, M-01/,
    );
  });
});

describe("check-drift", () => {
  it("asks for the changed files, with the exact git command, when none are given", async () => {
    const { deps } = await setup();
    const answer = await checkDrift(deps, { projectKey: "VAULT" });
    expect(answer).toMatchObject({ needsInput: true });
    expect("howToGetTheList" in answer && answer.howToGetTheList).toContain(
      `git diff --name-status ${SHA} HEAD`,
    );
  });

  it("reports drifted findings with Jira keys and the gate verdict", async () => {
    const { deps } = await setup();
    const answer = await checkDrift(deps, {
      projectKey: "VAULT",
      changedFiles: "M\tsrc/RewardsDistributor.sol\nM\tREADME.md",
    });
    expect(answer).toMatchObject({
      safeToMerge: false,
      comparedWithCommit: SHA,
      changedAuditedFiles: [
        {
          file: "src/RewardsDistributor.sol",
          change: "modified",
          affectedFindings: [
            "M-02 (VAULT-6, Medium, Open)",
            "M-03 (VAULT-7, Medium, Open)",
            "L-01 (VAULT-8, Low, Open)",
          ],
        },
      ],
      outOfScopeFiles: ["README.md"],
    });
  });
});

describe("who can unblock the release (Teamwork Graph)", () => {
  it("names each blocker's assignee and groups the blockers by Teamwork Graph team", async () => {
    const { deps, jira, graph } = await setup();
    jira.assignees["VAULT-1"] = "Ada Lovelace";
    jira.assignees["VAULT-2"] = "Ada Lovelace";
    jira.assignees["VAULT-4"] = "Grace Hopper";
    graph.teams["user-1"] = ["Payments", "Protocol security"];
    graph.teams["user-2"] = ["Payments"];

    const answer = await releaseReadiness(deps, { projectKey: "VAULT" });
    expect(graph.calls).toEqual([["user-1", "user-2"]]);
    expect(answer.whoCanUnblock).toMatchObject({
      byFinding: [
        {
          id: "C-01",
          jiraKey: "VAULT-1",
          owner: "Ada Lovelace",
          teams: ["Payments", "Protocol security"],
        },
        { id: "H-01", jiraKey: "VAULT-2", owner: "Ada Lovelace" },
        { id: "H-02", jiraKey: "VAULT-3", owner: "Unassigned in Jira" },
        { id: "H-03", jiraKey: "VAULT-4", owner: "Grace Hopper", teams: ["Payments"] },
      ],
      byTeam: [
        { team: "Payments", findings: ["C-01", "H-01", "H-03"] },
        { team: "Protocol security", findings: ["C-01", "H-01"] },
      ],
      unassigned: ["H-02"],
    });
    expect(answer.whoCanUnblock).not.toHaveProperty("note");
  });

  it("lists at most five teams when one person is in many, and counts the rest", async () => {
    const { deps, jira, graph } = await setup();
    jira.assignees["VAULT-1"] = "Ada Lovelace";
    jira.assignees["VAULT-4"] = "Grace Hopper";
    const many = Array.from({ length: 21 }, (_, i) => `Team ${String(i + 1).padStart(2, "0")}`);
    graph.teams["user-1"] = many;
    graph.teams["user-2"] = ["Team 09"];

    const answer = await releaseReadiness(deps, { projectKey: "VAULT" });
    const who = answer.whoCanUnblock as {
      byFinding: { id: string; teams?: string[]; otherTeams?: number }[];
      byTeam: { team: string; findings: string[] }[];
      otherTeams?: number;
    };
    // The team both owners share comes first; the rest keep Teamwork Graph's order.
    expect(who.byTeam).toEqual([
      { team: "Team 09", findings: ["C-01", "H-03"] },
      { team: "Team 01", findings: ["C-01"] },
      { team: "Team 02", findings: ["C-01"] },
      { team: "Team 03", findings: ["C-01"] },
      { team: "Team 04", findings: ["C-01"] },
    ]);
    expect(who.otherTeams).toBe(16);
    expect(who.byFinding[0]).toMatchObject({
      id: "C-01",
      teams: ["Team 09", "Team 01", "Team 02", "Team 03", "Team 04"],
      otherTeams: 16,
    });
    expect(who.byFinding[3]).toMatchObject({ id: "H-03", teams: ["Team 09"] });
    expect(who.byFinding[3]).not.toHaveProperty("otherTeams");
  });

  it("still answers, with a reason, when Teamwork Graph can't be read", async () => {
    const { deps, jira, graph } = await setup();
    jira.assignees["VAULT-1"] = "Ada Lovelace";
    graph.problem = "Teamwork Graph returned an error (FEATURE_UNAVAILABLE): not enabled";
    const answer = await releaseReadiness(deps, { projectKey: "VAULT" });
    expect(answer.safeToShip).toBe(false);
    expect(answer.whoCanUnblock).toMatchObject({
      byFinding: [{ id: "C-01", owner: "Ada Lovelace" }, {}, {}, {}],
      note: "Teamwork Graph returned an error (FEATURE_UNAVAILABLE): not enabled",
    });
  });

  it("explains empty teams, and skips the graph when nobody is assigned", async () => {
    const { deps, jira, graph } = await setup();
    let answer = await releaseReadiness(deps, { projectKey: "VAULT" });
    expect(graph.calls).toEqual([]);
    expect(answer.whoCanUnblock).toMatchObject({ unassigned: ["C-01", "H-01", "H-02", "H-03"] });

    jira.assignees["VAULT-1"] = "Ada Lovelace";
    answer = await releaseReadiness(deps, { projectKey: "VAULT" });
    expect(answer.whoCanUnblock?.note).toMatch(/no teams/);
  });

  it("adds the owner's teams to a single finding", async () => {
    const { deps, jira, graph } = await setup();
    jira.assignees["VAULT-4"] = "Grace Hopper";
    graph.teams["user-2"] = ["Payments"];
    const answer = await getFinding(deps, { projectKey: "VAULT", finding: "H-03" });
    expect(answer.finding).toMatchObject({ owner: "Grace Hopper", ownerTeams: ["Payments"] });
  });

  it("leaves owners out once the release is clear", async () => {
    const { deps } = await setup();
    const { store } = { store: deps.store };
    const audit = (await store.listAllAudits())[0]!;
    const findings = await store.listFindings(audit.id);
    await store.putFindings(findings.map((f) => ({ ...f, status: "Verified" as const })));
    const answer = await releaseReadiness(deps, { projectKey: "VAULT" });
    expect(answer.safeToShip).toBe(true);
    expect(answer).not.toHaveProperty("whoCanUnblock");
  });
});

describe("consent errors", () => {
  it("are not swallowed by the owners lookup", async () => {
    const { deps, jira } = await setup();
    jira.assignees["VAULT-1"] = "Ada Lovelace";
    const consent = Object.assign(new Error("Authentication Required"), {
      name: "NEEDS_AUTHENTICATION_ERR",
    });
    deps.graph = {
      teamsOf: async () => {
        throw consent;
      },
    };
    await expect(releaseReadiness(deps, { projectKey: "VAULT" })).rejects.toBe(consent);
    await expect(getFinding(deps, { projectKey: "VAULT", finding: "C-01" })).rejects.toBe(consent);
  });
});
