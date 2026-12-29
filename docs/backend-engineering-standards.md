# Backend engineering standards

What we expect of backend changes, and where the details are. `backend-engineering-quality` has the workflow for agents. Rules marked **Enforced** in `.ruler/backend-rules.md` are checked by lint or tests and are not repeated here.

## Standards

- **Contract**: starts in `packages/contracts`. Additive by default; a breaking change names the clients it breaks and how they move. Flutter models are changed by hand.
- **Data**: what must always be true is a constraint in the database. Migrations are reviewed in their own commit, with a way back.
- **Access**: one marker per route, ownership and tenant in the query, 404 for someone else's row. Ending a session works on the next request; removing a role does too, except when clearing the cache fails or loses a race; then it takes up to 60 seconds.
- **Repeats and races**: written down for anything that creates, pays, reserves or sends. A lock or constraint closes the race, and a test fails without it.
- **Failure**: every call out has a time limit. The state after a crash is known, and something repairs it.
- **Speed**: measured before and after, under the same conditions.
- **Operation**: a failure can be found from a request id. No secrets or personal data in logs, traces or metric labels.

## Risk decides the effort

| Risk   | Examples                                                                                     | Needs                                                                            |
| ------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Low    | An optional field, a health check, a refactor under tests                                    | The normal checks                                                                |
| Medium | A new table, an endpoint with ownership, a cache                                             | The above, plus access and failure tests                                         |
| High   | Money, permissions, tenants, concurrency, migrations of tables with data, breaking contracts | The above, plus a brief before, the matching evidence, and an independent review |

## Words that need evidence

Don't write race-safe, secure, idempotent, faster, zero-downtime, production-ready or OWASP-compliant. Write what was run and what happened. Results are passed, failed, skipped, blocked or not applicable, and a skipped database test is not a pass.

## Known gaps

Facts about the template on 2026-12-25, not tasks to do on the side:

- `IdempotencyInterceptor` doesn't compare the input or the route, and the handler commits before the answer is stored. Fine for a double click; not for payments.
- While mail is down, resending a verification answers 500 for an existing unverified account and 200 for an unknown address, which reveals that the account exists.
- API routes accept form bodies as well as JSON. `SameSite=Lax` is their only protection against forged requests, and it doesn't cover sibling subdomains.
- A permission read that started before a role was removed can be cached after it, and the clear itself can fail. Either way the old answer lasts up to 60 seconds.
- These foreign keys have no usable index: `sessions.user_id`, `todos.author_id`, `tickets.author_id`, `user_roles.role_id` and `role_permissions.permission_id`.
- Scheduled cleanup runs on every instance. There is no queue and no outbox.
- No tenants and no row-level security.
- OpenTelemetry is off by default, and no service objectives are set.

## Decided: no filename suffix for per-request code

Checked on 2026-12-29: should code that runs on every request carry a suffix such as `*.hot.ts`, or sit in a `hot/` folder, with its own lint rules? No.

- **The names already say it.** This code is in `shared/guards/`, `shared/interceptors/`, `common/filters/` and `common/redis/`, except the request middleware in `config/` and `common/auth-body-limit.ts`. A lint rule can use those paths as they are.
- **The rules would find nothing.** Outside tests, `apps/backend/src` has no synchronous `fs` call and no `Promise.all` over a list of unknown length. One file in those folders holds a connection while other work runs: `IdempotencyInterceptor`, on a pool of its own. `database.client.spec.ts` fails if the pools are merged, and `idempotency-pool.spec.ts` runs the freeze itself where a test database is available.
- **The line is not clear.** Services and queries run on every request too, so the suffix would mark either most of the backend or an arbitrary part of it.

Look again when a second bug of this kind reaches `dev`, and start with a lint rule on the existing folders.

## Decisions for a project

Ask a person. Leave a question open rather than inventing an answer.

| Decision      | Question                                                              |
| ------------- | --------------------------------------------------------------------- |
| Objectives    | Which operations matter, how fast and how reliable, over what period? |
| Data          | What must never be lost, and how much time may a restore take?        |
| Tenants       | Are customers separated by row, by schema or by database?             |
| Compatibility | How long do old web tabs and mobile versions have to work?            |
| Money         | Which currencies, which rounding, and who reconciles?                 |
| Operation     | Who is told when it fails, and what may they change in production?    |

## Later

Comparing agents with and without these skills on fixed tasks, security scanners and mutation testing are separate, approved work.
