import type { Breadcrumb, ErrorEvent } from "@sentry/nextjs"

import {
	REDACTED_FIELD_NAMES,
	REDACTED_QUERY_PARAMS,
	REDACTED_VALUE,
	sanitizeLogQuery,
	sanitizeLogUrl,
} from "@repo/observability"

import { logger } from "@/core/lib/logger"
import { env } from "@/env"

export function browserTracesSampleRate(configured: number | undefined): number {
	return configured ?? 0.1
}

// `Sentry.init` accepts a malformed DSN and then drops every event.
export function isParseableSentryDsn(dsn: string | undefined): boolean {
	if (!dsn) {
		return false
	}

	try {
		const url = new URL(dsn)

		if (url.protocol !== "https:" && url.protocol !== "http:") {
			return false
		}
		// A DSN holds the public key as its user and the project id as its last path segment.
		if (!url.username) {
			return false
		}
		return url.pathname.split("/").filter(Boolean).length > 0
	} catch {
		return false
	}
}

export function resolveSentryDsn(options: {
	dsn: string | undefined
	flagEnabled: boolean | undefined
	flagName: string
	dsnName: string
}): string | undefined {
	const dsn = options.dsn?.trim()

	if (!options.flagEnabled) {
		return undefined
	}

	if (!dsn) {
		logger.warn(
			`[sentry] ${options.flagName}=true but ${options.dsnName} is empty. ` +
				`Sentry is DISABLED for this runtime — nothing is being sent.`
		)
		return undefined
	}

	if (!isParseableSentryDsn(dsn)) {
		logger.warn(
			`[sentry] ${options.dsnName} is not a valid Sentry DSN ` +
				`(expected https://<publicKey>@<host>/<projectId>). Sentry is DISABLED for this runtime. ` +
				`Copy the DSN from Sentry > Project Settings > Client Keys, or unset ${options.flagName}.`
		)
		return undefined
	}

	return dsn
}

export const clientSentryDsn = resolveSentryDsn({
	dsn: env.NEXT_PUBLIC_SENTRY_DSN,
	flagEnabled: env.NEXT_PUBLIC_SENTRY_ENABLED,
	flagName: "NEXT_PUBLIC_SENTRY_ENABLED",
	dsnName: "NEXT_PUBLIC_SENTRY_DSN",
})

export const isSentryClientEnabled = Boolean(clientSentryDsn)

// `||`, not `??`: Docker passes an unset build argument as an empty string.
export function resolveSentryEnvironment(configured: string | undefined, nodeEnv: string): string {
	return configured?.trim() || nodeEnv
}

export const clientSentryEnvironment = resolveSentryEnvironment(
	env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
	env.NODE_ENV
)

type SentryRequestData = NonNullable<ErrorEvent["request"]>

const redactedKeys = new Set<string>(REDACTED_FIELD_NAMES.map(name => name.toLowerCase()))

const redactedQueryParams = new Set<string>(REDACTED_QUERY_PARAMS.map(name => name.toLowerCase()))

const urlKeys = new Set(["url", "href", "link", "location", "referrer", "to", "from"])

// `state` and `code` are credentials only as query parameters, so field names miss them.
const BREADCRUMB_QUERY_KEYS = ["query", "query_string", "params", "http.query"] as const

// `beforeBreadcrumb` gets raw data. Without a bound, a cyclic object would overflow the stack.
const MAX_SCRUB_DEPTH = 4

function scrubValue(value: unknown, depth: number): unknown {
	if (depth >= MAX_SCRUB_DEPTH || !value || typeof value !== "object") {
		return value
	}

	if (Array.isArray(value)) {
		return value.map(item => scrubValue(item, depth + 1))
	}

	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>).map(([key, item]) => {
			const name = key.trim().toLowerCase()

			if (redactedKeys.has(name)) {
				return [key, REDACTED_VALUE]
			}

			if (typeof item === "string" && urlKeys.has(name)) {
				return [key, sanitizeLogUrl(item)]
			}

			return [key, scrubValue(item, depth + 1)]
		})
	)
}

// The SDK records a query as a string, an object or an array of `[name, value]` pairs.
function scrubQueryString(query: unknown): unknown {
	if (typeof query === "string") {
		return sanitizeLogUrl(`?${query}`)?.slice(1)
	}

	if (Array.isArray(query)) {
		return (query as unknown[]).map(entry => {
			if (!Array.isArray(entry) || typeof entry[0] !== "string") {
				return entry
			}

			const pair: unknown[] = entry
			const name = entry[0]

			return redactedQueryParams.has(name.trim().toLowerCase()) ? [name, REDACTED_VALUE] : pair
		})
	}

	return sanitizeLogQuery(query)
}

function scrubRequest(request: SentryRequestData): SentryRequestData {
	return {
		...request,
		url: sanitizeLogUrl(request.url),
		query_string: scrubQueryString(request.query_string) as SentryRequestData["query_string"],
		// The parsed twin of the `cookie` header holds the same session token.
		cookies: undefined,
		headers: request.headers
			? (scrubValue(request.headers, 0) as SentryRequestData["headers"])
			: undefined,
		data: scrubValue(request.data, 0),
	}
}

export function scrubSentryEvent(event: ErrorEvent): ErrorEvent {
	if (event.extra) {
		event.extra = scrubValue(event.extra, 0) as ErrorEvent["extra"]
	}

	if (event.contexts) {
		event.contexts = scrubValue(event.contexts, 0) as ErrorEvent["contexts"]
	}

	if (event.request) {
		event.request = scrubRequest(event.request)
	}

	if (event.breadcrumbs) {
		event.breadcrumbs = event.breadcrumbs.map(breadcrumb => scrubSentryBreadcrumb(breadcrumb))
	}

	return event
}

// `beforeSend` doesn't run for traces or spans.
export function scrubSentryTelemetry<T>(telemetry: T): T {
	const walk = (value: unknown, key: string, depth: number): unknown => {
		if (typeof value === "string") {
			if (bareQueryKeys.has(key) && !value.startsWith("?")) return scrubQueryString(value)
			return value.replace(/\S*\?\S*/g, word => sanitizeLogUrl(word) ?? "")
		}
		if (!value || typeof value !== "object" || depth >= MAX_TELEMETRY_DEPTH) return value
		if (Array.isArray(value)) return value.map(item => walk(item, key, depth + 1))
		return Object.fromEntries(
			Object.entries(value).map(([name, item]) => [name, walk(item, name, depth + 1)])
		)
	}
	return walk(telemetry, "", 0) as T
}

const bareQueryKeys = new Set<string>(["url.query", ...BREADCRUMB_QUERY_KEYS])

const MAX_TELEMETRY_DEPTH = 8

export function scrubSentryBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
	if (!breadcrumb.data) {
		return breadcrumb
	}

	const data = scrubValue(breadcrumb.data, 0) as Record<string, unknown>

	for (const key of BREADCRUMB_QUERY_KEYS) {
		if (data[key] !== undefined) {
			data[key] = scrubQueryString(data[key])
		}
	}

	return { ...breadcrumb, data }
}
