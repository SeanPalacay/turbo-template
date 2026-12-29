---
models:
  - apps/backend/src/modules/v1/examples/todos/todos.controller.ts
  - apps/web/features/auth/api/session.hooks.ts
  - apps/web/features/todos/api/todos.hooks.ts
  - apps/web/services/tanstack-query/cache-identity.tsx
  - apps/web/services/tanstack-query/cache-persistence.ts
  - apps/web/services/tanstack-query/paused-mutation-identity.ts
  - apps/web/services/tanstack-query/persisted-cache-restore.ts
  - apps/web/services/tanstack-query/provider.tsx
  - apps/web/services/tanstack-query/query-client.ts
  - packages/contracts/src/common/identity-stamp.ts
  - packages/contracts/src/modules/v1/examples/todos/todos.contract.ts
---

# Offline and paused todo writes

The life of a queued write, as implemented in `apps/web`. A write is paused when
the client is offline, or when a retry is due while the tab is hidden.

```mermaid
stateDiagram-v2
    [*] --> Stamped: T1 mutate
    Stamped --> Sending: T2 online
    Stamped --> Paused: T3 offline
    Sending --> Paused: T4 retry blocked
    Paused --> Sending: T5 focus or reconnect
    Paused --> OnDisk: T6 persist
    OnDisk --> Restored: T7 reload
    Restored --> Discarded: T8 other identity
    Restored --> Sending: T9 same or no identity
    Restored --> Paused: T13 reload while offline
    Stamped --> Purged: T14 user changes in this tab
    Paused --> Purged: T14 user changes in this tab
    Sending --> Done: T10 success
    Sending --> Failed: T11 error
    Sending --> Discarded: T15 refused by the server
    Stamped --> Purged: T12 sign-out
    Paused --> Purged: T12 sign-out
    OnDisk --> Purged: T12 sign-out
    Discarded --> [*]
    Done --> [*]
    Failed --> [*]
    Purged --> [*]
```

## Transitions

Paths are under `apps/web/` unless they start with `packages/` or `apps/`. A quoted string
is a test name. `pnpm test` fails when a row names no test, or one that does not exist.

| ID | Transition | Code | Test |
|---|---|---|---|
| T1 | Stamped with the identity | `stampIdentity` in `services/tanstack-query/paused-mutation-identity.ts` | "records who queued the mutation", "stamps the hashed identity, never the raw user id" |
| T2 | Sent while online | `registerTodosMutationDefaults` in `features/todos/api/todos.hooks.ts` | Browser only, in `packages/e2e-web/tests/authenticated.spec.ts`: "can create, complete, and delete a todo", "keeps its list, its alerts and a clean console" |
| T3 | Paused while offline | TanStack Query | "pauses a write made offline and sends nothing" |
| T4 | Paused between retries | TanStack Query, `retryUnlessAuth` | "pauses between retries while the tab is hidden" |
| T5 | Resumed in the same page | TanStack `QueryClient.mount` | "resumes in the same page on focus, with the stamp of who queued it", "resumes in the same page on reconnect" |
| T6 | Written to the identity's bucket | `shouldDehydrateMutation`, `createIdentityScopedStorage` | "keeps paused mutations in the shared persist options", "writes under a key that includes the current identity" |
| T7 | Restored after a reload | `QueryProvider` in `services/tanstack-query/provider.tsx` | "restores and replays the current user's own write", "does not hand user A's snapshot to user B" |
| T8 | Another identity's write dropped | `discardForeignPausedMutations` | "drops another identity's restored write before anything is sent", "removes another identity's queued writes and reports the count" |
| T9 | Own write replayed | `resumePausedMutations` in `onSuccess` | "restores and replays the current user's own write", "accepts a mutation queued by the current user" |
| T10 | Success | `onSettled` | Browser only, as T2, and "created todo persists after reload" |
| T11 | Failure: rollback and banner | `handleTodoMutationError`, `useTodoReplayErrors` | "rolls back and shows the banner when a write fails" |
| T12 | Sign-out clears memory, then disk | `useSignOutMutation`, `purgePersistedCache` | "clears memory, then disk, then navigates", "queryClient.clear() empties the mutation cache too", "deletes every cache bucket, including one left by a crashed session", "sign-out purges every persisted cache entry from IndexedDB" |
| T13 | Stays paused after an offline reload | `resumePausedMutations` | "keeps a restored write paused while still offline" |
| T14 | Cleared when one signed-in user replaces another in a layout that stays mounted | `CacheIdentityStamp` | "clears the queue when one signed-in user replaces another" |
| T15 | Another identity's write refused | `TodosController` in `apps/backend`, `dropForeignWrite` in `services/tanstack-query/paused-mutation-identity.ts` | "drops a refused %s without a retry, banner or log", "refuses another identity's %s and changes nothing", "is saved for no one, and the next user sees no error", "stays this tab's own when another tab %s", "asks the server again who is signed in when a write is refused" |

Not drawn because no code does it:

- **Sign-out or sign-in in another tab** does not clear or re-check this tab's queue. The server refuses
  what it then sends (T15). The open tab also keeps saving its user's list to disk,
  in that user's own bucket.
- **Session expiry** does not purge. The replay fails with 401 and shows a banner.
- **A request already in flight** at sign-out is not cancelled by clearing the cache.

## Findings

**Finding 1 (fixed).** **A queued write could be sent as another user.** The browser checks
identity only after a restore from disk (T8). A page that stays loaded resumes
through T5. Fixed in #140.

1. A adds a todo, the request fails, and A switches tab before the retry.
2. In the second tab A signs out and B signs in.
3. A's tab is shown again. The write is sent with B's cookie, and was saved as B's.

The server now decides (T15). Each write carries the stamp of who queued it, and
the backend refuses one that is not the session user's with `IDENTITY_MISMATCH`.
The client drops it without a retry or a banner, reads the list again, and
renders the page again as the current user. The stamp is the user this tab's
page was rendered for, so another tab signing in or out does not change it. A
check in the browser is not enough: it knows who the page was rendered for, or
before that the last user stored in this browser, but not whose cookie the
request will carry.

Two limits. Someone who changes todos on a page still open as the previous user
loses, without a message, what they change until the page has rendered again.
That is normally one write. And a tab still running code from before the fix sends no stamp until it reloads.

Chrome writes its own console line for every 4xx response, this one included. A
page cannot prevent that. The app logs nothing.

**Finding 3 (accepted).** **Unstamped writes are replayed as the current user**
by design, to keep writes queued before stamping existed. Recorded 2026-12-23.
A write made on a page that does not know who is signed in is sent without a
stamp and treated the same way. Number 2 is retired.

**Finding 4 (open).** **The previous user's list stays in memory after a new
layout mounts.** `CacheIdentityStamp` writes the identity while rendering, and
its effect then compares that value with itself, so only a layout that stays
mounted clears the cache. When A's session expires and B signs in in the same
tab, B can see A's todos until they are read again. A queued write is still
refused (T15).

## Decisions

| Artifact | Decision | Reason |
|---|---|---|
| TLA+ model | Run `check.sh` in CI when the model changes. | It checks a design and cannot see a code change. A concurrency test guards the code. |
| Statechart and table | Check the table in `pnpm test`. | Every transition names a test, and a renamed test must not leave a dead name here. |
| Front matter | Each page lists the code it describes. | A pull request that changes the code but not the page gets a comment. It does not fail. |
| Diagram format | Plain Mermaid. No XState, no pstack. | Renders on GitHub with no dependency. XState would mean restating logic that TanStack Query owns. pstack's statechart skill starts from a TLA+ or Lean model, and this flow has none. |

Change this page when the replay, persistence or sign-out code changes.
