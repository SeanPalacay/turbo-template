import { describe, expect, it } from "vitest"

import { hashIdentity, v1Contract } from "../index.js"

describe("hashIdentity", () => {
	it("keeps its values, because stored cache buckets and queued writes carry them", () => {
		expect(hashIdentity("user-a")).toBe("acun7o")
		expect(hashIdentity("seed-user-admin")).toBe("1e10jqu")
	})
})

describe("todo writes", () => {
	const { create, update, delete: remove } = v1Contract.example.todo
	const writes = [
		["create", create, { title: "t" }],
		["update", update, { id: 1, title: "t" }],
		["delete", remove, { id: 1 }],
	] as const

	it.each(writes)("%s keeps the identity stamp and works without one", (_name, write, input) => {
		const schema = write["~orpc"].inputSchema!
		expect(schema.parse({ ...input, identity: "abc123" })).toMatchObject({ identity: "abc123" })
		expect(schema.parse(input)).not.toHaveProperty("identity")
	})

	it.each(writes)("%s declares IDENTITY_MISMATCH as a 409", (_name, write) => {
		expect(write["~orpc"].errorMap).toMatchObject({ IDENTITY_MISMATCH: { status: 409 } })
	})
})
