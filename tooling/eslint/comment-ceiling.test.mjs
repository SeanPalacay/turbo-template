import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"
import { after, before, beforeEach, describe, it } from "node:test"

import {
	COMMENT_LINE,
	isRaiseApproved,
	linesPerWorkspace,
	overages,
	parseCeiling,
	pruned,
	raises,
} from "./comment-ceiling.mjs"

const root = path.join(import.meta.dirname, "../..")
const script = path.join(import.meta.dirname, "comment-ceiling.mjs")
const FILE = "tooling/eslint/comment-ceiling.json"
const read = (/** @type {string} */ file) => readFileSync(path.join(root, file), "utf8")

void describe("the comment ceiling", () => {
	const ceiling = parseCeiling(read(FILE))
	const counts = linesPerWorkspace(COMMENT_LINE, { cwd: root })

	void it("holds for every workspace", () => {
		assert.deepEqual(overages(ceiling, counts), [])
	})

	void it("has one number for each workspace", () => {
		assert.deepEqual(
			Object.keys(ceiling).sort(),
			Object.keys(counts).sort(),
			`Give a new workspace a number in ${FILE}, or run \`pnpm comments:prune\` after deleting one. See tooling/eslint/README.md#comment-ceiling.`
		)
	})
})

void describe("overages", () => {
	void it("names the workspace, the overage, the allowed kinds and the guide", () => {
		const [message, ...others] = overages(
			{ "apps/web": 10, "packages/db": 5 },
			{ "apps/web": 11, "packages/db": 5 }
		)
		assert.deepEqual(others, [])
		assert.match(message ?? "", /apps\/web has 11 comment lines, 1 over its ceiling of 10/)
		for (const kind of [
			"external constraint",
			"security reason",
			"eslint-disable",
			"JSDoc on a package's public export",
		]) {
			assert.ok(message?.includes(kind), kind)
		}
		const guide = /tooling\/eslint\/README\.md#([a-z-]+)/.exec(message ?? "")?.[1]
		assert.ok(guide)
		const headings = [...read("tooling/eslint/README.md").matchAll(/^#+ (.+)$/gm)]
		assert.ok(headings.some(([, text]) => text?.toLowerCase().replaceAll(" ", "-") === guide))
	})

	void it("treats a workspace without a number as zero", () => {
		assert.match(overages({}, { "packages/new": 2 })[0] ?? "", /packages\/new .* 2 over/)
	})
})

void describe("parseCeiling", () => {
	void it("rejects a value that no count can exceed", () => {
		for (const value of ['"9"', "null", "1e999", "-1", "1.5"]) {
			assert.throws(() => parseCeiling(`{ "apps/web": ${value} }`), /apps\/web/, value)
		}
		assert.throws(() => parseCeiling("[]"))
	})
})

void describe("pruned", () => {
	void it("lowers numbers, never raises or adds one, and drops deleted workspaces", () => {
		assert.deepEqual(
			pruned(
				{ "apps/web": 10, "packages/db": 5, "packages/gone": 3 },
				{ "apps/web": 8, "packages/db": 9, "packages/new": 4 }
			),
			{ "apps/web": 8, "packages/db": 5 }
		)
	})
})

void describe("a raised number", () => {
	void it("is a higher number or a new workspace, not a lower one", () => {
		assert.deepEqual(
			raises(
				{ "apps/web": 10, "packages/db": 5 },
				{ "apps/web": 11, "packages/db": 4, "a/new": 1 }
			),
			["apps/web: 10 to 11", "a/new: 0 to 1"]
		)
	})

	void it("needs the label or the checked box of the pull request template", () => {
		const template = read(".github/pull_request_template.md")
		const checked = template.replace(/- \[ \](.*comment-ceiling)/, "- [x]$1")
		assert.notEqual(checked, template)
		const label = [{ name: "comment-ceiling" }]
		assert.equal(isRaiseApproved({ body: template, labels: [] }), false)
		assert.equal(isRaiseApproved({ body: null, labels: [{ name: "agent" }] }), false)
		assert.equal(isRaiseApproved({ body: checked, labels: [] }), true)
		assert.equal(isRaiseApproved({ body: null, labels: label }), true)
		const box = /^- \[x\].*comment-ceiling.*$/m.exec(checked)?.[0] ?? ""
		assert.equal(isRaiseApproved({ body: box, labels: [] }), true)
		assert.equal(isRaiseApproved({ body: `<!--\n${box}\n-->`, labels: [] }), false)
		assert.equal(isRaiseApproved({ body: `<!--\n${box}`, labels: [] }), false)
		assert.equal(
			isRaiseApproved({ body: "- [x] Ran comment-ceiling.test.mjs, no number raised", labels: [] }),
			false
		)
	})
})

void describe("the commands, in a repository of their own", () => {
	const repo = mkdtempSync(path.join(tmpdir(), "comment-ceiling-"))
	const event = path.join(repo, "event.json")
	// A hook in a linked worktree sets GIT_DIR, which would point git at the real repository.
	/** @type {NodeJS.ProcessEnv} */
	const env = { ...process.env, GITHUB_EVENT_PATH: event }
	for (const name of execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" })
		.split("\n")
		.filter(Boolean)) {
		delete env[name]
	}

	const git = (/** @type {string[]} */ ...args) =>
		execFileSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@t.local", "-c", "commit.gpgsign=false", ...args],
			{
				cwd: repo,
				env,
				stdio: "pipe",
			}
		)
	const write = (/** @type {string} */ file, /** @type {string} */ text) => {
		mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
		writeFileSync(path.join(repo, file), text)
	}
	const commit = (/** @type {Record<string, string>} */ files) => {
		for (const [file, text] of Object.entries(files)) write(file, text)
		git("add", "-A")
		git("commit", "-q", "--no-verify", "--allow-empty", "-m", "x")
	}
	const cli = (/** @type {string} */ command) => {
		const { status, stdout, stderr } = spawnSync(process.execPath, [script, command], {
			cwd: repo,
			env,
			encoding: "utf8",
		})
		return { status, output: stdout + stderr }
	}
	const pullRequest = (
		/** @type {string | null} */ body = null,
		/** @type {string[]} */ ...labels
	) =>
		writeFileSync(
			event,
			JSON.stringify({ pull_request: { body, labels: labels.map(name => ({ name })) } })
		)

	before(() => {
		git("init", "-q")
		writeFileSync(path.join(repo, ".git/info/exclude"), "event.json\n")
	})
	beforeEach(() => {
		commit({
			"apps/a/package.json": "{}",
			"apps/a/a.ts": "// one\nx // trailing\n",
			"apps/a/a.g.dart": "// generated\n",
			[FILE]: '{ "apps/a": 5 }\n',
		})
	})
	after(() => rmSync(repo, { recursive: true, force: true }))

	void it("prune rewrites the file with the lower number, and then has nothing to do", () => {
		assert.equal(cli("prune").status, 0)
		assert.equal(readFileSync(path.join(repo, FILE), "utf8"), '{\n\t"apps/a": 1\n}\n')
		assert.match(cli("prune").output, /Nothing to lower/)
	})

	void it("prune leaves a number that is already exceeded", () => {
		commit({ [FILE]: '{\n\t"apps/a": 0\n}\n' })
		cli("prune")
		assert.equal(readFileSync(path.join(repo, FILE), "utf8"), '{\n\t"apps/a": 0\n}\n')
	})

	void it("check-raise fails on a raised number until the pull request has the label", () => {
		commit({ [FILE]: '{ "apps/a": 6 }\n' })
		pullRequest()
		const refused = cli("check-raise")
		assert.equal(refused.status, 1)
		assert.match(refused.output, /apps\/a: 5 to 6/)
		assert.match(refused.output, /`comment-ceiling` label/)

		pullRequest(null, "comment-ceiling")
		assert.equal(cli("check-raise").status, 0)
	})

	void it("check-raise accepts the checked box", () => {
		commit({ [FILE]: '{ "apps/a": 6 }\n' })
		pullRequest(read(".github/pull_request_template.md").replaceAll("- [ ]", "- [x]"))
		assert.equal(cli("check-raise").status, 0)
	})

	void it("counts every source file type and comment form, and no generated file", () => {
		commit({ "packages/b/package.json": "{}", "packages/b/z.md": "// not source\n" })
		const count = () => linesPerWorkspace(COMMENT_LINE, { cwd: repo })["packages/b"]
		assert.equal(count(), 0)
		for (const ext of ["ts", "tsx", "js", "mjs", "cjs", "dart"]) {
			const before = count() ?? 0
			commit({ [`packages/b/src/a.${ext}`]: "/*\n * two\n */\n\t// four\nx\n" })
			assert.equal(count(), before + 4, ext)
		}
		const before = count()
		commit(
			Object.fromEntries(
				["a.freezed.dart", "a.g.dart", "a.gr.dart", "a.mocks.dart", "dist/a.js", ".next/a.js"].map(
					file => [`packages/b/${file}`, "// generated\n"]
				)
			)
		)
		assert.equal(count(), before)
	})

	void it("counts the same when git is set to color its output", () => {
		git("config", "color.ui", "always")
		try {
			assert.equal(linesPerWorkspace(COMMENT_LINE, { cwd: repo })["apps/a"], 1)
			assert.equal(cli("prune").status, 0)
			assert.equal(readFileSync(path.join(repo, FILE), "utf8"), '{\n\t"apps/a": 1\n}\n')
		} finally {
			git("config", "--unset", "color.ui")
		}
	})

	void it("check-raise accepts a lower number and the pull request that adds the file", () => {
		pullRequest()
		commit({ [FILE]: '{ "apps/a": 4 }\n' })
		assert.equal(cli("check-raise").status, 0)

		git("rm", "-q", FILE)
		commit({})
		commit({ [FILE]: '{ "apps/a": 9 }\n' })
		assert.equal(cli("check-raise").status, 0)
	})

	void it("check-raise fails when it cannot read the commit before", () => {
		pullRequest()
		git("checkout", "-q", "--orphan", "alone")
		commit({})
		assert.equal(cli("check-raise").status, 1)
	})

	void it("an unknown command fails", () => {
		assert.equal(cli("raise").status, 1)
	})
})

void describe("the comment ceiling workflow", () => {
	void it("runs again when the label or the description changes, and can see the base", () => {
		const workflow = read(".github/workflows/comment-ceiling.yml")
		for (const type of ["opened", "synchronize", "edited", "labeled", "unlabeled"]) {
			assert.match(workflow, new RegExp(`types: \\[.*\\b${type}\\b.*\\]`), type)
		}
		assert.match(workflow, /fetch-depth: 2/)
		assert.match(workflow, /run: node tooling\/eslint\/comment-ceiling\.mjs check-raise/)
	})
})
