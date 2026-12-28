import type { INestApplication } from "@nestjs/common"
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals"
import { eq } from "drizzle-orm"
import request from "supertest"
import type { App } from "supertest/types"

import { getAuth } from "@repo/auth"
import { hashIdentity } from "@repo/contracts"
import { auditLog, idempotencyKeys, todos } from "@repo/db/schema"

import { createApplication } from "../src/bootstrap"
import { db } from "../src/common/database/database.client"

const TODOS = "/api/v1/example/todos"

/** The signed-in user is B. The queued write was stamped by A. */
describe("identity of a queued write (e2e)", () => {
	let app: INestApplication<App>
	let userB: { id: string; cookie: string }
	const stampOfA = hashIdentity(`user-a-${randomUUID()}`)

	beforeAll(async () => {
		app = (await createApplication()) as INestApplication<App>
		await app.init()

		const email = `queued-write-${randomUUID()}@test.local`
		const password = "queued-write-password-1"
		const { user } = await getAuth().api.signUpEmail({ body: { name: "B", email, password } })
		const context = await getAuth().$context
		await context.internalAdapter.updateUser(user.id, { emailVerified: true })
		const signIn = await request(app.getHttpServer())
			.post("/api/v1/auth/sign-in/email")
			.send({ email, password })
		expect(signIn.status).toBe(200)
		const cookies = signIn.headers["set-cookie"] as unknown as string[]
		userB = { id: user.id, cookie: cookies.join("; ") }
	})

	afterAll(async () => {
		const context = await getAuth().$context
		await context.internalAdapter.deleteUser(userB.id)
		await app.close()
	})

	const send = (method: "post" | "put" | "delete", path: string, body: object, key?: string) => {
		const call = request(app.getHttpServer())[method](path).set("Cookie", userB.cookie)
		if (key) call.set("Idempotency-Key", key)
		return call.send(body)
	}
	const rowsOfB = () => db.select().from(todos).where(eq(todos.authorId, userB.id))
	const seedTodo = async () => {
		const [todo] = await db
			.insert(todos)
			.values({ title: "B's own", authorId: userB.id })
			.returning()
		return todo!
	}

	it.each(["create", "update", "delete"] as const)(
		"refuses another identity's %s and changes nothing",
		async operation => {
			const todo = await seedTodo()
			const before = await rowsOfB()
			const auditedBefore = await db.$count(auditLog)
			const key = randomUUID()

			const response =
				operation === "create"
					? await send("post", TODOS, { title: "A's", identity: stampOfA }, key)
					: operation === "update"
						? await send(
								"put",
								`${TODOS}/${todo.id}`,
								{ title: "A's", completed: true, identity: stampOfA },
								key
							)
						: await send("delete", `${TODOS}/${todo.id}`, { identity: stampOfA }, key)

			expect(response.status).toBe(409)
			expect(response.body).toMatchObject({ defined: true, code: "IDENTITY_MISMATCH" })
			expect(await rowsOfB()).toEqual(before)
			expect(await db.$count(auditLog)).toBe(auditedBefore)
			// A stored refusal would be replayed to B for as long as the key lives.
			expect(await db.$count(idempotencyKeys, eq(idempotencyKeys.key, key))).toBe(0)
		}
	)

	it.each([
		["their own stamp", () => ({ identity: hashIdentity(userB.id) })],
		["no stamp", () => ({})],
	])("applies the caller's writes with %s", async (_name, stamp) => {
		const created = await send("post", TODOS, { title: "mine", ...stamp() })
		expect(created.status).toBe(200)
		const { id } = created.body as { id: number }

		const updated = await send("put", `${TODOS}/${id}`, {
			title: "renamed",
			completed: true,
			...stamp(),
		})
		expect(updated.status).toBe(200)
		expect(updated.body).toMatchObject({ id, title: "renamed", completed: true })

		expect((await send("delete", `${TODOS}/${id}`, stamp())).status).toBe(200)
		expect((await rowsOfB()).map(todo => todo.id)).not.toContain(id)
	})
})
