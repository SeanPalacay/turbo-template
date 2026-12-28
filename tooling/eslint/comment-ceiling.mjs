#!/usr/bin/env node
/**
 * The ceiling on comment lines per workspace, and the count the metrics report
 * uses. Node built-ins only: CI runs both without an install.
 *
 *   pnpm comments:prune   lower each number to today's count
 *   node tooling/eslint/comment-ceiling.mjs check-raise   for the CI workflow
 */
import { execFileSync } from "node:child_process"
import { readFileSync, realpathSync, writeFileSync } from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

/**
 * @typedef {Record<string, number>} Counts workspace → lines
 * @typedef {{ body: string | null, labels: Array<{ name: string }> }} PullRequest
 */

const FILE = "tooling/eslint/comment-ceiling.json"
const LABEL = "comment-ceiling"
/** The checked box of .github/pull_request_template.md, in lower case. */
const APPROVAL = `- [x] this pull request raises a number in \`${FILE}\` on purpose`

export const SOURCE = ["*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs", "*.dart"].map(
	ext => `:(glob)**/${ext}`
)

/** Generated files: nobody edits their comments. */
const GENERATED = [
	...["freezed", "g", "gr", "mocks"].map(kind => `**/*.${kind}.dart`),
	"**/dist/**",
	"**/.next/**",
].map(glob => `:(exclude,glob)${glob}`)

export const COMMENT_LINE = "^[[:space:]]*(//|/\\*|\\*)"

/** @param {string[]} args @param {string} [cwd] */
const git = (args, cwd) =>
	execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })

/**
 * `git grep` with exit code 1 (no match) treated as no lines, not an error.
 *
 * @param {string[]} args
 * @param {string} [cwd]
 */
export function gitGrep(args, cwd) {
	try {
		return git(["grep", "--no-color", ...args], cwd)
			.split("\n")
			.filter(Boolean)
	} catch (error) {
		if (error && typeof error === "object" && "status" in error && error.status === 1) return []
		throw error
	}
}

/**
 * Lines matching `pattern` in each workspace's hand-written source: tracked
 * files as they are on disk, or as they were at `rev`.
 *
 * @param {string} pattern
 * @param {{ rev?: string, cwd?: string }} [options]
 * @returns {Counts}
 */
export function linesPerWorkspace(pattern, { rev, cwd } = {}) {
	const files = git(rev ? ["ls-tree", "-r", "--name-only", rev] : ["ls-files"], cwd)
	const workspaces = files
		.split("\n")
		.filter(file => /^(apps|packages|tooling)\/[^/]+\/package\.json$/.test(file))
		.map(file => path.posix.dirname(file))
	return Object.fromEntries(
		workspaces.map(workspace => {
			const specs = [...SOURCE.map(spec => spec.replace("**/", `${workspace}/**/`)), ...GENERATED]
			const counts = gitGrep(["-c", "-E", pattern, ...(rev ? [rev] : []), "--", ...specs], cwd)
			const count = counts.reduce((sum, line) => sum + Number(line.split(":").at(-1)), 0)
			if (!Number.isInteger(count)) throw new Error(`could not count the lines of ${workspace}`)
			return [workspace, count]
		})
	)
}

/** @param {string} text @returns {Counts} */
export function parseCeiling(text) {
	/** @type {unknown} */
	const parsed = JSON.parse(text)
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`${FILE} must hold one number per workspace`)
	}
	for (const [workspace, value] of Object.entries(parsed)) {
		if (!Number.isInteger(value) || value < 0) {
			throw new Error(`${FILE}: ${workspace} needs a whole number`)
		}
	}
	return /** @type {Counts} */ (parsed)
}

/** @param {Counts} ceiling @param {Counts} counts */
export function overages(ceiling, counts) {
	return Object.entries(counts).flatMap(([workspace, count]) => {
		const limit = ceiling[workspace] ?? 0
		if (count <= limit) return []
		return `${workspace} has ${count} comment lines, ${count - limit} over its ceiling of ${limit}. Remove comments that restate the code. Allowed: an external constraint, a security reason, an \`eslint-disable\` reason, or JSDoc on a package's public export. See tooling/eslint/README.md#comment-ceiling.`
	})
}

/** @param {Counts} ceiling @param {Counts} counts @returns {Counts} */
export function pruned(ceiling, counts) {
	return Object.fromEntries(
		Object.entries(ceiling).flatMap(([workspace, limit]) => {
			const count = counts[workspace]
			return count === undefined ? [] : [[workspace, Math.min(limit, count)]]
		})
	)
}

/** @param {Counts} before @param {Counts} now */
export function raises(before, now) {
	return Object.entries(now)
		.filter(([workspace, limit]) => limit > (before[workspace] ?? 0))
		.map(([workspace, limit]) => `${workspace}: ${before[workspace] ?? 0} to ${limit}`)
}

/** @param {PullRequest} pullRequest */
export function isRaiseApproved({ body, labels }) {
	if (labels.some(label => label.name === LABEL)) return true
	const visible = (body ?? "").replace(/<!--.*?(-->|$)/gs, "")
	return visible.toLowerCase().includes(APPROVAL)
}

function prune() {
	const before = readFileSync(FILE, "utf8")
	const after = `${JSON.stringify(pruned(parseCeiling(before), linesPerWorkspace(COMMENT_LINE)), null, "\t")}\n`
	if (after === before) return "Nothing to lower."
	writeFileSync(FILE, after)
	return `Rewrote ${FILE}.`
}

/** In CI, HEAD is the pull request merged into its base, so HEAD^1 is the base. */
function checkRaise() {
	const base = git(["rev-parse", "--verify", "HEAD^1^{commit}"]).trim()
	if (!git(["ls-tree", "--name-only", base, "--", FILE])) return `${FILE} is new.`
	const raised = raises(
		parseCeiling(git(["show", `${base}:${FILE}`])),
		parseCeiling(readFileSync(FILE, "utf8"))
	)
	if (raised.length === 0) return "No number was raised."

	/** @type {unknown} */
	const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"))
	const { pull_request: pullRequest } = /** @type {{ pull_request: PullRequest }} */ (event)
	const list = raised.join(", ")
	if (isRaiseApproved(pullRequest)) return `Raised on purpose: ${list}.`
	throw new Error(
		`This pull request raises the comment ceiling (${list}). Remove the comments instead, or add the \`${LABEL}\` label or check the comment ceiling box in the description, and say why. See tooling/eslint/README.md#comment-ceiling.`
	)
}

/** @type {Record<string, () => string>} */
const COMMANDS = { prune, "check-raise": checkRaise }

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const command = COMMANDS[process.argv[2] ?? ""]
		if (!command) throw new Error("Usage: comment-ceiling.mjs prune|check-raise")
		process.stdout.write(`${command()}\n`)
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
		process.exitCode = 1
	}
}
