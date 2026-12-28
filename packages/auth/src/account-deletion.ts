/**
 * How `POST /delete-user` deletes an account.
 *
 * The check for the last Admin and the delete have to share one transaction,
 * and only the backend's audit service writes `audit_log`. This package can
 * reach neither, so the backend registers the deletion here at startup, as it
 * does for the rate-limit storage.
 */
export type AccountDeletion = (userId: string) => Promise<AccountDeletionResult>

export type AccountDeletionResult =
	| { deleted: true }
	/** `message` is shown to the user. */
	| { deleted: false; message: string }

let registered: AccountDeletion | null = null

/** Register the deletion, or pass `null` to refuse every deletion again. */
export function setAccountDeletion(deletion: AccountDeletion | null): void {
	registered = deletion
}

/** Runs the registered deletion. Throws without one: an unguarded delete is not a fallback. */
export async function deleteAccount(userId: string): Promise<AccountDeletionResult> {
	if (!registered) throw new Error("No account deletion is registered")
	return registered(userId)
}
