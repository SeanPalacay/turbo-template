import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { verdict } from "./agent-guard.mjs"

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

const REFUSED = [
	`${LAUNCHER} live`,
	`${LAUNCHER} context`,
	`"/repo/${LAUNCHER}" install`,
	`"/a folder/${LAUNCHER}" live`,
	`"$CLAUDE_PROJECT_DIR"/${LAUNCHER} live`,
	`cd apps/web && ../../${LAUNCHER} update`,
	`IMPECCABLE_OFFLINE=1 ${LAUNCHER} context`,
	`FOO="a b" ${LAUNCHER} live`,
	`sh ${LAUNCHER} live`,
	`/bin/sh ${LAUNCHER} live`,
	`zsh ${LAUNCHER} live`,
	`. ${LAUNCHER}`,
	`bash -c '${LAUNCHER} live'`,
	`bash -lc "cd apps/web; ../../${LAUNCHER} live"`,
	`eval "${LAUNCHER} live"`,
	`/usr/bin/env A=1 ${LAUNCHER} live`,
	`timeout 60 ${LAUNCHER} live`,
	`nohup ${LAUNCHER} live &`,
	`echo a | xargs ${LAUNCHER} detect`,
	`echo ok; ${LAUNCHER} hooks on`,
	`echo ok\n${LAUNCHER} hooks on`,
	`echo "$(${LAUNCHER} live)"`,
	`echo "\`${LAUNCHER} live\`"`,
	`(${LAUNCHER} live)`,
	`if true; then ${LAUNCHER} live; fi`,
	`for a in 1; do ${LAUNCHER} live; done`,
	`{ ${LAUNCHER} live; }`,
	`! ${LAUNCHER} live`,
	`${LAUNCHER} \\\n  live`,
	".agents/skills/impeccable/scripts/impeccable.cmd link",
	"~/.impeccable/bin/0.1.55/impeccable login",
	"impeccable live",
	"npx impeccable install",
	"npx impeccable",
	"npx -y impeccable@latest install",
	"pnpm dlx impeccable update",
	"pnpm -s -F @repo/web exec impeccable update",
	"npm exec impeccable install",
	"npm i -g impeccable",
	"yarn dlx impeccable install",
	"bunx impeccable install",
	"pnpm impeccable install",
	`pnpm exec sh ${LAUNCHER} live`,
	`nice -n 5 timeout 60 ${LAUNCHER} live`,
	"timeout 60 npx impeccable install",
	`find . -name x -exec ${LAUNCHER} detect {} +`,
	"IMPECCABLE_ALLOW=live node scripts/impeccable.mjs live",
	"env IMPECCABLE_ALLOW=live node scripts/impeccable.mjs live",
	"export IMPECCABLE_ALLOW=live; node scripts/impeccable.mjs live",
]
const ASKED = [
	"python3 .claude/skills/ui-ux-pro-max/scripts/search.py 'fintech' --design-system --persist",
	"python3 .claude/skills/ui-ux-pro-max/scripts/search.py 'x' --force -p Demo",
	"pnpm -s -F @repo/e2e-web exec playwright-cli attach --cdp=chrome",
	"playwright-cli --session=a attach \\\n --extension=chrome",
]
const LEFT_ALONE = [
	"node scripts/impeccable.mjs context --target apps/web/app/page.tsx",
	`cat ${LAUNCHER}`,
	`head -5 ${LAUNCHER} | grep sh`,
	`git diff -- .ruler/skills/impeccable/scripts/impeccable`,
	"git log -- a \\\n .ruler/skills/impeccable/scripts/impeccable",
	"ls .ruler/skills/impeccable",
	`rg -n "foo|impeccable" .`,
	`grep -E "gsap|impeccable live" x`,
	`git commit -m "docs: (impeccable) wrapper; impeccable live is refused"`,
	`git commit -F - <<'EOF'\ndocs: wrapper\n\nimpeccable live is refused\n${LAUNCHER} live\nEOF`,
	`gh pr create --body "start with IMPECCABLE_ALLOW=live"`,
	`rg "IMPECCABLE_ALLOW=" scripts`,
	"command -v impeccable",
	`command -v ${LAUNCHER}`,
	`sh -n ${LAUNCHER}`,
	`shellcheck ${LAUNCHER}`,
	"echo done # impeccable live",
	"ls # then; impeccable live\nls",
	"pnpm why impeccable",
	"pnpm -F @repo/web exec vitest run impeccable",
	"npx vitest -t impeccable",
	"npx eslint add impeccable",
	"pnpm exec turbo run test -- impeccable",
	"timeout 20 rg foo .ruler/skills/impeccable",
	"git ls-files | xargs rg foo .ruler/skills/impeccable",
	`env LC_ALL=C sort ${LAUNCHER}`,
	`sudo chmod +x ${LAUNCHER}`,
	"command ls .ruler/skills/impeccable",
	`bash -lc "rg foo .ruler/skills/impeccable"`,
	"find .ruler -path '*/skills/impeccable'",
	"git commit -F - <<'END-MSG'\nimpeccable live\nEND-MSG",
	"playwright-cli state-save --help",
	"python3 .claude/skills/ui-ux-pro-max/scripts/search.py 'fintech' --domain color",
	"rg 'search.py' && git push --force",
	"cat x/search.py; git worktree remove --force y",
	`git commit -m "docs: playwright-cli attach --cdp asks"`,
	"pnpm -s -F @repo/e2e-web exec playwright-cli open http://localhost:3001",
	"playwright-cli attach tw-ab12",
	"playwright-cli state-save .artifacts/auth.json",
	"git push --force-with-lease",
	"",
]

describe("the command guard", () => {
	for (const command of REFUSED) {
		it(`refuses: ${command}`, () => {
			const { decision, reason } = verdict(command)
			assert.equal(decision, "deny")
			assert.match(reason, /node scripts\/impeccable\.mjs/)
			assert.match(reason, /Allowed: .*context.*detect/)
		})
	}

	for (const command of ASKED) {
		it(`asks a person: ${command}`, () => assert.equal(verdict(command).decision, "ask"))
	}

	for (const command of ["playwright-cli state-save", "playwright-cli state-save auth.json"]) {
		it(`refuses, and names the folder: ${command}`, () => {
			const { decision, reason } = verdict(command)
			assert.equal(decision, "deny")
			assert.match(reason, /\.artifacts\//)
		})
	}

	for (const command of LEFT_ALONE) {
		it(`leaves alone: ${command}`, () => assert.equal(verdict(command), null))
	}

	it("reads PowerShell paths", () => {
		const path = ".claude\\skills\\impeccable\\scripts\\impeccable.cmd"
		assert.equal(verdict(`& "C:\\a b\\${path}" live`, "PowerShell").decision, "deny")
		assert.equal(verdict(`${path} live`, "PowerShell").decision, "deny")
		assert.equal(verdict("$env:IMPECCABLE_ALLOW = 'live'", "PowerShell").decision, "deny")
		assert.equal(verdict(`Get-Content ${path}`, "PowerShell"), null)
	})

	it("answers in the format Claude Code reads", () => {
		const call = command => guard({ tool_name: "Bash", tool_input: { command } })
		assert.equal(call("ls").output, null)
		const { status, output } = call(`${LAUNCHER} live`)
		assert.equal(status, 0)
		assert.deepEqual(output, {
			hookEventName: "PreToolUse",
			permissionDecision: "deny",
			permissionDecisionReason: verdict(`${LAUNCHER} live`).reason,
		})
	})

	it("blocks when it can't read the call", () => {
		for (const input of ["", "not json", {}, { tool_input: { command: 1 } }]) {
			assert.equal(guard(input).status, 2)
		}
	})
})

describe(".claude/settings.json", () => {
	const settings = JSON.parse(readFileSync(new URL(".claude/settings.json", root), "utf8"))

	it("runs the guard for each command it knows, and blocks if the guard fails", () => {
		assert.deepEqual(
			settings.hooks.PreToolUse.map(({ matcher }) => matcher),
			["Bash", "PowerShell"]
		)
		for (const { matcher, hooks } of settings.hooks.PreToolUse) {
			assert.deepEqual(
				hooks.map(hook => hook.if),
				["impeccable", "search.py", "playwright-cli"].map(name => `${matcher}(*${name}*)`)
			)
			for (const hook of hooks) {
				assert.equal(hook.onFailure, "block")
				assert.equal(hook.command, "node")
				const path = hook.args[0].replace("${CLAUDE_PROJECT_DIR}/", "")
				assert.ok(existsSync(new URL(path, root)))
			}
		}
	})
})
