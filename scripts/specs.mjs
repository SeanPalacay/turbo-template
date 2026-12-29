#!/usr/bin/env node
/**
 * Keeps the pages under `docs/specs/` tied to the code and tests they name.
 * `specs.test.mjs` runs the checks on them, as part of `pnpm test`.
 *
 *   node scripts/specs.mjs drift   # .github/workflows/spec-drift.yml
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** @typedef {{ path: string, models: string[] }} Spec */

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const COMMENT = "<!-- spec-drift-comment -->"

export const isSpecPage = (/** @type {string} */ path) => /^docs\/specs\/.+\.md$/.test(path)
export const isTestFile = (/** @type {string} */ path) =>
	/([.-]spec\.tsx?|\.test\.(tsx?|mjs)|_test\.dart)$/.test(path)

/**
 * The files a page says it models: front matter with one `models:` list. A line
 * that is not a list item comes back as it is, so it fails as a missing file.
 *
 * @param {string} text
 * @returns {string[]} empty when the page lists none
 */
export function modeledFiles(text) {
	const matter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? ""
	const lines = matter.split(/\r?\n/).map(line => line.replace(/(^|\s)#.*$/, "").trimEnd())
	const start = lines.indexOf("models:")
	if (start === -1) return []
	const rest = lines.slice(start + 1)
	const end = rest.findIndex(line => /^[\w-]+:/.test(line))
	return rest
		.slice(0, end === -1 ? undefined : end)
		.map(line => line.trim().replace(/^- +(["']?)(.+)\1$/, "$2"))
		.filter(Boolean)
}

/** The cells of one Markdown table row. */
const cells = (/** @type {string} */ line) =>
	line
		.trim()
		.replace(/^\||(?<!\\)\|$/g, "")
		.split(/(?<!\\)\|/)
		.map(cell => cell.trim().replaceAll("\\|", "|"))

/**
 * Every row of every table with a "Test" column, and the test titles it quotes.
 *
 * @param {string} text
 * @returns {Array<{ id: string, titles: string[] }>}
 */
export function testRows(text) {
	const rows = []
	let column = -1
	let inTable = false
	for (const line of text.split("\n")) {
		if (!line.trim().startsWith("|")) {
			inTable = false
			continue
		}
		const row = cells(line)
		if (!inTable) {
			inTable = true
			column = row.indexOf("Test")
		} else if (column !== -1 && !row.every(cell => /^:?-+:?$/.test(cell))) {
			const titles = [...(row[column] ?? "").matchAll(/"([^"]+)"/g)].map(match => match[1] ?? "")
			rows.push({ id: row[0] ?? "", titles })
		}
	}
	return rows
}

/**
 * Where the string that opens at `start` ends, or -1 when it is only a quote mark.
 *
 * @param {string} source
 * @param {number} start
 * @param {boolean} dart
 * @returns {number}
 */
function stringEnd(source, start, dart) {
	const one = source[start] ?? ""
	const quote = dart && source.startsWith(one.repeat(3), start) ? one.repeat(3) : one
	const manyLines = quote.length === 3 || one === "`"
	for (let i = start + quote.length; i < source.length; i++) {
		if (source.startsWith(quote, i)) return i + quote.length
		if (source[i] === "\n" && !manyLines) return -1
		if (source[i] === "\\") i++
		else if (source.startsWith("${", i) && (dart || one === "`")) {
			let depth = 1
			for (i += 2; i < source.length && depth > 0; i++) {
				const char = source[i] ?? ""
				if (char === "{") depth++
				else if (char === "}") depth--
				else if (/["'`]/.test(char)) {
					const end = stringEnd(source, i, dart)
					if (end !== -1) i = end - 1
				}
			}
			i--
		}
	}
	return -1
}

/**
 * The source at the same length, with comments and the text of strings and
 * regular expressions blank, so that brackets and calls can be found in it.
 *
 * @param {string} source
 * @param {boolean} dart
 */
function outline(source, dart) {
	let out = ""
	while (out.length < source.length) {
		const i = out.length
		const rest = source.slice(i, i + 2)
		let end = -1
		if (rest === "//") end = (source.indexOf("\n", i) + 1 || source.length + 1) - 1
		else if (rest === "/*") end = source.indexOf("*/", i + 2) + 2
		else if (/^["'`]/.test(rest)) {
			end = stringEnd(source, i, dart)
			if (end !== -1) {
				const quote = source[i] ?? ""
				out += quote + " ".repeat(end - i - 2) + quote
				continue
			}
		} else if (rest[0] === "/" && !dart && /(?:^|[=(,:;!&|?{}[>]|\breturn)\s*$/.test(out)) {
			const regex = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//y
			regex.lastIndex = i
			if (regex.test(source)) end = regex.lastIndex
		}
		out += end > i ? " ".repeat(end - i) : source[i]
	}
	return out
}

/** The index after the bracket that closes the one at `open`. */
function closing(/** @type {string} */ code, /** @type {number} */ open) {
	let depth = 0
	for (let i = open; i < code.length; i++) {
		if ("([{".includes(code[i] ?? "")) depth++
		else if (")]}".includes(code[i] ?? "") && --depth === 0) return i + 1
	}
	return code.length
}

const CALL =
	/(?<![\w.$])(x?(?:it|test|describe)|testWidgets|group)((?:\.\w+)*)\s*(?:<[^()]*>\s*)?(?=[(`])/g
const NEVER_RUNS = /\.(?:skip|todo|fixme)\b/
const GROUP = /^x?(?:describe|group)$/

/**
 * The titles of the tests that run. A test counts as skipped when it, or a group
 * around it, is always skipped. A skip with a condition is not.
 *
 * @param {string} source a TypeScript, JavaScript or Dart test file
 * @param {boolean} [dart]
 * @returns {string[]}
 */
export function testTitles(source, dart = false) {
	const code = outline(source, dart)
	const titles = []
	let skippedUntil = 0
	for (const match of code.matchAll(CALL)) {
		if (match.index < skippedUntil) continue
		const [text, name = "", chain = ""] = match
		let open = match.index + text.length
		if (code[open] === "`") open = code.indexOf("(", code.indexOf("`", open + 1))
		let end = closing(code, open)
		// `.each(…)` and `.skipIf(…)` return the function that takes the title.
		const next = /^\s*\(/.exec(code.slice(end))
		if (next) {
			open = end + next[0].length - 1
			end = closing(code, open)
		}
		const body = code.slice(open, end)
		const group = GROUP.test(name) || chain.includes(".describe")
		if (
			name.startsWith("x") ||
			NEVER_RUNS.test(chain) ||
			(dart && /,\s*skip:\s*(?:true\b|["'])[^,()]*,?\s*\)$/.test(body)) ||
			(!group && /\b(?:it|test)\.(?:skip|fixme)\(\s*(?:\)|true\b)/.test(body))
		) {
			skippedUntil = end
			continue
		}
		if (group || chain.includes(".step")) continue
		const title = /^\(\s*(["'`])((?:\\.|(?!\1)[^\\])+)\1\s*,/.exec(source.slice(open, end))?.[2]
		if (title) titles.push(title.replace(/\\(.)/g, "$1"))
	}
	return titles
}

/**
 * What is wrong with the pages, one line each.
 *
 * @param {Record<string, string>} pages text by path
 * @param {ReadonlySet<string>} files every file in the repository
 * @param {ReadonlySet<string>} titles every test title in the repository
 */
export function specProblems(pages, files, titles) {
	return Object.entries(pages).flatMap(([path, text]) => {
		const models = modeledFiles(text)
		return [
			...(models.length === 0
				? [`${path}: start the page with front matter that lists the code it describes`]
				: []),
			...models
				.filter(file => !files.has(file))
				.map(file => `${path}: models ${file}, which does not exist`),
			...testRows(text).flatMap(row =>
				row.titles.length === 0
					? [`${path}: ${row.id} names no test`]
					: row.titles
							.filter(title => !titles.has(title))
							.map(title => `${path}: ${row.id} names "${title}", which no test has`)
			),
		]
	})
}

/**
 * The specs whose code changed while they did not. A README stands for its folder.
 *
 * @param {Spec[]} specs
 * @param {string[]} changed
 */
export function drifted(specs, changed) {
	return specs.flatMap(({ path, models }) => {
		const folder = path.endsWith("/README.md") ? dirname(path) + "/" : path
		const files = models.filter(file => changed.includes(file))
		return files.length === 0 || changed.some(file => file.startsWith(folder))
			? []
			: [{ path, files }]
	})
}

/** @param {ReturnType<typeof drifted>} specs */
export function renderDrift(specs) {
	const text = specs.length
		? [
				"This pull request changes code that a spec describes, but not the spec.",
				"",
				...specs.map(
					({ path, files }) => `- \`${path}\` describes ${files.map(f => `\`${f}\``).join(", ")}`
				),
				"",
				"Check that each page is still true and update it if not. This does not block the merge.",
			]
		: ["Every spec whose code changed here has changed too."]
	return [COMMENT, "## Specs", "", ...text].join("\n")
}

/**
 * @param {string} command
 * @param {string[]} args
 */
const run = (command, args) =>
	execFileSync(command, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })

/** Every file in the repository, new ones included. */
export const repositoryFiles = () =>
	run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
		.split("\0")
		// Git still lists a file deleted but not staged.
		.filter(path => path && existsSync(join(root, path)))

function drift() {
	const { GH_REPO, PR_NUMBER } = process.env
	if (!GH_REPO || !PR_NUMBER) throw new Error("Set GH_REPO and PR_NUMBER")
	const specs = repositoryFiles()
		.filter(isSpecPage)
		.map(path => ({ path, models: modeledFiles(readFileSync(join(root, path), "utf8")) }))
	// The checkout is the merge commit, so its first parent is the base. A rename counts for both names.
	const changed = run("git", ["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"])
	const found = drifted(specs, changed.split("\0"))
	const body = renderDrift(found)
	console.log(body)

	const comments = `repos/${GH_REPO}/issues/${PR_NUMBER}/comments`
	const existing = run("gh", [
		"api",
		"--paginate",
		comments,
		"--jq",
		`.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("${COMMENT}"))) | .id`,
	]).split("\n")[0]
	if (existing) {
		const comment = `repos/${GH_REPO}/issues/comments/${existing}`
		run("gh", ["api", "-X", "PATCH", comment, "-f", `body=${body}`])
	} else if (found.length) {
		run("gh", ["api", "-X", "POST", comments, "-f", `body=${body}`])
	}
}

const invoked = process.argv[1]
if (invoked && realpathSync(invoked) === realpathSync(fileURLToPath(import.meta.url))) {
	if (process.argv[2] !== "drift") throw new Error("Usage: specs.mjs drift")
	drift()
}
