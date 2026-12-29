import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import {
	countLines,
	inventoryProblems,
	readRepository,
	skillsLoaded,
	usageReport,
} from "./skill-inventory.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))

const entry = (name, more = {}) => ({
	name,
	type: "local",
	owner: "someone",
	reason: `Says how this repository does ${name}.`,
	consumer: "task: any work",
	review: "2027-01-28",
	...more,
})
/** Two skills: `start`, which the rules name, and `copy`, which `start` loads. */
const repository = (change = {}) => ({
	inventory: {
		ceiling: { lines: 10, reason: "The first count." },
		usageWindow: { from: "2026-12-30", to: "2027-01-28" },
		skills: [entry("copy", { type: "vendored", consumer: "start" }), entry("start")],
	},
	folders: {
		copy: { sourced: true, pinned: true, text: "" },
		start: { sourced: false, pinned: false, text: "Load `copy` next." },
	},
	rules: "Use `start` for any work.",
	lines: 10,
	...change,
})
const problemsWith = edit => {
	const state = repository()
	edit(state)
	return inventoryProblems(state)
}

describe("the skill inventory", () => {
	it("accepts a complete one", () => assert.deepEqual(inventoryProblems(repository()), []))

	for (const [problem, edit, message] of [
		["a folder without an entry", s => s.inventory.skills.pop(), /start: add an entry/],
		["an entry without a folder", s => delete s.folders.copy, /copy: .*has no folder/],
		["two entries for one skill", s => s.inventory.skills.push(entry("start")), /start: .*once/],
		["a wrong type", s => (s.inventory.skills[0].type = "local"), /copy: .*"vendored"/],
		["an unknown type", s => (s.inventory.skills[1].type = "ours"), /start: .*"local"/],
		["a copy that is not pinned", s => (s.folders.copy.pinned = false), /copy: pin/],
		["a pin without a SOURCE.md", s => (s.folders.start.pinned = true), /start: .*SOURCE\.md/],
		["no owner", s => delete s.inventory.skills[0].owner, /copy: .*owner/],
		["a blank owner", s => (s.inventory.skills[0].owner = " "), /copy: .*owner/],
		["no reason", s => (s.inventory.skills[0].reason = ""), /copy: .*reason/],
		["no consumer", s => delete s.inventory.skills[0].consumer, /copy: .*consumer/],
		["no review date", s => delete s.inventory.skills[0].review, /copy: .*review/],
		["an impossible date", s => (s.inventory.skills[0].review = "2027-02-30"), /copy: .*review/],
		["an unknown consumer", s => (s.inventory.skills[0].consumer = "gone"), /copy: .*gone/],
		["itself as consumer", s => (s.inventory.skills[1].consumer = "start"), /start: .*itself/],
		[
			"a consumer that never names it",
			s => (s.folders.start.text = "copy"),
			/copy: start .*`copy`/,
		],
		["a task no rule routes", s => (s.rules = "start"), /start: .*\.ruler/],
		["too many lines", s => (s.lines = 11), /11 Markdown lines, 1 over the ceiling of 10/],
		["a ceiling without a reason", s => (s.inventory.ceiling.reason = ""), /ceiling.*reason/],
		[
			"a ceiling that is no number",
			s => (s.inventory.ceiling.lines = "10"),
			/ceiling.*whole number/,
		],
	]) {
		it(`reports ${problem}`, () => {
			const problems = problemsWith(edit)
			assert.equal(problems.length, 1, problems.join("\n"))
			assert.match(problems[0], message)
		})
	}

	it("counts a last line without a newline", () => {
		assert.equal(countLines("a\nb\n"), 2)
		assert.equal(countLines("a\nb"), 2)
		assert.equal(countLines(""), 0)
	})

	it("holds for this repository", () => {
		const state = readRepository(root)
		assert.ok(Object.keys(state.folders).length > 1)
		assert.deepEqual(inventoryProblems(state), [])
	})
})

describe("skill use in pull requests", () => {
	it("reads the line of the template, whatever its form", () => {
		assert.deepEqual(skillsLoaded("## Skills\n\nSkills loaded: `start`, copy\n"), ["start", "copy"])
		assert.deepEqual(skillsLoaded("**Skills loaded:** start copy, start"), ["start", "copy"])
		assert.deepEqual(skillsLoaded("Skills loaded: none"), [])
	})

	it("tells an empty line from none", () => {
		assert.equal(skillsLoaded("Skills loaded:\n\nMore text"), null)
		assert.equal(skillsLoaded("Skills loaded: <!-- names, or none -->"), null)
		assert.equal(skillsLoaded("No such line"), null)
		assert.equal(skillsLoaded(null), null)
	})

	const { inventory } = repository()
	const prs = [
		{ number: 1, body: "Skills loaded: start", mergedAt: "2026-12-30T00:00:00Z" },
		{ number: 2, body: "Skills loaded: start, strat", mergedAt: "2027-01-28T23:59:59Z" },
		{ number: 3, body: "nothing", mergedAt: "2027-01-10T10:00:00Z" },
		{ number: 4, body: "Skills loaded: copy", mergedAt: "2027-01-29T00:00:00Z" },
		{ number: 5, body: "Skills loaded: copy", mergedAt: "2026-12-29T23:59:59Z" },
	]

	it("counts only pull requests merged in the window", () => {
		const report = usageReport(inventory, prs, "2027-01-10")
		assert.match(report, /2026-12-30 to 2027-01-28, 18 days left/)
		assert.match(report, /3 merged pull requests, 2 with a filled-in line/)
		assert.match(report, /without one: #3/)
		assert.match(report, /start: 2/)
		assert.match(report, /Unknown names: strat \(#2\)/)
		assert.match(report, /No recorded use yet: copy/)
	})

	it("asks for a decision once the window has ended, and only then", () => {
		assert.doesNotMatch(usageReport(inventory, prs, "2027-01-28"), /Remove/)
		const ended = usageReport(inventory, prs, "2027-01-29")
		assert.match(ended, /ended/)
		assert.match(ended, /Remove these in one pull request, or give each a `keep` reason.*: copy/)
	})

	it("accepts a written reason to keep a skill", () => {
		const kept = structuredClone(inventory)
		kept.skills[0].keep = "Needed for the yearly audit."
		const report = usageReport(kept, prs, "2027-01-29")
		assert.match(report, /Kept without recorded use: copy \(Needed for the yearly audit\.\)/)
		assert.doesNotMatch(report, /Remove/)
	})
})

describe("a pull request that changes the ceiling or removes a skill", () => {
	let directory
	const git = (...args) => execFileSync("git", args, { cwd: directory, stdio: "pipe" })
	const write = (file, text) => {
		mkdirSync(dirname(join(directory, file)), { recursive: true })
		writeFileSync(join(directory, file), text)
	}
	const run = command =>
		spawnSync(process.execPath, [join(directory, "scripts/skill-inventory.mjs"), command], {
			cwd: directory,
			encoding: "utf8",
		})
	const save = edit => {
		const { inventory } = repository({})
		inventory.ceiling.lines = 4
		edit?.(inventory)
		write(".ruler/skills/inventory.json", JSON.stringify(inventory))
	}
	const commit = () => {
		git("add", "-A")
		git("commit", "--quiet", "--allow-empty", "-m", "x")
	}

	before(() => {
		directory = mkdtempSync(join(tmpdir(), "skill-inventory-"))
		const location = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" })
		for (const name of location.trim().split("\n")) delete process.env[name]
		git("init", "--quiet")
		git("config", "user.name", "Test")
		git("config", "user.email", "test@example.test")
		git("config", "commit.gpgsign", "false")
		cpSync(
			join(root, "scripts/skill-inventory.mjs"),
			join(directory, "scripts/skill-inventory.mjs")
		)
		write(".ruler/skills/start/SKILL.md", "Load `copy` next.\nMore.\n")
		write(".ruler/skills/copy/SKILL.md", "Copied.\n")
		write(".ruler/skills/copy/SOURCE.md", "Source.\n")
		write(".ruler/AGENTS.md", "Use `start` for any work.\n")
		write("scripts/vendored-skills.json", JSON.stringify({ copy: {} }))
		commit()
	})

	after(() => rmSync(directory, { recursive: true, force: true }))

	it("passes when the inventory is new", () => {
		save()
		commit()
		assert.equal(run("check").status, 0, run("check").stderr)
	})

	it("fails when the ceiling goes up without a new reason, and passes with one", () => {
		save(inventory => (inventory.ceiling.lines = 9))
		commit()
		const { status, stderr } = run("check")
		assert.equal(status, 1)
		assert.match(stderr, /4 to 9.*ceiling\.reason/)

		git("reset", "--quiet", "--hard", "HEAD^")
		save(inventory => (inventory.ceiling = { lines: 9, reason: "A new skill for audits." }))
		commit()
		assert.equal(run("check").status, 0)
		git("reset", "--quiet", "--hard", "HEAD^")
	})

	it("fails when a removed skill leaves pointers or its lines behind", () => {
		git("rm", "--quiet", "-r", ".ruler/skills/copy")
		save(inventory => inventory.skills.shift())
		commit()
		const { status, stderr } = run("check")
		assert.equal(status, 1)
		assert.match(stderr, /copy.*\.ruler\/skills\/start\/SKILL\.md/)
		assert.match(stderr, /copy.*scripts\/vendored-skills\.json/)
		assert.match(stderr, /pnpm skills:prune/)

		write(".ruler/skills/start/SKILL.md", "Nothing next.\nMore.\n")
		write("scripts/vendored-skills.json", "{}")
		assert.equal(run("prune").status, 0)
		assert.equal(
			JSON.parse(readFileSync(join(directory, ".ruler/skills/inventory.json"), "utf8")).ceiling
				.lines,
			2
		)
		git("add", "-A")
		git("commit", "--quiet", "--amend", "-m", "x")
		assert.equal(run("check").status, 0, run("check").stderr)
	})

	it("prune never raises the ceiling", () => {
		save(inventory => {
			inventory.skills.shift()
			inventory.ceiling.lines = 1
		})
		run("prune")
		const saved = JSON.parse(readFileSync(join(directory, ".ruler/skills/inventory.json"), "utf8"))
		assert.equal(saved.ceiling.lines, 1)
	})
})

describe("where it is used", () => {
	const read = file => readFileSync(join(root, file), "utf8")

	it("the pull request template asks for the skills", () => {
		const template = read(".github/pull_request_template.md")
		assert.match(template, /^Skills loaded:/m)
		assert.equal(skillsLoaded(template), null)
	})

	it("CI checks each pull request, and the monthly report shows the use", () => {
		assert.match(read(".github/workflows/ci.yml"), /node scripts\/skill-inventory\.mjs check/)
		assert.match(
			read(".github/workflows/metrics-report.yml"),
			/node scripts\/skill-inventory\.mjs usage/
		)
	})
})
