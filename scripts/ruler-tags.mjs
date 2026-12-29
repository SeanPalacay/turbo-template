/** An instruction starts with one of these, then says which check or judgment applies. */
const TAGGED = /^(?:(?:[-*+]|\d+[.)])\s+)?\*\*(?:Enforced|Not enforceable)\*\* — \S/
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\S/
/** The one paragraph that describes the repository instead of asking for something. */
const DESCRIPTION =
	"Workspaces: Next.js web (`apps/web`, port 3001), NestJS API (`apps/backend`, port 3000, `/api/v1`), Flutter (`apps/mobile`), shared packages (`packages/`), and tool presets (`tooling/`)."

/**
 * Every list item, nested ones included, and every paragraph of a rule file.
 * Front matter, headings, tables and code blocks are not read, so keep
 * instructions out of them.
 *
 * @param {string} markdown
 * @returns {Array<{ line: number, text: string }>}
 */
export function instructions(markdown) {
	const found = []
	let current = null
	let fence = ""
	const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, front => front.replace(/[^\n]/g, ""))
	for (const [index, line] of body.split("\n").entries()) {
		const [, marker = ""] = /^\s*(`{3,}|~{3,})/.exec(line) ?? []
		if (marker && (!fence || (marker.startsWith(fence) && line.trim() === marker))) {
			fence = fence ? "" : marker
			current = null
		} else if (fence || !line.trim() || /^\s*(?:#{1,6}\s|\|)/.test(line)) {
			current = null
		} else if (current && !LIST_ITEM.test(line)) {
			current.text += ` ${line.trim()}`
		} else {
			current = { line: index + 1, text: line.trim() }
			found.push(current)
		}
	}
	if (fence) throw new Error("a code block is never closed")
	return found
}

/** @param {string} markdown */
export const untagged = markdown =>
	instructions(markdown).filter(({ text }) => !TAGGED.test(text) && text !== DESCRIPTION)
