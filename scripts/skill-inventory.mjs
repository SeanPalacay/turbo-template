#!/usr/bin/env node
/**
 * Why each skill exists, and how much skill text there may be.
 *
 *   pnpm skills:prune   lower the ceiling to today's count
 *   pnpm skills:usage   which skills merged pull requests say they loaded
 *   node scripts/skill-inventory.mjs check   for CI: compares with the base,
 *                       or with only the previous commit when run by hand
 *
 * The file is .ruler/skills/inventory.json. scripts/ruler-skills.test.mjs
 * checks it. Node built-ins only: CI runs this without an install.
 */
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * @typedef {{ name: string, type: string, owner: string, reason: string, consumer: string,
 *   review: string, keep?: string }} Skill
 * @typedef {{ ceiling: { lines: number, reason: string },
 *   usageWindow: { from: string, to: string }, skills: Skill[] }} Inventory
 * @typedef {{ sourced: boolean, pinned: boolean | null, text: string }} Folder pinned is null
 *   in a project that has no pin file
 * @typedef {{ inventory: Inventory, folders: Record<string, Folder>, rules: string,
 *   lines: number }} Repository
 * @typedef {{ number: number, body: string | null, mergedAt: string }} PullRequest
 */

const SKILLS = ".ruler/skills"
const FILE = `${SKILLS}/inventory.json`
const PINS = "scripts/vendored-skills.json"
const GUIDE = `See ${SKILLS}/README.md.`

/** Lines as `git grep -c ""` counts them, which is what the metrics report shows. */
export const countLines = (/** @type {string} */ text) =>
	text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)

/** Named as `skill`, `/skill`, a path below skills/, or an item of an agent's `skills:` list. */
const names = (/** @type {string} */ text, /** @type {string} */ skill) =>
	new RegExp(`\`/?${skill}\`|skills/${skill}(?![\\w-])|^\\s*- ${skill}\\s*$`, "m").test(text)

/** @param {string} root @param {string} file */
function readJson(root, file) {
	try {
		return JSON.parse(readFileSync(join(root, file), "utf8"))
	} catch (error) {
		throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`)
	}
}

/** @param {string} root @param {string} folder @param {string} type */
const filesIn = (root, folder, type) =>
	existsSync(join(root, folder))
		? readdirSync(join(root, folder), { recursive: true })
				.map(file => `${folder}/${String(file).replaceAll("\\", "/")}`)
				.filter(file => file.endsWith(type))
				.sort()
		: []

/** @param {string} root @returns {Repository} */
export function readRepository(root) {
	const read = (/** @type {string} */ file) => readFileSync(join(root, file), "utf8")
	const pages = filesIn(root, SKILLS, ".md").map(file => ({ file, text: read(file) }))
	/** @type {Record<string, unknown> | null} */
	const pins = existsSync(join(root, PINS)) ? readJson(root, PINS) : null
	/** @type {Record<string, Folder>} */
	const folders = {}
	for (const item of readdirSync(join(root, SKILLS), { withFileTypes: true })) {
		if (!item.isDirectory()) continue
		const own = pages.filter(({ file }) => file.startsWith(`${SKILLS}/${item.name}/`))
		folders[item.name] = {
			sourced: own.some(({ file }) => file === `${SKILLS}/${item.name}/SOURCE.md`),
			pinned: pins && Object.hasOwn(pins, item.name),
			text: own.map(({ text }) => text).join("\n"),
		}
	}
	return {
		inventory: readJson(root, FILE),
		folders,
		rules: readdirSync(join(root, ".ruler"))
			.filter(file => file.endsWith(".md"))
			.map(file => read(`.ruler/${file}`))
			.join("\n"),
		lines: pages.reduce((sum, { text }) => sum + countLines(text), 0),
	}
}

const isDate = (/** @type {unknown} */ value) =>
	typeof value === "string" &&
	/^\d{4}-\d{2}-\d{2}$/.test(value) &&
	!Number.isNaN(Date.parse(value)) &&
	new Date(value).toISOString().startsWith(value)

const isText = (/** @type {unknown} */ value) => typeof value === "string" && value.trim() !== ""

/** @param {Skill} skill @param {Repository} repository @returns {string[]} */
function entryProblems(skill, { folders, rules }) {
	const { name, type, consumer } = skill
	if (!Object.hasOwn(folders, name)) {
		return [`${name}: the entry has no folder in ${SKILLS}. Remove the entry.`]
	}
	const folder = folders[name]
	const problems = []
	const expected = folder.sourced ? "vendored" : "local"
	if (folder.sourced && folder.pinned === false) problems.push(`pin its files in ${PINS}.`)
	if (!folder.sourced && folder.pinned) problems.push("a pinned copy needs a SOURCE.md.")
	if (type !== expected) {
		problems.push(`type is "${expected}": a vendored skill is one with a SOURCE.md.`)
	}
	for (const field of /** @type {const} */ (["owner", "reason"])) {
		if (!isText(skill[field])) problems.push(`add its ${field}.`)
	}
	if (!isDate(skill.review)) problems.push("add its review date, as YYYY-MM-DD.")

	if (!isText(consumer) || /^task:\s*$/.test(consumer)) {
		problems.push('add its consumer: the skill that names it, or "task: …".')
	} else if (consumer.startsWith("task: ")) {
		if (!names(rules, name)) {
			problems.push("no .ruler/*.md file routes a task to it. Name it in one, or remove the skill.")
		}
	} else if (consumer === name) {
		problems.push("a skill can't load itself. Name the skill or task that does.")
	} else if (!Object.hasOwn(folders, consumer)) {
		problems.push(`its consumer ${consumer} is no skill. Name one, or write "task: …".`)
	} else if (!names(folders[consumer].text, name)) {
		problems.push(
			`${consumer} never names \`${name}\`, so it doesn't load it. Name the skill that does.`
		)
	}
	return problems.map(problem => `${name}: ${problem}`)
}

/** @param {Repository} repository @returns {string[]} */
export function inventoryProblems(repository) {
	const { inventory, folders, lines } = repository
	const { ceiling, skills, usageWindow } = inventory
	if (!Array.isArray(skills)) return [`${FILE} needs a list of skills.`]

	const problems = []
	const listed = skills.map(skill => skill?.name)
	for (const name of Object.keys(folders)) {
		if (!listed.includes(name)) problems.push(`${name}: add an entry to ${FILE}. ${GUIDE}`)
	}
	for (const [index, skill] of skills.entries()) {
		if (!isText(skill?.name)) problems.push(`entry ${index + 1} of ${FILE} has no name.`)
		else if (listed.indexOf(skill.name) !== index) problems.push(`${skill.name}: list it once.`)
		else problems.push(...entryProblems(skill, repository))
	}

	const { from, to } = usageWindow ?? {}
	if (!isDate(from) || !isDate(to) || from > to) {
		problems.push("usageWindow needs a from and a later to, as YYYY-MM-DD.")
	}
	if (!Number.isInteger(ceiling?.lines)) {
		problems.push("ceiling.lines must be a whole number.")
		return problems
	}
	if (lines > ceiling.lines) {
		problems.push(
			`${SKILLS} has ${lines} Markdown lines, ${lines - ceiling.lines} over the ceiling of ${ceiling.lines}. Cut text, or remove a skill nobody uses. If the text earns its place, raise ceiling.lines in ${FILE} and say why in ceiling.reason. ${GUIDE}`
		)
	}
	if (!isText(ceiling.reason)) problems.push("ceiling: write its reason.")
	return problems
}

/**
 * What a pull request must fix that one revision alone can't show.
 *
 * @param {Inventory} before
 * @param {Repository} now
 * @param {Record<string, string>} pointers files that may name a skill
 */
export function changeProblems(before, now, pointers) {
	const { ceiling, skills } = now.inventory
	const problems = []
	const words = (/** @type {string} */ text) => text.trim().replace(/\s+/g, " ")
	const sameReason = words(ceiling.reason) === words(before.ceiling.reason)
	const missing = (/** @type {Skill[]} */ from, /** @type {Skill[]} */ others) =>
		from.map(({ name }) => name).filter(name => !others.some(skill => skill.name === name))
	const added = missing(skills, before.skills)
	const removed = missing(before.skills, skills)

	if (sameReason && ceiling.lines > before.ceiling.lines) {
		problems.push(
			`The skill ceiling goes from ${before.ceiling.lines} to ${ceiling.lines}. Say why in ceiling.reason. ${GUIDE}`
		)
	} else if (sameReason && added.length > 0) {
		problems.push(`${added.join(", ")} is new. Say why in ceiling.reason. ${GUIDE}`)
	}
	for (const name of removed) {
		const left = Object.entries(pointers)
			.filter(([file, text]) => names(text, name) || (file === PINS && text.includes(`"${name}"`)))
			.map(([file]) => file)
		if (left.length > 0) {
			problems.push(
				`${name} is removed, but still named in ${left.join(", ")}. Take it out there. To keep a record, write the name without backticks.`
			)
		}
	}
	if (removed.length > 0 && ceiling.lines > now.lines) {
		problems.push(`A skill was removed, so lower the ceiling with it: pnpm skills:prune.`)
	}
	return problems
}

/**
 * The skills on the "Skills loaded:" line of a pull request, on the line after
 * it or in a list below it. Null when nothing was filled in; "none" is an answer.
 *
 * @param {string | null} body
 */
export function skillsLoaded(body) {
	const visible = (body ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, "").replaceAll("\r", "")
	const [, line, below] =
		/^[\s>*_+-]*Skills loaded[*_ ]*:[*_ \t]*(.*)$([\s\S]*)/im.exec(visible) ?? []
	if (line === undefined) return null
	const wrapped = /,\s*$/.test(line) ? (/^\n(.*)/.exec(below)?.[1] ?? "") : ""
	const answer = `${line} ${wrapped}`.trim() || answerBelow(below)
	if (!answer) return null
	if (/^\W*(?:none|n\/a)\W*(?:$|\()/i.test(answer)) return []
	const words = answer
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.split(/[\s,;/]+/)
		.map(word => word.replace(/^\W+|\W+$/g, "").toLowerCase())
	return [...new Set(words)].filter(word => word && word !== "none")
}

function answerBelow(/** @type {string} */ below) {
	const next = /^\n[ \t]*(?![#\s*+-]|\d+\.)(.+)/.exec(below)?.[1]
	if (next) return next
	const list = /^\s*\n((?:[ \t]*[-*+] (?!\[[ xX]\]).+(?:\n{1,2}|$))+)/.exec(below)?.[1] ?? ""
	return list.replace(/^[ \t]*[-*+] /gm, " ").trim()
}

/** @param {Inventory} inventory @param {PullRequest[]} pullRequests @param {string} today */
export function usageReport({ usageWindow: { from, to }, skills }, pullRequests, today) {
	const merged = pullRequests.filter(({ mergedAt }) => {
		const day = mergedAt.slice(0, 10)
		return day >= from && day <= to
	})
	const answers = merged.map(({ number, body }) => ({ number, loaded: skillsLoaded(body) }))
	const silent = answers.filter(({ loaded }) => loaded === null)
	const uses = (/** @type {string} */ name) =>
		answers.filter(({ loaded }) => loaded?.includes(name)).length
	const used = skills.filter(({ name }) => uses(name) > 0)
	const unused = skills.filter(({ name }) => uses(name) === 0)
	const undecided = unused.filter(({ keep }) => !keep?.trim())
	const kept = unused.filter(({ keep }) => keep?.trim())
	const unknown = answers.flatMap(({ number, loaded }) =>
		(loaded ?? [])
			.filter(name => !skills.some(skill => skill.name === name))
			.map(name => `${name} (#${number})`)
	)
	const due = skills.filter(({ review }) => review < today)
	const daysLeft = Math.round((Date.parse(to) - Date.parse(today)) / 86_400_000)
	const ended = daysLeft < 0
	const list = (/** @type {Skill[]} */ some) => some.map(({ name }) => name).join(", ")

	const lines = [
		"## Skill use",
		"",
		`- Window: ${from} to ${to}, ${ended ? "ended" : `${daysLeft} days left`}.`,
		`- ${merged.length} merged pull requests, ${merged.length - silent.length} with a filled-in line.`,
	]
	if (silent.length > 0) {
		lines.push(
			`- Ask what was used in those without one: ${silent.map(pr => `#${pr.number}`).join(", ")}.`
		)
	}
	if (used.length > 0) {
		const counted = used
			.map(({ name }) => ({ name, count: uses(name) }))
			.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
		lines.push(`- Used: ${counted.map(({ name, count }) => `${name}: ${count}`).join(", ")}.`)
	}
	if (unknown.length > 0) lines.push(`- Unknown names: ${unknown.join(", ")}.`)
	if (kept.length > 0) {
		lines.push(
			`- Kept without recorded use: ${kept.map(({ name, keep }) => `${name} (${keep})`).join(", ")}.`
		)
	}
	if (undecided.length > 0) {
		if (!ended) {
			lines.push(`- No recorded use yet: ${list(undecided)}.`)
		} else if (answers.length === silent.length) {
			lines.push(
				"- No pull request says which skills it used, so nothing can be decided. Move the window."
			)
		} else {
			const first = silent.length > 0 ? "Ask about the pull requests above first. Then: " : ""
			lines.push(
				`- ${first}Remove these in one pull request, or give each a \`keep\` reason in ${FILE}: ${list(undecided)}.`
			)
		}
	}
	if (due.length > 0) lines.push(`- Review is due: ${list(due)}.`)
	return `${lines.join("\n")}\n`
}

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const git = (/** @type {string[]} */ ...args) =>
	execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })

/** In CI, HEAD is the pull request merged into its base, so HEAD^1 is the base. */
function check() {
	const base = git("rev-parse", "--verify", "HEAD^1^{commit}").trim()
	const now = readRepository(ROOT)
	if (!git("ls-tree", "--name-only", base, "--", FILE)) return "The inventory is new."
	// Nobody may edit a vendored copy, and upstream names skills we never had.
	const vendored = Object.keys(now.folders).filter(name => now.folders[name].sourced)
	const pointers = Object.fromEntries(
		[
			...filesIn(ROOT, ".ruler", ".md").filter(
				file => !vendored.some(name => file.startsWith(`${SKILLS}/${name}/`))
			),
			...filesIn(ROOT, ".claude/agents", ".md"),
			...filesIn(ROOT, "docs", ".md"),
			...["README.md", PINS].filter(file => existsSync(join(ROOT, file))),
		].map(file => [file, readFileSync(join(ROOT, file), "utf8")])
	)
	const problems = changeProblems(JSON.parse(git("show", `${base}:${FILE}`)), now, pointers)
	if (problems.length > 0) throw new Error(problems.join("\n"))
	return "The skill ceiling and any removed skill are in order."
}

function prune() {
	const { inventory, lines } = readRepository(ROOT)
	if (lines >= inventory.ceiling.lines) return "Nothing to lower."
	const before = inventory.ceiling.lines
	inventory.ceiling.lines = lines
	writeFileSync(join(ROOT, FILE), `${JSON.stringify(inventory, null, "\t")}\n`)
	return `Lowered the skill ceiling from ${before} to ${lines}.`
}

function usage() {
	/** @type {Inventory} */
	const inventory = readJson(ROOT, FILE)
	const { from, to } = inventory.usageWindow
	const limit = 1000
	const gh = (/** @type {string[]} */ ...args) =>
		execFileSync("gh", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
	const repository = process.env.GH_REPO ? [process.env.GH_REPO] : []
	const branch = gh(
		"repo",
		"view",
		...repository,
		"--json",
		"defaultBranchRef",
		"--jq",
		".defaultBranchRef.name"
	)
	const search = ["--state", "merged", "--base", branch.trim(), "--search", `merged:${from}..${to}`]
	const fields = ["--limit", String(limit), "--json", "number,body,mergedAt"]
	const output = gh("pr", "list", ...search, ...fields)
	/** @type {PullRequest[]} */
	const pullRequests = JSON.parse(output)
	if (pullRequests.length === limit)
		throw new Error(`${limit} pull requests or more. Raise the limit.`)
	return usageReport(inventory, pullRequests, new Date().toISOString().slice(0, 10)).trimEnd()
}

/** @type {Record<string, () => string>} */
const COMMANDS = { check, prune, usage }

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const command = COMMANDS[process.argv[2] ?? ""]
		if (!command) throw new Error("Usage: skill-inventory.mjs check|prune|usage")
		process.stdout.write(`${command()}\n`)
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
		process.exitCode = 1
	}
}
