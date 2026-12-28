import type { QueryClient } from "@tanstack/react-query"

import { ApiError } from "@/core/lib/api-error"

import { ANONYMOUS_CACHE_IDENTITY, readCacheIdentity } from "./cache-persistence"

/**
 * Binds offline-queued mutations to the identity that queued them.
 *
 * Paused mutations are persisted and replayed on reconnect. Replay used to run
 * under whichever session happened to be active at that moment, so handing a
 * device over — A queues writes offline, B signs in, connectivity returns —
 * fired A's writes as B. The victim is B, who silently performs actions they
 * never took, and A, whose writes land under someone else's name.
 *
 * The stamp is the *hashed* identity derived for the cache
 * bucket, not the raw user id. Reusing it means there is one notion of "who
 * this client is" rather than two that can disagree, and it keeps the raw id
 * out of persisted mutation state on a shared browser profile.
 */

/** Extra field carried on every rehydratable mutation's variables. */
export const IDENTITY_FIELD = "__identity"

export type IdentityStamped = { [IDENTITY_FIELD]?: string }

/** Stamp the current identity onto mutation variables at enqueue time. */
export function stampIdentity<T extends object>(variables: T): T & IdentityStamped {
	return { ...variables, [IDENTITY_FIELD]: readCacheIdentity() }
}

/**
 * The contract's `identity` input for a stamped write. The backend compares it
 * with the session, which is the only check a page that stayed open gets.
 *
 * The anonymous stamp means this page does not know who is signed in. It is left
 * out: the backend would refuse it.
 */
export function identityInput(variables: IdentityStamped): { identity?: string } {
	const stamp = variables[IDENTITY_FIELD]
	return stamp && stamp !== ANONYMOUS_CACHE_IDENTITY ? { identity: stamp } : {}
}

const refusalListeners = new Set<() => void>()

/** Calls `listener` when a refused write shows that this page is another user's. */
export function onForeignWriteRefused(listener: () => void): () => void {
	refusalListeners.add(listener)
	return () => refusalListeners.delete(listener)
}

/**
 * Settles with `null` when the backend refused the write as another user's. It
 * was made on a page opened by someone who is no longer signed in, so it is not
 * retried or reported to the person who is.
 */
export async function dropForeignWrite<T>(request: Promise<T>): Promise<T | null> {
	try {
		return await request
	} catch (error) {
		if (error instanceof ApiError && error.code === "IDENTITY_MISMATCH") {
			for (const listener of refusalListeners) listener()
			return null
		}
		throw error
	}
}

/**
 * Whether a queued mutation belongs to whoever is signed in now.
 *
 * Unstamped mutations are treated as belonging to the current identity: they
 * predate this change, and refusing to replay them would silently discard
 * writes that were queued legitimately before an upgrade.
 */
export function belongsToCurrentIdentity(variables: unknown): boolean {
	if (!variables || typeof variables !== "object") return true

	const stamped = (variables as IdentityStamped)[IDENTITY_FIELD]
	if (!stamped) return true

	return stamped === readCacheIdentity()
}

/**
 * Drop every paused mutation queued by a different identity, then resume the
 * rest. Returns how many were discarded so the caller can tell the user.
 *
 * Removing them before `resumePausedMutations()` is what makes this safe:
 * once resume starts there is no interception point, and a mutation that has
 * begun replaying has already been sent.
 */
export function discardForeignPausedMutations(queryClient: QueryClient): number {
	const cache = queryClient.getMutationCache()
	const foreign = cache
		.getAll()
		.filter(mutation => mutation.state.isPaused)
		.filter(mutation => !belongsToCurrentIdentity(mutation.state.variables))

	for (const mutation of foreign) {
		cache.remove(mutation)
	}

	return foreign.length
}
