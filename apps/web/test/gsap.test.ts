import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const web = join(__dirname, "..")
const GSAP_MODULE = /["'`](?:gsap|@gsap)(?:\/[^"'`]*)?["'`]/
const RULED_OUT =
	/\b(?:ScrollSmoother|GSDevTools|scrollerProxy|normalizeScroll)\b|\bmarkers["']?\s*:(?!\s*false\b)|ScrollTrigger\s*\??\.\s*(?:killAll|getAll)\b/

const files = execFileSync(
	"git",
	["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.ts", "*.tsx"],
	{ cwd: web, encoding: "utf8" }
)
	.split("\0")
	.filter(file => file && file !== "test/gsap.test.ts" && existsSync(join(web, file)))
	.map(file => ({ file, code: readFileSync(join(web, file), "utf8") }))
const usesMotion = (code: string) => /gsap|ScrollTrigger|core\/motion/i.test(code)

describe("GSAP stays in core/motion", () => {
	it("recognizes an import, and what is ruled out", () => {
		expect('import { gsap } from "gsap"').toMatch(GSAP_MODULE)
		expect('await import("gsap/ScrollTrigger")').toMatch(GSAP_MODULE)
		expect("import { useGSAP } from '@gsap/react'").toMatch(GSAP_MODULE)
		expect("await import(`gsap`)").toMatch(GSAP_MODULE)
		expect('import x from "@/core/motion/gsap"').not.toMatch(GSAP_MODULE)
		for (const code of [
			"ScrollTrigger.normalizeScroll(true)",
			'import { ScrollSmoother } from "gsap/ScrollSmoother"',
			"scrollTrigger: { markers: true }",
			'{ "markers": true }',
			"ScrollTrigger?.getAll()",
			"ScrollTrigger.getAll().forEach(t => t.kill())",
			"ScrollTrigger.killAll()",
		]) {
			expect(code).toMatch(RULED_OUT)
		}
		expect("getMutationCache().getAll()").not.toMatch(RULED_OUT)
		expect("{ markers: false }").not.toMatch(RULED_OUT)
	})

	it("only core/motion imports the library", () => {
		expect(files.length).toBeGreaterThan(100)
		const importers = files.filter(({ code }) => GSAP_MODULE.test(code)).map(({ file }) => file)
		expect(importers.filter(file => !file.startsWith("core/motion/"))).toEqual([])
	})

	it("nothing replaces native scrolling, leaves debug tools on, or stops every trigger", () => {
		const found = files.filter(({ code }) => usesMotion(code) && RULED_OUT.test(code))
		expect(found.map(({ file }) => file)).toEqual([])
	})
})
