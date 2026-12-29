/** An instruction starts with one of these, then says which check or judgment applies. */
const TAGGED = /^(?:(?:[-*+]|\d+\.)\s+)?\*\*(?:Enforced|Not enforceable)\*\* — \S/
const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s+\S/
/** The one paragraph that describes the repository instead of asking for something. */
const DESCRIPTION = /^Workspaces: /

/**
 * Every list item, nested ones included, and every paragraph of a rule file.
 * Front matter, headings, tables and code blocks hold no instruction of their own.
 *
 * @param {string} markdown
 * @returns {Array<{ line: number, text: string }>}
 */
export function instructions(markdown) {
	const found = []
	let current = null
	let fenced = false
	const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, front => front.replace(/[^\n]/g, ""))
	for (const [index, line] of body.split("\n").entries()) {
		if (/^\s*(?:```|~~~)/.test(line)) {
			fenced = !fenced
			current = null
		} else if (fenced || !line.trim() || /^\s*(?:#{1,6}\s|\|)/.test(line)) {
			current = null
		} else if (current && !LIST_ITEM.test(line)) {
			current.text += ` ${line.trim()}`
		} else {
			current = { line: index + 1, text: line.trim() }
			found.push(current)
		}
	}
	return found
}

/** @param {string} markdown */
export const untagged = markdown =>
	instructions(markdown).filter(({ text }) => !TAGGED.test(text) && !DESCRIPTION.test(text))
