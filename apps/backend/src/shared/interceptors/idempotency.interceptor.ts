import {
	BadRequestException,
	Injectable,
	type CallHandler,
	type ExecutionContext,
	type NestInterceptor,
} from "@nestjs/common"
import { and, eq, gt, sql } from "drizzle-orm"
import { firstValueFrom, from, type Observable } from "rxjs"

import { idempotencyKeys } from "@repo/db/schema"

import { lockDb } from "@/common/database/database.client"

import {
	describeIdempotencyKeyProblem,
	IDEMPOTENCY_TTL_MS,
	validateIdempotencyKey,
} from "./idempotency-key"

// An `@Implement()` method returns a procedure that oRPC runs later, not a response.
type OrpcProcedure = {
	"~orpc": {
		handler: (options: unknown) => unknown
		[key: string]: unknown
	}
}

function isOrpcProcedure(value: unknown): value is OrpcProcedure {
	return (
		typeof value === "object" &&
		value !== null &&
		"~orpc" in value &&
		typeof (value as OrpcProcedure)["~orpc"]?.handler === "function"
	)
}

// The lock runs on `lockDb`: the handler takes a connection from `db`, and one pool for both
// can fill up with requests that wait for each other.
//
// The handler commits on its own connection. If storing the response fails after that, a retry
// runs it again, so work that must never repeat needs its own record.
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
	async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
		const request = context.switchToHttp().getRequest<{
			headers: Record<string, string | string[] | undefined>
			session?: { user?: { id?: string } }
			user?: { id?: string }
		}>()

		const rawKey = request.headers["idempotency-key"]
		const key = Array.isArray(rawKey) ? rawKey[0] : rawKey

		if (!key) {
			return next.handle()
		}

		const problem = validateIdempotencyKey(key)
		if (problem) {
			throw new BadRequestException(describeIdempotencyKeyProblem(problem))
		}

		// Nest runs interceptors after guards, so the global `SessionAuthGuard` has set the session.
		const authorId = request.session?.user?.id ?? request.user?.id

		if (!authorId) {
			return next.handle()
		}

		return from(this.dispatch(next, key, authorId))
	}

	private async dispatch(next: CallHandler, key: string, authorId: string): Promise<unknown> {
		const emitted: unknown = await firstValueFrom(next.handle())

		if (isOrpcProcedure(emitted)) {
			return this.wrapProcedure(emitted, key, authorId)
		}

		return this.runWithIdempotency(authorId, key, () => Promise.resolve(emitted))
	}

	private wrapProcedure(procedure: OrpcProcedure, key: string, authorId: string): OrpcProcedure {
		const original = procedure["~orpc"].handler

		const clone: OrpcProcedure = {
			"~orpc": {
				...procedure["~orpc"],
				handler: (options: unknown) =>
					this.runWithIdempotency(authorId, key, () => Promise.resolve(original(options))),
			},
		}

		// oRPC identifies procedures by prototype as well as by the `~orpc` key.
		Object.setPrototypeOf(clone, Object.getPrototypeOf(procedure) as object)
		return clone
	}

	private runWithIdempotency<T>(authorId: string, key: string, run: () => Promise<T>): Promise<T> {
		return lockDb.transaction(async tx => {
			await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${authorId}:${key}`}))`)

			const now = new Date()
			const existing = await tx
				.select()
				.from(idempotencyKeys)
				.where(
					and(
						eq(idempotencyKeys.authorId, authorId),
						eq(idempotencyKeys.key, key),
						gt(idempotencyKeys.expiresAt, now)
					)
				)

			if (existing[0]) {
				return existing[0].response as T
			}

			const response = await run()

			const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS)

			await tx
				.insert(idempotencyKeys)
				.values({ key, authorId, response: response as unknown, expiresAt })
				.onConflictDoUpdate({
					target: [idempotencyKeys.authorId, idempotencyKeys.key],
					set: { response: response as unknown, createdAt: now, expiresAt },
				})

			return response
		})
	}
}
