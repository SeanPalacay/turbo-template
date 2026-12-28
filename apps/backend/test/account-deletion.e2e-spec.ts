import { type INestApplication } from "@nestjs/common"
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals"
import { eq, inArray, like } from "drizzle-orm"
import request from "supertest"
import { type App } from "supertest/types"

import { getAuth } from "@repo/auth"
import { auditLog, roles, sessions, userRoles, users, verifications } from "@repo/db/schema"

import { createApplication } from "../src/bootstrap"
import { db } from "../src/common/database/database.client"
import { RbacCacheService } from "../src/common/rbac/rbac-cache.service"

const PASSWORD = "account-deletion-1"
const EMAIL_PREFIX = "account-deletion-"

describe("Account deletion (e2e)", () => {
	let app: INestApplication<App>
	let adminRoleId: number
	/** Real Admin memberships, set aside so the accounts below are the only Admins. */
	let setAside: { userId: string; roleId: number }[] = []

	beforeAll(async () => {
		app = (await createApplication()) as INestApplication<App>
		await app.init()
		const [admin] = await db.select().from(roles).where(eq(roles.name, "Admin"))
		if (!admin) throw new Error("No Admin role. Run pnpm db:seed.")
		adminRoleId = admin.id
		setAside = await db.delete(userRoles).where(eq(userRoles.roleId, adminRoleId)).returning()
	})

	beforeEach(removeTestAccounts)

	afterAll(async () => {
		try {
			if (setAside.length) await db.insert(userRoles).values(setAside).onConflictDoNothing()
			await removeTestAccounts()
		} finally {
			await app.close()
		}
	})

	async function removeTestAccounts() {
		const rows = await db
			.select({ id: users.id })
			.from(users)
			.where(like(users.email, `${EMAIL_PREFIX}%`))
		const ids = rows.map(row => row.id)
		if (!ids.length) return
		await db.delete(auditLog).where(inArray(auditLog.targetId, ids))
		await db.delete(users).where(inArray(users.id, ids))
	}

	async function signUp({ admin }: { admin: boolean }) {
		const api = getAuth().api
		const email = `${EMAIL_PREFIX}${randomUUID()}@test.local`
		const { user } = await api.signUpEmail({ body: { name: "Leaver", email, password: PASSWORD } })
		await db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id))
		if (admin) await db.insert(userRoles).values({ userId: user.id, roleId: adminRoleId })
		const signIn = await api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true })
		expect(signIn.status).toBe(200)
		const cookie = signIn.headers
			.getSetCookie()
			.map(value => value.split(";")[0])
			.join("; ")
		return { id: user.id, cookie }
	}

	function deleteAccount(cookie: string) {
		return request(app.getHttpServer())
			.post("/api/v1/auth/delete-user")
			.set("Cookie", cookie)
			.set("Origin", process.env.BETTER_AUTH_TRUSTED_ORIGINS!.split(",")[0]!.trim())
			.send({ password: PASSWORD })
	}

	const rowsOf = async (id: string) => ({
		users: (await db.select().from(users).where(eq(users.id, id))).length,
		roles: (await db.select().from(userRoles).where(eq(userRoles.userId, id))).length,
		sessions: (await db.select().from(sessions).where(eq(sessions.userId, id))).length,
	})
	const auditOf = (id: string) => db.select().from(auditLog).where(eq(auditLog.targetId, id))

	const addResetToken = (id: string) =>
		db.insert(verifications).values({
			identifier: `reset-password:${randomUUID()}`,
			value: id,
			expiresAt: new Date(Date.now() + 60_000),
		})
	const resetTokensOf = (id: string) =>
		db.select().from(verifications).where(eq(verifications.value, id))

	it("refuses the last Admin, keeps the account and records the refusal", async () => {
		const admin = await signUp({ admin: true })
		const before = await rowsOf(admin.id)

		const response = await deleteAccount(admin.cookie)

		expect(response.status).toBe(409)
		expect(response.body).toMatchObject({
			code: "LAST_ADMIN",
			message: expect.stringMatching(/last Admin/),
		})
		expect(before).toMatchObject({ users: 1, roles: 1 })
		expect(await rowsOf(admin.id)).toEqual(before)
		const session = await request(app.getHttpServer())
			.get("/api/v1/auth/get-session")
			.set("Cookie", admin.cookie)
		expect(session.body.user.id).toBe(admin.id)
		expect(await auditOf(admin.id)).toEqual([
			expect.objectContaining({
				action: "account.delete",
				outcome: "denied",
				actorId: admin.id,
				reason: expect.stringMatching(/zero Admin/),
			}),
		])
	})

	it("deletes an Admin while another remains, and clears the orphaned rows", async () => {
		const leaver = await signUp({ admin: true })
		const other = await signUp({ admin: true })
		await addResetToken(leaver.id)

		const response = await deleteAccount(leaver.cookie)

		expect(response.status).toBe(200)
		expect(response.body).toEqual({ success: true, message: "User deleted" })
		expect(await rowsOf(leaver.id)).toEqual({ users: 0, roles: 0, sessions: 0 })
		expect(await rowsOf(other.id)).toMatchObject({ users: 1, roles: 1 })
		expect(await resetTokensOf(leaver.id)).toHaveLength(0)
		expect(await auditOf(leaver.id)).toEqual([
			expect.objectContaining({ action: "account.delete", outcome: "success" }),
		])
		await db.delete(auditLog).where(eq(auditLog.targetId, leaver.id))
	})

	it("deletes an ordinary account without an audit entry", async () => {
		await signUp({ admin: true })
		const leaver = await signUp({ admin: false })

		expect((await deleteAccount(leaver.cookie)).status).toBe(200)

		expect(await rowsOf(leaver.id)).toEqual({ users: 0, roles: 0, sessions: 0 })
		expect(await auditOf(leaver.id)).toHaveLength(0)
	})

	it("finishes the deletion when the permission cache can't be cleared", async () => {
		await signUp({ admin: true })
		const leaver = await signUp({ admin: false })
		await addResetToken(leaver.id)
		const invalidate = jest
			.spyOn(app.get(RbacCacheService, { strict: false }), "invalidate")
			.mockRejectedValue(new Error("redis down"))

		const response = await deleteAccount(leaver.cookie)
		invalidate.mockRestore()

		expect(response.status).toBe(200)
		expect(String(response.headers["set-cookie"])).toMatch(/session_token=;/)
		expect(await resetTokensOf(leaver.id)).toHaveLength(0)
	})

	// One round, so it shows what the callers get. The lock itself is tested in
	// privilege-guards.spec.ts.
	it("answers one 200 and one 409 when the last two Admins delete at once", async () => {
		const pair = [await signUp({ admin: true }), await signUp({ admin: true })]

		const responses = await Promise.all(pair.map(({ cookie }) => deleteAccount(cookie)))

		expect(responses.map(({ status }) => status).sort()).toEqual([200, 409])
		const admins = await db.select().from(userRoles).where(eq(userRoles.roleId, adminRoleId))
		expect(admins).toHaveLength(1)
		await db.delete(auditLog).where(
			inArray(
				auditLog.targetId,
				pair.map(({ id }) => id)
			)
		)
	})
})
