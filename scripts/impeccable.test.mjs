import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import {
	chmodSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { ALLOWED, refusal } from "./impeccable.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const skill = join(root, ".ruler/skills/impeccable")

const REFUSED = [
	["install"],
	["update"],
	["link"],
	["hooks", "on"],
	["hooks", "reset"],
	["live"],
	["live-poll", "--reply", "1"],
	["live-server", "stop"],
	["designer"],
	["generate"],
	["overdrive"],
	["login"],
	["skills", "install"],
	["telemetry", "on"],
	["not-a-command"],
	["--yes", "install"],
	[],
]

describe("which Impeccable commands an agent may run", () => {
	for (const args of REFUSED) {
		it(`refuses "${args.join(" ")}" and names the allowed commands`, () => {
			const message = refusal(args, {})
			for (const command of ALLOWED) assert.ok(message.includes(command), command)
		})
	}

	for (const args of [
		["context", "--target", "apps/web/app/page.tsx"],
		["detect", "--json", "live"],
		["shot", "http://localhost:3001"],
		["hooks"],
		["hooks", "status"],
		["hooks", "ignore-value", "overused-font", "Inter"],
		["--help"],
		["--version"],
	]) {
		it(`allows "${args.join(" ")}"`, () => assert.equal(refusal(args, {}), null))
	}

	it("a person can allow one command, and only that one", () => {
		const env = { IMPECCABLE_ALLOW: "live" }
		assert.equal(refusal(["live"], env), null)
		assert.equal(refusal(["live-poll"], env), null)
		assert.match(refusal(["install"], env), /install/)
		assert.equal(refusal(["hooks", "on"], { IMPECCABLE_ALLOW: "update, hooks" }), null)
	})

	it("decides on every command the skill's pages name", () => {
		const pages = readdirSync(skill, { recursive: true })
			.map(String)
			.filter(file => file.endsWith(".md"))
			.map(file => readFileSync(join(skill, file), "utf8"))
		const named = new Set(
			pages.flatMap(page =>
				[...page.matchAll(/scripts\/impeccable (?!downloads)([a-z][a-z-]*)/g)].map(
					([, name]) => name
				)
			)
		)
		const refused = name =>
			REFUSED.some(([command]) => command === name) || name.startsWith("live-")
		assert.ok(named.size > 20)
		for (const name of named) assert.ok(ALLOWED.includes(name) || refused(name), name)
	})
})

describe("the wrapper", { skip: process.platform === "win32" }, () => {
	let directory
	let engine

	before(() => {
		directory = realpathSync(mkdtempSync(join(tmpdir(), "impeccable-")))
		engine = join(directory, "engine")
		writeFileSync(
			engine,
			'#!/bin/sh\nprintf "%s\\n" "$PWD" "offline=$IMPECCABLE_OFFLINE" "self=$IMPECCABLE_SELF" "$@"\nexit 3\n'
		)
		chmodSync(engine, 0o755)
	})

	after(() => rmSync(directory, { recursive: true, force: true }))

	const run = (...args) =>
		spawnSync(process.execPath, [join(root, "scripts/impeccable.mjs"), ...args], {
			cwd: directory,
			encoding: "utf8",
			env: { PATH: process.env.PATH, IMPECCABLE_BIN: engine },
		})

	it("runs from the repository root, offline, and passes arguments and the exit code through", () => {
		const { stdout, status } = run("detect", "a b", "it's $HOME")
		assert.deepEqual(stdout.trim().split("\n"), [
			root.replace(/\/$/, ""),
			"offline=1",
			"self=scripts/impeccable.mjs",
			"detect",
			"a b",
			"it's $HOME",
		])
		assert.equal(status, 3)
	})

	it("stops the engine when it is stopped itself", async () => {
		const slow = join(directory, "slow")
		writeFileSync(slow, '#!/bin/sh\necho "$$"\nexec sleep 30\n')
		chmodSync(slow, 0o755)
		const wrapper = spawn(process.execPath, [join(root, "scripts/impeccable.mjs"), "detect"], {
			env: { PATH: process.env.PATH, IMPECCABLE_BIN: slow },
			stdio: ["ignore", "pipe", "ignore"],
		})
		const [output] = await once(wrapper.stdout, "data")
		wrapper.kill("SIGTERM")
		const [status] = await once(wrapper, "exit")
		assert.equal(status, 1)
		assert.throws(() => process.kill(Number(String(output)), 0), /ESRCH/)
	})

	it("never starts the engine for a refused command", () => {
		const { stdout, stderr, status } = run("live")
		assert.equal(stdout, "")
		assert.match(stderr, /live[\s\S]*Allowed: .*context/)
		assert.equal(status, 1)
	})
})
