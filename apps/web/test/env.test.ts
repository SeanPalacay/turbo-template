import { afterEach, describe, expect, it, vi } from "vitest"

const INVALID = "Invalid environment variables"

const UNSET = [
	"SENTRY_ENABLED",
	"SENTRY_DSN",
	"SENTRY_ENVIRONMENT",
	"NEXT_PUBLIC_SENTRY_ENABLED",
	"NEXT_PUBLIC_SENTRY_DSN",
	"NEXT_PUBLIC_SENTRY_ENVIRONMENT",
	"NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE",
	"NEXT_PUBLIC_POSTHOG_ENABLED",
]

async function load(environment: Record<string, string>) {
	vi.resetModules()
	for (const name of UNSET) vi.stubEnv(name, undefined)
	vi.stubEnv("SKIP_ENV_VALIDATION", "")
	vi.stubEnv("npm_lifecycle_event", "test")
	for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value)
	return import("@/env")
}

afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

describe("web environment", () => {
	it("is validated in CI too", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {})
		await expect(load({ CI: "true", NEXT_PUBLIC_APP_URL: "not a url" })).rejects.toThrow(INVALID)
	})

	it.each([
		["false", false],
		["0", false],
		["true", true],
		["1", true],
		["", undefined],
		["  ", undefined],
	])("reads the flag %j as %s", async (value, expected) => {
		const { env } = await load({ NEXT_PUBLIC_SENTRY_ENABLED: value })
		expect(env.NEXT_PUBLIC_SENTRY_ENABLED).toBe(expected)
	})

	it("refuses any other spelling of a flag", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {})
		await expect(load({ NEXT_PUBLIC_SENTRY_ENABLED: "yes" })).rejects.toThrow(INVALID)
	})

	it.each(["-0.1", "1.1", "all"])("refuses the sample rate %s", async rate => {
		vi.spyOn(console, "error").mockImplementation(() => {})
		await expect(load({ NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: rate })).rejects.toThrow(INVALID)
	})

	it("loads with a malformed DSN, because reporting must not stop the app", async () => {
		const { env } = await load({ NEXT_PUBLIC_SENTRY_DSN: "not a dsn" })
		expect(env.NEXT_PUBLIC_SENTRY_DSN).toBe("not a dsn")

		vi.stubGlobal("window", undefined)
		const { env: server } = await load({ SENTRY_DSN: "not a dsn" })
		expect(server.SENTRY_DSN).toBe("not a dsn")
	})

	it("uses the server's Sentry environment when the browser has none", async () => {
		const { env } = await load({
			SENTRY_ENVIRONMENT: "staging",
			NEXT_PUBLIC_SENTRY_ENVIRONMENT: "",
		})
		expect(env.NEXT_PUBLIC_SENTRY_ENVIRONMENT).toBe("staging")
	})

	it("refuses to give the browser the source-map token", async () => {
		const { env } = await load({ SENTRY_AUTH_TOKEN: "write-token" })
		expect(() => env.SENTRY_AUTH_TOKEN).toThrow(/server-side/)
	})
})
