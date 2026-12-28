import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import {
	commentDensity,
	countEscapes,
	countFindings,
	countGuardrails,
	countUntaggedInstructions,
	diffPerformance,
	LAST_REPORT_QUERY,
	monthWindows,
	performanceRuns,
	renderReport,
	revertCount,
	runsSince,
	runsToCompare,
	summarizeCi,
	summarizePrs,
	treeMetricsAt,
} from "./metrics-report.mjs"

describe("monthWindows", () => {
	it("returns the last N complete calendar months, oldest first, in UTC", () => {
		const months = monthWindows(new Date("2026-12-19T10:00:00Z"), 3)
		assert.deepEqual(
			months.map(m => [m.label, m.from.toISOString(), m.to.toISOString()]),
			[
				["2026-09", "2026-09-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z"],
				["2026-10", "2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"],
				["2026-11", "2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"],
			]
		)
	})

	it("crosses a year boundary", () => {
		assert.deepEqual(
			monthWindows(new Date("2027-01-01T03:00:00Z"), 2).map(m => m.label),
			["2026-11", "2026-12"]
		)
	})
})

describe("summarizePrs", () => {
	const prs = [
		{ number: 1, author: "alice", isAgent: true },
		{ number: 2, author: "alice", isAgent: false },
		{ number: 3, author: "bob", isAgent: true },
		{ number: 4, author: "app/quanby-pr-bot", isAgent: true },
		{ number: 5, author: "dependabot[bot]", isAgent: false },
		{ number: 6, author: "ghost", isAgent: false },
	]

	it("counts merged PRs, agent share and human contributors", () => {
		assert.deepEqual(summarizePrs(prs), {
			merged: 6,
			agent: 3,
			agentShare: 50,
			contributors: ["alice", "bob"],
			bots: ["app/quanby-pr-bot", "dependabot[bot]", "ghost"],
		})
	})

	it("reports no share, not NaN or 0%, for a month with no PRs", () => {
		assert.deepEqual(summarizePrs([]), {
			merged: 0,
			agent: 0,
			agentShare: null,
			contributors: [],
			bots: [],
		})
	})
})

describe("revertCount", () => {
	it('counts only `Revert "…"` commits', () => {
		assert.equal(
			revertCount(
				[
					'Revert "feat: add thing"',
					"fix: follow-up to the revert",
					'revert "lowercase is not a git revert"',
					"Reverted the button colour",
					'Revert "Revert "feat: again""',
				],
				[]
			),
			2
		)
	})

	it("counts a rebase-merged revert PR once, not by both its title and its commit", () => {
		assert.equal(revertCount(['Revert "feat: x (#12)"'], ['Revert "feat: x (#12)"']), 1)
	})

	it("counts a revert merged with a merge commit from its PR title, once", () => {
		assert.equal(
			revertCount(
				["Merge pull request #90 from org/revert-89-thing", 'Revert "feat: squashed revert" (#91)'],
				['Revert "feat: thing"', 'Revert "feat: squashed revert"', "feat: unrelated"]
			),
			2
		)
	})
})

describe("countGuardrails", () => {
	const files = {
		"tooling/eslint/access-marker.mjs":
			"const rule = { create(context) { return {} } }\nconst ban = { message: 'Use X' }\n",
		"tooling/eslint/next.mjs":
			"paths: [{ name: 'a', message: 'Use b' }, { name: 'c', message: 'Use d' }]\n",
		"apps/web/eslint.config.mjs": "{ object: 'process', property: 'env', message: 'Use env' }\n",
		"apps/web/features/tickets/repo-hygiene.test.ts":
			'it("one", () => {})\nit.each([1])("two %s", () => {})\n\tit("three", () => {})\n',
		"apps/backend/test/access-markers.e2e-spec.ts": 'it("routes", () => {})\n',
		"tooling/eslint/access-marker.test.mjs": 'it("rule test, not a structural test", () => {})\n',
	}

	it("adds custom rules, restriction entries and structural tests", () => {
		assert.deepEqual(countGuardrails(files), {
			customRules: 1,
			restrictionEntries: 4,
			structuralTests: 4,
			total: 9,
		})
	})

	it("counts nothing when the files do not exist yet", () => {
		assert.deepEqual(countGuardrails({}), {
			customRules: 0,
			restrictionEntries: 0,
			structuralTests: 0,
			total: 0,
		})
	})
})

describe("countEscapes", () => {
	it("counts eslint-disable directives in comments", () => {
		assert.equal(
			countEscapes([
				"// eslint-disable-next-line no-console",
				"/* eslint-disable no-console -- CLI */",
				"const a = 1 // eslint-disable-line eqeqeq",
				"const text = 'mentions eslint-disable but is not a directive'",
				"x()",
			]),
			3
		)
	})
})

describe("commentDensity", () => {
	it("gives comment lines, total lines and the share per workspace", () => {
		const result = commentDensity({
			"apps/web": { comment: 25, total: 100 },
			"packages/db": { comment: 0, total: 0 },
		})
		assert.deepEqual(result, [
			{ workspace: "apps/web", comment: 25, total: 100, share: 25 },
			{ workspace: "packages/db", comment: 0, total: 0, share: 0 },
		])
	})
})

describe("summarizeCi", () => {
	const runs = [
		{ id: 1, minutes: 10, conclusion: "success" },
		{ id: 2, minutes: 4.5, conclusion: "failure" },
		{ id: 3, minutes: 0.5, conclusion: "cancelled" },
	]
	const failedJobs = ["CI / quality", "CI / quality", "CI / Web e2e auth"]

	it("sums minutes, divides by merged PRs and counts failures by check", () => {
		assert.deepEqual(summarizeCi(runs, failedJobs, 5), {
			runs: 3,
			minutes: 15,
			minutesPerPr: 3,
			failuresByCheck: [
				["CI / quality", 2],
				["CI / Web e2e auth", 1],
			],
			incomplete: null,
		})
	})

	it("does not divide by zero, or by an unknown PR count", () => {
		assert.equal(summarizeCi(runs, [], 0).minutesPerPr, null)
		assert.equal(summarizeCi(runs, [], null).minutesPerPr, null)
	})

	it("says when a failed run's jobs could not be read", () => {
		assert.equal(
			summarizeCi(runs, [], 5, { jobLookupsFailed: 2 }).incomplete,
			"jobs of 2 failed runs not read"
		)
	})

	it("says when some runs could not be timed or the list was cut off", () => {
		const timed = runs.slice(0, 2)
		assert.equal(summarizeCi(timed, [], 5, { skipped: 1 }).incomplete, "1 run not timed")
		assert.equal(
			summarizeCi(timed, [], 5, { truncatedAt: 1000 }).incomplete,
			"over 1000 runs; only the first 1000 read"
		)
	})
})

describe("diffPerformance", () => {
	const thresholds = { warn: 0.1, fail: 0.25, floors: { lcp: 200, p95: 15 } }
	const before = {
		thresholds,
		bundle: { "/a": 1000, "/b": 1000, "/c": 1000 },
		vitals: { login: { lcp: 2000 } },
		latency: { "health.check": { p95: 20 } },
	}

	it("lists what got better and what got worse", () => {
		const after = {
			thresholds,
			bundle: { "/a": 900, "/b": 1100, "/c": 1005 },
			vitals: { login: { lcp: 1500 } },
			latency: { "health.check": { p95: 60 } },
		}
		assert.deepEqual(diffPerformance(before, after), {
			improvements: ["client JS /a: 1000 -> 900 (-10%)", "login lcp: 2000 -> 1500 (-25%)"],
			regressions: ["client JS /b: 1000 -> 1100 (+10%)", "health.check p95: 20 -> 60 (+200%)"],
		})
	})

	it("ignores noise below the metric's floor", () => {
		const after = { ...before, latency: { "health.check": { p95: 30 } } }
		assert.deepEqual(diffPerformance(before, after), { improvements: [], regressions: [] })
	})

	it("compares only what both runs measured", () => {
		assert.deepEqual(diffPerformance(before, { thresholds, bundle: { "/new": 5 } }), {
			improvements: [],
			regressions: [],
		})
	})
})

describe("performance runs", () => {
	/** @param {string} at @param {number} id @param {string} [branch] @param {number} [head] */
	const artifact = (at, id, branch = "dev", head = 1) => ({
		created_at: at,
		expired: false,
		workflow_run: { id, head_branch: branch, repository_id: 1, head_repository_id: head },
	})

	it("takes only this repository's runs on dev, oldest first", () => {
		const runs = performanceRuns([
			artifact("2026-11-20T00:00:00Z", 3),
			artifact("2026-11-05T00:00:00Z", 2),
			artifact("2026-11-30T00:00:00Z", 4, "dev", 99),
			artifact("2026-11-30T00:00:00Z", 5, "feature"),
			{ ...artifact("2026-11-30T00:00:00Z", 6), expired: true },
		])
		assert.deepEqual(
			runs.map(run => run.id),
			[2, 3]
		)
	})

	const runs = performanceRuns([
		artifact("2026-09-10T00:00:00Z", 1),
		artifact("2026-11-05T00:00:00Z", 2),
		artifact("2026-11-20T00:00:00Z", 3),
	])
	const [october, november] = monthWindows(new Date("2026-12-01T00:00:00Z"), 2)

	it("compares a month's last run with the last one before the month, however old", () => {
		assert.deepEqual(runsToCompare(runs, november ?? assert.fail()), [1, 3])
	})

	it("has nothing to compare in a month without a run", () => {
		assert.equal(runsToCompare(runs, october ?? assert.fail()), null)
	})
})

describe("since the last report", () => {
	const runs = [
		{ at: new Date("2026-11-01T00:00:00Z"), id: 1 },
		{ at: new Date("2026-11-20T00:00:00Z"), id: 2 },
		{ at: new Date("2026-12-05T00:00:00Z"), id: 3 },
	]

	it("compares the newest run with the one the last report could see", () => {
		assert.deepEqual(runsSince(runs, new Date("2026-11-25T00:00:00Z")), [2, 3])
	})

	it("has nothing to compare without a run on both sides", () => {
		assert.equal(runsSince(runs, new Date("2026-10-01T00:00:00Z")), null)
		assert.equal(runsSince(runs, new Date("2026-12-25T00:00:00Z")), null)
	})

	it("counts only successful reports from dev, not a test run from another branch", () => {
		assert.match(LAST_REPORT_QUERY, /status=success/)
		assert.match(LAST_REPORT_QUERY, /branch=dev/)
	})

	it("keeps the heading when there is nothing to compare", () => {
		const text = renderReport([], new Date(), null)
		assert.match(text, /## Performance since the last report\n\nnot yet measured/)
	})

	it("shows both sides, even when one is empty", () => {
		const since = {
			at: new Date("2026-11-25T00:00:00Z"),
			improvements: ["login lcp: 300 -> 200 (-33%)"],
			regressions: [],
		}
		const text = renderReport([], new Date(), since)
		assert.match(text, /## Performance since the last report \(2026-11-25\)/)
		assert.match(text, /\*\*Improvements\*\*\n\n- login lcp/)
		assert.match(text, /\*\*Regressions\*\*\n\nnone/)
	})
})

describe("renderReport performance", () => {
	const base = {
		label: "2026-11",
		prs: null,
		reverts: null,
		guardrails: null,
		escapes: null,
		comments: null,
		ci: null,
	}

	it("shows both the improvements and the regressions", () => {
		const performance = {
			improvements: ["client JS /a: 1000 -> 900 (-10%)"],
			regressions: ["login lcp: 2000 -> 2600 (+30%)"],
		}
		const text = renderReport([{ ...base, performance }], new Date())
		assert.ok(text.includes("| Performance improvements / regressions | 1 / 1 |"))
		assert.match(text, /\*\*Performance improvements\*\*.*\n\n- client JS \/a/)
		assert.match(text, /\*\*Performance regressions\*\*.*\n\n- login lcp/)
	})

	it("says so when a side is empty", () => {
		const performance = { improvements: [], regressions: [] }
		const text = renderReport([{ ...base, performance }], new Date())
		assert.match(text, /\*\*Performance regressions\*\*.*\n\nnone/)
	})

	it("says not yet measured without two runs to compare", () => {
		const text = renderReport([{ ...base, performance: null }], new Date())
		assert.ok(text.includes("| Performance improvements / regressions | not yet measured |"))
	})
})

describe("renderReport", () => {
	const month = {
		label: "2026-11",
		prs: { merged: 40, agent: 30, agentShare: 75, contributors: ["alice"], bots: [] },
		reverts: 1,
		guardrails: { customRules: 1, restrictionEntries: 4, structuralTests: 4, total: 9 },
		escapes: 12,
		comments: [{ workspace: "apps/web", comment: 25, total: 100, share: 25 }],
		ci: {
			runs: 3,
			minutes: 15,
			minutesPerPr: 3,
			failuresByCheck: [["CI / quality", 2]],
			incomplete: null,
		},
	}

	it("covers every metric, states the revert rule and marks what is not measured", () => {
		const text = renderReport([month], new Date("2026-12-19T00:00:00Z"))
		for (const expected of [
			"Merged PRs to `dev`",
			"Contributors",
			"Agent share",
			"Revert rate",
			"2.5%",
			"Guardrails",
			"`eslint-disable`",
			"Comment lines",
			"CI failures by check",
			"CI minutes per merged PR",
			"Performance",
			"not yet measured",
			'only `Revert "…"` commits',
			"Follow-up fixes are not included",
		]) {
			assert.ok(text.includes(expected), `missing: ${expected}`)
		}
	})

	it("says n/a for minutes per PR in a month with no merged PRs, not 'not measured'", () => {
		const empty = {
			...month,
			prs: { merged: 0, agent: 0, agentShare: null, contributors: [], bots: [] },
			ci: { runs: 2, minutes: 3, minutesPerPr: null, failuresByCheck: [], incomplete: null },
		}
		const line = renderReport([empty], new Date())
			.split("\n")
			.find(l => l.startsWith("| CI minutes per merged PR"))
		assert.equal(line, "| CI minutes per merged PR | n/a |")
	})

	/** @param {string} name @param {object} overrides */
	const rowOf = (name, overrides) =>
		renderReport([{ ...month, ...overrides }], new Date())
			.split("\n")
			.find(l => l.startsWith(`| ${name} |`))

	it("never shows a revert rate it cannot compute as 0%", () => {
		assert.equal(rowOf("Revert rate", { prs: null, reverts: 2 }), "| Revert rate | not measured |")
		assert.equal(
			rowOf("Revert rate", {
				prs: { merged: 0, agent: 0, agentShare: null, contributors: [], bots: [] },
				reverts: 1,
			}),
			"| Revert rate | n/a |"
		)
		assert.equal(rowOf("Revert rate", { reverts: null }), "| Revert rate | not measured |")
	})

	it("says n/a for agent share in a month with no merged PRs", () => {
		assert.equal(
			rowOf("Agent share", {
				prs: { merged: 0, agent: 0, agentShare: null, contributors: [], bots: [] },
			}),
			"| Agent share | n/a |"
		)
	})

	it("flags CI minutes that are incomplete", () => {
		const line = rowOf("CI minutes (wall clock)", {
			ci: { ...month.ci, incomplete: "1 run not timed" },
		})
		assert.equal(line, "| CI minutes (wall clock) | 15 (1 run not timed) |")
	})

	it("flags minutes per PR too when the minutes are incomplete", () => {
		assert.equal(
			rowOf("CI minutes per merged PR", { ci: { ...month.ci, incomplete: "1 run not timed" } }),
			"| CI minutes per merged PR | 3 (incomplete) |"
		)
	})

	it("shows a metric that could not be gathered as not measured instead of failing", () => {
		const text = renderReport([{ ...month, ci: null, comments: null }], new Date())
		assert.ok(text.includes("not measured"))
	})
})

describe("countFindings", () => {
	it("counts findings by state across spec pages", () => {
		const pages = {
			"docs/specs/a.md":
				"**Finding 1 (open).** One.\n\ntext, see finding 1\n\n**Finding 2 (fixed).** Two.\n",
			"docs/specs/b/README.md": "**Finding 1 (open).** Three.\n**Finding 2 (accepted).** Four.\n",
		}
		assert.deepEqual(countFindings(pages), { pages: 2, open: 2, fixed: 1, accepted: 1 })
	})

	it("refuses to guess when a finding has no valid state", () => {
		for (const heading of [
			"**1. No marker.**",
			"**Finding 1.** No state.",
			"**Finding 1 (closed).** Unknown state.",
			"**finding 1 (open).** Wrong case.",
			"- **Finding 1 (open).** In a list.",
			"### Finding 1 (open)",
			"1. **Finding 1 (open).** In a numbered list.",
			"- [ ] **Finding 1 (open).** In a task list.",
			"**1.** Old style, bold number.",
			"**1 (open).** No word.",
			"  **Finding 1 (open).** Indented.",
			"**Finding #1 (open).** Number sign.",
			"**Finding 1a (open).** Letter.",
			"**Findings 1 (open).** Plural.",
		]) {
			assert.throws(
				() => countFindings({ "docs/specs/a.md": `**Finding 9 (open).** Fine.\n${heading}\n` }),
				/docs\/specs\/a\.md:2/,
				heading
			)
		}
	})

	it("ignores text that only mentions a finding or a number", () => {
		const text = [
			"finding 1 is mentioned at the start of a wrapped line",
			"- See finding 1.",
			"## 1. A section",
			"**2026-12-23** a date",
			"**3 of 5 paths** fail",
			"**1.5 seconds** is a number",
		].join("\n")
		assert.equal(countFindings({ "docs/specs/a.md": text }).open, 0)
	})

	it("can read every finding on this repository's spec pages", () => {
		const root = fileURLToPath(new URL("..", import.meta.url))
		const paths = globSync("docs/specs/**/*.md", { cwd: root })
		const pages = Object.fromEntries(
			paths.map(path => [path, readFileSync(join(root, path), "utf8")])
		)
		assert.ok(paths.length > 0)
		assert.doesNotThrow(() => countFindings(pages))
	})
})

describe("countUntaggedInstructions", () => {
	it("counts list items that do not start with an instruction tag", () => {
		const text = [
			"- **Enforced** — Checked.",
			"- **Not enforceable** — Judged.",
			"**Not enforceable** — A paragraph.",
			"- **`skill`**",
			"  - Nested, no tag.",
			"  - **Not enforceable** — Nested, tagged.",
			"* Mentions **Enforced** later.",
			"1. Numbered, no tag.",
			"| - | a table |",
			"---",
		].join("\n")
		assert.equal(countUntaggedInstructions([text, "- Another file."]), 5)
	})
})

describe("treeMetricsAt", () => {
	const original = process.cwd()
	const repo = mkdtempSync(join(tmpdir(), "metrics-"))
	const git = (/** @type {string[]} */ ...args) =>
		execFileSync(
			"git",
			[
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@example.com",
				"-c",
				"commit.gpgsign=false",
				...args,
			],
			{ cwd: repo, stdio: "pipe" }
		)
	const commit = (/** @type {Record<string, string>} */ files) => {
		for (const [path, content] of Object.entries(files)) {
			mkdirSync(dirname(join(repo, path)), { recursive: true })
			writeFileSync(join(repo, path), content)
		}
		git("add", "-A", "-f")
		git("commit", "-q", "--no-verify", "-m", "x")
	}

	before(() => {
		// A hook in a linked worktree sets GIT_DIR, which would send these commits
		// to the real repository.
		for (const name of execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" })
			.split("\n")
			.filter(Boolean)) {
			delete process.env[name]
		}
		git("init", "-q")
		commit({ "apps/mobile/package.json": "{}", "apps/mobile/lib/a.dart": "// one\nx\n" })
		commit({
			"apps/mobile/lib/a.freezed.dart": "// generated\n// generated\n",
			"apps/mobile/lib/a.g.dart": "// generated\n",
			"apps/mobile/lib/a.gr.dart": "// generated\n",
			"apps/mobile/lib/a.mocks.dart": "// generated\n",
			"apps/mobile/dist/a.js": "// generated\n",
			"apps/mobile/.next/a.js": "// generated\n",
			"apps/mobile/root.ts": "// two\ny\n",
			"docs/specs/a.md": "**Finding 1 (open).** One.\n",
			"docs/specs/a.cfg": "**1. not a page**\n",
			".ruler/AGENTS.md": "- **Enforced** — Yes.\n- No tag.\n",
			".ruler/skills/README.md": "one\n",
			".ruler/skills/own/SKILL.md": "- one\n- two\n",
			".ruler/skills/own-too/SKILL.md": "one\n",
			".ruler/skills/copied/SKILL.md": "one\n",
			".ruler/skills/copied/SOURCE.md": "one\n",
			".ruler/skills/copied/references/deep/x.md": "one\ntwo\n",
			".ruler/skills/copied/script.py": "one\n",
		})
		process.chdir(repo)
	})
	after(() => {
		process.chdir(original)
		rmSync(repo, { recursive: true, force: true })
	})

	it("leaves generated files out of both comment and total lines", () => {
		assert.deepEqual(treeMetricsAt("HEAD", "test").comments, [
			{ workspace: "apps/mobile", comment: 2, total: 4, share: 50 },
		])
	})

	it("counts findings, skills and untagged rule instructions", () => {
		const { findings, skills, untagged } = treeMetricsAt("HEAD", "test")
		assert.deepEqual(findings, { pages: 1, open: 1, fixed: 0, accepted: 0 })
		assert.deepEqual(skills, { vendored: 1, local: 2, lines: 8 })
		assert.equal(untagged, 1)
	})

	it("reads the given revision, not the working tree", () => {
		const { comments, findings, skills, untagged } = treeMetricsAt("HEAD~1", "test")
		assert.equal(comments?.[0]?.comment, 1)
		assert.deepEqual(findings, { pages: 0, open: 0, fixed: 0, accepted: 0 })
		assert.deepEqual(skills, { vendored: 0, local: 0, lines: 0 })
		assert.equal(untagged, 0)
	})

	it("reads pages whose names are not ASCII", () => {
		commit({ "docs/specs/señal.md": "**Finding 1 (open).** One.\n" })
		assert.equal(treeMetricsAt("HEAD", "test").findings?.open, 2)
	})

	it("keeps the other metrics when one cannot be read", () => {
		commit({
			"docs/specs/a.md": "**1. No marker.**\n",
			".ruler/AGENTS.md": "- No tag.\n- No tag.\n",
		})
		const metrics = treeMetricsAt("HEAD", "test")
		assert.equal(metrics.findings, null)
		assert.equal(metrics.untagged, 2)

		const before = treeMetricsAt("HEAD~1", "test")
		assert.equal(before.findings?.open, 2)
		assert.equal(before.untagged, 1)
	})
})

describe("renderReport tree metrics", () => {
	const tree = {
		comments: [
			{ workspace: "apps/web", comment: 25, total: 100, share: 25 },
			{ workspace: "packages/db", comment: 5, total: 50, share: 10 },
		],
		findings: { pages: 2, open: 4, fixed: 2, accepted: 1 },
		skills: { vendored: 31, local: 37, lines: 31603 },
		untagged: 55,
	}
	const month = {
		label: "2026-12",
		prs: null,
		reverts: null,
		guardrails: null,
		escapes: null,
		ci: null,
		...tree,
	}
	const january = new Date("2027-01-01T03:00:00Z")
	const rows = [
		"| Verification debt (open findings) | 4 |",
		"| Findings: open / fixed / accepted | 4 / 2 / 1 |",
		"| Hand-written comment lines | 30 |",
		"| Skills (vendored / local) | 68 (31 / 37) |",
		"| Skill Markdown lines | 31603 |",
		"| Rule instructions without a tag | 55 |",
	]

	it("shows each metric per month", () => {
		const lines = renderReport([month], january).split("\n")
		for (const row of rows) assert.ok(lines.includes(row), `missing: ${row}`)
	})

	it("shows the same metrics for dev now, with comments per workspace", () => {
		const text = renderReport([], january, null, { sha: "92e8129", ...tree })
		const section = text.split("## `dev` now (92e8129)")[1]?.split("\n## ")[0] ?? ""
		for (const row of rows) assert.ok(section.includes(row), `missing: ${row}`)
		assert.ok(section.includes("| packages/db | 5 | 50 | 10% |"))
	})

	it("says not measured for what could not be read, and n/a before any spec page", () => {
		const unread = { ...month, comments: null, findings: null, skills: null, untagged: null }
		const text = renderReport([unread], january)
		for (const row of rows) {
			assert.ok(text.includes(`| ${row.split(" | ")[0]?.slice(2)} | not measured |`), row)
		}
		const none = { ...month, findings: { pages: 0, open: 0, fixed: 0, accepted: 0 } }
		assert.ok(renderReport([none], january).includes("| Verification debt (open findings) | n/a |"))
	})

	it("notes the new comment definition through its first monthly report only", () => {
		for (const day of [january, new Date("2027-01-31T23:59:59Z")]) {
			assert.match(renderReport([month], day), /Definition change.*generated files/)
		}
		assert.doesNotMatch(
			renderReport([month], new Date("2027-02-01T03:00:00Z")),
			/Definition change/
		)
	})

	it("defines each metric in the legend", () => {
		const legend = renderReport([month], january).split("## Definitions")[1] ?? ""
		for (const term of [
			"**Comment lines:**",
			"**Verification debt:**",
			"**Skills:**",
			"**Rule instructions without a tag:**",
		]) {
			assert.ok(legend.includes(term), `missing: ${term}`)
		}
	})
})
