import { afterEach, describe, expect, it, vi } from "vitest"

import { REDACTED_VALUE } from "@repo/observability"

import {
	browserTracesSampleRate,
	resolveSentryDsn,
	resolveSentryEnvironment,
	scrubSentryBreadcrumb,
	scrubSentryEvent,
	scrubSentryTelemetry,
} from "./sentry-config"

// The OAuth callback breadcrumb records the query the SDK already
// parsed off the URL. `state` and `code` are credentials *as query parameters*,
// so the structured field deny-list never sees them — only the query-parameter
// list does.

describe("browserTracesSampleRate", () => {
	it("samples a low non-zero share of page loads when unset, so web vitals are reported", () => {
		expect(browserTracesSampleRate(undefined)).toBe(0.1)
	})

	it("keeps a configured rate, including zero", () => {
		expect(browserTracesSampleRate(0)).toBe(0)
		expect(browserTracesSampleRate(0.5)).toBe(0.5)
	})
})

describe("scrubSentryTelemetry", () => {
	const url = "https://app.example/reset-password?token=live-token&keep=1"

	it("removes a token from every place a trace carries the page address", () => {
		const scrubbed = scrubSentryTelemetry({
			type: "transaction",
			request: { url, headers: { Referer: url } },
			contexts: { trace: { data: { "url.full": url, "url.query": "?token=live-token" } } },
			spans: [
				{ description: `GET ${url}`, data: { "http.url": url, "http.query": "token=live-token" } },
				{ description: url, data: { "sentry.segment.name.source": "url" } },
			],
		})

		expect(JSON.stringify(scrubbed)).not.toContain("live-token")
		expect(JSON.stringify(scrubbed)).toContain("keep=1")
		expect(scrubbed.request.url).toContain("/reset-password?")
	})

	it("removes a token from a bare query and from a URL that follows a question mark", () => {
		const scrubbed = scrubSentryTelemetry({
			data: { query: "token=live-token", query_string: "?token=live-token" },
			description: `Retry? GET ${url}`,
		})

		expect(JSON.stringify(scrubbed)).not.toContain("live-token")
		expect(scrubbed.description).toContain("Retry? GET https://app.example/reset-password?")
	})

	it("leaves text without a query alone", () => {
		const span = { description: "ui.paint", data: { value: 12, path: "/todos" } }
		expect(scrubSentryTelemetry(span)).toEqual(span)
	})
})

describe("scrubSentryBreadcrumb", () => {
	it("redacts credential query parameters in a parsed `query` object", () => {
		const scrubbed = scrubSentryBreadcrumb({
			category: "navigation",
			data: { query: { state: "csrf-state", code: "oauth-code", foo: "bar" } },
		})

		expect(scrubbed.data?.query).toEqual({
			state: REDACTED_VALUE,
			code: REDACTED_VALUE,
			foo: "bar",
		})
	})

	it("redacts credential query parameters in a `query_string` string", () => {
		const scrubbed = scrubSentryBreadcrumb({
			category: "fetch",
			data: { query_string: "state=csrf-state&foo=bar" },
		})

		expect(scrubbed.data?.query_string).toBe(`state=${REDACTED_VALUE}&foo=bar`)
	})

	it("redacts credential query parameters in a `params` pair array", () => {
		const scrubbed = scrubSentryBreadcrumb({
			category: "fetch",
			data: {
				params: [
					["state", "csrf-state"],
					["foo", "bar"],
				],
			},
		})

		expect(scrubbed.data?.params).toEqual([
			["state", REDACTED_VALUE],
			["foo", "bar"],
		])
	})

	it("redacts credential query parameters under the dotted `http.query` key", () => {
		const scrubbed = scrubSentryBreadcrumb({
			category: "http",
			data: { "http.query": { access_token: "at", page: "2" } },
		})

		expect(scrubbed.data?.["http.query"]).toEqual({ access_token: REDACTED_VALUE, page: "2" })
	})

	it("leaves a breadcrumb whose data carries no query untouched", () => {
		const scrubbed = scrubSentryBreadcrumb({
			category: "ui.click",
			data: { target: "button#submit" },
		})

		expect(scrubbed.data).toEqual({ target: "button#submit" })
	})

	// Regressions guards for the two paths that already worked before the
	// query-key pass was added.
	it("still redacts deny-listed structured fields", () => {
		const scrubbed = scrubSentryBreadcrumb({
			category: "console",
			data: { password: "hunter2", email: "a@b.test", keep: "visible" },
		})

		expect(scrubbed.data).toEqual({
			password: REDACTED_VALUE,
			email: REDACTED_VALUE,
			keep: "visible",
		})
	})

	it("still sanitizes a URL string field", () => {
		const scrubbed = scrubSentryBreadcrumb({
			category: "navigation",
			data: { url: "/api/v1/auth/verify-email?token=abc123&next=/dashboard" },
		})

		expect(scrubbed.data?.url).toBe(
			`/api/v1/auth/verify-email?token=${REDACTED_VALUE}&next=/dashboard`
		)
	})

	it("returns a breadcrumb with no data unchanged", () => {
		const breadcrumb = { category: "navigation", message: "route change" }

		expect(scrubSentryBreadcrumb(breadcrumb)).toBe(breadcrumb)
	})
})

describe("resolveSentryDsn", () => {
	const DSN = "https://public@o1.ingest.sentry.io/42"

	afterEach(() => {
		vi.restoreAllMocks()
	})

	function resolve(dsn: string | undefined, flagEnabled: boolean | undefined) {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const resolved = resolveSentryDsn({ dsn, flagEnabled, flagName: "FLAG", dsnName: "DSN" })
		return { resolved, warnings: warn.mock.calls.length }
	}

	it("needs both the flag and a DSN", () => {
		expect(resolve(` ${DSN} `, true)).toEqual({ resolved: DSN, warnings: 0 })
	})

	it("stays off, without a warning, when only the DSN is set", () => {
		expect(resolve(DSN, undefined)).toEqual({ resolved: undefined, warnings: 0 })
	})

	it.each([
		undefined,
		" ",
		"placeholder",
		"ftp://public@host/42",
		"https://host/42",
		"https://k@host/",
	])("warns instead of throwing when the flag is on and the DSN is %j", dsn => {
		expect(resolve(dsn, true)).toEqual({ resolved: undefined, warnings: 1 })
	})
})

describe("resolveSentryEnvironment", () => {
	it("falls back to NODE_ENV when the value is unset or empty", () => {
		expect(resolveSentryEnvironment("staging", "production")).toBe("staging")
		expect(resolveSentryEnvironment(undefined, "production")).toBe("production")
		expect(resolveSentryEnvironment("", "production")).toBe("production")
	})
})

describe("scrubSentryEvent", () => {
	it("removes credentials from the request, extra data, contexts and breadcrumbs", () => {
		const secret = "live-secret"
		const event = scrubSentryEvent({
			type: undefined,
			extra: { password: secret },
			contexts: { form: { currentPassword: secret } },
			request: {
				url: `https://app.example/x?token=${secret}`,
				query_string: [["code", secret]],
				cookies: { session: secret },
				headers: { Cookie: secret, Authorization: secret },
				data: { user: { newPassword: secret } },
			},
			breadcrumbs: [{ data: { query: { state: secret } } }],
		})

		expect(JSON.stringify(event)).not.toContain(secret)
		expect(event.request?.url).toContain("https://app.example/x")
	})

	it("returns for a payload that contains itself", () => {
		const cyclic: Record<string, unknown> = {}
		cyclic.self = cyclic
		expect(scrubSentryEvent({ type: undefined, extra: cyclic }).extra).toBeDefined()
		expect(scrubSentryBreadcrumb({ data: cyclic }).data).toBeDefined()
	})
})
