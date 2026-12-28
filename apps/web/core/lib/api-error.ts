// Typed error that retains the HTTP status so retry/auth classification does not
// depend on parsing the (backend-overridable) message text.
export class ApiError extends Error {
	readonly status: number
	readonly retryAfter?: number
	/** The contract's error code, when the backend sent one. */
	readonly code?: string

	constructor(status: number, message: string, retryAfter?: number, code?: string) {
		super(message)
		this.name = "ApiError"
		this.status = status
		this.retryAfter = retryAfter
		this.code = code
	}
}
