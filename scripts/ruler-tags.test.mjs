import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { describe, it } from "node:test"

import { countUntaggedInstructions } from "./metrics-report.mjs"
import { instructions, untagged } from "./ruler-tags.mjs"

const root = new URL("../", import.meta.url)
const rules = readdirSync(new URL(".ruler/", root))
	.filter(file => file.endsWith(".md"))
	.map(file => ({ file, text: readFileSync(new URL(`.ruler/${file}`, root), "utf8") }))

describe("instruction tags", () => {
	it("finds list items, nested ones included, and paragraphs", () => {
		const text = [
			"---",
			"description: Not an instruction",
			"---",
			"# Title",
			"",
			"- **Enforced** — Tagged.",
			"- Untagged item.",
			"  - Nested item.",
			"1. Numbered item.",
			"",
			"Untagged paragraph",
			"in two lines.",
			"",
			"**Not enforceable** — Tagged paragraph.",
			"",
			"- **Not enforceable** Without a dash.",
			"- **`skill`**: a label is not a tag.",
			"",
			"| Column | - not a list |",
			"",
			"```bash",
			"- not an instruction",
			"```",
		].join("\n")
		assert.deepEqual(
			untagged(text).map(({ line, text }) => `${line}: ${text}`),
			[
				"7: - Untagged item.",
				"8: - Nested item.",
				"9: 1. Numbered item.",
				"11: Untagged paragraph in two lines.",
				"16: - **Not enforceable** Without a dash.",
				"17: - **`skill`**: a label is not a tag.",
			]
		)
	})

	it("every instruction in .ruler/*.md starts with a tag", () => {
		const missing = rules.flatMap(({ file, text }) =>
			untagged(text).map(({ line, text }) => `.ruler/${file}:${line}: ${text}`)
		)
		assert.deepEqual(
			missing,
			[],
			"Start each instruction with **Enforced** — and name its check, or **Not enforceable** — and say what needs judgment."
		)
	})

	it("the monthly report counts none either", () => {
		assert.equal(countUntaggedInstructions(rules.map(({ text }) => text)), 0)
	})

	it("no tag stands over a list of its own", () => {
		for (const { file, text } of rules) {
			assert.doesNotMatch(
				text,
				/^\*\*(?:Enforced|Not enforceable)\*\* —[^\n]*\n\n[-*+] /m,
				`.ruler/${file}: tag each instruction, not the section`
			)
		}
	})

	it("an Enforced instruction in the overrides names a check that exists", () => {
		const { text } = rules.find(({ file }) => file === "OVERRIDES.md")
		const enforced = instructions(text).filter(({ text }) => /^[-*+] \*\*Enforced\*\*/.test(text))
		assert.ok(enforced.length > 0)
		for (const { line, text } of enforced) {
			const checks = [...text.matchAll(/`([\w.-]+(?:\/[\w.-]+)+\.(?:mjs|ts|dart|json))`/g)]
			assert.ok(checks.length > 0, `.ruler/OVERRIDES.md:${line} names no check`)
			for (const [, path] of checks)
				assert.ok(existsSync(new URL(path, root)), `${path} is missing`)
		}
	})
})
