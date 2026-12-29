import type { NextConfig } from "next"
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const withSentryConfig = vi.hoisted(() =>
	vi.fn((config: object, options: object) => ({ config, options }))
)

vi.mock("dotenv/config", () => ({}))
vi.mock("@sentry/nextjs/config", () => ({ withSentryConfig }))
vi.mock("@serwist/turbopack", () => ({
	withSerwist: (config: object) => ({ ...config, serwist: true }),
}))

const UNSET = [
	"ENABLE_HSTS",
	"SENTRY_AUTH_TOKEN",
	"SENTRY_ENVIRONMENT",
	"NEXT_PUBLIC_SENTRY_ENVIRONMENT",
	"SENTRY_UPLOAD_NOTICE_PRINTED",
	"NEXT_PUBLIC_POSTHOG_ENABLED",
	"NEXT_PUBLIC_POSTHOG_TOKEN",
	"NEXT_PUBLIC_POSTHOG_HOST",
]

type Loaded = {
	config: NextConfig & { serwist?: boolean }
	options: Record<string, unknown>
}

async function load(environment: Record<string, string> = {}, phase = PHASE_DEVELOPMENT_SERVER) {
	vi.resetModules()
	for (const name of UNSET) vi.stubEnv(name, undefined)
	vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.test/api")
	for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value)
	const { default: configure } = await import("../next.config")
	return configure(phase) as unknown as Loaded
}

async function headersWith(environment?: Record<string, string>) {
	const { config } = await load(environment)
	const rules = (await config.headers?.()) ?? []
	expect(rules.map(rule => rule.source)).toEqual(["/:path*"])
	return new Map(rules.flatMap(rule => rule.headers.map(({ key, value }) => [key, value])))
}

async function directive(name: string, environment?: Record<string, string>) {
	const policy = (await headersWith(environment)).get("Content-Security-Policy") ?? ""
	return policy.split("; ").find(part => part.startsWith(`${name} `))
}

let info: ReturnType<typeof vi.spyOn>

beforeEach(() => {
	info = vi.spyOn(console, "info").mockImplementation(() => {})
})

afterEach(() => {
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
	withSentryConfig.mockClear()
})

describe("next.config", () => {
	it("never lets a build pass with type errors", async () => {
		expect((await load()).config.typescript?.ignoreBuildErrors).toBeFalsy()
	})

	it("wraps the config Serwist has finished", async () => {
		expect((await load()).config.serwist).toBe(true)
	})

	it("keeps the Sentry SDK out of the server bundle", async () => {
		expect((await load()).config.serverExternalPackages).toContain("@sentry/nextjs")
	})

	it("deletes source maps after the upload and reports through the app's own origin", async () => {
		expect((await load()).options).toMatchObject({
			sourcemaps: { deleteSourcemapsAfterUpload: true },
			tunnelRoute: "/monitoring",
			silent: true,
		})
	})

	it("keeps trailing slashes only while the PostHog proxy is on", async () => {
		expect((await load()).config.skipTrailingSlashRedirect).toBeUndefined()
		const flagOnly = await load({ NEXT_PUBLIC_POSTHOG_ENABLED: "true" })
		expect(flagOnly.config.skipTrailingSlashRedirect).toBeUndefined()
		const on = await load({ NEXT_PUBLIC_POSTHOG_ENABLED: "true", NEXT_PUBLIC_POSTHOG_TOKEN: "phc" })
		expect(on.config.skipTrailingSlashRedirect).toBe(true)
	})

	it("copies the server's Sentry environment for the browser, unless it has its own", async () => {
		expect((await load()).config.env).toEqual({})
		expect((await load({ SENTRY_ENVIRONMENT: "staging" })).config.env).toEqual({
			NEXT_PUBLIC_SENTRY_ENVIRONMENT: "staging",
		})
		const own = { SENTRY_ENVIRONMENT: "staging", NEXT_PUBLIC_SENTRY_ENVIRONMENT: "preview" }
		expect((await load(own)).config.env).toEqual({})
	})
})

describe("page headers", () => {
	it("allow the API's origin, not only its base path", async () => {
		expect(await directive("connect-src", { NODE_ENV: "production" })).toBe(
			"connect-src 'self' https://api.example.test"
		)
	})

	it("allow eval in development only", async () => {
		expect(await directive("script-src", { NODE_ENV: "development" })).toContain("'unsafe-eval'")
		expect(await directive("script-src", { NODE_ENV: "production" })).not.toContain("'unsafe-eval'")
	})

	it("refuse to be framed, in the current and the older header", async () => {
		expect(await directive("frame-ancestors")).toBe("frame-ancestors 'none'")
		expect((await headersWith()).get("X-Frame-Options")).toBe("DENY")
	})

	it("keep the browser from guessing types and the page from moving its base URL", async () => {
		expect((await headersWith()).get("X-Content-Type-Options")).toBe("nosniff")
		expect(await directive("base-uri")).toBe("base-uri 'self'")
	})

	it("promise HTTPS only when asked to", async () => {
		expect((await headersWith()).has("Strict-Transport-Security")).toBe(false)
		expect((await headersWith({ ENABLE_HSTS: "true" })).has("Strict-Transport-Security")).toBe(true)
	})
})

describe("the source-map notice", () => {
	it("prints once per build when nothing is uploaded", async () => {
		await load({}, PHASE_PRODUCTION_BUILD)
		expect(info).toHaveBeenCalledOnce()
		expect(process.env.SENTRY_UPLOAD_NOTICE_PRINTED).toBe("1")
		await load({ SENTRY_UPLOAD_NOTICE_PRINTED: "1" }, PHASE_PRODUCTION_BUILD)
		expect(info).toHaveBeenCalledOnce()
	})

	it("stays quiet in development and when maps are uploaded", async () => {
		await load()
		await load({ SENTRY_AUTH_TOKEN: "token" }, PHASE_PRODUCTION_BUILD)
		expect(info).not.toHaveBeenCalled()
	})
})
