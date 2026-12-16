// AuditGate CI check. Generated from apps/ci/src by `pnpm build`; don't edit.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHmac, timingSafeEqual } from "node:crypto";
// ../../packages/core/dist/severity.js
/** Lower number is more severe. Use for sorting. */
const SEVERITY_RANK = {
	Critical: 0,
	High: 1,
	Medium: 2,
	Low: 3,
	Informational: 4,
	Gas: 5
};
Object.fromEntries(Object.entries({
	Critical: "C",
	High: "H",
	Medium: "M",
	Low: "L",
	Informational: "I",
	Gas: "G"
}).map(([severity, prefix]) => [prefix, severity]));
/** Severities that can block a merge. */
function isGatingSeverity(severity) {
	return severity === "Critical" || severity === "High";
}
function compareSeverity(a, b) {
	return SEVERITY_RANK[a] - SEVERITY_RANK[b];
}
// ../../packages/jira/dist/property.js
/** Issue property key written on every finding issue. Indexed for JQL by the manifest. */
const ISSUE_PROPERTY_KEY = "auditgate";
/** JSON with object keys sorted at every level, so both apps hash exactly the same bytes. */
function canonicalJson(value) {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== void 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	return JSON.stringify(value);
}
function signatureOf(record, secret) {
	const unsigned = { ...record };
	delete unsigned.sig;
	return createHmac("sha256", secret).update(canonicalJson(unsigned)).digest("hex");
}
function verifySigned(record, secret) {
	if (!record || typeof record !== "object") return false;
	if (typeof record.sig !== "string" || !/^[0-9a-f]{64}$/.test(record.sig)) return false;
	const expected = Buffer.from(signatureOf(record, secret), "hex");
	const actual = Buffer.from(record.sig, "hex");
	return expected.length === actual.length && timingSafeEqual(expected, actual);
}
/**
* True when one of the signed-off commits is the commit being checked. Bitbucket often reports
* abbreviated hashes, so a prefix of at least 12 characters counts.
*/
function isReviewedCommit(reviewed, commit) {
	const c = commit.trim().toLowerCase();
	if (c.length < 12) return false;
	return reviewed.some((r) => r.startsWith(c) || r.length >= 12 && c.startsWith(r));
}
/** True only when the property was signed with this secret and not changed since. */
function verifyProperty(property, secret) {
	return verifySigned(property, secret);
}
// ../../packages/drift/dist/index.js
function normalize(path) {
	return path.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "");
}
/**
* Works out which audited files changed and which findings that affects. File-level: any change
* to a file drifts every finding located in it. That is deliberately strict. Line numbers move
* with every edit, so a line-level rule would miss changes rather than catch more of them.
*
* A finding's own files count as in scope even if the audit's scope list forgot them.
*/
function computeDrift({ auditedFiles, findings, changes }) {
	const scope = new Set(auditedFiles.map(normalize).filter(Boolean));
	for (const finding of findings) for (const loc of [finding, ...finding.extraLocations ?? []]) if (loc.file) scope.add(normalize(loc.file));
	const changed = /* @__PURE__ */ new Map();
	const outOfScope = /* @__PURE__ */ new Set();
	for (const change of changes) {
		const oldPath = change.oldPath ? normalize(change.oldPath) : void 0;
		const newPath = change.newPath ? normalize(change.newPath) : void 0;
		const auditedPath = [oldPath, newPath].find((p) => p !== void 0 && scope.has(p));
		if (!auditedPath) {
			const path = newPath ?? oldPath;
			if (path) outOfScope.add(path);
			continue;
		}
		const entry = {
			path: auditedPath,
			status: change.status
		};
		if (change.status === "renamed" && newPath && newPath !== auditedPath) entry.renamedTo = newPath;
		changed.set(auditedPath, entry);
	}
	const driftedFindings = [];
	for (const finding of findings) {
		const files = [...new Set([finding.file, ...(finding.extraLocations ?? []).map((l) => l.file)].filter(Boolean).map(normalize))].filter((f) => changed.has(f));
		if (files.length) driftedFindings.push({
			id: finding.id,
			externalId: finding.externalId,
			files
		});
	}
	return {
		changedFiles: [...changed.values()].sort((a, b) => a.path.localeCompare(b.path)),
		outOfScopeFiles: [...outOfScope].sort(),
		driftedFindings
	};
}
/**
* Reads a list of changed files as a person would paste it: the output of
* `git diff --name-status <audited-commit> HEAD`, or just one path per line.
*
*   M\tsrc/TokenVault.sol          modified
*   A\tsrc/New.sol                 added
*   D\tsrc/Old.sol                 removed
*   R087\tsrc/A.sol\tsrc/B.sol     renamed (similarity score ignored)
*   src/PriceOracle.sol            a bare path counts as modified
*
* Blank lines and lines starting with # are ignored. Columns may be separated by tabs or
* runs of spaces. Paths with spaces need tabs, which is what git prints.
*/
function parseChangedFiles(text) {
	const changes = [];
	for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const parts = line.includes("	") ? line.split("	").map((p) => p.trim()) : line.split(/\s+/);
		const code = /^([AMDRCTU])\d*$/i.exec(parts[0] ?? "")?.[1]?.toUpperCase();
		if (!code || parts.length < 2) {
			changes.push({
				status: "modified",
				oldPath: normalize(line),
				newPath: normalize(line)
			});
			continue;
		}
		const [first = "", second = ""] = parts.slice(1);
		if (code === "A") changes.push({
			status: "added",
			newPath: normalize(first)
		});
		else if (code === "D") changes.push({
			status: "removed",
			oldPath: normalize(first)
		});
		else if ((code === "R" || code === "C") && second) changes.push(code === "R" ? {
			status: "renamed",
			oldPath: normalize(first),
			newPath: normalize(second)
		} : {
			status: "added",
			newPath: normalize(second)
		});
		else changes.push({
			status: "modified",
			oldPath: normalize(first),
			newPath: normalize(first)
		});
	}
	return changes;
}
// ../../packages/gate/dist/index.js
const BLOCKING_STATUSES = [
	"Open",
	"InFix",
	"FixedPendingRecheck",
	"Drifted"
];
const GROUP_LABELS = [
	["Open", "open"],
	["InFix", "in fix"],
	["FixedPendingRecheck", "awaiting re-check"],
	["Drifted", "drifted"]
];
/**
* The status the gate should act on. A Verified or Accepted finding whose code changed is
* Drifted for the gate even before the stored status catches up, so a stale store can never
* let changed code through. Open, In fix and Pending re-check findings already block, and keep
* their own status so the message tells people what to do next.
*/
function effectiveStatus(finding, drifted) {
	if (drifted.has(finding.id) && (finding.status === "Verified" || finding.status === "AcceptedRisk")) return "Drifted";
	return finding.status;
}
function list$1(keys, max) {
	if (keys.length <= max) return keys.join(", ");
	return `${keys.slice(0, max).join(", ")} +${keys.length - max} more`;
}
/**
* Gate rule: fail while any Critical or High finding is Open, In fix, Fixed (pending re-check)
* or Drifted. Accepted risk passes and is named in the message. Lower severities never block.
*/
function evaluateGate(findings, drift, options = {}) {
	const max = options.maxKeysPerGroup ?? 8;
	const drifted = new Set(options.changesReviewed ? [] : drift?.driftedFindings.map((d) => d.id) ?? []);
	const gating = findings.filter((f) => isGatingSeverity(f.severity)).sort((a, b) => compareSeverity(a.severity, b.severity) || a.externalId.localeCompare(b.externalId));
	const groups = /* @__PURE__ */ new Map();
	const accepted = [];
	for (const finding of gating) {
		const status = effectiveStatus(finding, drifted);
		if (BLOCKING_STATUSES.includes(status)) groups.set(status, [...groups.get(status) ?? [], finding.externalId]);
		else if (status === "AcceptedRisk") accepted.push(finding.externalId);
	}
	const blocking = gating.map((f) => f.externalId).filter((id) => [...groups.values()].some((ids) => ids.includes(id)));
	const unreviewedFiles = options.blockOnUnreviewedChanges && !options.changesReviewed ? drift?.changedFiles.map((f) => f.path) ?? [] : [];
	const pass = blocking.length === 0 && unreviewedFiles.length === 0;
	const parts = [];
	if (pass) parts.push("AuditGate: no open Critical or High findings.");
	else {
		const summary = GROUP_LABELS.filter(([status]) => groups.has(status)).map(([status, label]) => {
			const ids = groups.get(status) ?? [];
			return `${ids.length} ${label} (${list$1(ids, max)})`;
		});
		if (unreviewedFiles.length) {
			const n = unreviewedFiles.length;
			summary.push(`${n} audited file${n === 1 ? "" : "s"} changed without re-review (${list$1(unreviewedFiles, max)})`);
		}
		parts.push(`Blocked by AuditGate: ${summary.join(", ")}.`);
	}
	if (accepted.length) parts.push(`Accepted risk: ${list$1(accepted, max)}.`);
	if (options.dashboardUrl) parts.push(`See ${options.dashboardUrl}`);
	return {
		pass,
		message: parts.join(" "),
		blocking,
		accepted,
		unreviewedFiles
	};
}
// src/check.ts
/** A problem with a message that's safe and useful to show in the job log. */
var CiError = class extends Error {
	name = "CiError";
};
/** The audited commit isn't in the checkout. */
var MissingCommit = class extends Error {
	name = "MissingCommit";
};
function isProperty(value) {
	const p = value;
	return !!p && typeof p === "object" && typeof p.externalId === "string" && typeof p.audit === "object" && p.audit !== null && typeof p.audit.id === "string";
}
function list(items, max = 6) {
	return items.length > max ? `${items.slice(0, max).join(", ")} and ${items.length - max} more` : items.join(", ");
}
const SECRET = /^[0-9a-f]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What's missing from the job's settings, in words a CI admin can act on. */
function configProblems(config) {
	const problems = [];
	if (!UUID.test(config.cloudId ?? "")) problems.push("Set AUDITGATE_JIRA_SITE_ID to your Jira site ID, e.g. 9b0cbf4e-290f-4451-a764-48f8ce6d207f.");
	if (!config.email) problems.push("Set AUDITGATE_JIRA_EMAIL to the Atlassian account's email.");
	if (!config.token) problems.push("Set AUDITGATE_JIRA_TOKEN to an Atlassian API token.");
	if (!SECRET.test(config.signingSecret ?? "")) problems.push("Set AUDITGATE_SIGNING_SECRET to the 64-character secret from Jira: AuditGate > Connect Bitbucket.");
	if (!config.repo) problems.push("Set AUDITGATE_REPO to owner/name.");
	if (!/^[0-9a-f]{7,40}$/i.test(config.head ?? "")) problems.push("Couldn't tell which commit to check. Set AUDITGATE_HEAD to a commit hash.");
	return problems;
}
async function runCiCheck(deps, config) {
	const problems = configProblems(config);
	if (problems.length) return {
		pass: false,
		message: `AuditGate isn't set up for this job. ${problems.join(" ")}`
	};
	const issues = await deps.findings(config);
	if (issues.length === 0) return {
		pass: true,
		message: `AuditGate: no audit in Jira covers ${config.repo}, so there is nothing to check. In Jira, the audit's workspace and repository must be ${config.repo}.`
	};
	const unverified = issues.filter((i) => !isProperty(i.property) || !verifyProperty(i.property, config.signingSecret));
	if (unverified.length) return {
		pass: false,
		message: `AuditGate can't verify the audit data on ${list(unverified.map((i) => i.key))} in Jira. In Jira, open AuditGate > Connect Bitbucket and click Sign issues. If that doesn't fix it, AUDITGATE_SIGNING_SECRET doesn't match Jira's.`
	};
	const verified = issues.map((i) => ({
		key: i.key,
		p: i.property
	}));
	const audit = verified.reduce((a, b) => b.p.audit.createdAt > a.p.audit.createdAt ? b : a).p.audit;
	const findings = verified.filter((f) => f.p.audit.id === audit.id).sort((a, b) => compareSeverity(a.p.severity, b.p.severity) || a.p.externalId.localeCompare(b.p.externalId));
	let text;
	try {
		text = await deps.nameStatus(audit.auditedCommit, config.head);
	} catch (error) {
		if (error instanceof MissingCommit) return {
			pass: false,
			message: `AuditGate: the audited commit ${audit.auditedCommit.slice(0, 7)} of "${audit.name}" isn't in this checkout. Fetch the full history (GitHub: fetch-depth: 0, GitLab: GIT_DEPTH: 0), and check the commit on the audit in Jira.`
		};
		throw error;
	}
	const drift = computeDrift({
		auditedFiles: audit.auditedFiles,
		findings: findings.map((f) => ({
			id: f.p.findingId,
			externalId: f.p.externalId,
			file: f.p.file,
			extraLocations: f.p.files.filter((file) => file !== f.p.file).map((file) => ({ file }))
		})),
		changes: parseChangedFiles(text)
	});
	const reviewed = isReviewedCommit(audit.reviewedCommits ?? [], config.head);
	const gate = evaluateGate(findings.map((f) => ({
		id: f.p.findingId,
		externalId: f.p.externalId,
		severity: f.p.severity,
		status: f.p.status
	})), drift, {
		blockOnUnreviewedChanges: audit.blockOnUnreviewedChanges,
		changesReviewed: reviewed
	});
	const keyOf = new Map(findings.map((f) => [f.p.externalId, f.key]));
	const parts = [gate.message];
	if (gate.blocking.length) parts.push(`Jira: ${list(gate.blocking.map((id) => `${id} ${keyOf.get(id) ?? ""}`.trim()))}.`);
	if (reviewed && drift.changedFiles.length) parts.push(`Changes up to ${config.head.slice(0, 7)} were signed off in a re-review.`);
	if (!gate.pass && !reviewed && drift.changedFiles.length) {
		const changed = await lastChanges(deps, drift.changedFiles.map((f) => f.path), config.head, audit.auditedCommit);
		if (changed) parts.push(changed);
	}
	parts.push(`Compared with ${audit.auditedCommit.slice(0, 7)} ("${audit.name}").`);
	return {
		pass: gate.pass,
		message: parts.join(" ")
	};
}
const MAX_LAST_CHANGED = 3;
/** "Last changed: src/TokenVault.sol by Ada Lovelace in a0ec94d." Best effort. */
async function lastChanges(deps, paths, head, since) {
	const lookup = deps.lastChange;
	if (!lookup) return void 0;
	const shown = paths.slice(0, MAX_LAST_CHANGED);
	const found = (await Promise.allSettled(shown.map((path) => lookup(path, head, since)))).flatMap((r, i) => r.status === "fulfilled" && r.value ? [`${shown[i]} by ${r.value.author} in ${r.value.commit.slice(0, 7)}`] : []);
	if (!found.length) return void 0;
	const more = paths.length - shown.length;
	return `Last changed: ${found.join("; ")}${more > 0 ? ` (and ${more} more file${more === 1 ? "" : "s"})` : ""}.`;
}
// src/adapters.ts
const run = promisify(execFile);
/** git, with arguments passed as a list: nothing goes through a shell. */
async function git(args, cwd) {
	const { stdout } = await run("git", args, {
		maxBuffer: 2e7,
		...cwd ? { cwd } : {}
	});
	return stdout;
}
const COMMIT = /^[0-9a-f]{7,40}$/i;
/** JQL string literal: quotes and backslashes escaped. */
function jqlString(value) {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}
/** Jira and git for a real job. `cwd` is the checkout; `fetchImpl` is for tests. */
function realDeps(cwd, fetchImpl = fetch) {
	return {
		async findings(config) {
			const found = [];
			const auth = `Basic ${Buffer.from(`${config.email}:${config.token}`).toString("base64")}`;
			let nextPageToken;
			do {
				let res;
				try {
					res = await fetchImpl(`https://api.atlassian.com/ex/jira/${encodeURIComponent(config.cloudId)}/rest/api/3/search/jql`, {
						method: "POST",
						headers: {
							Authorization: auth,
							Accept: "application/json",
							"Content-Type": "application/json"
						},
						body: JSON.stringify({
							jql: `issue.property[${ISSUE_PROPERTY_KEY}].repo = ${jqlString(config.repo)}`,
							fields: ["summary"],
							properties: [ISSUE_PROPERTY_KEY],
							maxResults: 100,
							...nextPageToken ? { nextPageToken } : {}
						})
					});
				} catch {
					throw new CiError("Couldn't reach Jira (api.atlassian.com). Re-run the job.");
				}
				if (res.status === 401 || res.status === 403) throw new CiError("Jira rejected AUDITGATE_JIRA_EMAIL and AUDITGATE_JIRA_TOKEN. Check that the token hasn't expired and can read Jira issues.");
				if (res.status === 404) throw new CiError("Jira couldn't find AUDITGATE_JIRA_SITE_ID.");
				if (!res.ok) throw new CiError(`Jira didn't answer the search (HTTP ${res.status}).`);
				const page = await res.json();
				for (const issue of page.issues ?? []) found.push({
					key: issue.key,
					property: issue.properties?.[ISSUE_PROPERTY_KEY]
				});
				nextPageToken = page.nextPageToken;
			} while (nextPageToken);
			return found;
		},
		async nameStatus(from, to) {
			for (const sha of [from, to]) {
				if (!COMMIT.test(sha)) throw new CiError(`"${sha}" isn't a commit hash.`);
				try {
					await git([
						"cat-file",
						"-e",
						`${sha}^{commit}`
					], cwd);
				} catch {
					if (sha === from) throw new MissingCommit(sha);
					throw new CiError(`The commit to check, ${sha.slice(0, 7)}, isn't in this checkout.`);
				}
			}
			return git([
				"diff",
				"--name-status",
				"-M",
				from,
				to,
				"--"
			], cwd);
		},
		async lastChange(path, head, since) {
			const [commit, author] = (await git([
				"log",
				"-1",
				"--format=%H%x1f%an",
				head,
				`^${since}`,
				"--",
				path
			], cwd)).trim().split("");
			return commit ? {
				commit,
				author: (author || "an unknown author").slice(0, 60)
			} : null;
		}
	};
}
// src/env.ts
function pick(env, input, name) {
	return (env[`INPUT_${input}`] || env[name] || "").trim();
}
/** The pull request's own head commit, not the merge commit GitHub checks out. */
function githubHead(env, io) {
	const path = env.GITHUB_EVENT_PATH;
	if (!path) return void 0;
	try {
		return JSON.parse(io.readFile(path) ?? "{}").pull_request?.head?.sha;
	} catch {
		return;
	}
}
async function readConfig(env, io) {
	const repo = (pick(env, "REPO", "AUDITGATE_REPO") || env.GITHUB_REPOSITORY || env.CI_PROJECT_PATH || "").toLowerCase();
	let head = pick(env, "HEAD", "AUDITGATE_HEAD") || githubHead(env, io) || env.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA || env.GITHUB_SHA || env.CI_COMMIT_SHA || "";
	if (!head) try {
		head = await io.gitHead();
	} catch {
		head = "";
	}
	return {
		cloudId: pick(env, "JIRA-SITE-ID", "AUDITGATE_JIRA_SITE_ID"),
		email: pick(env, "JIRA-EMAIL", "AUDITGATE_JIRA_EMAIL"),
		token: pick(env, "JIRA-TOKEN", "AUDITGATE_JIRA_TOKEN"),
		signingSecret: pick(env, "SIGNING-SECRET", "AUDITGATE_SIGNING_SECRET"),
		repo,
		head: head.trim()
	};
}
// src/main.ts
function report(config, pass, message) {
	console.log(message);
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary) appendFileSync(summary, `### AuditGate: ${pass ? "passed" : "blocked"}\n\n${message}\n\n${config ? `Repository ${config.repo}, commit ${config.head.slice(0, 7)}.\n` : ""}`);
	if (!pass && process.env.GITHUB_ACTIONS) console.log(`::error title=AuditGate::${message.replace(/%/g, "%25").replace(/\n/g, "%0A")}`);
}
async function main() {
	const config = await readConfig(process.env, {
		readFile: (path) => existsSync(path) ? readFileSync(path, "utf8") : void 0,
		gitHead: async () => (await git(["rev-parse", "HEAD"])).trim()
	});
	try {
		const result = await runCiCheck(realDeps(), config);
		report(config, result.pass, result.message);
		return result.pass ? 0 : 1;
	} catch (error) {
		const text = error instanceof CiError ? error.message : "an unexpected error. Re-run the job; if it keeps failing, open an issue with the log.";
		if (!(error instanceof CiError)) console.error(error);
		report(config, false, `AuditGate couldn't run: ${text}`);
		return 1;
	}
}
process.exitCode = await main();
export {};
