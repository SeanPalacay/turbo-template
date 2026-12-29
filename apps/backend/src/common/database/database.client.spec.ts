import { db, lockDb } from "./database.client"

describe("the database pools", () => {
	afterAll(async () => {
		await Promise.all([db.$client.end(), lockDb.$client.end()])
	})

	it("keeps lock holders on a pool of their own", () => {
		expect(lockDb.$client).not.toBe(db.$client)
		expect(lockDb.$client.options.max).toBe(5)
	})
})
