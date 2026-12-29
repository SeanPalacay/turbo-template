import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs"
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
		["an empty task", s => (s.inventory.skills[1].consumer = "task: "), /start: .*consumer/],
		["a consumer that is no text", s => (s.inventory.skills[0].consumer = 1), /copy: .*consumer/],
		[
			"a built-in name",
			s => (s.inventory.skills[0].consumer = "constructor"),
			/constructor is no skill/,
		],
		["an entry that is no object", s => s.inventory.skills.push(null), /entry 3/],
		["no ceiling", s => delete s.inventory.ceiling, /ceiling/],
		["no list", s => (s.inventory.skills = {}), /skills/],
		["no window", s => delete s.inventory.usageWindow, /usageWindow/],
		["a window without a real start", s => (s.inventory.usageWindow.from = "1"), /usageWindow/],
		["a window without a real end", s => (s.inventory.usageWindow.to = "soon"), /usageWindow/],
		["a reversed window", s => (s.inventory.usageWindow.to = "2026-01-01"), /usageWindow/],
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

	it("doesn't ask for pins in a project that removed the pin file", () => {
		assert.deepEqual(
			problemsWith(s => (s.folders.copy.pinned = null)),
			[]
		)
	})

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
	for (const body of [
		"## Skills\n\nSkills loaded: `start`, copy\n",
		"## Skills\r\n\r\nSkills loaded: `start`, copy.\r\n",
		"**Skills loaded:** start copy, start",
		"**Skills loaded**: start; copy",
		"_Skills loaded:_ start/copy",
		"- Skills loaded: Start, /copy",
		'Skills loaded: [start](.ruler/skills/start/SKILL.md), "copy"',
		"Skills loaded:\nstart, copy\n\nMore text",
		"Skills loaded: start,\ncopy\n\nMore text",
		"> Skills loaded: start, copy",
		"Skills loaded:\n\n- start\n\n- copy\n\nMore text",
		"Skills loaded:\n\n- `start`\n- copy\n\n- [ ] A checkbox",
		"Skills loaded:\r\n\r\n- `start`\r\n- copy\r\n",
		"Skills loaded: start <!-- a comment -->\n- copy",
	]) {
		it(`reads ${JSON.stringify(body)}`, () => {
			const expected = body.includes("comment") ? ["start"] : ["start", "copy"]
			assert.deepEqual(skillsLoaded(body), expected)
		})
	}

	for (const body of [
		"Skills loaded: none",
		"Skills loaded: None (docs only)",
		"Skills loaded: N/A",
	]) {
		it(`takes "${body}" as an answer`, () => assert.deepEqual(skillsLoaded(body), []))
	}

	it("doesn't read none when a name follows", () => {
		assert.ok(skillsLoaded("Skills loaded: none besides start")?.includes("start"))
	})

	it("tells an empty line from none", () => {
		for (const body of [
			"Skills loaded:\n\nMore text",
			"Skills loaded:\n\n## Agent PR?\n\n- start",
			"Skills loaded:\n## Agent PR?",
			"Skills loaded:\n\n- [ ] start",
			"Skills loaded:\n1. start",
			"Skills loaded: <!-- names, or none -->",
			"No such line",
			null,
		]) {
			assert.equal(skillsLoaded(body), null, String(body))
		}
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

	it("never asks to remove a skill without evidence", () => {
		for (const some of [[], [prs[2]]]) {
			const report = usageReport(inventory, some, "2027-02-01")
			assert.doesNotMatch(report, /Remove/)
			assert.match(report, /No pull request says which skills it used, so nothing can be decided/)
		}
		assert.match(
			usageReport(inventory, prs, "2027-02-01"),
			/Ask about the pull requests above first.*Remove these/s
		)
	})

	it("lists the skills whose review is due", () => {
		assert.doesNotMatch(usageReport(inventory, prs, "2027-01-28"), /Review/)
		assert.match(usageReport(inventory, prs, "2027-01-29"), /Review is due: copy, start/)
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

	it("fails when a skill is added without a new reason, even under the ceiling", () => {
		write(".ruler/skills/extra/SKILL.md", "")
		save(inventory => inventory.skills.push(entry("extra")))
		commit()
		assert.match(run("check").stderr, /extra.*ceiling\.reason/)
		save(inventory => {
			inventory.skills.push(entry("extra"))
			inventory.ceiling.reason = "extra covers audits."
		})
		git("add", "-A")
		git("commit", "--quiet", "--amend", "-m", "x")
		assert.equal(run("check").status, 0)
		git("reset", "--quiet", "--hard", "HEAD^")
	})

	it("takes no white space for a new reason", () => {
		save(inventory => (inventory.ceiling = { lines: 9, reason: " The  first count. " }))
		commit()
		assert.equal(run("check").status, 1)
		git("reset", "--quiet", "--hard", "HEAD^")
	})

	it("names the file when the inventory can't be read", () => {
		write(".ruler/skills/inventory.json", "{")
		assert.match(run("prune").stderr, /inventory\.json/)
		git("checkout", "--quiet", ".")
	})

	for (const [file, text] of [
		["docs/a.md", "See `copy`."],
		["README.md", "See `/copy`."],
		[".claude/agents/a.md", "---\nskills:\n  - copy\n---\n"],
		[".ruler/web-rules.md", "[here](.ruler/skills/copy/SKILL.md)"],
		[".ruler/skills/start/SKILL.md", "`copy`\nMore.\n"],
	]) {
		it(`finds a removed skill in ${file}`, () => {
			git("rm", "--quiet", "-r", ".ruler/skills/copy")
			write("scripts/vendored-skills.json", "{}")
			write(".ruler/skills/start/SKILL.md", "Nothing.\nMore.\n")
			write("docs/b.md", "A copy of `copywriting` in skills/copycat/, and copy.\n")
			write(file, text)
			save(inventory => {
				inventory.skills.shift()
				inventory.ceiling.lines = 2
			})
			commit()
			const { stderr } = run("check")
			assert.match(stderr, new RegExp(`copy is removed.*${file.replaceAll(".", "\\.")}`))
			assert.doesNotMatch(stderr, /docs\/b\.md/)
			git("reset", "--quiet", "--hard", "HEAD^")
		})
	}

	it("ignores a pinned copy that names a removed skill, since nobody may edit it", () => {
		write(".ruler/skills/other/SKILL.md", "Use `copy`.\n")
		write(".ruler/skills/other/SOURCE.md", "Source.\n")
		save(inventory => inventory.skills.push(entry("other", { type: "vendored" })))
		commit()
		git("rm", "--quiet", "-r", ".ruler/skills/copy")
		write(".ruler/skills/start/SKILL.md", "Nothing.\nMore.\n")
		write("scripts/vendored-skills.json", "{}")
		save(inventory => {
			inventory.skills = [entry("start"), entry("other", { type: "vendored" })]
			inventory.ceiling.lines = 4
		})
		commit()
		assert.equal(run("check").status, 0, run("check").stderr)
		git("reset", "--quiet", "--hard", "HEAD~2")
	})

	it("still reads a local skill whose name starts like a vendored one", () => {
		write(".ruler/skills/copy-ours/SKILL.md", "Use `gone`.\n")
		write(".ruler/skills/gone/SKILL.md", "")
		save(inventory => inventory.skills.push(entry("copy-ours"), entry("gone")))
		commit()
		git("rm", "--quiet", "-r", ".ruler/skills/gone")
		save(inventory => inventory.skills.push(entry("copy-ours")))
		commit()
		assert.match(run("check").stderr, /gone is removed.*copy-ours\/SKILL\.md/)
		git("reset", "--quiet", "--hard", "HEAD~2")
	})

	it("works without a pin file", () => {
		git("rm", "--quiet", "scripts/vendored-skills.json")
		assert.equal(run("prune").status, 0)
		git("reset", "--quiet", "--hard")
	})

	it(
		"asks GitHub for the pull requests of the window",
		{ skip: process.platform === "win32" },
		() => {
			const bin = join(directory, "bin")
			write(
				"bin/gh",
				`#!/bin/sh\nif [ "$1 $2 $3" = "repo view a/b" ]; then echo main; else echo "$*" >> "${directory}/calls"; cat "${directory}/prs"; fi\n`
			)
			chmodSync(join(bin, "gh"), 0o755)
			const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_REPO: "a/b" }
			const usage = () =>
				spawnSync(process.execPath, [join(directory, "scripts/skill-inventory.mjs"), "usage"], {
					encoding: "utf8",
					env,
				})
			const pr = { number: 7, body: "Skills loaded: start", mergedAt: "2027-01-01T00:00:00Z" }
			write("prs", JSON.stringify([pr]))
			assert.match(usage().stdout, /Used: start: 1/)
			const calls = readFileSync(join(directory, "calls"), "utf8")
			assert.match(calls, /--state merged --base main --search merged:2026-12-30\.\.2027-01-28/)
			write("prs", JSON.stringify(Array(1000).fill(pr)))
			assert.match(usage().stderr, /1000/)
			git("clean", "--quiet", "-fd")
		}
	)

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

	it("the steps for removing a set of skills name the inventory", () => {
		const steps = read("docs/agent-skill-sources.md").split("## Remove a set of skills")[1] ?? ""
		assert.match(steps, /inventory\.json/)
		assert.match(steps, /consumer/)
		assert.match(steps, /pnpm skills:prune/)
	})
})
