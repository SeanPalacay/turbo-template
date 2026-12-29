import { createEnv } from "@t3-oss/env-nextjs"
import { z } from "zod/v4"

// `z.coerce.boolean()` reads the string "false" as true.
const booleanFromEnv = z
	.enum(["true", "false", "1", "0"])
	.transform(value => value === "true" || value === "1")

// Docker passes an unset build argument as an empty string.
const optionalBooleanFromEnv = z.preprocess(
	value => (typeof value === "string" && value.trim() === "" ? undefined : value),
	booleanFromEnv.optional()
)

const optionalRateFromEnv = z.preprocess(
	value => (typeof value === "string" && value.trim() === "" ? undefined : value),
	z.coerce.number().min(0).max(1).optional()
)

export const env = createEnv({
	shared: {
		NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
	},

	server: {
		INTERNAL_API_BASE_URL: z.url().optional(),
		VERCEL_GIT_COMMIT_SHA: z.string().optional(),
		GITHUB_SHA: z.string().optional(),
		GIT_COMMIT_SHA: z.string().optional(),

		SENTRY_ENABLED: optionalBooleanFromEnv,
		SENTRY_DSN: z.string().optional(),
		SENTRY_ENVIRONMENT: z.string().optional(),

		// `SENTRY_AUTH_TOKEN` can write to the Sentry organization. A public name would ship it to browsers.
		SENTRY_ORG: z.string().optional(),
		SENTRY_PROJECT: z.string().optional(),
		SENTRY_AUTH_TOKEN: z.string().optional(),
	},

	client: {
		NEXT_PUBLIC_APP_URL: z.url().default("http://localhost:3001"),
		NEXT_PUBLIC_API_BASE_URL: z.url().default("http://localhost:3000/api"),
		NEXT_PUBLIC_API_VERSION: z.string().default("v1"),

		NEXT_PUBLIC_SENTRY_ENABLED: optionalBooleanFromEnv,
		NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
		NEXT_PUBLIC_SENTRY_ENVIRONMENT: z.string().optional(),
		// Sentry drops the traces it samples itself when the rate is outside 0 to 1.
		NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: optionalRateFromEnv,

		NEXT_PUBLIC_POSTHOG_ENABLED: optionalBooleanFromEnv,
		NEXT_PUBLIC_POSTHOG_TOKEN: z.string().optional(),
		NEXT_PUBLIC_POSTHOG_HOST: z.string().optional(),
	},

	// Next only inlines a client variable that is read here by its full name.
	runtimeEnv: {
		NODE_ENV: process.env.NODE_ENV,
		INTERNAL_API_BASE_URL: process.env.INTERNAL_API_BASE_URL,
		VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA,
		GITHUB_SHA: process.env.GITHUB_SHA,
		GIT_COMMIT_SHA: process.env.GIT_COMMIT_SHA,

		SENTRY_ENABLED: process.env.SENTRY_ENABLED,
		SENTRY_DSN: process.env.SENTRY_DSN,
		SENTRY_ENVIRONMENT: process.env.SENTRY_ENVIRONMENT,
		SENTRY_ORG: process.env.SENTRY_ORG,
		SENTRY_PROJECT: process.env.SENTRY_PROJECT,
		SENTRY_AUTH_TOKEN: process.env.SENTRY_AUTH_TOKEN,

		NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
		NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
		NEXT_PUBLIC_API_VERSION: process.env.NEXT_PUBLIC_API_VERSION,

		NEXT_PUBLIC_SENTRY_ENABLED: process.env.NEXT_PUBLIC_SENTRY_ENABLED,
		NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
		NEXT_PUBLIC_SENTRY_ENVIRONMENT:
			process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || process.env.SENTRY_ENVIRONMENT,
		NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE,

		NEXT_PUBLIC_POSTHOG_ENABLED: process.env.NEXT_PUBLIC_POSTHOG_ENABLED,
		NEXT_PUBLIC_POSTHOG_TOKEN: process.env.NEXT_PUBLIC_POSTHOG_TOKEN,
		NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
	},

	skipValidation:
		process.env.SKIP_ENV_VALIDATION === "true" || process.env.npm_lifecycle_event === "lint",
})
