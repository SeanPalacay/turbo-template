#!/usr/bin/env node
/**
 * Keeps the pages under `docs/specs/` tied to the code and tests they name.
 * `specs.test.mjs` runs the checks on them, as part of `pnpm test`.
 *
 *   node scripts/specs.mjs drift   # .github/workflows/spec-drift.yml
 */
import { execFileSync } from "node:child_process"
import { readFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** @typedef {{ path: string, models: string[] }} Spec */

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const COMMENT = "<!-- spec-drift-comment -->"

export const isSpecPage = (/** @type {string} */ path) => /^docs\/specs\/.+\.md$/.test(path)
export const isTestFile = (/** @type {string} */ path) =>
	/([.-]spec\.tsx?|\.test\.tsx?|_test\.dart)$/.test(path)

/**
 * The files a page says it models: front matter with one `models:` list.
 *
 * @param {string} text
 * @returns {string[]} empty when the page lists none
 */
export function modeledFiles(text) {
	const matter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]
	const list = /^models:[ \t]*\r?\n((?:[ \t]+- .+(?:\r?\n|$))+)/m.exec(matter ?? "")?.[1]
	return (list ?? "")
		.split("\n")
		.map(line => line.replace(/^\s*- /, "").trim())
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

// A title is the first argument of `it(`, `test(`, `testWidgets(` or of the call
// `.each(…)` returns, and another argument follows it.
const TITLE =
	/(?:\b((?:it|test|testWidgets)(?:\.\w+)*)|[)`])\s*\(\s*(["'`])((?:\\.|(?!\2)[^\\])+)\2\s*,/g
const NOT_RUN = /\.(?:skip|todo|fixme|describe|step)\b/

/**
 * @param {string} source a TypeScript or Dart test file
 * @returns {string[]} the titles of the tests that run
 */
export function testTitles(source) {
	const code = source.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "")
	return [...code.matchAll(TITLE)]
		.filter(match => !NOT_RUN.test(match[1] ?? ""))
		.map(match => (match[3] ?? "").replace(/\\(.)/g, "$1"))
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
		.filter(Boolean)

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
