"use client"

import * as React from "react"

import { useSubscription } from "@/core/hooks/use-subscription"
import { repeatEvery, withTimeout } from "@/core/lib/timing/timing"
import { env } from "@/env"

// The page CSP allows the API origin only when this raw variable is set. `env` has a default.
function isApiOriginConfigured(): boolean {
	// eslint-disable-next-line no-restricted-properties -- must match the CSP's raw env check
	const raw = process.env.NEXT_PUBLIC_API_BASE_URL
	return typeof raw === "string" && raw.trim() !== ""
}

function healthProbeUrl(): string {
	return `${env.NEXT_PUBLIC_API_BASE_URL}/${env.NEXT_PUBLIC_API_VERSION}/health`
}

// `navigator.onLine` is true on any network, even one that can't reach the API.
const listeners = new Set<(online: boolean) => void>()

// Starts true, so the first render matches the server's.
let currentOnline = true

export const PROBE_TIMEOUT_MS = 5000
export const PROBE_INTERVAL_MS = 15_000

let cancelled = false
let stopPolling: (() => void) | null = null
let handleProbe: (() => void) | null = null

function emit(online: boolean) {
	currentOnline = online
	for (const listener of listeners) listener(online)
}

function reportNavigatorOnline() {
	if (cancelled) return
	emit(typeof navigator === "undefined" ? true : navigator.onLine)
}

async function probe() {
	if (typeof navigator !== "undefined" && !navigator.onLine) {
		if (!cancelled) emit(false)
		return
	}

	try {
		// Not `no-cors`: Chromium cancels an opaque JSON response sent with `nosniff`.
		await withTimeout(
			signal =>
				fetch(`${healthProbeUrl()}?t=${Date.now()}`, {
					method: "GET",
					mode: "cors",
					credentials: "omit",
					cache: "no-store",
					signal,
				}),
			PROBE_TIMEOUT_MS
		)
		if (!cancelled) emit(true)
	} catch {
		if (!cancelled) emit(false)
	}
}

function startConnectivityLoop() {
	cancelled = false

	if (!isApiOriginConfigured()) {
		handleProbe = () => reportNavigatorOnline()
		handleProbe()
		window.addEventListener("online", handleProbe)
		window.addEventListener("offline", handleProbe)
		return
	}

	handleProbe = () => void probe()

	handleProbe()

	stopPolling = repeatEvery(PROBE_INTERVAL_MS, handleProbe)
	window.addEventListener("online", handleProbe)
	window.addEventListener("offline", handleProbe)
}

function stopConnectivityLoop() {
	cancelled = true

	if (stopPolling !== null) {
		stopPolling()
		stopPolling = null
	}

	if (handleProbe) {
		window.removeEventListener("online", handleProbe)
		window.removeEventListener("offline", handleProbe)
		handleProbe = null
	}
}

export function subscribeOnlineStatus(callback: (online: boolean) => void): () => void {
	listeners.add(callback)

	callback(currentOnline)

	if (listeners.size === 1) startConnectivityLoop()

	return () => {
		listeners.delete(callback)

		if (listeners.size === 0) stopConnectivityLoop()
	}
}

export function useOnlineStatus() {
	const [isOnline, setIsOnline] = React.useState<boolean>(true)

	useSubscription(() => subscribeOnlineStatus(setIsOnline))

	return isOnline
}
