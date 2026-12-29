// Sentry must init before the libraries it patches load, and a bad variable must not stop it.
// So this file reads raw values with `readBootEnv()`, not the validated `env.config`.
import type { Attributes } from "@opentelemetry/api"
import * as Sentry from "@sentry/nestjs"

import {
	REDACTED_FIELD_NAMES,
	REDACTED_QUERY_PARAMS,
	REDACTED_VALUE,
	redactSqlParams,
	sanitizeLogQuery,
	sanitizeLogUrl,
} from "@repo/observability"

import { readBootEnv } from "@/config/boot-env"
import { readOtelConfig } from "@/config/otel-config"
import { pinoTraceIds } from "@/telemetry/pino-trace-ids"
import { scrubSpanAttributes } from "@/telemetry/scrubbing-span-exporter"
import { isHealthCheckPath } from "@/utils/health-check"
import { omitUnloggedRequestHeaders } from "@/utils/unlogged-request-headers"

export interface SentryDiagnostics {
	enabled: boolean
	environment: string
	release?: string
	dsnParsed: boolean
	warning?: string
}

const deniedFieldNames = new Set<string>(REDACTED_FIELD_NAMES.map(name => name.toLowerCase()))
const deniedQueryParams = new Set<string>(REDACTED_QUERY_PARAMS.map(name => name.toLowerCase()))

// Better Auth and oRPC wrap a body in one envelope object, so one nested level is checked.
function stripDeniedKeys<T>(value: T, nested: boolean): T {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return value
	}

	const result: Record<string, unknown> = {}

	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		if (deniedFieldNames.has(key.trim().toLowerCase())) {
			continue
		}
		result[key] = nested ? stripDeniedKeys(entry, false) : entry
	}

	return result as T
}

// The SDK records a query as a string, an object or an array of pairs.
function stripDeniedQuery(queryString: unknown): unknown {
	if (!queryString) {
		return queryString
	}

	if (typeof queryString === "string") {
		const sanitized = sanitizeLogUrl(`?${queryString}`)
		return sanitized ? sanitized.slice(1) : queryString
	}

	if (Array.isArray(queryString)) {
		const pairs: unknown[] = queryString
		return pairs.map(pair => {
			if (!Array.isArray(pair) || pair.length === 0) {
				return pair
			}
			const [name, value] = pair as [unknown, unknown]
			return typeof name === "string" && deniedQueryParams.has(name.trim().toLowerCase())
				? [name, REDACTED_VALUE]
				: [name, value]
		})
	}

	if (typeof queryString === "object") {
		return sanitizeLogQuery(queryString as Record<string, unknown>)
	}

	return queryString
}

// The SDK records a JSON body as a string. One that can't be parsed is dropped, because
// nothing can say which part of it is a credential.
function scrubRequestData(data: unknown): unknown {
	if (typeof data !== "string") return stripDeniedKeys(data, true)
	try {
		return JSON.stringify(stripDeniedKeys(JSON.parse(data) as unknown, true))
	} catch {
		return FILTERED_BODY
	}
}

const FILTERED_BODY = "[Filtered]"

const MAX_SQL_SCRUB_DEPTH = 12

// Drizzle puts bound values in the error message, and the SDK copies it to many fields.
function redactSqlParamsDeep<T>(value: T, depth = 0): T {
	if (typeof value === "string") return redactSqlParams(value) as T
	if (value === null || typeof value !== "object" || depth >= MAX_SQL_SCRUB_DEPTH) return value
	if (Array.isArray(value)) {
		const items: unknown[] = value
		return items.map(item => redactSqlParamsDeep(item, depth + 1)) as T
	}
	const result: Record<string, unknown> = {}
	for (const [key, entry] of Object.entries(value)) {
		result[key] = redactSqlParamsDeep(entry, depth + 1)
	}
	return result as T
}

function scrubSentryRequest<T extends Sentry.Event>(event: T): T {
	const request = event.request
	if (!request) {
		return event
	}

	const scrubbed: Record<string, unknown> = {
		...request,
		url: sanitizeLogUrl(request.url),
	}

	if (request.headers) {
		scrubbed.headers = omitUnloggedRequestHeaders(stripDeniedKeys(request.headers, false))
	}

	// The parsed twin of the `cookie` header holds the same session token.
	delete scrubbed.cookies

	if (request.query_string !== undefined) {
		scrubbed.query_string = stripDeniedQuery(request.query_string)
	}

	if (request.data !== undefined) {
		scrubbed.data = scrubRequestData(request.data)
	}

	return { ...event, request: scrubbed as typeof request }
}

// `sendDefaultPii: false` still leaves the inbound request id and raw URLs on spans.
function scrubSpanData<T extends Sentry.Event>(event: T): T {
	const trace = event.contexts?.trace
	const traceData = trace && typeof trace.data === "object" && trace.data ? trace.data : undefined
	let next = event

	if (traceData) {
		next = {
			...next,
			contexts: { ...next.contexts, trace: { ...trace, data: scrubSpanAttributes(traceData) } },
		}
	}

	if (next.spans) {
		next = { ...next, spans: next.spans.map(span => scrubSentrySpan(span)) }
	}

	return next
}

export function scrubSentryEvent<T extends Sentry.Event>(event: T): T {
	return redactSqlParamsDeep(scrubSpanData(scrubSentryRequest(event)))
}

export function scrubSentrySpan<T extends { data?: object; description?: string }>(span: T): T {
	return {
		...span,
		...(span.data && { data: scrubSpanAttributes(span.data as Attributes) }),
		// HTTP client span descriptions carry the full URL, query included.
		...(span.description && { description: sanitizeLogUrl(span.description) }),
	}
}

// `state` and `code` are credentials only as query parameters, so field names miss them.
const BREADCRUMB_QUERY_KEYS = ["query", "query_string", "http.query", "params"] as const

export function scrubSentryBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb {
	if (!breadcrumb.data) {
		return redactSqlParamsDeep(breadcrumb)
	}

	const data = stripDeniedKeys(breadcrumb.data, true)

	if (typeof data.url === "string") {
		data.url = sanitizeLogUrl(data.url)
	}

	for (const key of BREADCRUMB_QUERY_KEYS) {
		if (data[key] !== undefined) {
			data[key] = stripDeniedQuery(data[key])
		}
	}

	return redactSqlParamsDeep({ ...breadcrumb, data })
}

// Which attribute carries the path depends on the instrumentation.
export function isHealthCheckSpan(name: string, attributes?: Record<string, unknown>): boolean {
	const candidates: unknown[] = [
		name,
		attributes?.["http.route"],
		attributes?.["url.path"],
		attributes?.["http.target"],
	]

	return candidates.some(value => typeof value === "string" && isHealthCheckPath(value))
}

function isParseableDsn(dsn: string): boolean {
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

function parseSampleRate(raw: string | undefined): number {
	const parsed = Number.parseFloat(raw ?? "0")

	if (!Number.isFinite(parsed)) {
		return 0
	}

	return Math.min(1, Math.max(0, parsed))
}

// Sentry's v10 custom setup: with OTel export on, `telemetry.ts` owns the provider and HTTP spans.
function openTelemetryOptions(): Partial<Sentry.NodeOptions> {
	if (readOtelConfig(readBootEnv(), () => {})) {
		return {
			skipOpenTelemetrySetup: true,
			integrations: defaults => [
				...defaults.filter(integration => integration.name !== "Http"),
				Sentry.httpIntegration({ spans: false, tracePropagation: false }),
			],
		}
	}
	return { openTelemetryInstrumentations: [pinoTraceIds()] }
}

function initializeSentry(): SentryDiagnostics {
	const bootEnv = readBootEnv()
	const dsn = bootEnv.SENTRY_DSN?.trim()
	const environment = bootEnv.SENTRY_ENVIRONMENT ?? bootEnv.NODE_ENV ?? "development"
	const release = bootEnv.IMAGE_TAG
	const flagEnabled = bootEnv.SENTRY_ENABLED === "true"

	if (!flagEnabled) {
		return { enabled: false, environment, release, dsnParsed: false }
	}

	if (!dsn) {
		const warning =
			"SENTRY_ENABLED=true but SENTRY_DSN is missing or empty. " +
			"Sentry is DISABLED for this process. " +
			"Set SENTRY_DSN (Sentry > Project Settings > Client Keys), or unset SENTRY_ENABLED."
		console.warn(`[sentry] ${warning}`)
		return { enabled: false, environment, release, dsnParsed: false, warning }
	}

	if (!isParseableDsn(dsn)) {
		const warning =
			"SENTRY_ENABLED=true but SENTRY_DSN is not a valid Sentry DSN " +
			"(expected https://<publicKey>@<host>/<projectId>). Sentry is DISABLED for this process. " +
			"Copy the DSN from Sentry > Project Settings > Client Keys, or unset SENTRY_ENABLED."
		console.warn(`[sentry] ${warning}`)
		return { enabled: false, environment, release, dsnParsed: false, warning }
	}

	const tracesSampleRate = parseSampleRate(bootEnv.SENTRY_TRACES_SAMPLE_RATE)

	Sentry.init({
		dsn,
		environment,
		release,
		tracesSampleRate,
		sendDefaultPii: false,
		tracesSampler: samplingContext =>
			isHealthCheckSpan(samplingContext.name, samplingContext.attributes)
				? 0
				: samplingContext.inheritOrSampleWith(tracesSampleRate),
		beforeSend: event => scrubSentryEvent(event),
		// `beforeSend` doesn't run for transactions, and the SDK copies every request header onto them.
		beforeSendTransaction: event => scrubSentryEvent(event),
		beforeSendSpan: span => scrubSentrySpan(span),
		beforeBreadcrumb: breadcrumb => scrubSentryBreadcrumb(breadcrumb),
		...openTelemetryOptions(),
	})

	if (bootEnv.NODE_ENV === "development") {
		const port = bootEnv.PORT ?? "3000"
		console.log(
			`[sentry] enabled (environment=${environment}, release=${release ?? "none"}) ` +
				`diagnostics: http://localhost:${port}/api/v1/diagnostics/sentry`
		)
	}

	return { enabled: true, environment, release, dsnParsed: true }
}

const diagnostics: SentryDiagnostics = initializeSentry()

export function getSentryDiagnostics(): SentryDiagnostics {
	return { ...diagnostics }
}
