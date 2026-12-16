import api from "@forge/api";
import { needsUserConsent, type TeamGraph } from "./ports";

/**
 * Reads team membership from Teamwork Graph with the curated `atlassianUserInTeams` query.
 * Curated queries need no registration. Calls run as the current user, so results only include
 * teams that user may see. Teamwork Graph treats a scope it wasn't granted as "no data", so an
 * empty answer can also mean the admin hasn't granted the app's graph scopes yet.
 */

const MAX_USERS = 10;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

/** AtlassianTeam's name field. The first is the documented one; the second is a fallback. */
const NAME_FIELDS = ["displayName", "name"] as const;

interface GraphResponse {
  data?: Record<
    string,
    { edges?: { node?: { __typename?: string } & Record<string, unknown> }[] } | null
  > | null;
  errors?: { message?: string; extensions?: { code?: string } }[];
}

function buildQuery(count: number, nameField: string): string {
  const vars = Array.from({ length: count }, (_, i) => `$u${i}: ID!`).join(", ");
  const fields = Array.from(
    { length: count },
    (_, i) =>
      `u${i}: atlassianUserInTeams(userId: $u${i}, first: 25) { edges { node { __typename ... on AtlassianTeam { id ${nameField} } } } }`,
  ).join("\n  ");
  return `query auditgate_ownerTeams(${vars}) {\n  ${fields}\n}`;
}

function describe(errors: NonNullable<GraphResponse["errors"]>): string {
  const first = errors[0];
  const code = first?.extensions?.code;
  return `Teamwork Graph returned an error${code ? ` (${code})` : ""}: ${(first?.message ?? "unknown").slice(0, 200)}`;
}

export const forgeTeamGraph: TeamGraph = {
  async teamsOf(accountIds) {
    const ids = [...new Set(accountIds)].filter((id) => ACCOUNT_ID.test(id)).slice(0, MAX_USERS);
    const teams: Record<string, string[]> = {};
    if (ids.length === 0) return { teams };
    const variables = Object.fromEntries(
      ids.map((id, i) => [`u${i}`, `ari:cloud:identity::user/${id}`]),
    );

    let problem = "Teamwork Graph didn't answer.";
    for (const nameField of NAME_FIELDS) {
      let body: GraphResponse;
      try {
        const res = await api
          .asUser()
          .requestTeamworkGraph(
            buildQuery(ids.length, nameField),
            variables,
            "auditgate_ownerTeams",
          );
        if (!res.ok) {
          return { teams: {}, problem: `Teamwork Graph answered with HTTP ${res.status}.` };
        }
        body = (await res.json()) as GraphResponse;
      } catch (e) {
        if (needsUserConsent(e)) throw e;
        return {
          teams: {},
          problem: `Couldn't reach Teamwork Graph: ${String((e as Error)?.message ?? e).slice(0, 200)}`,
        };
      }

      const errors = body.errors ?? [];
      const unknownField = errors.some((e) => /cannot query field/i.test(e.message ?? ""));
      if (unknownField && nameField !== NAME_FIELDS[NAME_FIELDS.length - 1]) {
        problem = describe(errors);
        continue; // Try the other name field.
      }
      if (!body.data) return { teams: {}, problem: errors.length ? describe(errors) : problem };

      ids.forEach((id, i) => {
        const names = (body.data?.[`u${i}`]?.edges ?? [])
          .map((edge) => edge.node?.[nameField])
          .filter((name): name is string => typeof name === "string" && name.trim() !== "")
          .map((name) => name.trim().slice(0, 80));
        teams[id] = [...new Set(names)];
      });
      // Partial data with errors: keep what came back, and say something was missing.
      return errors.length ? { teams, problem: describe(errors) } : { teams };
    }
    return { teams: {}, problem };
  },
};
