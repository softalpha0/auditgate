import { compareSeverity, type Severity } from "@auditgate/core";
import { evaluateGate } from "@auditgate/gate";
import type { StoredFinding } from "@auditgate/jira";
import type { BlockerOwners } from "../shared/contract";
import type { Deps } from "./service";

/**
 * Most people belong to a handful of teams, but some sites put everyone in dozens. Past this many
 * names the list stops answering "whom do I ask", so the rest are counted instead of listed.
 */
export const MAX_TEAMS_SHOWN = 5;

/**
 * Who can unblock the release: each blocking finding's Jira assignee, and the teams that person
 * belongs to in Teamwork Graph. Grouped by team so a release manager knows whom to ask.
 * Read-only. Jira says who is assigned; Teamwork Graph says which teams they are in.
 */
export async function blockerOwners(deps: Deps, findings: StoredFinding[]): Promise<BlockerOwners> {
  const gate = evaluateGate(findings);
  const byId = new Map(findings.map((f) => [f.externalId, f]));
  const blocking = gate.blocking
    .map((id) => byId.get(id))
    .filter((f): f is StoredFinding => f !== undefined)
    .sort(
      (a, b) => compareSeverity(a.severity, b.severity) || a.externalId.localeCompare(b.externalId),
    );

  const keys = blocking.map((f) => f.jiraKey).filter((k): k is string => Boolean(k));
  const assignees = keys.length ? await deps.jira.getAssigneeAccounts(keys) : {};
  const accountIds = [
    ...new Set(Object.values(assignees).flatMap((a) => (a ? [a.accountId] : []))),
  ];

  let teamsByAccount: Record<string, string[]> = {};
  let graph: BlockerOwners["teamworkGraph"] = "not used";
  let note: string | undefined;
  if (accountIds.length && deps.graph) {
    const result = await deps.graph.teamsOf(accountIds);
    teamsByAccount = result.teams;
    graph = result.problem ? "unavailable" : "ok";
    note = result.problem;
    if (!result.problem && accountIds.every((id) => (teamsByAccount[id] ?? []).length === 0)) {
      note =
        "Teamwork Graph found no teams for these people. They may not be in a team yet, or a site admin hasn't granted AuditGate's Teamwork Graph permissions.";
    }
  } else if (accountIds.length) {
    note = "Teamwork Graph isn't connected, so teams aren't shown.";
  }

  // Group on every team, then trim: a team shared by several blockers should win a place even if
  // it comes late in one person's list. Ties keep Teamwork Graph's order.
  const groups = new Map<string, string[]>();
  const allTeams = blocking.map((f) => {
    const a = f.jiraKey ? assignees[f.jiraKey] : null;
    const teams = a ? (teamsByAccount[a.accountId] ?? []) : [];
    for (const team of teams) groups.set(team, [...(groups.get(team) ?? []), f.externalId]);
    return { finding: f, owner: a, teams };
  });
  const ranked = [...groups.entries()]
    .map(([team, ids], order) => ({ team, findings: ids, order }))
    .sort((a, b) => b.findings.length - a.findings.length || a.order - b.order);
  const rank = new Map(ranked.map((g, i) => [g.team, i]));

  const owners = allTeams.map(({ finding: f, owner: a, teams }) => {
    const sorted = [...teams].sort((x, y) => (rank.get(x) ?? 0) - (rank.get(y) ?? 0));
    const otherTeams = sorted.length - MAX_TEAMS_SHOWN;
    return {
      findingId: f.externalId,
      ...(f.jiraKey ? { jiraKey: f.jiraKey } : {}),
      severity: f.severity as Severity,
      title: f.title,
      owner: a?.name ?? null,
      teams: sorted.slice(0, MAX_TEAMS_SHOWN),
      ...(otherTeams > 0 ? { otherTeams } : {}),
    };
  });
  const otherTeams = ranked.length - MAX_TEAMS_SHOWN;

  return {
    owners,
    byTeam: ranked.slice(0, MAX_TEAMS_SHOWN).map(({ team, findings }) => ({ team, findings })),
    ...(otherTeams > 0 ? { otherTeams } : {}),
    unassigned: owners.filter((o) => !o.owner).map((o) => o.findingId),
    teamworkGraph: graph,
    ...(note ? { note } : {}),
  };
}
