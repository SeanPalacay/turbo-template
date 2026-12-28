import { z } from "zod"

/**
 * FNV-1a of a user id. Not a security boundary: the session authorizes every
 * write. It keeps the raw id out of browser storage, and both sides must
 * compute the same value.
 */
export function hashIdentity(userId: string): string {
	let hash = 0x811c9dc5
	for (let i = 0; i < userId.length; i++) {
		hash ^= userId.charCodeAt(i)
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return hash.toString(36)
}

/** Input field for a write that can be sent later than it was made. */
export const identityStampShape = {
	/** `hashIdentity` of whoever made the write. Without it, the write is the caller's. */
	identity: z.string().min(1).max(64).optional(),
}

/** For `.errors()` on a procedure that takes {@link identityStampShape}. */
export const identityMismatchError = {
	IDENTITY_MISMATCH: {
		status: 409,
		message: "This change was made by a different user and was not applied",
	},
} as const
