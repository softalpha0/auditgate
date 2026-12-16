import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { query: string; variables: Record<string, string> }[] = [];
let replies: (() => { ok: boolean; status: number; body: unknown })[] = [];

vi.mock("@forge/api", () => ({
  default: {
    asUser: () => ({
      requestTeamworkGraph: async (query: string, variables: Record<string, string>) => {
        calls.push({ query, variables });
        const r = replies.shift()!();
        return { ok: r.ok, status: r.status, json: async () => r.body };
      },
    }),
  },
}));

const { forgeTeamGraph } = await import("../src/backend/forge-twg");

const team = (name: string, field = "displayName") => ({
  node: { __typename: "AtlassianTeam", id: `ari:team/${name}`, [field]: name },
});

beforeEach(() => {
  calls.length = 0;
  replies = [];
});

describe("Teamwork Graph adapter", () => {
  it("asks for every user in one curated query, with identity ARIs", async () => {
    replies.push(() => ({
      ok: true,
      status: 200,
      body: { data: { u0: { edges: [team("Payments"), team("Payments")] }, u1: { edges: [] } } },
    }));
    const result = await forgeTeamGraph.teamsOf(["abc:1", "abc:2", "abc:1", "bad id!"]);
    expect(result).toEqual({ teams: { "abc:1": ["Payments"], "abc:2": [] } });
    expect(calls[0]!.variables).toEqual({
      u0: "ari:cloud:identity::user/abc:1",
      u1: "ari:cloud:identity::user/abc:2",
    });
    expect(calls[0]!.query).toContain("u1: atlassianUserInTeams(userId: $u1, first: 25)");
  });

  it("retries with the other name field when the first isn't in the schema", async () => {
    replies.push(() => ({
      ok: true,
      status: 200,
      body: { errors: [{ message: "Cannot query field 'displayName' on type 'AtlassianTeam'" }] },
    }));
    replies.push(() => ({
      ok: true,
      status: 200,
      body: { data: { u0: { edges: [team("Core", "name")] } } },
    }));
    expect(await forgeTeamGraph.teamsOf(["abc:1"])).toEqual({ teams: { "abc:1": ["Core"] } });
    expect(calls[1]!.query).toContain("... on AtlassianTeam { id name }");
  });

  it("reports errors and HTTP failures in plain words instead of throwing", async () => {
    replies.push(() => ({
      ok: true,
      status: 200,
      body: {
        data: null,
        errors: [{ message: "nope", extensions: { code: "FEATURE_UNAVAILABLE" } }],
      },
    }));
    expect(await forgeTeamGraph.teamsOf(["abc:1"])).toEqual({
      teams: {},
      problem: "Teamwork Graph returned an error (FEATURE_UNAVAILABLE): nope",
    });
    replies.push(() => ({ ok: false, status: 403, body: {} }));
    expect(await forgeTeamGraph.teamsOf(["abc:1"])).toEqual({
      teams: {},
      problem: "Teamwork Graph answered with HTTP 403.",
    });
  });

  it("makes no call when there is nobody to look up", async () => {
    expect(await forgeTeamGraph.teamsOf([])).toEqual({ teams: {} });
    expect(calls).toEqual([]);
  });
});

describe("consent", () => {
  it("lets Forge's consent error through so Jira can show Allow access", async () => {
    const consent = Object.assign(new Error("Authentication Required"), {
      name: "NEEDS_AUTHENTICATION_ERR",
    });
    replies.push(() => {
      throw consent;
    });
    await expect(forgeTeamGraph.teamsOf(["abc:1"])).rejects.toBe(consent);
  });
});
