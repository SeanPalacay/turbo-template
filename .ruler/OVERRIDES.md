# Vendored skill overrides

- **Not enforceable** — Translate upstream commands to this workspace's package manager with the table below. The translation depends on the working directory and whether the binary is already installed.
- **Not enforceable** — Follow the repo's `.ruler/*.md` guidance whenever a vendored skill conflicts with it. Resolving a conflict needs review.
- **Enforced** — Vendored files stay unchanged: `scripts/vendored-skills.test.mjs`.

| Upstream example | Workspace command |
| --- | --- |
| `npm install` | `pnpm install` |
| `npm ci` | `pnpm install --frozen-lockfile` |
| `npm install <dependency>` | `pnpm add <dependency>` (use `-F @repo/<name>` for a workspace) |
| `npm test` or `npm run <script>` | `pnpm test` or `pnpm <script>` |
| `npm test -- --coverage` | `pnpm test:cov` |
| `npm run lint -- --fix` | `pnpm lint:fix` |
| `npm test <path>` | Run the workspace's test runner directly, for example `pnpm -F @repo/web exec vitest run <path>` or `pnpm -F @repo/backend exec jest --runTestsByPath <path>`. Use paths relative to the workspace. |
| `npm audit` | `pnpm audit` |
| `npm run <script> --workspace <name>` | `pnpm -F @repo/<name> <script>` |
| `npx <tool>` | `pnpm dlx <tool>` for a one-off binary or `pnpm exec <tool>` for an installed binary |

## Frontend design skills

- **Not enforceable** — `frontend-design-quality` decides which skill to load. Selection depends on the task.

### `impeccable`

- **Enforced** — Run it with `node scripts/impeccable.mjs <command>`, never with the launcher its pages name. `scripts/impeccable.mjs` runs from the repository root, stays offline, and refuses `install`, `update`, `link`, `hooks on`, `live`, `generate`, `overdrive` and signing in. In a Claude Code session started in the root, `scripts/agent-guard.mjs` also refuses the launcher itself.
- **Enforced** — Telemetry, update checks and edit hooks are off in `.impeccable/config.json`: `scripts/vendored-skills.test.mjs`.
- **Enforced** — `docs/PRODUCT.md` and `docs/DESIGN.md` can't go to the root: `apps/web/features/tickets/repo-hygiene.test.ts`.
- **Not enforceable** — Create those two files only in a project built from this template, from facts a person confirmed. Otherwise continue from the code.
- **Not enforceable** — Name the app, with a path from the root: `context --target apps/web/app/<route>/page.tsx`. The right file depends on the task.
- **Not enforceable** — The first run downloads its engine. If that is not allowed, read the context files directly, and say that the engine checks did not run.
- **Not enforceable** — Follow the `generate` and `overdrive` pages only when the user asks for them. Reading a page can't be blocked.

### `ui-ux-pro-max`

- **Enforced** — Claude Code asks a person before `--persist` or `--force`: `scripts/agent-guard.mjs`. With another agent, ask first.
- **Not enforceable** — Run `python3 .claude/skills/ui-ux-pro-max/scripts/search.py "<query>" --domain <domain>` from the root. If Python 3 is missing, say so; don't install it.
- **Not enforceable** — Results are suggestions. Don't adopt a generated palette without approval. Its step "REQUIRED for new pages" does not apply here.
- **Not enforceable** — Skip its GSAP presets and any advice to add a package. Whether a package is needed is a person's decision.

### Other design skills

- **Enforced** — Claude Code asks a person before `playwright-cli attach` takes over an open browser, and refuses `state-save` outside `.artifacts/`: `scripts/agent-guard.mjs`. With another agent, do the same.
- **Not enforceable** — `playwright-cli`: write `pnpm -s -F @repo/e2e-web exec playwright-cli`. Don't install it globally. A global install leaves nothing in the repository to check.
- **Not enforceable** — `vercel-composition-patterns`: keep direct imports and existing component boundaries. React Compiler is on. Boundaries depend on the component.
- **Not enforceable** — `frontend-design`: use it for a new concept, never to restyle an existing brand. Which of the two it is needs judgment.

## Motion skills

- **Not enforceable** — `creative-motion` decides which of these to load. Selection depends on the task.

### GSAP skills (`gsap-*`)

- **Enforced** — Only `apps/web/core/motion/` imports GSAP. ScrollSmoother, `scrollerProxy`, `normalizeScroll`, GSDevTools, `markers` and stopping every ScrollTrigger are ruled out: `apps/web/test/gsap.test.ts`.
- **Enforced** — Their samples that use `useEffect` don't apply to `features/` or `app/`: `tooling/eslint/effects.mjs`.
- **Enforced** — Only the web app has the packages: `scripts/ruler-rules.test.mjs`.
- **Not enforceable** — Don't run their `npm install`, which is right in other folders. Updating GSAP needs approval and the steps in `docs/motion-standards.md`.
- **Not enforceable** — They recommend GSAP for any animation. Here CSS comes first; `creative-motion` says when GSAP is worth it, which depends on the scene.
- **Not enforceable** — Stop only what the scene created. What a scene owns depends on its code.
- **Not enforceable** — Skip links to `gsap-frameworks`: this is React only, and following a link leaves no trace.

### Emil Kowalski's skills

- **Enforced** — Only a person starts `review-animations`, by typing `/review-animations`: `scripts/vendored-skills.test.mjs` keeps the setting that Claude Code obeys.
- **Not enforceable** — Don't read its files to imitate it, and don't use the `execute` variant of `improve-animations`, which opens them. Use `motion-browser-review`. Reading a file can't be told apart from imitating it.
- **Enforced** — `improve-animations` can't add `plans/` or `animation-plans/`: `apps/web/features/tickets/repo-hygiene.test.ts`. Report in the conversation.
- **Not enforceable** — `find-animation-opportunities` only proposes. `remove-animations` edits code, so list what it would remove first, unless the user asked for the removal.
- **Enforced** — Motion and Radix can't be installed: `scripts/ruler-rules.test.mjs`.
- **Not enforceable** — Translate examples that use Motion, Radix, Vaul or a Tailwind config to CSS, `core/components/ui` and the tokens in `globals.css`. The translation depends on the example.
- **Not enforceable** — `pick-ui-library`, `animate-expo` and other skills they mention are not installed. Where one says to stop and read `pick-ui-library`, use the existing shadcn primitives. Which one fits depends on the design.
- **Not enforceable** — Duration limits apply to interface feedback, not to scroll-linked scenes. Which one it is depends on the design.

## Mobile skills

- **Not enforceable** — `mobile-design-quality` decides which skill to load for `apps/mobile`. These rules apply when a shared skill is used on Flutter.

### Shared skills on Flutter

- **Not enforceable** — `impeccable`: name a Dart file, as in `context --target apps/mobile/lib/<path>.dart`. It recognizes Flutter and loads its iOS and Android references.
- **Not enforceable** — `impeccable`: use its design principles, `ios.md`, `android.md`, `adapt.native.md` and `audit.native.md`. Their SwiftUI, Compose and SF Symbols advice describes intent; translate it to Flutter widgets.
- **Not enforceable** — `impeccable`: `detect`, `shot` and its browser tools read web pages. Don't run them on Flutter, and say that those checks did not run. The same commands are right for the web app.
- **Not enforceable** — `ui-ux-pro-max`: add `--stack flutter`. Its `ux` results mix web and mobile, so translate or drop web advice.

### Flutter skills

- **Enforced** — `provider`, `bloc`, `http`, `flutter_driver` and `material_ui` can't be added or imported: `apps/mobile/test/architecture_rules_test.dart`.
- **Not enforceable** — Translate guides that use those packages to Riverpod, Dio, `integration_test` and Flutter's own Material library.
- **Not enforceable** — `flutter-fix-layout-issues` mentions MCP tools. They are not installed; read the exception from `flutter test` or `flutter run`.
- **Not enforceable** — Its `SizedBox` fix for unbounded height must not fix the height of text. Check the result at 2x text size.

## Backend skills

- **Not enforceable** — `backend-engineering-quality` decides which skill to load. Selection depends on the task.
- **Not enforceable** — What this repository already decided stays: pnpm, NestJS 11, oRPC with Zod, Drizzle used directly, Better Auth, ownership and access markers, immediate session revocation, the Redis failure modes in `redis-caching`, and Pino, OpenTelemetry and Sentry. Changing one is a person's decision.
- **Not enforceable** — Dependencies, migrations and anything in production need a person's approval.

### `supabase-postgres-best-practices`

- **Enforced** — The Supabase packages can't be added, and a migration can't hold `create extension`, `grant`, `create policy`, a session-wide `set` or `create index concurrently`: `scripts/ruler-rules.test.mjs`. `database-engineering` says how to build an index on a large table.
- **Enforced** — Source files can't use `alter system`, `pg_reload_conf` or a session-level lock (`pg_advisory_lock`): `scripts/ruler-rules.test.mjs`. Use `pg_advisory_xact_lock`.
- **Not enforceable** — Never run its server-setting, `grant` or session-wide `set` examples by hand, where no check sees them: server settings belong to whoever runs the database, and a session setting stays on a pooled connection. `SET LOCAL` inside a transaction is fine.
- **Not enforceable** — Use it for PostgreSQL, not for the Supabase platform: no CLI, MCP server, Auth, Storage, Realtime, `pgmq` or `pg_cron`.
- **Not enforceable** — Its description says to load it before any database change. Here `database-engineering` comes first and names the files to open.
- **Not enforceable** — It writes raw SQL. Change tables in `packages/db/src/schema.ts` and queries in Drizzle, and use its SQL to understand or check them.
- **Not enforceable** — Skip its row-level security pages, which use Supabase roles and `auth.uid()`. This database has no row-level security; access is checked in the query.
- **Not enforceable** — Its speed-ups and pool or memory formulas are illustrations. Measure here before repeating a number. PgBouncer advice applies only if a project adds one.
- **Not enforceable** — Its payment example calls the provider and then updates the row. `backend-reliability` says what happens when the process dies in between.

### `property-based-testing`

- **Enforced** — `fast-check` stays in `packages/contracts` and `packages/e2e-web`: `scripts/ruler-rules.test.mjs`. Adding it elsewhere needs approval.
- **Not enforceable** — Translate its Python samples: `assume()` is `fc.pre()`, `@example` is the `examples` option, `max_examples` is `numRuns`. `packages/contracts/src/testing/` shows the local style.
- **Not enforceable** — Skip smart contracts, Echidna, Medusa and the evals its README describes. Those evals were not copied.
- **Not enforceable** — Its header has `effort: low`, which some agents apply while it is loaded. Reason about money or permission rules at your normal effort.
- **Not enforceable** — It is CC BY-SA 4.0. Don't paste its text into our skills, docs or code comments. Recognizing copied text needs review.

### Other backend skills

- **Enforced** — `lockDb` stays a pool of its own: `apps/backend/src/common/database/database.client.spec.ts`. `code-review-and-quality` asks for one pool per process; here there are three on purpose.
- **Enforced** — TypeORM, Prisma, Passport and `@nestjs/drizzle` can't be added: `scripts/ruler-rules.test.mjs`.
- **Not enforceable** — Translate the idea of guides that use those, DTO classes, REST decorators, GraphQL or NestJS 12, and don't add a package for it. NestJS brings some of those packages as peers, so their presence proves nothing.
