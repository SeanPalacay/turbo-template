import { afterEach, describe, expect, it, vi } from "vitest"

async function load(environment: Record<string, string>) {
	vi.resetModules()
	vi.stubEnv("SKIP_ENV_VALIDATION", "")
	vi.stubEnv("npm_lifecycle_event", "test")
	for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value)
	return import("@/env")
}

afterEach(() => {
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

describe("web environment", () => {
	it("is validated in CI too", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {})
		await expect(load({ CI: "true", NEXT_PUBLIC_APP_URL: "not a url" })).rejects.toThrow()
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
		await expect(load({ NEXT_PUBLIC_SENTRY_ENABLED: "yes" })).rejects.toThrow()
	})

	it("loads with a malformed DSN, because reporting must not stop the app", async () => {
		const { env } = await load({ NEXT_PUBLIC_SENTRY_DSN: "not a dsn" })
		expect(env.NEXT_PUBLIC_SENTRY_DSN).toBe("not a dsn")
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
