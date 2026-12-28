---------------------------- MODULE AdminGrants ----------------------------
(***************************************************************************)
(* Granting and removing the Admin role, and deleting one's own account,   *)
(* under concurrent requests.                                              *)
(*                                                                         *)
(* The role_lock design mirrors                                            *)
(* apps/backend/src/common/rbac/rbac.service.ts on PostgreSQL at           *)
(* READ COMMITTED. Every caller is assumed to hold users:manage.           *)
(* A membership is a row <<user, version>>. A re-grant after a removal is  *)
(* a new row, so a statement that started earlier does not see it.         *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Users,    \* accounts
    Callers,  \* concurrent requests, positive integers
    Design,   \* "count_outside_tx", "row_lock" or "role_lock"
    Ops,      \* subset of {"grant", "remove", "delete"}
    Deletion  \* "in_lock" or "after_lock": when a delete removes the account

NoCaller == 0

VARIABLES
    rows,        \* committed Admin memberships
    accounts,    \* accounts that still exist
    pc,          \* step of each request
    op, actor, target,
    seen,        \* rows a request has read (for a grant: what its check saw)
    rowLocks,    \* rows locked, per request
    roleLock,    \* holder of the lock on the Admin role row
    badGrant,    \* a grant committed although its check saw a non-Admin actor
    staleGrant   \* a grant committed after its actor stopped being Admin

vars == <<rows, accounts, pc, op, actor, target, seen, rowLocks, roleLock,
          badGrant, staleGrant>>

Holders(set) == {r[1] : r \in set}

Init ==
    /\ \E initial \in (SUBSET Users) \ {{}} : rows = {<<u, 0>> : u \in initial}
    /\ accounts = Users
    /\ pc = [c \in Callers |-> "start"]
    /\ op \in [Callers -> Ops]
    /\ actor \in [Callers -> Users]
    /\ target \in [Callers -> Users]
    /\ \A c \in Callers : op[c] = "delete" => target[c] = actor[c]
    /\ seen = [c \in Callers |-> {}]
    /\ rowLocks = [c \in Callers |-> {}]
    /\ roleLock = NoCaller
    /\ badGrant = FALSE
    /\ staleGrant = FALSE

Goto(c, step) == pc' = [pc EXCEPT ![c] = step]

LockedByOthers(c) == UNION {rowLocks[d] : d \in Callers \ {c}}

(* COMMIT or ROLLBACK drops every lock the request holds. *)
Finish(c) ==
    /\ Goto(c, "done")
    /\ rowLocks' = [rowLocks EXCEPT ![c] = {}]
    /\ roleLock' = IF roleLock = c THEN NoCaller ELSE roleLock

(* role_lock only: lock the Admin role row before reading anything else. *)
LockRole(c) ==
    /\ Design = "role_lock"
    /\ pc[c] = "start"
    /\ roleLock = NoCaller
    /\ roleLock' = c
    /\ Goto(c, "read")
    /\ UNCHANGED <<rows, accounts, op, actor, target, seen, rowLocks, badGrant, staleGrant>>

(* holdsAdmin(actor): a plain SELECT. *)
CheckActor(c) ==
    /\ op[c] = "grant"
    /\ pc[c] = IF Design = "role_lock" THEN "read" ELSE "start"
    /\ seen' = [seen EXCEPT ![c] = rows]
    /\ IF actor[c] \in Holders(rows)
       THEN /\ Goto(c, "write")
            /\ UNCHANGED <<rowLocks, roleLock>>
       ELSE Finish(c)
    /\ UNCHANGED <<rows, accounts, op, actor, target, badGrant, staleGrant>>

(* INSERT ... ON CONFLICT DO NOTHING, then COMMIT. A grant to an account *)
(* that is gone fails and changes nothing.                               *)
CommitGrant(c) ==
    /\ op[c] = "grant"
    /\ pc[c] = "write"
    /\ rows' = IF target[c] \in Holders(rows) \/ target[c] \notin accounts
               THEN rows
               ELSE rows \cup {<<target[c], c>>}
    /\ badGrant' = (badGrant \/ actor[c] \notin Holders(seen[c]))
    /\ staleGrant' = (staleGrant \/ actor[c] \notin Holders(rows))
    /\ Finish(c)
    /\ UNCHANGED <<accounts, op, actor, target, seen>>

(* count_outside_tx: the count is read without any lock. *)
CountUnlocked(c) ==
    /\ Design = "count_outside_tx"
    /\ op[c] = "remove"
    /\ pc[c] = "start"
    /\ seen' = [seen EXCEPT ![c] = rows]
    /\ Goto(c, "write")
    /\ UNCHANGED <<rows, accounts, op, actor, target, rowLocks, roleLock, badGrant, staleGrant>>

(* role_lock: a new statement after the lock, so it sees every commit. *)
CountAfterRoleLock(c) ==
    /\ Design = "role_lock"
    /\ op[c] \in {"remove", "delete"}
    /\ pc[c] = "read"
    /\ seen' = [seen EXCEPT ![c] = rows]
    /\ Goto(c, "write")
    /\ UNCHANGED <<rows, accounts, op, actor, target, rowLocks, roleLock, badGrant, staleGrant>>

(* row_lock: SELECT ... FOR UPDATE takes its snapshot when it starts ... *)
StartLockingSelect(c) ==
    /\ Design = "row_lock"
    /\ op[c] = "remove"
    /\ pc[c] = "start"
    /\ seen' = [seen EXCEPT ![c] = rows]
    /\ Goto(c, "lock")
    /\ UNCHANGED <<rows, accounts, op, actor, target, rowLocks, roleLock, badGrant, staleGrant>>

(* ... and locks later: rows deleted meanwhile drop out, new rows never    *)
(* appear. A wait that would deadlock is an abort, which changes nothing.  *)
AcquireRowLocks(c) ==
    /\ pc[c] = "lock"
    /\ (seen[c] \cap rows) \cap LockedByOthers(c) = {}
    /\ rowLocks' = [rowLocks EXCEPT ![c] = seen[c] \cap rows]
    /\ seen' = [seen EXCEPT ![c] = seen[c] \cap rows]
    /\ Goto(c, "write")
    /\ UNCHANGED <<rows, accounts, op, actor, target, roleLock, badGrant, staleGrant>>

(* The last-Admin guard, then DELETE (a new statement), then COMMIT. *)
(* A delete with "after_lock" only commits its guard here.            *)
CommitRemove(c) ==
    /\ op[c] \in {"remove", "delete"}
    /\ pc[c] = "write"
    /\ LET refused == target[c] \in Holders(seen[c]) /\ Cardinality(seen[c]) <= 1
           doomed == {r \in rows : r[1] = target[c]}
           later == op[c] = "delete" /\ Deletion = "after_lock"
       IN /\ IF refused \/ later
             THEN UNCHANGED <<rows, accounts>>
             ELSE /\ doomed \cap LockedByOthers(c) = {}
                  /\ rows' = rows \ doomed
                  /\ accounts' = IF op[c] = "delete"
                                 THEN accounts \ {target[c]}
                                 ELSE accounts
          /\ IF later /\ ~refused
             THEN /\ Goto(c, "delete")
                  /\ rowLocks' = [rowLocks EXCEPT ![c] = {}]
                  /\ roleLock' = IF roleLock = c THEN NoCaller ELSE roleLock
             ELSE Finish(c)
    /\ UNCHANGED <<op, actor, target, seen, badGrant, staleGrant>>

(* after_lock: the account goes in a later transaction, and its         *)
(* memberships cascade.                                                 *)
DeleteAfterLock(c) ==
    /\ pc[c] = "delete"
    /\ rows' = {r \in rows : r[1] # target[c]}
    /\ accounts' = accounts \ {target[c]}
    /\ Finish(c)
    /\ UNCHANGED <<op, actor, target, seen, badGrant, staleGrant>>

Next ==
    \E c \in Callers :
        \/ LockRole(c)
        \/ CheckActor(c)
        \/ CommitGrant(c)
        \/ CountUnlocked(c)
        \/ CountAfterRoleLock(c)
        \/ StartLockingSelect(c)
        \/ AcquireRowLocks(c)
        \/ CommitRemove(c)
        \/ DeleteAfterLock(c)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ rows \subseteq (Users \X (Callers \cup {0}))
    /\ roleLock \in Callers \cup {NoCaller}
    /\ accounts \subseteq Users

AtLeastOneAdmin == Holders(rows) # {}

(* No grant commits unless its actor was Admin when it was checked. *)
NonAdminNeverGrants == ~badGrant

(* Stronger: the actor is still Admin when the grant commits. *)
GrantorStillAdmin == ~staleGrant
=============================================================================
