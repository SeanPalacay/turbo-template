#!/usr/bin/env node
import { spawn } from "node:child_process"
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

/**
 * The way agents run the vendored Impeccable launcher here: from the
 * repository root, where .impeccable/config.json applies, offline, and only
 * for the commands below.
 *
 *   node scripts/impeccable.mjs context --target apps/web/app/page.tsx
 */
const LAUNCHER = ".ruler/skills/impeccable/scripts/impeccable"

export const ALLOWED = [
	"audit-storage",
	"build-phase",
	"comp-diff",
	"comp-spec",
	"component-review",
	"concept-seed",
	"context",
	"critique-storage",
	"design-compact",
	"design-sidecar",
	"detect",
	"detect-csp",
	"doctor",
	"embed-prompt",
	"first-viewport",
	"font-fetch",
	"generate-image",
	"help",
	"hooks",
	"ignores",
	"measure",
	"motion-capture",
	"pin",
	"serve-question",
	"shot",
	"signals",
	"surface-brief",
	"world",
]
/** `hooks on` installs edit hooks, and `hooks reset` deletes the shared settings. */
const HOOK_ACTIONS = ["status", "off", "ignore-rule", "ignore-file", "ignore-value"]

/**
 * Why a command is refused, or null when it may run. A person who wants a
 * refused command starts the agent with IMPECCABLE_ALLOW set to its name.
 *
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 */
export function refusal(args, env) {
	const [command = "", action = "status"] = args
	if (["--help", "-h", "--version"].includes(command)) return null
	const approved = (env.IMPECCABLE_ALLOW ?? "").split(",").map(name => name.trim())
	if (approved.some(name => name && (command === name || command.startsWith(`${name}-`))))
		return null
	if (ALLOWED.includes(command) && (command !== "hooks" || HOOK_ACTIONS.includes(action)))
		return null
	const refused = command === "hooks" ? `hooks ${action}` : command
	return `Agents don't run "impeccable ${refused}" in this repository. ${allowedCommands()} If a person asked for it, they start the agent with IMPECCABLE_ALLOW=<command> in its environment, or run ${LAUNCHER} themselves. See .ruler/OVERRIDES.md.`
}

export const allowedCommands = () =>
	`Allowed: ${ALLOWED.join(", ").replace("hooks", `hooks (${HOOK_ACTIONS.join(", ")})`)}.`

function main() {
	const args = process.argv.slice(2)
	const reason = refusal(args, process.env)
	if (reason) {
		process.stderr.write(`${reason}\n`)
		process.exitCode = 1
		return
	}
	const child = spawn("sh", [LAUNCHER, ...args], {
		cwd: fileURLToPath(new URL("..", import.meta.url)),
		stdio: "inherit",
		env: { ...process.env, IMPECCABLE_OFFLINE: "1", IMPECCABLE_SELF: "scripts/impeccable.mjs" },
	})
	for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"])) {
		process.on(signal, () => child.kill(signal))
	}
	child.on("error", error => {
		process.stderr.write(`Could not start ${LAUNCHER}: ${error.message}\n`)
		process.exitCode = 1
	})
	child.on("exit", (status, signal) => {
		if (signal) process.stderr.write(`impeccable was stopped by ${signal}\n`)
		process.exitCode = status ?? 1
	})
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()
