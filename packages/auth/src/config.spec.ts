import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const sendMail = vi.fn()

vi.mock("./mailer/transport-factory.js", () => ({ createTransport: () => ({ sendMail }) }))

const REQUIRED = {
	SKIP_ENV_VALIDATION: "",
	npm_lifecycle_event: "test",
	NODE_ENV: "test",
	DATABASE_URL: "postgres://user:pass@127.0.0.1:1/unused",
	BETTER_AUTH_SECRET: "k3J9vQ2mX8rT5wZ1nB7cF4hL6pD0sG2a",
	BETTER_AUTH_TRUSTED_ORIGINS: "http://localhost:3001",
}

const OPTIONAL = [
	"BETTER_AUTH_URL",
	"BETTER_AUTH_COOKIE_DOMAIN",
	"GOOGLE_CLIENT_ID",
	"GOOGLE_CLIENT_SECRET",
	"EMAIL_VERIFICATION_ENABLED",
	"EMAIL_VERIFICATION_REQUIRED",
	"ENABLE_API_DOCS",
	"AUTH_RATE_LIMIT_WINDOW",
	"AUTH_RATE_LIMIT_MAX",
	"SMTP_HOST",
	"SMTP_PORT",
	"SMTP_USER",
	"SMTP_PASS",
	"SMTP_SECURE",
	"MAIL_FROM",
	"APP_WEB_URL",
]

async function load(environment: Record<string, string | undefined> = {}) {
	vi.resetModules()
	for (const name of OPTIONAL) vi.stubEnv(name, undefined)
	for (const [name, value] of Object.entries({ ...REQUIRED, ...environment })) {
		vi.stubEnv(name, value)
	}
	return import("./config.js")
}

async function optionsWith(environment?: Record<string, string | undefined>) {
	const { createAuth } = await load(environment)
	return createAuth().options
}

const user = {
	id: "user-1",
	email: "person@example.com",
	name: "Person",
	emailVerified: false,
	createdAt: new Date(),
	updatedAt: new Date(),
}

const mail = { user, url: "http://localhost:3001/unused", token: "live-token-9f3a" }

let logged: string

beforeEach(() => {
	logged = ""
	sendMail.mockReset().mockResolvedValue({ messageId: "<x@example.com>" })
	for (const method of ["log", "info", "warn", "error"] as const) {
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			logged += args.map(String).join(" ")
		})
	}
})

afterEach(() => {
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

describe("environment", () => {
	it("is validated in CI too", async () => {
		await expect(load({ CI: "true", BETTER_AUTH_SECRET: undefined })).rejects.toThrow(
			"Invalid environment variables"
		)
	})

	it("leaves ENABLE_API_DOCS unset, so the shared rule can tell it from false", async () => {
		expect((await load()).authEnv.ENABLE_API_DOCS).toBeUndefined()
	})
})

describe("email verification", () => {
	it("is required unless it is turned off", async () => {
		expect((await optionsWith()).emailAndPassword.requireEmailVerification).toBe(true)
	})

	it("still sends when it is required but sending is turned off", async () => {
		const options = await optionsWith({ EMAIL_VERIFICATION_ENABLED: "false" })
		expect(options.emailVerification.sendOnSignUp).toBe(true)
		await options.emailVerification.sendVerificationEmail(mail)
		expect(sendMail).toHaveBeenCalledOnce()
	})

	it("sends nothing when both flags are off", async () => {
		const options = await optionsWith({
			EMAIL_VERIFICATION_ENABLED: "false",
			EMAIL_VERIFICATION_REQUIRED: "false",
		})
		expect(options.emailVerification.sendOnSignUp).toBe(false)
		await options.emailVerification.sendVerificationEmail(mail)
		expect(sendMail).not.toHaveBeenCalled()
	})

	it("hides the mail server from the client when delivery fails", async () => {
		sendMail.mockRejectedValue(new Error("ECONNREFUSED smtp.internal:587"))
		const options = await optionsWith()
		const failure = await options.emailVerification.sendVerificationEmail(mail).then(
			() => null,
			(error: unknown) => error
		)
		expect(failure).toBeInstanceOf(Error)
		expect(JSON.stringify(failure) + String(failure)).not.toContain("smtp.internal")
		expect(logged).toContain("smtp.internal")
	})
})

describe("wiring", () => {
	it("keeps bound values out of a failed query's error", async () => {
		const options = await optionsWith()
		const failure = await options
			.database(options)
			.findOne({ model: "user", where: [{ field: "email", value: "secret@example.com" }] })
			.then(
				() => null,
				(error: unknown) => error as Error
			)
		expect(failure?.message).toContain("params: [REDACTED]")
		expect(`${failure?.message}${failure?.stack}`).not.toContain("secret@example.com")
	})

	it("lists the auth routes in development only", async () => {
		const ids = async (NODE_ENV: string) =>
			(await optionsWith({ NODE_ENV })).plugins.map(plugin => plugin.id)
		expect(await ids("production")).toEqual([])
		expect(await ids("development")).toEqual(["open-api"])
	})

	it("trims the trusted origins and drops empty ones", async () => {
		const options = await optionsWith({
			BETTER_AUTH_TRUSTED_ORIGINS: "http://localhost:3001, https://app.example.com,",
		})
		expect(options.trustedOrigins).toEqual(["http://localhost:3001", "https://app.example.com"])
		expect(options.baseURL).toEqual({
			allowedHosts: ["localhost:3001", "app.example.com"],
			fallback: "http://localhost:3001",
		})
	})

	it("trusts a pattern that is not a URL, but never builds a link from it", async () => {
		const options = await optionsWith({
			BETTER_AUTH_TRUSTED_ORIGINS: "*.example.com,https://app.example.com",
		})
		expect(options.trustedOrigins).toEqual(["*.example.com", "https://app.example.com"])
		expect(options.baseURL).toEqual({
			allowedHosts: ["app.example.com"],
			fallback: "https://app.example.com",
		})
	})

	it("uses BETTER_AUTH_URL when it is set", async () => {
		const options = await optionsWith({ BETTER_AUTH_URL: "https://api.example.com" })
		expect(options.baseURL).toBe("https://api.example.com")
	})

	it("counts rate limits in the host's store", async () => {
		const options = await optionsWith()
		const { rateLimitStorage } = await import("./rate-limit-storage.js")
		expect(options.rateLimit.customStorage).toBe(rateLimitStorage)
	})
})

describe("password reset", () => {
	it("resolves when delivery fails, and logs neither address nor link", async () => {
		sendMail.mockRejectedValue(new Error("ECONNREFUSED smtp.internal:587"))
		const options = await optionsWith()
		await expect(options.emailAndPassword.sendResetPassword(mail)).resolves.toBeUndefined()
		expect(logged).toContain("smtp.internal")
		expect(logged).not.toContain(user.email)
		expect(logged).not.toContain(mail.token)
	})
})

describe("rate limits", () => {
	it("gives session reads more room than sign-in attempts", async () => {
		const { rateLimit } = await optionsWith()
		expect(rateLimit.customRules["/get-session"]).toEqual({ window: 60, max: 500 })
		expect(rateLimit.max).toBe(10)
	})

	it("puts reset and verification emails on the configured budget", async () => {
		const { rateLimit } = await optionsWith({
			AUTH_RATE_LIMIT_WINDOW: "30",
			AUTH_RATE_LIMIT_MAX: "7",
		})
		for (const [path, rule] of Object.entries(rateLimit.customRules)) {
			if (path !== "/get-session") expect(rule, path).toEqual({ window: 30, max: 7 })
		}
	})

	it("leaves the library's own limit on sign-in, sign-up and credential changes", async () => {
		const { rateLimit } = await optionsWith()
		expect(Object.keys(rateLimit.customRules).sort()).toEqual([
			"/forget-password",
			"/forget-password/*",
			"/get-session",
			"/request-password-reset",
			"/send-verification-email",
		])
	})
})

describe("Google sign-in", () => {
	it.each([
		["neither credential", {}],
		["only the id", { GOOGLE_CLIENT_ID: "id" }],
		["only the secret", { GOOGLE_CLIENT_SECRET: "secret" }],
	])("is absent with %s", async (_label, environment) => {
		expect((await optionsWith(environment)).socialProviders).toEqual({})
	})

	it("is present with both credentials", async () => {
		const options = await optionsWith({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" })
		expect(options.socialProviders).toHaveProperty("google.clientId", "id")
	})

	it("is the only provider an account links to, and only for the same address", async () => {
		expect((await optionsWith()).account.accountLinking).toEqual({
			enabled: true,
			trustedProviders: ["google"],
			allowDifferentEmails: false,
		})
	})
})

describe("sessions and cookies", () => {
	it("pins every lifetime, so a library upgrade can't change them", async () => {
		const day = 60 * 60 * 24
		expect((await optionsWith()).session).toEqual({
			expiresIn: 7 * day,
			updateAge: day,
			freshAge: day,
			cookieCache: { enabled: false },
		})
	})

	it.each([
		["production", true],
		["development", false],
	])("in %s, Secure is %s", async (nodeEnv, secure) => {
		const { advanced } = await optionsWith({ NODE_ENV: nodeEnv })
		expect(advanced.defaultCookieAttributes).toEqual({
			httpOnly: true,
			sameSite: "lax",
			secure,
			path: "/",
		})
	})

	it("takes neither the host nor the address from a forwarded header", async () => {
		const { advanced } = await optionsWith()
		expect(advanced.trustedProxyHeaders).toBe(false)
		expect(advanced.ipAddress).toEqual({ ipAddressHeaders: ["x-auth-client-address"] })
	})
})

describe("account deletion", () => {
	it("happens in the request, without a link sent by email", async () => {
		const { deleteUser } = (await optionsWith()).user
		expect(deleteUser.enabled).toBe(true)
		expect(deleteUser).not.toHaveProperty("sendDeleteAccountVerification")
	})

	it("leaves the clean-up of a user's other rows until the user is gone", async () => {
		const { deleteUser } = (await optionsWith()).user
		const { setAccountDeletion } = await import("./account-deletion.js")
		setAccountDeletion(async () => ({ deleted: false, message: "refused" }))
		await expect(deleteUser.beforeDelete(user)).rejects.toThrow("refused")
		await expect(deleteUser.afterDelete(user)).rejects.toThrow("Failed query")
	})
})
