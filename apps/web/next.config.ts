import "dotenv/config"

import type { NextConfig } from "next"
import { PHASE_PRODUCTION_BUILD } from "next/constants"
import path from "node:path"
import { withSentryConfig } from "@sentry/nextjs/config"
import { withSerwist } from "@serwist/turbopack"

import { resolvePosthogHosts } from "./core/lib/posthog-proxy"

import "./env"

const isPosthogProxyOn = Boolean(
	resolvePosthogHosts({
		enabled: ["true", "1"].includes(process.env.NEXT_PUBLIC_POSTHOG_ENABLED?.trim() ?? ""),
		token: process.env.NEXT_PUBLIC_POSTHOG_TOKEN,
		host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
	})
)

const config: NextConfig = {
	typedRoutes: true,
	output: "standalone",
	outputFileTracingRoot: path.resolve(import.meta.dirname, "../../"),

	// Bundling `@sentry/node` makes Turbopack write a file name with a colon, which Windows rejects.
	serverExternalPackages: ["@sentry/nextjs"],

	transpilePackages: [
		"@repo/auth",
		"@repo/backend",
		"@repo/contracts",
		"@repo/db",
		"@t3-oss/env-core",
		"@t3-oss/env-nextjs",
	],

	reactCompiler: true,

	devIndicators: {
		position: "bottom-right",
	},

	// PostHog's API paths end in a slash, which Next would redirect away.
	...(isPosthogProxyOn ? { skipTrailingSlashRedirect: true } : {}),

	// The browser bundle only gets `NEXT_PUBLIC_*` values, so the server's is copied to that name.
	env:
		process.env.SENTRY_ENVIRONMENT && !process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT
			? { NEXT_PUBLIC_SENTRY_ENVIRONMENT: process.env.SENTRY_ENVIRONMENT }
			: {},

	// Browsers intersect duplicate CSPs, so no other layer may add one for these pages.
	async headers() {
		const isDev = process.env.NODE_ENV === "development"

		const apiOrigin = (() => {
			const raw = process.env.NEXT_PUBLIC_API_BASE_URL
			if (!raw) return ""
			try {
				return new URL(raw).origin
			} catch {
				return ""
			}
		})()

		const csp = [
			"default-src 'self'",
			// Next.js inlines its bootstrap scripts, and React Refresh needs `unsafe-eval`.
			`script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
			"style-src 'self' 'unsafe-inline'",
			"img-src 'self' data: blob:",
			"font-src 'self' data:",
			// The origin only: a CSP source with a path matches that exact path and nothing below it.
			`connect-src 'self' ${apiOrigin}${isDev ? " ws: wss:" : ""}`.trim(),
			"worker-src 'self' blob:",
			"manifest-src 'self'",
			// Clickjacking: a framed page could turn a click into a role assignment.
			"frame-ancestors 'none'",
			"base-uri 'self'",
			"form-action 'self'",
			"object-src 'none'",
		].join("; ")

		const headers = [
			{ key: "Content-Security-Policy", value: csp },
			{ key: "X-Frame-Options", value: "DENY" },
			{ key: "X-Content-Type-Options", value: "nosniff" },
			{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
			{ key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
		]

		// Browsers remember HSTS for max-age, so it waits until TLS is served.
		if (process.env.ENABLE_HSTS === "true") {
			headers.push({
				key: "Strict-Transport-Security",
				value: "max-age=31536000; includeSubDomains",
			})
		}

		return [{ source: "/:path*", headers }]
	},
}

export default (phase: string) => {
	if (
		phase === PHASE_PRODUCTION_BUILD &&
		!process.env.SENTRY_AUTH_TOKEN &&
		!process.env.SENTRY_UPLOAD_NOTICE_PRINTED
	) {
		// Next loads this config in several processes, which inherit the environment.
		process.env.SENTRY_UPLOAD_NOTICE_PRINTED = "1"
		console.info(
			"[sentry] SENTRY_AUTH_TOKEN is not set — skipping source-map upload; stack traces will stay minified."
		)
	}

	// Serwist owns the service worker entry, so its config has to be complete before Sentry wraps it.
	return withSentryConfig(withSerwist(config), {
		// A same-origin route needs no extra CSP source, and ad blockers leave it alone.
		tunnelRoute: "/monitoring",

		org: process.env.SENTRY_ORG,
		project: process.env.SENTRY_PROJECT,
		authToken: process.env.SENTRY_AUTH_TOKEN,

		// Next would serve the maps from `/_next/static/`, and with them the app's source.
		sourcemaps: {
			deleteSourcemapsAfterUpload: true,
		},

		silent: true,
	})
}
