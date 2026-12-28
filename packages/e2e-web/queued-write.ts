import { expect, type Page, type Response } from "@playwright/test"

const TODOS = /\/example\/todos$/

/**
 * Playwright keeps every page visible, so a hidden tab is simulated. The event
 * is the one the browser sends, and the query library reads the same property.
 */
async function setVisibility(page: Page, state: "hidden" | "visible") {
	await page.evaluate(value => {
		Object.defineProperty(document, "visibilityState", { configurable: true, value })
		document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))
	}, state)
}

/** Adds a todo whose first attempt fails, and hides the tab before the retry is due. */
export async function queueTodoAndLeave(page: Page, title: string): Promise<void> {
	await page.route(TODOS, route =>
		route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback()
	)
	const failed = page.waitForEvent("requestfailed", request => request.method() === "POST")
	await page.getByRole("textbox", { name: "New todo title" }).fill(title)
	await page.getByRole("button", { name: /^add$/i }).click()
	await failed
	await setVisibility(page, "hidden")
	await page.unroute(TODOS)
}

/** Shows the tab again and returns the answer to the write it was holding. */
export async function returnToTab(page: Page): Promise<Response> {
	const replayed = page.waitForResponse(
		response => response.request().method() === "POST" && TODOS.test(response.url())
	)
	await setVisibility(page, "visible")
	return replayed
}

/** The signed-in user's todos with this title, removed so a failure leaves nothing behind. */
export async function takeSavedTodos(page: Page, todosUrl: string, title: string) {
	const list = await page.request.get(todosUrl)
	expect(list.ok()).toBe(true)
	const saved = ((await list.json()) as { id: number; title: string }[]).filter(
		todo => todo.title === title
	)
	for (const { id } of saved) await page.request.delete(`${todosUrl}/${id}`)
	return saved
}

/** The row leaves the list, and nothing on the page reports a failure. */
export async function expectDroppedSilently(page: Page, title: string): Promise<void> {
	await expect(page.getByText(title)).toHaveCount(0)
	await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0)
	await expect(page.locator("p.text-destructive")).toHaveCount(0)
}
