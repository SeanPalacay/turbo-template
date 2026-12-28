import { onlineManager } from "@tanstack/react-query"
import { cleanup, render, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { hashIdentity } from "@repo/contracts"

const disk = new Map<string, string>()
const warning = vi.fn()
const refresh = vi.fn()

vi.mock("idb-keyval", () => ({
	get: async (key: string) => disk.get(key),
	set: async (key: string, value: string) => void disk.set(key, value),
	del: async (key: string) => void disk.delete(key),
	keys: async () => [...disk.keys()],
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }))
vi.mock("sonner", () => ({ toast: { warning } }))
vi.mock("@tanstack/react-query-devtools", () => ({ ReactQueryDevtools: () => null }))
// The probe loop would overrule the connectivity each test sets.
vi.mock("@/features/pwa/lib/online-manager-bridge", () => ({ setupOnlineManagerBridge: vi.fn() }))

const { CacheIdentityStamp, QueryProvider } = await import("./provider")
const { PERSISTED_CACHE_BUSTER, persistedCacheKeyFor, readCacheIdentity, writeCacheIdentity } =
	await import("./cache-persistence")
const { isPersistedCacheRestoring } = await import("./persisted-cache-restore")
const { getQueryClient } = await import("./query-client")
const { dropForeignWrite } = await import("./paused-mutation-identity")
const { ApiError } = await import("@/core/lib/api-error")

const fetchMock = vi.fn()

/** What the page before the reload left in `owner`'s bucket. */
function leaveQueuedWrite(owner: string, queuedBy: string) {
	disk.set(
		persistedCacheKeyFor(hashIdentity(owner)),
		JSON.stringify({
			buster: PERSISTED_CACHE_BUSTER,
			timestamp: Date.now(),
			clientState: {
				queries: [],
				mutations: [
					{
						mutationKey: ["todos", "create"],
						state: {
							data: null,
							error: null,
							failureCount: 0,
							failureReason: null,
							isPaused: true,
							status: "pending",
							submittedAt: Date.now(),
							variables: {
								title: "queued",
								completed: false,
								idempotencyKey: "key-1",
								__identity: hashIdentity(queuedBy),
							},
						},
					},
				],
			},
		})
	)
}

async function openPageAs(userId: string) {
	render(
		<QueryProvider>
			<CacheIdentityStamp userId={userId} />
		</QueryProvider>
	)
	await waitFor(() => expect(isPersistedCacheRestoring()).toBe(false))
}

const queue = () => getQueryClient().getMutationCache().getAll()

beforeEach(() => {
	disk.clear()
	writeCacheIdentity(null)
	fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ id: 1 }))))
	vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
	cleanup()
	getQueryClient().clear()
	onlineManager.setOnline(true)
	vi.unstubAllGlobals()
	vi.clearAllMocks()
})

describe("reopening the app with a queued write", () => {
	it("restores and replays the current user's own write", async () => {
		leaveQueuedWrite("user-a", "user-a")

		await openPageAs("user-a")

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
		const init = fetchMock.mock.calls[0]?.[1] as RequestInit & { headers: Record<string, string> }
		expect(init.headers["Idempotency-Key"]).toBe("key-1")
		expect(JSON.parse(init.body as string)).toEqual({
			title: "queued",
			completed: false,
			identity: hashIdentity("user-a"),
		})
		expect(warning).not.toHaveBeenCalled()
	})

	it("drops another identity's restored write before anything is sent", async () => {
		leaveQueuedWrite("user-b", "user-a")

		await openPageAs("user-b")

		await waitFor(() => expect(warning).toHaveBeenCalledTimes(1))
		expect(queue()).toEqual([])
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it("keeps a restored write paused while still offline", async () => {
		leaveQueuedWrite("user-a", "user-a")
		onlineManager.setOnline(false)

		await openPageAs("user-a")

		expect(queue()).toHaveLength(1)
		expect(queue()[0]?.state.isPaused).toBe(true)
		expect(fetchMock).not.toHaveBeenCalled()
	})
})

describe("CacheIdentityStamp", () => {
	function queueWrite() {
		getQueryClient()
			.getMutationCache()
			.build(getQueryClient(), { mutationKey: ["todos", "create"] })
	}

	it("clears the queue when one signed-in user replaces another", () => {
		const page = render(<CacheIdentityStamp userId="user-a" />)
		queueWrite()

		page.rerender(<CacheIdentityStamp userId="user-b" />)

		expect(queue()).toEqual([])
		expect(readCacheIdentity()).toBe(hashIdentity("user-b"))
	})

	it("asks the server again who is signed in when a write is refused", async () => {
		render(<CacheIdentityStamp userId="user-a" />)

		await dropForeignWrite(
			Promise.reject(new ApiError(409, "refused", undefined, "IDENTITY_MISMATCH"))
		)

		expect(refresh).toHaveBeenCalledTimes(1)
	})

	it("keeps the queue when a visitor's identity becomes known", () => {
		writeCacheIdentity(null)
		const page = render(<CacheIdentityStamp userId={null} />)
		queueWrite()

		page.rerender(<CacheIdentityStamp userId="user-a" />)

		expect(queue()).toHaveLength(1)
	})
})
