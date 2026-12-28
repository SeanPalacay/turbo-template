import * as React from "react"
import {
	focusManager,
	onlineManager,
	QueryClientProvider,
	type QueryClient,
} from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { hashIdentity } from "@repo/contracts"

import { writeCacheIdentity } from "@/services/tanstack-query/cache-persistence"
import { createQueryClient } from "@/services/tanstack-query/query-client"

import {
	registerTodosMutationDefaults,
	todosKeys,
	useCreateTodoMutation,
	useDeleteTodoMutation,
	useTodoReplayErrors,
	useToggleTodoMutation,
	type TodoUi,
} from "./todos.hooks"

// The real query library and the real hooks. Only the network is replaced.

type Sent = { method: string; body: Record<string, unknown>; key: string | undefined }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const created = () => json(200, { id: 1, title: "queued", completed: false })
const mismatch = () =>
	json(409, { defined: true, code: "IDENTITY_MISMATCH", status: 409, message: "refused" })

let client: QueryClient
let sent: Sent[]
let respond: () => Response
let consoleError: ReturnType<typeof vi.spyOn>

const existing: TodoUi = {
	id: 7,
	title: "existing",
	completed: false,
	authorId: "user-a",
	createdAt: new Date(0),
	updatedAt: new Date(0),
}

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true })
	writeCacheIdentity(null)
	writeCacheIdentity("user-a")
	sent = []
	respond = created
	vi.stubGlobal(
		"fetch",
		vi.fn((_url: string, init: RequestInit) => {
			sent.push({
				method: init.method ?? "GET",
				body: JSON.parse((init.body as string | undefined) ?? "{}") as Record<string, unknown>,
				key: (init.headers as Record<string, string>)["Idempotency-Key"],
			})
			return Promise.resolve(respond())
		})
	)
	consoleError = vi.spyOn(console, "error")
	client = createQueryClient()
	registerTodosMutationDefaults(client)
})

afterEach(() => {
	client.clear()
	onlineManager.setOnline(true)
	focusManager.setFocused(undefined)
	vi.useRealTimers()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

function renderQueue() {
	const wrapper = ({ children }: { children: React.ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	)
	return renderHook(
		() => ({
			create: useCreateTodoMutation(),
			toggle: useToggleTodoMutation(),
			remove: useDeleteTodoMutation(),
			banner: useTodoReplayErrors(),
		}),
		{ wrapper }
	)
}

const queue = () => client.getMutationCache().getAll()
const paused = () => queue().filter(mutation => mutation.state.isPaused)

/** Fails the first attempt, then hides the tab before the retry is due. */
async function pauseBetweenRetries(result: ReturnType<typeof renderQueue>["result"]) {
	respond = () => json(503, { message: "unavailable" })
	act(() => result.current.create.mutate({ title: "queued", completed: false }))
	await waitFor(() => expect(sent).toHaveLength(1))
	focusManager.setFocused(false)
	await act(() => vi.advanceTimersByTimeAsync(5_000))
	expect(paused()).toHaveLength(1)
	expect(sent).toHaveLength(1)
}

describe("queued todo writes", () => {
	it("pauses a write made offline and sends nothing", async () => {
		const { result } = renderQueue()
		onlineManager.setOnline(false)

		act(() => result.current.create.mutate({ title: "queued", completed: false }))

		await waitFor(() => expect(paused()).toHaveLength(1))
		expect(client.getQueryData<TodoUi[]>(todosKeys.all)).toMatchObject([{ title: "queued" }])
		expect(sent).toEqual([])
	})

	it("pauses between retries while the tab is hidden", async () => {
		const { result } = renderQueue()
		await pauseBetweenRetries(result)
	})

	it("resumes in the same page on focus, with the stamp of who queued it", async () => {
		const { result } = renderQueue()
		await pauseBetweenRetries(result)

		// Another tab signed B in. This page still holds A's write.
		window.localStorage.setItem("turbo-template-cache-identity", hashIdentity("user-b"))
		respond = created
		act(() => focusManager.setFocused(true))

		await waitFor(() => expect(queue()[0]?.state.status).toBe("success"))
		expect(sent).toHaveLength(2)
		expect(sent[1]?.body.identity).toBe(hashIdentity("user-a"))
		expect(sent[1]?.key).toBe(sent[0]?.key)
	})

	it("resumes in the same page on reconnect", async () => {
		const { result } = renderQueue()
		onlineManager.setOnline(false)
		act(() => result.current.create.mutate({ title: "queued", completed: false }))
		await waitFor(() => expect(paused()).toHaveLength(1))

		act(() => onlineManager.setOnline(true))

		await waitFor(() => expect(queue()[0]?.state.status).toBe("success"))
		expect(sent).toHaveLength(1)
	})

	it("rolls back and shows the banner when a write fails", async () => {
		client.setQueryData<TodoUi[]>(todosKeys.all, [existing])
		const { result } = renderQueue()
		respond = () => json(403, { message: "Not allowed" })

		act(() => result.current.remove.mutate(existing.id))

		await waitFor(() => expect(result.current.banner.hasErrors).toBe(true))
		expect(client.getQueryData(todosKeys.all)).toEqual([existing])
		expect(sent).toHaveLength(1)
	})
})

describe("the identity stamp", () => {
	const writes = {
		create: (hooks: ReturnType<typeof renderQueue>["result"]) =>
			hooks.current.create.mutate({ title: "queued", completed: false }),
		update: (hooks: ReturnType<typeof renderQueue>["result"]) =>
			hooks.current.toggle.mutate({ id: 7, title: "existing", completed: true }),
		delete: (hooks: ReturnType<typeof renderQueue>["result"]) => hooks.current.remove.mutate(7),
	}
	const operations = Object.keys(writes) as (keyof typeof writes)[]

	it.each(operations)("travels with a %s", async operation => {
		const { result } = renderQueue()
		act(() => writes[operation](result))

		await waitFor(() => expect(sent).toHaveLength(1))
		expect(sent[0]?.body.identity).toBe(hashIdentity("user-a"))
	})

	it.each(operations)("drops a refused %s without a retry, banner or log", async operation => {
		client.setQueryData<TodoUi[]>(todosKeys.all, [existing])
		const invalidate = vi.spyOn(client, "invalidateQueries")
		const { result } = renderQueue()
		respond = mismatch

		act(() => writes[operation](result))
		await waitFor(() => expect(sent).toHaveLength(1))
		await act(() => vi.advanceTimersByTimeAsync(60_000))

		expect(sent).toHaveLength(1)
		expect(paused()).toEqual([])
		expect(result.current.banner.hasErrors).toBe(false)
		expect(result.current.create.isError).toBe(false)
		expect(result.current.toggle.error).toBeNull()
		expect(result.current.remove.error).toBeNull()
		expect(consoleError).not.toHaveBeenCalled()
		// The list on screen may still show the refused write, so it is read again.
		expect(invalidate).toHaveBeenCalledWith({ queryKey: todosKeys.all })
	})

	it("still reports any other conflict", async () => {
		const { result } = renderQueue()
		respond = () => json(409, { code: "CONFLICT", message: "Taken" })

		act(() => writes.create(result))
		await waitFor(() => expect(sent).toHaveLength(1))
		await act(() => vi.advanceTimersByTimeAsync(60_000))

		expect(result.current.banner.message).toBe("Taken")
	})

	it.each([
		["signs out", null],
		["shows a page of someone else", hashIdentity("user-b")],
	])("stays this tab's own when another tab %s", async (_name, stored) => {
		const { result } = renderQueue()
		if (stored) window.localStorage.setItem("turbo-template-cache-identity", stored)
		else window.localStorage.clear()

		act(() => writes.create(result))

		await waitFor(() => expect(sent).toHaveLength(1))
		expect(sent[0]?.body.identity).toBe(hashIdentity("user-a"))
	})

	it("is left out when the page does not know who is signed in", async () => {
		// Sending a placeholder would get every write refused.
		writeCacheIdentity(null)
		const { result } = renderQueue()

		act(() => writes.create(result))

		await waitFor(() => expect(sent).toHaveLength(1))
		expect(sent[0]?.body).not.toHaveProperty("identity")
	})

	it("is left out of a write queued before stamping existed", async () => {
		const mutation = client.getMutationCache().build(client, { mutationKey: ["todos", "create"] })
		await act(() => mutation.execute({ title: "old", completed: false, idempotencyKey: "k" }))

		expect(sent[0]?.body).toEqual({ title: "old", completed: false })
	})
})
