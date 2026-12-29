import fs from "fs"
import path from "path"
import { expect, request, test, type Page } from "@playwright/test"

import { SESSION_READ_COOLDOWN, SIGN_OUT_TURN } from "./constants.ts"
import {
	E2eAdminPasswordError,
	missingAdminPasswordVariables,
	resolveE2eAdminPassword,
	resolveE2eUserPassword,
} from "./e2e-env.ts"
import { e2eLog } from "./log.ts"
import { pageShowsFailedSessionRead } from "./session-read-recovery.ts"

const AUTH_API = process.env.E2E_AUTH_API_URL ?? "http://localhost:3000/api/v1/auth/"
const WEB_ORIGIN = process.env.BASE_URL ?? "http://localhost:3001"

export type TestRole = "admin" | "userA" | "userB"

export interface TestAccount {
	email: string
	password: string
	name: string
}

export const ACCOUNTS: Record<TestRole, Pick<TestAccount, "email" | "name">> = {
	admin: {
		email: process.env.E2E_ADMIN_EMAIL ?? "admin@turbo-template.local",
		name: "Admin User",
	},
	userA: {
		email: process.env.E2E_TEST_EMAIL ?? "test@gmail.com",
		name: process.env.E2E_TEST_NAME ?? "E2E Test User",
	},
	userB: {
		email: process.env.E2E_TEST_EMAIL_B ?? "e2e-user-b@turbo-template.local",
		name: "E2E User B",
	},
}

function resolveAccount(role: TestRole): TestAccount {
	const identity = ACCOUNTS[role]
	const password = role === "admin" ? resolveE2eAdminPassword() : resolveE2eUserPassword(role)
	return { ...identity, password }
}

interface SignInResult {
	ok: boolean
	detail: string
	account: TestAccount
}

export function seedHintFor(role: TestRole): string {
	if (role === "admin") {
		return "The admin comes from `pnpm db:seed`; its password is `E2E_ADMIN_PASSWORD`, or `SEED_ADMIN_PASSWORD` when that is unset. Re-running the seed does not change an existing admin password."
	}
	return "Run `pnpm db:seed:e2e`; it stores this run's password on the pre-verified user."
}

export function signInRetryDelayMs(retryAfterHeader: string | undefined): number {
	const seconds = Number(retryAfterHeader)
	if (!Number.isFinite(seconds) || seconds < 0) return 11_000
	return Math.min(seconds + 1, 15) * 1_000
}

function isUnverifiedSignIn(status: number, body: string): boolean {
	return status === 403 && /EMAIL_NOT_VERIFIED|email not verified/i.test(body)
}

// No sign-up fallback: Better Auth would create an unverified user, and a sign-up can't replace
// a password that is already stored.
async function authenticate(
	page: Page,
	account: TestAccount,
	role: TestRole
): Promise<SignInResult> {
	let detail = ""

	for (let attempt = 1; attempt <= 3; attempt++) {
		const api = await request.newContext({
			baseURL: AUTH_API,
			extraHTTPHeaders: { "Content-Type": "application/json", "Origin": WEB_ORIGIN },
		})

		const res = await api.post("sign-in/email", {
			data: { email: account.email, password: account.password },
		})

		if (res.ok()) {
			const { cookies } = await api.storageState()
			await page.context().addCookies(cookies)
			await api.dispose()
			e2eLog(`[e2e] sign-in/email 200 for ${account.email}`)
			return { ok: true, detail: "", account }
		}

		const status = res.status()
		const body = await res.text()
		const retryAfter = res.headers()["x-retry-after"]
		await api.dispose()

		if (isUnverifiedSignIn(status, body)) {
			return {
				ok: false,
				detail: `403 EMAIL_NOT_VERIFIED for ${account.email}. ${seedHintFor(role)}`,
				account,
			}
		}

		if (status === 401) {
			return {
				ok: false,
				detail: `401 for ${account.email}. ${seedHintFor(role)}`,
				account,
			}
		}

		detail = `${status} ${body}`
		if (status !== 429 || attempt === 3) break
		const waitMs = signInRetryDelayMs(retryAfter)
		e2eLog(
			`[e2e] sign-in/email 429 for ${account.email}; waiting ${waitMs}ms (x-retry-after=${retryAfter ?? "absent"}) before retry ${attempt}`
		)
		await page.waitForTimeout(waitMs)
	}

	return { ok: false, detail, account }
}

export async function signInAs(page: Page, role: TestRole): Promise<TestAccount> {
	const result = await authenticate(page, resolveAccount(role), role)
	expect(result.ok, `sign-in as ${role} (${result.account.email}) failed: ${result.detail}`).toBe(
		true
	)
	return result.account
}

export async function trySignInAs(page: Page, role: TestRole): Promise<boolean> {
	let account: TestAccount
	try {
		account = resolveAccount(role)
	} catch (error) {
		if (role === "admin" && error instanceof E2eAdminPasswordError) {
			const missing = missingAdminPasswordVariables()
			e2eLog(`trySignInAs("admin"): missing ${missing.join(" and ")}`)
			return false
		}
		throw error
	}
	return (await authenticate(page, account, role)).ok
}

export async function signOutCompletely(page: Page): Promise<void> {
	await page.context().clearCookies()
}

function signOutRetryDelayMs(retryAfterHeader: string | undefined): number {
	const seconds = Number(retryAfterHeader)
	if (!Number.isFinite(seconds) || seconds < 0) return 11_000
	// The API's credential rate-limit window is 60s.
	return Math.min(seconds + 1, 61) * 1_000
}

function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

// Sign-out shares the API's credential rate limit, so workers take turns.
async function withSignOutTurn<T>(body: () => Promise<T>): Promise<T> {
	const started = Date.now()
	fs.mkdirSync(path.dirname(SIGN_OUT_TURN), { recursive: true })

	for (;;) {
		try {
			fs.mkdirSync(SIGN_OUT_TURN)
			fs.writeFileSync(path.join(SIGN_OUT_TURN, "pid"), String(process.pid))
			break
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code
			if (code !== "EEXIST") throw error
			const pidFile = path.join(SIGN_OUT_TURN, "pid")
			const holder = Number(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, "utf8") : "")
			if (!processAlive(holder)) {
				fs.rmSync(SIGN_OUT_TURN, { recursive: true, force: true })
				continue
			}
			if (Date.now() - started > 150_000) {
				throw new Error("sign-out turn stayed locked for 150s")
			}
			await new Promise(resolve => setTimeout(resolve, 50))
		}
	}

	try {
		return await body()
	} finally {
		fs.rmSync(SIGN_OUT_TURN, { recursive: true, force: true })
	}
}

function sessionReadRetryDelayMs(retryAfterHeader: string | undefined): number {
	if (retryAfterHeader === undefined || retryAfterHeader.trim() === "") return 61_000
	const seconds = Number(retryAfterHeader)
	if (!Number.isFinite(seconds) || seconds < 0) return 61_000
	return Math.min(seconds + 1, 61) * 1_000
}

function ensureHarnessTimeout(ms: number): void {
	const info = test.info()
	if (info.timeout < ms) test.setTimeout(ms)
}

function readCooldownUntil(): number {
	try {
		const until = Number(fs.readFileSync(SESSION_READ_COOLDOWN, "utf8"))
		return Number.isFinite(until) ? until : 0
	} catch {
		return 0
	}
}

function pushSessionReadCooldown(waitMs: number): void {
	const until = Date.now() + waitMs
	if (until <= readCooldownUntil()) return
	fs.mkdirSync(path.dirname(SESSION_READ_COOLDOWN), { recursive: true })
	fs.writeFileSync(SESSION_READ_COOLDOWN, String(until))
}

async function waitOutSessionReadCooldown(): Promise<void> {
	for (;;) {
		const remaining = readCooldownUntil() - Date.now()
		if (remaining <= 0) return
		ensureHarnessTimeout(180_000)
		await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 250)))
	}
}

async function sessionReadDelayMs(page: Page): Promise<number | null> {
	const authApi = process.env.E2E_AUTH_API_URL
	if (!authApi) return null
	const cookies = await page.context().cookies()
	if (!cookies.some(cookie => cookie.name === "better-auth.session_token")) return null

	const base = authApi.endsWith("/") ? authApi : `${authApi}/`
	const response = await page.request.get(new URL("get-session", base).href, {
		failOnStatusCode: false,
	})
	if (response.status() === 429) return sessionReadRetryDelayMs(response.headers()["x-retry-after"])
	if (response.status() === 200) {
		const body = (await response.json().catch(() => null)) as { user?: unknown } | null
		if (body?.user) return 0
	}
	return null
}

type SessionRecoveryPage = Page & {
	__e2eSessionReadRecovery?: boolean
	__e2eSkipSessionRecovery?: boolean
}

// The server renders a rate-limited session read as signed out, so the route is opened again.
export function installSessionReadRecovery(page: Page): void {
	const tagged = page as SessionRecoveryPage
	if (tagged.__e2eSessionReadRecovery) return
	tagged.__e2eSessionReadRecovery = true

	const goto = page.goto.bind(page)
	const reload = page.reload.bind(page)

	async function looksSignedOut(requestedPath: string): Promise<boolean> {
		let landed = ""
		try {
			landed = new URL(page.url()).pathname
		} catch {
			landed = ""
		}
		if (requestedPath !== "/login" && landed === "/login") return true

		const logout = page.getByRole("button", { name: /logout/i })
		const login = page.getByRole("link", { name: /^login$/i })
		const unavailable = page.getByTestId("session-unavailable")
		const signal = await Promise.race([
			logout
				.waitFor({ state: "visible", timeout: 2_000 })
				.then(() => "in" as const)
				.catch(() => "unknown" as const),
			login
				.waitFor({ state: "visible", timeout: 2_000 })
				.then(() => "out" as const)
				.catch(() => "unknown" as const),
			unavailable
				.waitFor({ state: "visible", timeout: 2_000 })
				.then(() => "limited" as const)
				.catch(() => "unknown" as const),
		])
		return pageShowsFailedSessionRead({
			requestedPath,
			landedPath: landed,
			signal,
		})
	}

	async function maybeRepeat<T>(
		requestedPath: string,
		response: T,
		repeat: () => Promise<T>,
		requestedUrl: string
	): Promise<T> {
		if (tagged.__e2eSkipSessionRecovery) {
			tagged.__e2eSkipSessionRecovery = false
			return response
		}
		if (requestedPath === "/login") return response
		if (!(await looksSignedOut(requestedPath))) return response

		const waitMs = await sessionReadDelayMs(page)
		if (waitMs === null) return response
		if (waitMs > 0) {
			pushSessionReadCooldown(waitMs)
			ensureHarnessTimeout(180_000)
			e2eLog(`[e2e] get-session 429; waiting ${waitMs}ms (before repeating ${requestedUrl})`)
			await waitOutSessionReadCooldown()
		}
		return repeat()
	}

	page.goto = (async (url: string, options?: Parameters<Page["goto"]>[1]) => {
		await waitOutSessionReadCooldown()
		let requestedPath = ""
		try {
			requestedPath = new URL(url, page.url()).pathname
		} catch {
			requestedPath = ""
		}
		const response = await goto(url, options)
		return maybeRepeat(requestedPath, response, () => goto(url, options), url)
	}) as Page["goto"]

	page.reload = (async (options?: Parameters<Page["reload"]>[0]) => {
		await waitOutSessionReadCooldown()
		let requestedPath = ""
		let requestedUrl = ""
		try {
			const current = new URL(page.url())
			requestedPath = current.pathname
			requestedUrl = current.pathname + current.search
		} catch {
			requestedPath = ""
			requestedUrl = page.url()
		}
		const response = await reload(options)
		return maybeRepeat(requestedPath, response, () => reload(options), requestedUrl)
	}) as Page["reload"]
}

export async function signOutToLogin(page: Page): Promise<void> {
	ensureHarnessTimeout(180_000)
	const logout = page.getByRole("button", { name: /logout/i })
	if (!(await logout.isVisible())) {
		const waitMs = await sessionReadDelayMs(page)
		if (waitMs !== null) {
			if (waitMs > 0) {
				pushSessionReadCooldown(waitMs)
				e2eLog(`[e2e] get-session 429; waiting ${waitMs}ms before sign-out`)
				await waitOutSessionReadCooldown()
			}
			const tagged = page as SessionRecoveryPage
			tagged.__e2eSkipSessionRecovery = true
			await page.goto("/")
		}
	}

	await withSignOutTurn(async () => {
		for (let attempt = 1; attempt <= 3; attempt++) {
			const pending = page.waitForResponse(
				response => response.url().includes("/sign-out") && response.request().method() === "POST"
			)
			await page.getByRole("button", { name: /logout/i }).click()
			const response = await pending
			if (response.ok()) return

			const retryAfter = response.headers()["x-retry-after"]
			if (response.status() !== 429 || attempt === 3) break
			const waitMs = signOutRetryDelayMs(retryAfter)
			e2eLog(
				`[e2e] sign-out 429; waiting ${waitMs}ms (x-retry-after=${retryAfter ?? "absent"}) before retry ${attempt}`
			)
			await page.waitForTimeout(waitMs)
		}
	})

	await expect(page.getByRole("link", { name: /^login$/i })).toBeVisible()
}
