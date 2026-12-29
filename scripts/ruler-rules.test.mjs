import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const tracked = (...patterns) =>
	execFileSync("git", ["ls-files", "-z", "--", ...patterns], { cwd: root, encoding: "utf8" })
		.split("\0")
		.filter(Boolean)
const read = file => readFileSync(`${root}/${file}`, "utf8")

const BANNED = [
	[/^(@nestjs\/)?typeorm$|^@?prisma(\/|$)/, "Drizzle, used directly"],
	[/^@nestjs\/drizzle$/, "Drizzle, used directly"],
	[/^(@nestjs\/)?passport(-|$)/, "Better Auth"],
	[/^(@supabase\/|supabase$)/, "PostgreSQL through @repo/db"],
	[/^(framer-)?motion$/, "CSS, or GSAP in apps/web/core/motion"],
	[/^(@radix-ui\/|radix-ui$)/, "Base UI, through core/components/ui"],
]
const ONLY_IN = {
	"fast-check": ["packages/contracts", "packages/e2e-web"],
	"gsap": ["apps/web"],
	"@gsap/react": ["apps/web"],
}

function packageProblems(workspace, manifest) {
	const names = [
		"dependencies",
		"devDependencies",
		"optionalDependencies",
		"peerDependencies",
	].flatMap(kind => Object.keys(manifest[kind] ?? {}))
	return names.flatMap(name => {
		const banned = BANNED.find(([pattern]) => pattern.test(name))
		if (banned) return [`${workspace}: ${name} is not used here. Use ${banned[1]}.`]
		if (ONLY_IN[name] && !ONLY_IN[name].includes(workspace)) {
			return [`${workspace}: ${name} belongs in ${ONLY_IN[name].join(" and ")} only.`]
		}
		return []
	})
}

const SESSION_SQL =
	/\bpg_(?:try_)?advisory_lock(?:_shared)?\b|\bpg_reload_conf\b|\balter\s+system\b/i
const MIGRATION_SQL =
	/\bcreate\s+extension\b|\b(?:create|drop)\s+(?:unique\s+)?index\s+concurrently\b|\bgrant\b/i

describe("packages the overrides rule out", () => {
	it("recognizes them, with what to use instead", () => {
		const manifest = {
			dependencies: { "typeorm": "1", "@prisma/client": "1", "motion": "1", "zod": "1" },
			devDependencies: { "fast-check": "1", "passport-jwt": "1", "@radix-ui/react-slot": "1" },
		}
		assert.deepEqual(packageProblems("apps/web", manifest), [
			"apps/web: typeorm is not used here. Use Drizzle, used directly.",
			"apps/web: @prisma/client is not used here. Use Drizzle, used directly.",
			"apps/web: motion is not used here. Use CSS, or GSAP in apps/web/core/motion.",
			"apps/web: fast-check belongs in packages/contracts and packages/e2e-web only.",
			"apps/web: passport-jwt is not used here. Use Better Auth.",
			"apps/web: @radix-ui/react-slot is not used here. Use Base UI, through core/components/ui.",
		])
	})

	it("no workspace has one", () => {
		const manifests = tracked("package.json", ":(glob)*/*/package.json")
		assert.ok(manifests.length > 8)
		assert.deepEqual(
			manifests.flatMap(file =>
				packageProblems(file.replace(/\/?package\.json$/, "") || "root", JSON.parse(read(file)))
			),
			[]
		)
	})
})

describe("SQL the overrides rule out", () => {
	it("recognizes it, and leaves transaction locks alone", () => {
		for (const text of [
			"select pg_advisory_lock(1)",
			"select pg_try_advisory_lock(1)",
			"ALTER SYSTEM SET work_mem = '1GB'",
			"select pg_reload_conf()",
		]) {
			assert.match(text, SESSION_SQL)
		}
		assert.doesNotMatch("select pg_advisory_xact_lock(1)", SESSION_SQL)
		assert.doesNotMatch("select pg_try_advisory_xact_lock_shared(1)", SESSION_SQL)
		for (const text of [
			"CREATE EXTENSION IF NOT EXISTS vector;",
			"CREATE INDEX CONCURRENTLY a ON b (c);",
			"create unique index concurrently a on b (c);",
			"DROP INDEX CONCURRENTLY a;",
			"GRANT SELECT ON a TO b;",
		]) {
			assert.match(text, MIGRATION_SQL)
		}
		assert.doesNotMatch("CREATE INDEX a ON grants (c);", MIGRATION_SQL)
	})

	it("no source file or migration uses a session lock or changes the server", () => {
		const files = tracked("apps/*.ts", "apps/*.tsx", "packages/*.ts", "packages/*.sql")
		assert.ok(files.length > 200)
		const found = files.filter(file => SESSION_SQL.test(read(file)))
		assert.deepEqual(
			found,
			[],
			"Use pg_advisory_xact_lock. Server settings belong to whoever runs it."
		)
	})

	it("no migration adds an extension, a grant or a concurrent index", () => {
		const files = tracked("packages/db/src/migrations/*.sql")
		assert.ok(files.length > 3)
		const found = files.filter(file => MIGRATION_SQL.test(read(file)))
		assert.deepEqual(
			found,
			[],
			"pnpm db:migrate is one transaction, so a concurrent index can't run in it. An extension or grant needs a person's approval."
		)
	})
})
