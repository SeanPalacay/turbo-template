import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"

import { ACCOUNTS, installSessionReadRecovery, signInAs, signOutToLogin } from "../fixtures"
import {
	expectDroppedSilently,
	queueTodoAndLeave,
	returnToTab,
	takeSavedTodos,
} from "../queued-write"
import { gotoAndSettle } from "../service-worker"

async function openTodos(page: Page) {
	await gotoAndSettle(page, "/todos")
	await expect(page.getByRole("textbox", { name: "New todo title" })).toBeVisible()
}

test.describe("a write queued before the browser changed hands", () => {
	// Signing out revokes the session, so the shared stored ones can't be used.
	test.use({ storageState: { cookies: [], origins: [] } })

	test("is saved for no one, and the next user sees no error", async ({
		page: tabOfA,
		context,
	}) => {
		// Sign-out shares one address. A 429 waits for `x-retry-after` (at most 61s, twice).
		test.setTimeout(180_000)
		installSessionReadRecovery(tabOfA)
		const title = `queued by A ${randomUUID().slice(0, 8)}`

		await signInAs(tabOfA, "userA")
		await openTodos(tabOfA)
		await queueTodoAndLeave(tabOfA, title)

		const secondTab = await context.newPage()
		installSessionReadRecovery(secondTab)
		await gotoAndSettle(secondTab, "/")
		await signOutToLogin(secondTab)
		await signInAs(secondTab, "userB")
		await openTodos(secondTab)

		const errors: string[] = []
		tabOfA.on("console", message => {
			if (message.type() === "error") errors.push(message.text())
		})
		tabOfA.on("pageerror", error => errors.push(error.message))
		const writes: string[] = []
		tabOfA.on("request", request => {
			if (request.method() === "POST" && request.url().endsWith("/example/todos"))
				writes.push(request.url())
		})

		const response = await returnToTab(tabOfA)

		expect(
			await takeSavedTodos(secondTab, response.url(), title),
			"A's write must not be saved as B's"
		).toEqual([])
		expect(response.status()).toBe(409)
		await expectDroppedSilently(tabOfA, title)
		// Longer than the first retry delay of one second.
		await tabOfA.waitForTimeout(3_000)
		expect(writes).toHaveLength(1)
		// Chrome logs every 4xx response itself; a page can't prevent that line.
		expect(errors.filter(text => !/^Failed to load resource:.*\b409\b/.test(text))).toEqual([])

		// The tab now belongs to B, whose own todo is saved.
		const own = `added by B ${randomUUID().slice(0, 8)}`
		await expect(tabOfA.getByText(ACCOUNTS.userB.email)).toBeVisible()
		await tabOfA.getByRole("textbox", { name: "New todo title" }).fill(own)
		await tabOfA.getByRole("button", { name: /^add$/i }).click()
		await expect(tabOfA.getByRole("checkbox", { name: `Toggle ${own}`, exact: true })).toBeEnabled()
		expect(await takeSavedTodos(secondTab, response.url(), own)).toHaveLength(1)

		await signInAs(secondTab, "userA")
		expect(await takeSavedTodos(secondTab, response.url(), title)).toEqual([])
	})
})
