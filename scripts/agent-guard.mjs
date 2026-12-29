import { readFileSync, realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { allowedCommands } from "./impeccable.mjs"

/**
 * Claude Code runs this before the shell commands that .claude/settings.json
 * matches. It reads the command as a shell would, so it catches a normal call,
 * not a hidden one (a name built from variables, a script written first).
 */
const KEYWORDS = new Set(["if", "then", "else", "elif", "while", "until", "do", "{", "!", "time"])
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"])
const RUNNERS = new Set([
	...["env", "exec", "command", "timeout", "nohup", "nice", "xargs", "sudo", "source", "."],
	...SHELLS,
])
const PACKAGE_MANAGERS = new Set(["npm", "npx", "pnpm", "pnpx", "yarn", "bun", "bunx"])
const RUNS_A_PACKAGE = new Set(["exec", "x", "dlx", "install", "i", "add", "link"])
const ASSIGNMENT = /^\w+=/

/**
 * The simple commands of a shell command line, each as its words. Text in
 * quotes stays one word; comments and heredoc bodies are left out; commands
 * inside `$()` and backticks are read too.
 *
 * @param {string} text
 * @returns {string[][]}
 */
function simpleCommands(text) {
	const source = text
		.replace(/\\\r?\n/g, " ")
		.replace(/(<<-?\s*(["']?)([\w-]+)\2[^\n]*)\n[\s\S]*?\n\s*\3(?=\s|$)/g, "$1")
	/** @type {string[][]} */
	const commands = []
	/** @type {string[]} */
	let words = []
	/** @type {string | null} */
	let word = null
	let quote = ""
	const endWord = () => {
		if (word !== null) words.push(word)
		word = null
	}
	const endCommand = () => {
		endWord()
		if (words.length > 0) commands.push(words)
		words = []
	}
	for (let i = 0; i < source.length; i++) {
		const char = source[i]
		if (quote === "'") {
			if (char === "'") quote = ""
			else word += char
		} else if (char === "`" || (char === "$" && source[i + 1] === "(")) {
			const [inner, end] = substitution(source, i)
			commands.push(...simpleCommands(inner))
			word = (word ?? "") + "$"
			i = end
		} else if (char === "\\") {
			word = (word ?? "") + (source[++i] ?? "")
		} else if (quote) {
			if (char === quote) quote = ""
			else word += char
		} else if (char === "'" || char === '"') {
			quote = char
			word ??= ""
		} else if (char === "#" && word === null) {
			while (i + 1 < source.length && source[i + 1] !== "\n") i++
		} else if (/[;&|()\n]/.test(char)) {
			endCommand()
		} else if (/\s/.test(char)) {
			endWord()
		} else {
			word = (word ?? "") + char
		}
	}
	endCommand()
	return commands
}

/**
 * The text of the `$()` or backtick substitution at `start`, and where it ends.
 *
 * @param {string} source
 * @param {number} start
 * @returns {[string, number]}
 */
function substitution(source, start) {
	if (source[start] === "`") {
		const end = source.indexOf("`", start + 1)
		return end === -1
			? [source.slice(start + 1), source.length]
			: [source.slice(start + 1, end), end]
	}
	let depth = 0
	for (let i = start + 1; i < source.length; i++) {
		if (source[i] === "(") depth++
		else if (source[i] === ")" && --depth === 0) return [source.slice(start + 2, i), i]
	}
	return [source.slice(start + 2), source.length]
}

const baseName = (/** @type {string} */ word) => word.split(/[/\\]/).at(-1) ?? ""
const isImpeccable = (/** @type {string} */ word) =>
	/^impeccable(?:\.cmd|\.exe)?$/.test(baseName(word))

/**
 * Whether the program these words start is Impeccable, also behind a runner
 * such as `timeout` or `npx`. A mere argument with that name doesn't count.
 *
 * @param {string[]} words
 * @returns {boolean}
 */
function startsImpeccable(words) {
	const at = words.findIndex(word => !KEYWORDS.has(word) && !ASSIGNMENT.test(word))
	if (at === -1) return false
	const name = baseName(words[at])
	const args = words.slice(at + 1)
	if (isImpeccable(name)) return true
	if (PACKAGE_MANAGERS.has(name)) {
		const rest = args.filter(arg => !arg.startsWith("-"))
		const isPackage = (/** @type {string | undefined} */ word) =>
			/^impeccable(?:@|$)/.test(word ?? "")
		const direct = name.endsWith("x") || isPackage(rest[0])
		const program = rest.slice(direct ? 0 : rest.findIndex(arg => RUNS_A_PACKAGE.has(arg)) + 1)
		return isPackage(program[0]) || startsImpeccable(program)
	}
	const exec = name === "find" ? args.findIndex(arg => /^-exec(?:dir)?$/.test(arg)) : -1
	if (exec !== -1) return startsImpeccable(args.slice(exec + 1))
	if (!RUNNERS.has(name) || nestedText(words)) return false
	if (name === "command" && /^-[vV]$/.test(args[0] ?? "")) return false
	if (SHELLS.has(name) && args.includes("-n")) return false
	const program = args.findIndex(arg => !/^-|^[\d.]+[smhd]?$/.test(arg))
	return program !== -1 && startsImpeccable(args.slice(program))
}

/** @param {string[]} words */
function allowsItself(words) {
	const at = words.findIndex(word => !ASSIGNMENT.test(word))
	const reaches = ["env", "export"].includes(words[at])
		? words.length
		: at === -1
			? words.length
			: at
	return (
		words.slice(0, reaches).some(word => word.startsWith("IMPECCABLE_ALLOW=")) ||
		/^\$env:IMPECCABLE_ALLOW/i.test(words[0])
	)
}

/** The command line a shell was given as text: `bash -c "…"`, `eval "…"`. */
function nestedText(/** @type {string[]} */ words) {
	const at = words.findIndex(word => !KEYWORDS.has(word) && !ASSIGNMENT.test(word))
	if (words[at] === "eval") return words.slice(at + 1).join(" ")
	if (!SHELLS.has(baseName(words[at] ?? ""))) return ""
	const flag = words.findIndex((word, index) => index > at && /^-\w*c$/.test(word))
	return flag === -1 ? "" : (words[flag + 1] ?? "")
}

/**
 * @param {string} command
 * @param {string} [tool]
 * @returns {{ decision: "deny" | "ask", reason: string } | null}
 */
export function verdict(command, tool = "Bash") {
	const text = tool === "PowerShell" ? command.replaceAll("\\", "/") : command
	for (const words of simpleCommands(text)) {
		if (startsImpeccable(words) || allowsItself(words)) {
			return {
				decision: "deny",
				reason: `Run Impeccable with "node scripts/impeccable.mjs <command>", without setting IMPECCABLE_ALLOW. It runs in the repository root, so give paths from there, and it stays offline. ${allowedCommands()} See .ruler/OVERRIDES.md.`,
			}
		}
		const nested = nestedText(words)
		const inner = nested && verdict(nested, tool)
		if (inner) return inner

		const names = words.map(baseName)
		if (names.includes("search.py") && words.some(word => /^--(?:persist|force)$/.test(word))) {
			return {
				decision: "ask",
				reason: "This writes a generated design system into the repository.",
			}
		}
		const args = words.slice(names.indexOf("playwright-cli") + 1)
		if (!names.includes("playwright-cli")) continue
		if (args.includes("attach") && args.some(arg => /^--(?:cdp|extension|endpoint)\b/.test(arg))) {
			return { decision: "ask", reason: "This controls a browser that is already open." }
		}
		const saved = args.indexOf("state-save")
		if (
			saved !== -1 &&
			!args.includes("--help") &&
			!/(?:^|\/)\.artifacts\//.test(args[saved + 1] ?? "")
		) {
			return {
				decision: "deny",
				reason:
					"A saved state can hold a signed-in session. Save it in .artifacts/, which git ignores: playwright-cli state-save .artifacts/<name>.json",
			}
		}
	}
	return null
}

function main() {
	/** @type {{ tool_name?: string, tool_input?: { command?: unknown } }} */
	const input = JSON.parse(readFileSync(0, "utf8"))
	const command = input.tool_input?.command
	if (typeof command !== "string") throw new Error("the call has no command")
	const result = verdict(command, input.tool_name)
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

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		main()
	} catch (error) {
		// Exit code 2 is the one that blocks the call.
		process.stderr.write(`agent-guard: ${error instanceof Error ? error.message : String(error)}\n`)
		process.exitCode = 2
	}
}
