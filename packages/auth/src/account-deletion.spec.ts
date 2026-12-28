import { afterEach, describe, expect, it } from "vitest"

import { deleteAccount, setAccountDeletion } from "./account-deletion.js"

describe("account deletion", () => {
	afterEach(() => setAccountDeletion(null))

	it("refuses to delete when no deletion is registered", async () => {
		await expect(deleteAccount("user-1")).rejects.toThrow(/No account deletion is registered/)
	})

	it("passes the user to the registered deletion and returns its result", async () => {
		const seen: string[] = []
		setAccountDeletion(async userId => {
			seen.push(userId)
			return { deleted: false, message: "Cannot delete" }
		})

		await expect(deleteAccount("user-1")).resolves.toEqual({
			deleted: false,
			message: "Cannot delete",
		})
		expect(seen).toEqual(["user-1"])
	})
})
