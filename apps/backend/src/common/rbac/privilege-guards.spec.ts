/**
 * Privilege-tier collapse and last-Admin protection.
 *
 * Against a real Postgres, because both guarantees are transactional: the
 * last-Admin count must be taken after locking the Admin role row, inside the
 * same transaction as the removal, and the check-then-write race this closes only exists between concurrent
 * database transactions. A mocked db cannot exhibit it, so a mocked test could
 * not catch its return.
 *
 * Skips when Postgres is unreachable, and when it is up but `pnpm db:push` has
 * not created the relations this file uses. A table that exists still runs.
 * When those relations exist but the seeded Admin role is missing, every case
 * skips and the message names `pnpm db:seed`. An Admin row that is present
 * still runs.
 */

import { and, eq, sql } from "drizzle-orm"

import { auditLog, roles, userRoles, users } from "@repo/db/schema"

import { AuditService } from "@/common/audit/audit.service"
import { db } from "@/common/database/database.client"
import { RbacCacheService } from "@/common/rbac/rbac-cache.service"
import { RbacService } from "@/common/rbac/rbac.service"
import { bindDbBackedTests, bindSeededCases } from "@/testing/db-ready"

jest.mock("@repo/contracts", () => ({
	ADMIN_ROLE: "Admin",
	PERMISSION_NAMES: ["users:read", "users:manage"],
}))

// `RbacService` refuses with `ORPCError` so oRPC maps the denial to 403/409
// instead of a 500. `@orpc/server` is ESM and this jest config does not
// transform it, so the stub stands in — it keeps the `code`, which is exactly
// what the status assertions below read.
jest.mock("@orpc/server", () => ({
	ORPCError: class ORPCError extends Error {
		constructor(
			public code: string,
			options?: { message?: string }
		) {
			super(options?.message ?? code)
			this.name = "ORPCError"
		}
	},
}))

const MANAGER = "az2-manager" // holds users:manage, NOT Admin
const ADMIN_A = "az2-admin-a"
const ADMIN_B = "az2-admin-b"
const SUBJECT = "az2-subject"
const ALL_USERS = [MANAGER, ADMIN_A, ADMIN_B, SUBJECT]

const dbTests = bindDbBackedTests({
	label: "az-2",
	relations: ["users", "roles", "user_roles", "audit_log"],
	database: db,
})
const adminSeed = bindSeededCases({
	label: "az-2",
	rows: ["Admin"],
	itDb: dbTests.itDb,
})
const itDb = adminSeed.itDb
let adminRoleId: number
/** Real Admin memberships, set aside for the duration of this suite. */
let preexistingAdmins: { userId: string; roleId: number }[] = []

async function cleanup() {
	for (const id of ALL_USERS) {
		await db.delete(auditLog).where(eq(auditLog.actorId, id))
		await db.delete(auditLog).where(eq(auditLog.targetId, id))
		await db.delete(userRoles).where(eq(userRoles.userId, id))
	}
	for (const id of ALL_USERS) {
		await db.delete(users).where(eq(users.id, id))
	}
}

async function createUsers() {
	const now = new Date()
	await db
		.insert(users)
		.values(
			ALL_USERS.map(id => ({
				id,
				name: id,
				email: `${id}@test.local`,
				createdAt: now,
				updatedAt: now,
			}))
		)
		.onConflictDoNothing()
}

/** Reset Admin membership to exactly the given users. */
async function setAdmins(ids: string[]) {
	for (const id of ALL_USERS) {
		await db
			.delete(userRoles)
			.where(and(eq(userRoles.userId, id), eq(userRoles.roleId, adminRoleId)))
	}
	if (ids.length) {
		await db.insert(userRoles).values(ids.map(id => ({ userId: id, roleId: adminRoleId })))
	}
}

/** How many users hold Admin, counting only this test's fixtures. */
async function adminCount(): Promise<number> {
	const rows = await db.select().from(userRoles).where(eq(userRoles.roleId, adminRoleId))
	return rows.filter(r => ALL_USERS.includes(r.userId)).length
}

function makeService() {
	return new RbacService(new RbacCacheService(null), new AuditService())
}

type QueryConfig = { text: string }
type PooledClient = {
	query: (config: QueryConfig, params?: unknown[]) => Promise<unknown>
	release: (error?: unknown) => void
}
type Pool = { connect: () => Promise<PooledClient> }

/**
 * Run `intercept` on every statement of the next transaction, and only that one.
 * Call it right before starting the request to slow down.
 */
function interceptNextTransaction(
	intercept: (config: QueryConfig) => QueryConfig | Promise<QueryConfig>
) {
	const pool = db.$client as unknown as Pool
	const connect = pool.connect.bind(pool)
	jest.spyOn(pool, "connect").mockImplementationOnce(async () => {
		const client = await connect()
		const query = client.query.bind(client)
		const release = client.release.bind(client)
		client.query = async (config, params) => query(await intercept(config), params)
		client.release = error => {
			client.query = query
			client.release = release
			release(error)
		}
		return client
	})
}

/** Resolves once a statement containing `fragment` waits on a lock in this database. */
async function waitUntilBlocked(fragment: string) {
	for (let attempt = 0; attempt < 500; attempt++) {
		const { rows } = await db.execute(
			sql`select 1 from pg_stat_activity
				where datname = current_database() and wait_event_type = 'Lock'
				and position(${fragment} in query) > 0`
		)
		if (rows.length > 0) return
		await new Promise(resolve => setTimeout(resolve, 10))
	}
	throw new Error(`no statement containing ${fragment} ever waited`)
}

const HOLD_KEY = 7_041_990
const HOLD = `pg_advisory_xact_lock_shared(${HOLD_KEY})`
const ROLE_LOCK = 'from "roles" where "roles"."name" = $1 for update'

async function denialsFor(actorId: string) {
	const rows = await db.select().from(auditLog).where(eq(auditLog.actorId, actorId))
	return rows.filter(r => r.outcome === "denied")
}

beforeAll(async () => {
	await dbTests.probe()
	if (!dbTests.ready) return

	const [admin] = await db.select().from(roles).where(eq(roles.name, "Admin"))
	// Admin is inserted by `pnpm db:seed`, not by `pnpm db:push`.
	if (!admin) {
		adminSeed.markMissing()
		return
	}
	adminRoleId = admin.id

	await cleanup()
	await createUsers()

	// "Last Admin" is a global condition, so the fixtures have to be the only
	// holders while these tests run. Real memberships are set aside and put
	// back in afterAll — deleting them outright would strip the seeded admin
	// of its role and quietly break every later e2e run against this database.
	preexistingAdmins = await db.select().from(userRoles).where(eq(userRoles.roleId, adminRoleId))
	await db.delete(userRoles).where(eq(userRoles.roleId, adminRoleId))
})

afterAll(async () => {
	if (!dbTests.connected) return
	if (!dbTests.ready || adminSeed.missing) {
		// select 1 succeeded, so the pool is open. The relations are missing,
		// or the Admin seed row is, and no fixture rows were written. Close
		// the pool without touching tables.
		await db.$client.end()
		return
	}

	await cleanup()

	// Restore what was here before, exactly.
	await db.delete(userRoles).where(eq(userRoles.roleId, adminRoleId))
	if (preexistingAdmins.length) {
		await db.insert(userRoles).values(preexistingAdmins).onConflictDoNothing()
	}

	await db.$client.end()
})

describe("Admin grants require Admin", () => {
	beforeEach(async () => {
		if (!dbTests.ready || adminSeed.missing) return
		await db.delete(auditLog).where(eq(auditLog.actorId, MANAGER))
		await setAdmins([ADMIN_A])
	})

	itDb("refuses a users:manage holder granting Admin to themselves", async () => {
		// The self-escalation this ticket exists to stop: the permission that
		// lets you manage users must not be the permission that lets you become
		// anyone.
		await expect(makeService().assignRole(MANAGER, "Admin", MANAGER)).rejects.toThrow(
			/Only an Admin may grant the Admin role/
		)

		const held = await db
			.select()
			.from(userRoles)
			.where(and(eq(userRoles.userId, MANAGER), eq(userRoles.roleId, adminRoleId)))
		expect(held).toHaveLength(0)
	})

	itDb("refuses a users:manage holder granting Admin to someone else", async () => {
		await expect(makeService().assignRole(SUBJECT, "Admin", MANAGER)).rejects.toThrow(
			/Only an Admin may grant the Admin role/
		)
	})

	itDb("audits the refused self-escalation with actor, target and reason", async () => {
		await expect(makeService().assignRole(MANAGER, "Admin", MANAGER)).rejects.toThrow()

		const denials = await denialsFor(MANAGER)
		expect(denials).toHaveLength(1)
		expect(denials[0]!.action).toBe("role.assign")
		expect(denials[0]!.targetId).toBe(MANAGER)
		expect(denials[0]!.reason).toMatch(/self-escalation/)
		expect(denials[0]!.newValue).toEqual({ roleName: "Admin" })
	})

	itDb("distinguishes granting to another from granting to self in the reason", async () => {
		await expect(makeService().assignRole(SUBJECT, "Admin", MANAGER)).rejects.toThrow()

		const denials = await denialsFor(MANAGER)
		expect(denials[0]!.reason).toMatch(/not an Admin/)
	})

	itDb("allows an Admin to grant Admin, and audits the success", async () => {
		await makeService().assignRole(SUBJECT, "Admin", ADMIN_A)

		const held = await db
			.select()
			.from(userRoles)
			.where(and(eq(userRoles.userId, SUBJECT), eq(userRoles.roleId, adminRoleId)))
		expect(held).toHaveLength(1)

		const [entry] = await db.select().from(auditLog).where(eq(auditLog.targetId, SUBJECT))
		expect(entry!.outcome).toBe("success")
		expect(entry!.actorId).toBe(ADMIN_A)
	})

	itDb("does not gate non-Admin roles behind Admin", async () => {
		// The tier check must apply only to the Admin role; a users:manage
		// holder still administers ordinary roles.
		await expect(makeService().assignRole(SUBJECT, "User", MANAGER)).resolves.toBeUndefined()
	})
})

describe("last Admin cannot be removed", () => {
	beforeEach(async () => {
		if (!dbTests.ready || adminSeed.missing) return
		await db.delete(auditLog).where(eq(auditLog.actorId, ADMIN_A))
	})

	itDb("refuses the removal that would leave zero Admins, with 409 semantics", async () => {
		await setAdmins([ADMIN_A])

		await expect(makeService().removeRole(ADMIN_A, "Admin", ADMIN_A)).rejects.toThrow(
			/Cannot remove the last Admin/
		)
		expect(await adminCount()).toBe(1)
	})

	itDb("audits the refused last-Admin removal", async () => {
		await setAdmins([ADMIN_A])
		await expect(makeService().removeRole(ADMIN_A, "Admin", ADMIN_A)).rejects.toThrow()

		const denials = await denialsFor(ADMIN_A)
		expect(denials[0]!.action).toBe("role.remove")
		expect(denials[0]!.reason).toMatch(/zero Admin/)
	})

	itDb("allows removing an Admin while another remains", async () => {
		await setAdmins([ADMIN_A, ADMIN_B])

		await makeService().removeRole(ADMIN_B, "Admin", ADMIN_A)
		expect(await adminCount()).toBe(1)
	})

	itDb(
		"closes the check-then-write race: concurrent removals of the last two Admins",
		async () => {
			// Without the in-transaction locked count, both transactions read
			// "2 Admins remain" and both proceed, leaving nobody able to
			// administer the system.
			//
			// Repeated deliberately. A single round only loses the race about a
			// third of the time, so a one-shot version of this test would pass
			// two runs in three even with the lock removed — it would sit in the
			// suite looking like protection while catching nothing. Over ten
			// rounds an unlocked implementation is caught with ~98% probability.
			const service = makeService()

			for (let round = 1; round <= 10; round++) {
				await setAdmins([ADMIN_A, ADMIN_B])

				const results = await Promise.allSettled([
					service.removeRole(ADMIN_A, "Admin", ADMIN_A),
					service.removeRole(ADMIN_B, "Admin", ADMIN_B),
				])

				const succeeded = results.filter(r => r.status === "fulfilled").length

				expect(succeeded).toBeLessThanOrEqual(1)
				// Whatever happened, an Admin is still standing.
				expect(await adminCount()).toBeGreaterThanOrEqual(1)
			}
		},
		30_000
	)

	itDb(
		"keeps an Admin when a removal's locking read started before the target was granted",
		async () => {
			// One Admin, A, makes all three requests. The held removal has taken its
			// snapshot but no row lock yet, so it can't see the grant that follows.
			const service = makeService()
			await setAdmins([ADMIN_A])

			let held: Promise<unknown> = Promise.resolve()
			await db.transaction(async gate => {
				await gate.execute(sql`select pg_advisory_xact_lock(${HOLD_KEY})`)
				let holding = false
				interceptNextTransaction(config => {
					if (holding || !config.text.endsWith("for update")) return config
					holding = true
					return {
						...config,
						text: config.text.replace(" where ", ` where (select ${HOLD}) is not null and `),
					}
				})
				held = service.removeRole(ADMIN_B, "Admin", ADMIN_A).catch((error: unknown) => error)
				await waitUntilBlocked(HOLD)

				await service.assignRole(ADMIN_B, "Admin", ADMIN_A)
				await service.removeRole(ADMIN_A, "Admin", ADMIN_A)
			})
			const outcome = await held

			expect(await adminCount()).toBe(1)
			expect(outcome).toMatchObject({ code: "CONFLICT" })
		},
		30_000
	)

	itDb(
		"makes a removal wait for a grant the removed Admin is still making",
		async () => {
			const service = makeService()
			await setAdmins([ADMIN_A, ADMIN_B])

			let finishGrant = () => {}
			const paused = new Promise<void>(resolve => (finishGrant = resolve))
			let reachedWrite = () => {}
			const atWrite = new Promise<void>(resolve => (reachedWrite = resolve))
			interceptNextTransaction(async config => {
				if (config.text.startsWith('insert into "user_roles"')) {
					reachedWrite()
					await paused
				}
				return config
			})
			const grant = service.assignRole(SUBJECT, "Admin", ADMIN_A)
			await atWrite

			const removal = service.removeRole(ADMIN_A, "Admin", ADMIN_B)
			const first = await Promise.race([
				removal.then(() => "removal committed"),
				waitUntilBlocked(ROLE_LOCK).then(() => "removal waits"),
			]).finally(finishGrant)
			await Promise.all([grant, removal])

			expect(first).toBe("removal waits")
		},
		30_000
	)

	itDb("still allows removing a non-Admin role from the last Admin", async () => {
		await setAdmins([ADMIN_A])
		await makeService().assignRole(ADMIN_A, "User", ADMIN_A)

		await expect(makeService().removeRole(ADMIN_A, "User", ADMIN_A)).resolves.toBeUndefined()
		expect(await adminCount()).toBe(1)
	})

	itDb("treats removing Admin from someone who lacks it as a harmless no-op", async () => {
		await setAdmins([ADMIN_A])

		await expect(makeService().removeRole(SUBJECT, "Admin", ADMIN_A)).resolves.toBeUndefined()
		expect(await adminCount()).toBe(1)
	})
})

describe("account deletion keeps an Admin", () => {
	beforeEach(async () => {
		if (!dbTests.ready || adminSeed.missing) return
		await cleanup()
		await createUsers()
	})

	const accountExists = async (id: string) =>
		(await db.select().from(users).where(eq(users.id, id))).length === 1

	itDb("refuses the last Admin and audits the refusal", async () => {
		await setAdmins([ADMIN_A])

		await expect(makeService().deleteAccount(ADMIN_A)).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringMatching(/Cannot delete the last Admin/) as unknown,
		})

		expect(await accountExists(ADMIN_A)).toBe(true)
		expect(await adminCount()).toBe(1)
		const denials = await denialsFor(ADMIN_A)
		expect(denials).toHaveLength(1)
		expect(denials[0]!.action).toBe("account.delete")
		expect(denials[0]!.reason).toMatch(/zero Admin/)
	})

	itDb("rolls the deletion back when its audit entry can't be written", async () => {
		await setAdmins([ADMIN_A, ADMIN_B])
		const audit = new AuditService()
		jest.spyOn(audit, "record").mockRejectedValue(new Error("audit down"))
		const service = new RbacService(new RbacCacheService(null), audit)

		await expect(service.deleteAccount(ADMIN_A)).rejects.toThrow("audit down")

		expect(await accountExists(ADMIN_A)).toBe(true)
		expect(await adminCount()).toBe(2)
	})

	itDb("reports a committed deletion as done when the cache can't be cleared", async () => {
		await setAdmins([ADMIN_A])
		const cache = new RbacCacheService(null)
		jest.spyOn(cache, "invalidate").mockRejectedValue(new Error("redis down"))

		await expect(
			new RbacService(cache, new AuditService()).deleteAccount(SUBJECT)
		).resolves.toBeUndefined()

		expect(await accountExists(SUBJECT)).toBe(false)
	})

	itDb(
		"lets one of the last two Admins leave when both delete at once",
		async () => {
			const service = makeService()
			for (let round = 1; round <= 10; round++) {
				await createUsers()
				await setAdmins([ADMIN_A, ADMIN_B])

				const results = await Promise.allSettled([
					service.deleteAccount(ADMIN_A),
					service.deleteAccount(ADMIN_B),
				])

				expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1)
				expect(await adminCount()).toBe(1)
			}
		},
		30_000
	)

	itDb(
		"does not grant Admin to an account that is being deleted",
		async () => {
			const service = makeService()
			await setAdmins([ADMIN_A])

			let finishDelete = () => {}
			const paused = new Promise<void>(resolve => (finishDelete = resolve))
			let reachedDelete = () => {}
			const atDelete = new Promise<void>(resolve => (reachedDelete = resolve))
			interceptNextTransaction(async config => {
				if (config.text.startsWith('delete from "users"')) {
					reachedDelete()
					await paused
				}
				return config
			})
			const deletion = service.deleteAccount(SUBJECT)
			await atDelete

			const grant = service
				.assignRole(SUBJECT, "Admin", ADMIN_A)
				.then(() => "granted")
				.catch((error: unknown) => error)
			const first = await Promise.race([
				grant,
				waitUntilBlocked(ROLE_LOCK).then(() => "grant waits"),
			]).finally(finishDelete)
			await deletion

			expect(first).toBe("grant waits")
			expect(await grant).toMatchObject({ code: "NOT_FOUND" })
			expect(await adminCount()).toBe(1)
		},
		30_000
	)
})
