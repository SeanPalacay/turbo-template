import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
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
import { describe, test } from "node:test"

import {
	drifted,
	isSpecPage,
	isTestFile,
	modeledFiles,
	renderDrift,
	repositoryFiles,
	specProblems,
	testRows,
	testTitles,
} from "./specs.mjs"

const page = (/** @type {string} */ cell) =>
	`---\nmodels:\n  - src/a.ts\n---\n\n| ID | Test |\n|---|---|\n| T1 | ${cell} |\n`
const problems = (/** @type {string} */ text, titles = ["works"]) =>
	specProblems({ "docs/specs/new.md": text }, new Set(["src/a.ts"]), new Set(titles))

describe("front matter", () => {
	test("lists the modeled files", () => {
		assert.deepEqual(modeledFiles("---\nmodels:\n  - a.ts\n  - b/c.tsx\n---\n# T"), [
			"a.ts",
			"b/c.tsx",
		])
	})

	test("may hold comments, blank lines, quotes and no indent", () => {
		const text =
			'---\nmodels: # code\n- a.ts\n\n  # client\n  - "b.ts"\n  - c.ts # note\nowner: x\n---\n'
		assert.deepEqual(modeledFiles(text), ["a.ts", "b.ts", "c.ts"])
	})

	test("returns a line it can't read, so that the page fails", () => {
		assert.deepEqual(modeledFiles("---\nmodels:\n  - a.ts\n  b.ts\n---\n"), ["a.ts", "b.ts"])
	})

	test("is read only at the top, and only with files in it", () => {
		assert.deepEqual(modeledFiles("# T\n\n---\nmodels:\n  - a.ts\n---\n"), [])
		assert.deepEqual(modeledFiles("---\nmodels:\n---\n"), [])
		assert.deepEqual(modeledFiles("---\ntitle: x\n---\n"), [])
	})
})

describe("page problems", () => {
	test("none for a page whose files and tests exist", () => {
		assert.deepEqual(problems(page('"works"')), [])
	})

	test("a page without front matter", () => {
		assert.match(problems("# New\n").join(), /new\.md: start the page with front matter/)
	})

	test("a modeled file that is gone", () => {
		assert.match(
			problems(page('"works"').replace("src/a.ts", "src/b.ts")).join(),
			/models src\/b\.ts, which does not exist/
		)
	})

	test("a row without a test", () => {
		for (const cell of ["", "None", "Browser only"]) {
			assert.match(problems(page(cell)).join(), /T1 names no test/)
		}
	})

	test("a title no test has, beside one that exists", () => {
		assert.deepEqual(problems(page('"works", "renamed"')), [
			'docs/specs/new.md: T1 names "renamed", which no test has',
		])
	})

	test("tables without a Test column are left alone", () => {
		assert.deepEqual(testRows("| ID | Why |\n|---|---|\n| T1 | x |\n"), [])
	})

	test("each table has its own columns, and an escaped pipe is text", () => {
		const text = '| A | B |\n|---|---|\n| 1 | 2 |\n\n| Test | ID |\n|:--|--:|\n| "a \\| b" | x |\n'
		assert.deepEqual(testRows(text), [{ id: '"a | b"', titles: ["a | b"] }])
	})
})

describe("test titles", () => {
	test("come from unit, browser, API and Flutter tests", () => {
		const files = [
			"a.test.mjs",
			"a.spec.ts",
			"a.e2e-spec.ts",
			"a.test.ts",
			"a.test.tsx",
			"a_test.dart",
			"a.ts",
		]
		assert.deepEqual(files.filter(isTestFile), files.slice(0, -1))
	})

	test("are read from every way the repository writes a test", () => {
		assert.deepEqual(
			testTitles(
				[
					'it("one", () => {})',
					"test(\n\t'it\\'s two',\n\tasync () => {}\n)",
					"testWidgets('three', (tester) async {})",
					'it.each(["a"])("four %s", () => {})',
					"it.each`a`(`five`, () => {})",
					'test.only("six", () => {})',
				].join("\n")
			),
			["one", "it's two", "three", "four %s", "five", "six"]
		)
	})

	test("leave out groups, skipped tests, comments and plain strings", () => {
		assert.deepEqual(
			testTitles(
				[
					'describe("a", () => {})',
					'test.describe("b", () => {})',
					'it.skip("c", () => {})',
					'test.fixme("d", () => {})',
					'it.todo("e")',
					'// it("f", () => {})',
					'const g = ["g", 1]',
					'expect("h", x)',
				].join("\n")
			),
			[]
		)
	})
})

describe("skipped tests", () => {
	const never = {
		"a skipped group": 'describe.skip("g", () => { it("dead", () => {}) })',
		"a skipped browser group": 'test.describe.skip("g", () => { test("dead", () => {}) })',
		"an x group": 'xdescribe("g", () => { it("dead", () => {}) })',
		"an x test": 'xit("dead", () => {})',
		"a skipped table": 'it.skip.each([1])("dead", () => {})',
		"a skipped group table": 'describe.skip.each([1])("g", () => { it("dead", () => {}) })',
		"a block comment": '/*\nit("dead", () => {})\n*/',
		"a trailing comment": 'foo() // it("dead", () => {})',
		"a group table": 'describe.each([1])("dead", () => {})',
		"a bare skip inside": 'test("dead", () => { test.skip() })',
		"a test in a string": 'const a = `it("dead", () => {})`',
	}
	for (const [name, source] of Object.entries(never)) {
		test(`${name} has no title`, () => {
			assert.deepEqual(testTitles(`${source}\nit("alive", () => {})`), ["alive"])
		})
	}

	test("in Dart, by argument", () => {
		const source = `
			group('g', () { testWidgets('dead', (t) async {}); }, skip: true);
			testWidgets('dead', (t) async {}, skip: true);
			test('dead', () {}, skip: 'why',);
			test('alive', () { expect('\${map['a']}', "it's"); });
			test('sometimes', () {}, skip: !isMac);
		`
		assert.deepEqual(testTitles(source, true), ["alive", "sometimes"])
	})

	test("a skip with a condition still counts", () => {
		assert.deepEqual(
			testTitles(
				'test("a", () => { test.skip(!env, "why") })\nit.skipIf(x)("b", () => {})\ndescribe.skipIf(x)("g", () => { it("c", () => {}) })'
			),
			["a", "b", "c"]
		)
	})

	test("quotes and brackets in text, patterns and templates don't confuse it", () => {
		assert.deepEqual(
			testTitles(
				[
					"describe.skip('g', () => { it('dead', () => { f(<p>Don't )</p>, /[)'\"/]\\//, `${g(\")\")})`) }) })",
					'it("alive", () => {})',
				].join("\n")
			),
			["alive"]
		)
	})
})

describe("drift", () => {
	const specs = [
		{ path: "docs/specs/a.md", models: ["src/a.ts", "src/b.ts"] },
		{ path: "docs/specs/m/README.md", models: ["src/a.ts"] },
	]

	test("names each spec left behind and the files that changed", () => {
		assert.deepEqual(drifted(specs, ["src/a.ts", "x"]), [
			{ path: "docs/specs/a.md", files: ["src/a.ts"] },
			{ path: "docs/specs/m/README.md", files: ["src/a.ts"] },
		])
	})

	test("stops when the spec changed too, for a README also its folder", () => {
		assert.deepEqual(drifted(specs, ["src/a.ts", "docs/specs/a.md", "docs/specs/m/Model.tla"]), [])
	})

	test("is silent when no modeled file changed", () => {
		assert.deepEqual(drifted(specs, ["src/c.ts"]), [])
	})

	test("the comment names the spec", () => {
		const text = renderDrift([{ path: "docs/specs/a.md", files: ["src/a.ts"] }])
		assert.match(text, /^<!-- spec-drift-comment -->\n/)
		assert.match(text, /- `docs\/specs\/a\.md` describes `src\/a\.ts`/)
		assert.doesNotMatch(renderDrift([]), /describes/)
	})
})

describe("the drift command", () => {
	/**
	 * Runs it on a merge commit with a stand-in for `gh`, and returns the calls that write.
	 *
	 * @param {Record<string, string | null>} change
	 * @param {string} existing the id of the comment already there
	 */
	const run = (change, existing = "") => {
		const dir = mkdtempSync(join(tmpdir(), "specs-"))
		try {
			const git = (/** @type {string[]} */ ...args) =>
				execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir })
			const write = (/** @type {string} */ path, /** @type {string} */ text) => {
				mkdirSync(dirname(join(dir, path)), { recursive: true })
				writeFileSync(join(dir, path), text)
			}
			cpSync(new URL("specs.mjs", import.meta.url), join(dir, "scripts/specs.mjs"))
			write("src/a.ts", "a\n")
			write("docs/specs/new.md", page('"works"'))
			git("init", "-q")
			git("add", "-A")
			git("commit", "-qm", "base")
			for (const [path, text] of Object.entries(change)) {
				if (text === null) rmSync(join(dir, path))
				else write(path, text)
			}
			git("add", "-A")
			git("commit", "-qm", "change")
			const log = join(dir, "calls")
			write("calls", "")
			write(
				"bin/gh",
				`#!/bin/sh\ncase "$*" in *--paginate*) echo "${existing}";; *) echo "$3 $4 $6" >> "${log}";; esac\n`
			)
			chmodSync(join(dir, "bin/gh"), 0o755)
			execFileSync(process.execPath, [join(dir, "scripts/specs.mjs"), "drift"], {
				env: {
					...process.env,
					PATH: `${join(dir, "bin")}:${process.env.PATH}`,
					GH_REPO: "o/r",
					PR_NUMBER: "7",
				},
			})
			return readFileSync(log, "utf8")
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	}

	test("posts one comment for a changed file, and for one that is gone", () => {
		for (const text of ["b\n", null]) {
			const calls = run({ "src/a.ts": text })
			assert.match(calls, /^POST repos\/o\/r\/issues\/7\/comments body=/)
			assert.equal(calls.match(/^(POST|PATCH) /gm)?.length, 1)
			assert.match(calls, /`docs\/specs\/new\.md` describes `src\/a\.ts`/)
		}
	})

	test("updates its own comment instead of adding one, also when nothing is left", () => {
		assert.match(run({ "src/a.ts": "b\n" }, "42"), /^PATCH repos\/o\/r\/issues\/comments\/42 /)
		assert.match(run({ "README.md": "x\n" }, "42"), /^PATCH [\s\S]*has changed too/)
	})

	test("stays silent without drift", () => {
		assert.equal(run({ "README.md": "x\n" }), "")
		assert.equal(run({ "src/a.ts": "b\n", "docs/specs/new.md": page('"works" too') }), "")
	})
})

const read = (/** @type {string} */ path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8")

describe("the pages in docs/specs", () => {
	const files = repositoryFiles()
	const pages = Object.fromEntries(files.filter(isSpecPage).map(path => [path, read(path)]))

	test("list code that exists and name tests that exist", () => {
		const titles = new Set(
			files.filter(isTestFile).flatMap(path => testTitles(read(path), path.endsWith(".dart")))
		)
		assert.deepEqual(specProblems(pages, new Set(files), titles), [])
	})

	test("have a row for every transition of the paused writes diagram", () => {
		const text = pages["docs/specs/paused-mutations.md"] ?? ""
		const drawn = [...text.matchAll(/: (T\d+) /g)].map(match => match[1])
		assert.ok(drawn.length > 0)
		assert.deepEqual(new Set(testRows(text).map(row => row.id)), new Set(drawn))
	})
})

describe("the workflows", () => {
	test("the model runs when its folder or the workflow changes", () => {
		const workflow = read(".github/workflows/spec-model.yml")
		assert.match(workflow, /^ {6}- docs\/specs\/admin-grants\/\*\*$/m)
		assert.match(workflow, /^ {6}- \.github\/workflows\/spec-model\.yml$/m)
		assert.match(workflow, /^ {4}timeout-minutes: 10$/m)
		assert.match(workflow, /^ {8}run: docs\/specs\/admin-grants\/check\.sh$/m)
		assert.doesNotMatch(workflow, /: write/)
	})

	test("every model configuration has an expected result", () => {
		const script = read("docs/specs/admin-grants/check.sh")
		const tracked = execFileSync("git", ["ls-files", "docs/specs/admin-grants/*.cfg"], {
			cwd: new URL("..", import.meta.url),
			encoding: "utf8",
		})
		const configurations = tracked.trim().split("\n")
		assert.ok(configurations.length > 1)
		for (const file of configurations) {
			const name = file.replace(/^.*\/|\.cfg$/g, "")
			assert.match(script, new RegExp(`^expect ${name} \\w+$`, "m"))
		}
		assert.match(script, /^jar_url=\S+\/v1\.8\.0\/tla2tools\.jar$/m)
		assert.match(script, /^jar_sha256=[0-9a-f]{64}$/m)
		assert.match(script, /^image=\S+@sha256:[0-9a-f]{64}$/m)
	})

	test("the drift comment can never fail the build", () => {
		const workflow = read(".github/workflows/spec-drift.yml")
		assert.match(workflow, /run: node scripts\/specs\.mjs drift \|\| echo "::warning::/)
		assert.doesNotMatch(workflow, /^ {4}paths:/m)
		assert.doesNotMatch(workflow, /(contents|checks|actions|issues): write/)
	})
})
