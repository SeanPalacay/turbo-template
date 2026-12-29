import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const root = new URL("../", import.meta.url)
const script = fileURLToPath(new URL("scripts/agent-guard.mjs", root))
const LAUNCHER = ".claude/skills/impeccable/scripts/impeccable"

function guard(input) {
	const { status, stdout } = spawnSync(process.execPath, [script], {
		encoding: "utf8",
		input: typeof input === "string" ? input : JSON.stringify(input),
	})
	return { status, output: stdout ? JSON.parse(stdout).hookSpecificOutput : null }
}
const decide = command => guard({ tool_name: "Bash", tool_input: { command } }).output

describe("the command guard", () => {
	for (const command of [
		`${LAUNCHER} live`,
		`${LAUNCHER} context`,
		`"/repo/${LAUNCHER}" install`,
		`cd apps/web && ../../${LAUNCHER} update`,
		`IMPECCABLE_OFFLINE=1 ${LAUNCHER} context`,
		`sh ${LAUNCHER} live`,
		`echo ok; ${LAUNCHER} hooks on`,
		`echo "$(${LAUNCHER} live)"`,
		".agents/skills/impeccable/scripts/impeccable.cmd link",
		"~/.impeccable/bin/0.1.55/impeccable login",
		"npx impeccable install",
		"npx -y impeccable@latest install",
		"pnpm dlx impeccable update",
		"IMPECCABLE_ALLOW=live node scripts/impeccable.mjs live",
		"export IMPECCABLE_ALLOW=live; node scripts/impeccable.mjs live",
	]) {
		it(`refuses: ${command}`, () => {
			const output = decide(command)
			assert.equal(output.hookEventName, "PreToolUse")
			assert.equal(output.permissionDecision, "deny")
			assert.match(output.permissionDecisionReason, /node scripts\/impeccable\.mjs/)
			assert.match(output.permissionDecisionReason, /Allowed: .*context.*detect/)
		})
	}

	for (const command of [
		"python3 .claude/skills/ui-ux-pro-max/scripts/search.py 'fintech' --design-system --persist",
		"python3 .claude/skills/ui-ux-pro-max/scripts/search.py 'x' --force -p Demo",
		"pnpm -s -F @repo/e2e-web exec playwright-cli attach --cdp=chrome",
		"playwright-cli --session=a attach --extension=chrome",
	]) {
		it(`asks a person: ${command}`, () => assert.equal(decide(command).permissionDecision, "ask"))
	}

	for (const command of [
		"node scripts/impeccable.mjs context --target apps/web/app/page.tsx",
		`cat ${LAUNCHER}`,
		`git diff -- .ruler/skills/impeccable/scripts/impeccable`,
		"ls .ruler/skills/impeccable",
		"python3 .claude/skills/ui-ux-pro-max/scripts/search.py 'fintech' --domain color",
		"pnpm -s -F @repo/e2e-web exec playwright-cli open http://localhost:3001",
		"git push --force-with-lease",
	]) {
		it(`leaves alone: ${command}`, () => assert.equal(decide(command), null))
	}

	it("blocks when it can't read the call", () => {
		for (const input of ["", "not json", {}, { tool_input: { command: 1 } }]) {
			assert.equal(guard(input).status, 2)
		}
	})
})

describe(".claude/settings.json", () => {
	const settings = JSON.parse(readFileSync(new URL(".claude/settings.json", root), "utf8"))
	const [{ matcher, hooks }] = settings.hooks.PreToolUse

	it("runs the guard for each command it knows, and blocks if the guard fails", () => {
		assert.equal(matcher, "Bash")
		assert.deepEqual(hooks.map(hook => hook.if).sort(), [
			"Bash(*impeccable*)",
			"Bash(*playwright-cli*)",
			"Bash(*search.py*)",
		])
		for (const hook of hooks) {
			assert.equal(hook.onFailure, "block")
			assert.equal(hook.command, "node")
			const path = hook.args[0].replace("${CLAUDE_PROJECT_DIR}/", "")
			assert.ok(existsSync(new URL(path, root)))
		}
	})
})
