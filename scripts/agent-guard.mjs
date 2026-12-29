import { readFileSync } from "node:fs"

import { allowedCommands } from "./impeccable.mjs"

/**
 * Claude Code runs this before the Bash commands that .claude/settings.json
 * matches. It reads the command as text, so it stops a habit, not someone who
 * hides the name. Exit code 2 blocks the call.
 */
const START = String.raw`(?:^|[\n;&|(\x60])\s*`
const PREFIX = String.raw`(?:(?:\w+=\S*|env|exec|command|time|sh|bash|npx|pnpx|pnpm\s+(?:dlx|exec)|-\S+)\s+)*`
const LAUNCHER = new RegExp(
	String.raw`${START}${PREFIX}["']?(?:[^\s"';&|]*/)?impeccable(?:\.cmd|@\S+)?["']?(?=$|[\s;&|)])`
)

/** @param {string} command @returns {{ decision: "deny" | "ask", reason: string } | null} */
export function verdict(command) {
	if (LAUNCHER.test(command) || /\bIMPECCABLE_ALLOW=/.test(command)) {
		return {
			decision: "deny",
			reason: `Run Impeccable with "node scripts/impeccable.mjs <command>", without setting IMPECCABLE_ALLOW. It works from the repository root and stays offline. ${allowedCommands()} See .ruler/OVERRIDES.md.`,
		}
	}
	if (/\bsearch\.py\b.*\s--(?:persist|force)\b/s.test(command)) {
		return { decision: "ask", reason: "This writes a generated design system into the repository." }
	}
	if (/\bplaywright-cli\b[^\n;&|]*\sattach\b/.test(command)) {
		return { decision: "ask", reason: "This controls a browser that is already open." }
	}
	return null
}

function main() {
	/** @type {{ tool_input?: { command?: unknown } }} */
	const input = JSON.parse(readFileSync(0, "utf8"))
	const command = input.tool_input?.command
	if (typeof command !== "string") throw new Error("the call has no command")
	const result = verdict(command)
	if (!result) return
	process.stdout.write(
		JSON.stringify({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: result.decision,
				permissionDecisionReason: result.reason,
			},
		})
	)
}

try {
	main()
} catch (error) {
	process.stderr.write(`agent-guard: ${error instanceof Error ? error.message : String(error)}\n`)
	process.exitCode = 2
}
