---
models:
  - apps/backend/src/common/rbac/rbac.module.ts
  - apps/backend/src/common/rbac/rbac.service.ts
  - packages/auth/src/account-deletion.ts
  - packages/auth/src/config.ts
---

# Admin grant and removal model

`AdminGrants.tla` models concurrent requests that grant or remove the Admin role,
or delete the caller's own account, on PostgreSQL at READ COMMITTED. The
`role-lock` configuration is the design in
`apps/backend/src/common/rbac/rbac.service.ts`. It checks a design. It does not
read the TypeScript, so a code change does not change the result.

```bash
docs/specs/admin-grants/check.sh
```

It needs Docker. It downloads TLC 1.8.0 and compares every configuration with the
result expected below. CI runs it when this folder changes
(`.github/workflows/spec-model.yml`).

The TLA+ project replaces the file of its 1.8.0 release with every change it merges,
often several times a month, so expect the pinned checksum to stop matching. Then
copy the new one from the
[release page](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) into
`check.sh` and run it again. The results must stay the same.

## Invariants

| Name | Meaning |
|---|---|
| `AtLeastOneAdmin` | At least one account holds Admin. |
| `NonAdminNeverGrants` | A grant commits only if its actor was Admin when checked. |
| `GrantorStillAdmin` | The actor still holds Admin when the grant commits. |

## Designs and results

Two accounts, one role, two or three concurrent requests.

| Configuration | Design | Result |
|---|---|---|
| `role-lock` | **Current code**: lock the Admin role row, then read; delete the account before the lock ends | All three invariants hold (3 requests) |
| `role-lock-delete-after` | The same lock, but the account is deleted after it ends | **`AtLeastOneAdmin` violated** |
| `broken-count-outside` | Count without a lock, outside the transaction | **`AtLeastOneAdmin` violated** (the deliberate bug) |
| `row-lock-two-callers` | Previous code: lock the membership rows | `AtLeastOneAdmin` and `NonAdminNeverGrants` hold |
| `row-lock-grant-check` | Previous code | `NonAdminNeverGrants` holds (3 requests) |
| `row-lock-three-callers` | Previous code | **`AtLeastOneAdmin` violated** |
| `row-lock-stale-grantor` | Previous code | **`GrantorStillAdmin` violated** |

Only the `role-lock` configurations include account deletion.

`NonAdminNeverGrants` holds in every design, because all of them share the same
actor check. It fails only if that check is removed. `GrantorStillAdmin` is the
one that tells the grant designs apart.

Under READ COMMITTED a count inside the transaction is no protection by itself.
Without a lock it behaves like a count outside it.

## Findings

All three were found in the previous code. The tests are in
`apps/backend/src/common/rbac/privilege-guards.spec.ts` and
`apps/backend/test/account-deletion.e2e-spec.ts`.

**Finding 1 (fixed).** **Zero Admins was reachable with three concurrent requests.**
`SELECT … FOR UPDATE` on the membership rows only sees rows that existed when the
statement started. Start with one Admin, A. All three requests are made by A.

1. Request 3 (remove Admin from B) starts its locking read and sees only A.
2. Request 1 grants Admin to B and commits.
3. Request 2 removes Admin from A, counts two holders, and commits.
4. Request 3 gets its lock. A's row is gone and B's row is invisible to this
   statement, so the guard sees no holders and no reason to refuse.
5. Request 3's `DELETE` is a new statement. It removes B. No Admin is left.

Test: "keeps an Admin when a removal's locking read started before the target was
granted". It holds request 3 inside its locking statement, after the snapshot.

**Finding 2 (fixed).** **A grant could commit after its actor lost Admin**, because
`holdsAdmin` read without a lock. Test: "makes a removal wait for a grant the
removed Admin is still making".

**Finding 3 (fixed).** **The last Admin could delete their own account, with no
concurrency at all.** `user_roles.user_id` cascades on delete, and nothing
checked first. Test: "refuses the last Admin, keeps the account and records the
refusal".

**Fix:** every Admin grant, Admin removal and account deletion first runs
`SELECT … FOR UPDATE` on the Admin row in `roles`, and reads memberships,
including `holdsAdmin`, in a later statement.

Better Auth deletes a user in a separate statement after its `beforeDelete` hook,
when a lock taken in the hook is already gone. Two Admins could then both pass the
check and both leave (`role-lock-delete-after`). So the hook deletes the account
itself, inside the locked transaction.

## Not modeled

Role deletion or rename, the audit log, the permission cache, and the order in
which PostgreSQL takes several row locks (a deadlock aborts one request, which
changes nothing).

Also observed while reading the code: removing the Admin role needs
`users:manage` but not Admin, so a non-Admin can remove Admin from others.

