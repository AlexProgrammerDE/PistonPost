# Repository Guidelines

## Required Lefthook setup

- Use Lefthook as the default Git hook manager for this repository.
- Before other project work, install the dependencies needed by the hooks.
- From the repository root, run `bunx --no-install lefthook install`.
- Run `bunx --no-install lefthook validate` and `bunx --no-install lefthook check-install` successfully.
- Make sure that Git's effective hook directory contains executable Lefthook hooks, including every configured commit hook.
- If hooks are missing, outdated, disabled, or fail installation checks, refuse all other project work.
- While blocked, only perform the setup and diagnostics needed to install and verify the hooks.
- Never bypass hooks with `--no-verify`, `-n`, environment variables, or configuration changes.
- Pre-commit runs Oxfmt, Oxlint, TypeScript, and rustfmt for relevant changes.
- Pre-push runs Clippy for changes to the image sanitizer or its Rust toolchain configuration.
- Pre-push runs cargo-deny 0.20.2 when the sanitizer's Cargo manifest, lockfile, or root `deny.toml` changes.
- Commit-msg checks the first line for a Conventional Commit or a supported Git-generated prefix.
- Let the hooks finish and fix failures before committing or pushing.

## Start here

Read PLAN.md before making changes. It is the source of truth for scope, architecture, phase order, acceptance criteria, and remaining work.

When implementing the plan:

- Work from the first incomplete phase unless the user gives a narrower task.
- Mark completed checklist items in PLAN.md only after their exit criteria pass.
- Keep the repository usable at the end of every phase.
- Verify current upstream documentation before relying on beta or Cloudflare-specific APIs.
- Do not silently expand product scope. Record meaningful deviations in PLAN.md.
- Preserve unrelated user changes in a dirty worktree.

## Repository structure

The repository is one Bun package with one deployable Cloudflare Worker:

- src/: the TanStack Start application and its internal architecture boundaries.
- src/auth/: Better Auth server factory, client, and authorization helpers.
- src/components/ui/: shadcn/ui components, Base UI primitives, and shared UI composition.
- src/db/: D1 Drizzle schema, database factory, and repositories.
- src/domain/: product schemas, policies, service contracts, and shared domain types.
- src/email/: React Email templates and Cloudflare email transport.
- drizzle/: generated migrations and Drizzle metadata.
- PLAN.md: the executable rewrite and migration plan.
- AGENTS.md: repository-wide contributor and agent rules.
- CLAUDE.md: Claude entrypoint that imports this file.

Do not recreate workspace packages for internal modules. Keep Cloudflare runtime bindings and request handling in src/server and src/routes. Keep src/components/ui free of PistonPost domain behavior.

## Development commands

Install dependencies once from the repository root:

```bash
bun install
```

Main commands:

- bun run dev: start the TanStack Start development server.
- bun run build: build the production Worker.
- bun run check: run Oxfmt verification, Oxlint, TypeScript, and tests.
- bun run lint:effect: run the type-aware Effect pass with `.oxlint-effect.json`. It must report zero findings, including warnings. `bun run lint` runs it too.
- bun run fix: apply Oxc formatting and lint fixes.
- bun run test: run all tests.
- bun run test:web: run the unit and integration test group without Playwright.
- bun run test:prepare-db: apply generated migrations to the local browser-test database.
- bun run typecheck:web: check the application TypeScript configuration.
- bun run ci: run the complete local CI gate.

Run commands from the repository root. The root package owns Vite, the `cf` CLI, Drizzle, shadcn, and tests.

Browser tests use the local state in `.cloudflare/state`.
Run automated browser verification in a fresh CI checkout or an isolated source copy with its own disposable state.
Do not apply test migrations to pre-existing user state. Run `test:prepare-db` only in the disposable copy.

## Package management and generated files

- Use Bun only. Do not add npm, pnpm, or Yarn lockfiles.
- Use bunx --bun for one-off package CLIs.
- Run `cf` under Node. It cannot load `cloudflare.config.ts` under Bun, so do not pass `--bun` to it.
- Keep bun.lock committed.
- Keep one root dependency graph. Do not add workspace-only package manifests or another task orchestrator.
- Generated route trees, Worker types, Better Auth schemas, and Drizzle migration artifacts must be created by their owning tools.
- A custom Drizzle SQL file is editable only after `drizzle-kit generate --custom` creates it.
- Never hand-edit generated files to make a check pass.

## TypeScript and React

- Use strict TypeScript. Avoid any, unsafe casts, and non-null assertions unless the boundary is proven and documented.
- React components use PascalCase filenames and exports.
- Hooks and utilities use kebab-case filenames.
- Prefer named exports for reusable code.
- Keep server-only modules visibly separated and never import them into client bundles.
- Parse untrusted data at the boundary with Effect Schema or the owning library schema.
- Model domain states with discriminated unions instead of loosely related booleans.
- Prefer composition over boolean-prop-heavy components.
- Use React 19 APIs when they solve the actual state or scheduling problem.
- Use useActionState and useFormStatus for server-action-style forms when TanStack Form is not the better fit.
- Use useOptimistic for reaction, comment, and reorder experiences that have a clear rollback path.
- Use useTransition or startTransition for non-urgent navigation and filter updates.
- Use useDeferredValue for expensive feed or table filtering.
- Use useEffectEvent for event bridges that need fresh state without resubscribing.
- Use useSyncExternalStore for external stores.
- Use Activity only when hidden UI must preserve state and reduce work.
- Do not add memo, useMemo, or useCallback without a measured or structurally clear reason.

## Effect runtime

- Compose fallible application workflows with native Effect programs and specific error channels. Keep pure helpers and framework rendering direct.
- Use `runRequestEffect` at TanStack server-function boundaries. Programs inherit the request cancellation signal. Map failures to the existing public error contract.
- Use `bindingOperation` for SDK and D1 operations that cannot cancel an executing call. Wait for the call to settle before cleanup.
- Protect a submitted mutation and its durable settlement from interruption. Keep lookups interruptible before submission. Do not add automatic mutation retries.
- Supply reusable services through `Context.Service` and `Layer`. Compose Effects inside programs. Run them at HTTP, SDK, Queue, scheduled-job, or Workflow-step boundaries.
- Preserve Cloudflare Workflow step names, checkpoints, and retry policies. Effect owns the work inside each step.
- Settle outbox work with the claiming attempt. A stale attempt cannot release or complete a successor's claim.

## TanStack conventions

- TanStack Router owns route definitions, validation, loaders, pending states, and route-level errors.
- TanStack Query owns server-state caching, invalidation, optimistic updates, and mutation status. Do not mirror query data into local state.
- TanStack Form owns complex product forms and validation. Keep schemas reusable between client and server.
- TanStack Table v9 is beta. Pin its exact version and update it deliberately.
- Build shared table features once in a focused table module. Do not duplicate sorting, filtering, selection, pagination, or column-visibility state across screens.
- Keep table state in the v9 atom/store model expected by the installed version.
- Use stable row IDs from domain records.
- Test row expansion, selection, pagination, URL state, and mutation invalidation at the shared table boundary.

## UI and design

The design direction is a content-first social feed: casual, warm, and slightly mischievous without trying to look cute. Use the generated Maia preset, a quiet warm canvas, coral as the main accent, yellow sparingly, Outfit typography, and Lucide icons. Let colorful posts provide most of the personality. Avoid corporate publishing language, industrial motifs, furry mascots, forced slang, generic dashboard card grids, decorative gradients, glass effects, oversized marketing headings, and excessive rounded containers.

- Use plain social language in the interface. Prefer post, posted, latest, comments, and visibility over publish, transmission, archive, story, or delivery when speaking to users.
- Do not place a marketing hero above the public feed. Show the content first.
- Treat large image collections as normal art and meme dumps. Feed previews should reveal several images, and detail pages should make the full collection easy to browse.
- Keep the PistonPost wordmark simple and lowercase in the interface. Do not add literal piston, paw, or mascot imagery.

- Use shadcn/ui components idiomatically before writing custom primitives.
- This project uses Base UI, not Radix. Use render props where Base UI expects them and do not use asChild.
- Add components through the shadcn CLI from the repository root so they land in src/components/ui.
- Inspect shadcn component docs and examples before composing unfamiliar components.
- Edit `src/components/ui` freely. Turn a repeated pattern into a variant or prop instead of a call-site restyle. Change an existing default only on purpose, and check its other consumers.
- Treat the Better Auth UI components in src/components/auth as upstream-owned. Do not modify them to fix application issues. Fix those issues in app-owned consumer code.
- Use semantic Tailwind tokens such as bg-background and text-muted-foreground.
- Use gap-* utilities. Never use space-* utilities.
- Use the shared cn utility for conditional class names.
- Do not manually set icon width or height inside controls that already style icons.
- Use Lucide icons through direct `lucide-react` imports. Do not add an icon barrel or another general icon library.
- Use Field, FieldGroup, FieldLabel, FieldDescription, and FieldError for forms.
- Use full Card composition when a card is semantically appropriate.
- Use Sonner for transient notifications, Skeleton for loading placeholders, Empty for empty states, Alert for actionable errors, and Dialog or AlertDialog for confirmations.
- Dialog, Sheet, and Drawer content must have accessible titles and descriptions.
- Every input needs an associated label.
- Icon-only controls need accessible names and tooltips where the meaning is not obvious.
- Keep focus indicators visible and respect reduced motion.
- Do not use array indexes as React keys.
- Use generateN(count) for identity-safe skeleton sequences:

```ts
export function generateN(count: number) {
  return Array.from({ length: Math.max(0, Math.floor(count)) }, (_, index) => index + 1)
}
```

## UI lint policy

`@shadcn/lint` and `eslint-plugin-better-tailwindcss` enforce these rules through Oxlint:

- Prefer component variants, sizes, and composition over `className` restyles of shadcn components.
- Do not use arbitrary variants such as `[&]:gap-0` or `[&>li]:border-b`, or the `!` important modifier. They usually fight a primitive's default and break when it changes.
- Use theme tokens instead of raw colors or arbitrary values. Add a token to `src/styles/globals.css` when a value repeats.
- Every lint exception needs a comment with its reason, next to the override, contract, or allow entry.
- `scripts/ui-lint-policy.test.ts` records the size of the shadcn exception lists. The counts may only go down. When you remove an exception, lower its baseline in the same change.

## Better Auth

- Use Better Auth with the Drizzle adapter and D1.
- Reuse the Better Auth UI architecture proven in EnderDash through @better-auth-ui/core and @better-auth-ui/react, adapted to this Base UI project.
- Do not copy EnderDash organizations, subscriptions, API keys, OAuth provider, or Minecraft-specific behavior.
- Do not use Better Auth active organizations. PistonPost has no organization domain.
- Do not re-add the upstream API key, OAuth provider, or agent auth UI folders or their src/lib/auth plugin wrappers. They were deleted because PistonPost excludes those features.
- Create the auth instance from request-scoped Cloudflare bindings. Do not capture request bindings in module-global mutable state.
- Keep authorization separate from authentication. Domain services must still check ownership, role, visibility, and moderation policy.
- Use short-lived encrypted cookie cache only after tests prove revocation and role changes behave correctly.
- Keep auth, session, and API responses private and no-store.
- Protect sign-in, sign-up, password reset, magic-link, OTP, and sensitive mutation endpoints with Turnstile and rate limits.
- Never log tokens, secrets, email message bodies, session cookies, or full IP addresses.

## Cloudflare runtime

- The root TanStack Start application is the only production Worker unless PLAN.md is explicitly changed.
- Keep cloudflare.config.ts valid and generate binding types after every binding change.
- Use a current compatibility date and nodejs_compat only where dependencies require it.
- Copy EnderDash configuration patterns selectively. Do not copy account IDs, resource IDs, secrets, hostnames, or irrelevant bindings.
- Use D1 for relational data, R2 for original files, Cloudflare Images for image transformation and delivery, and Cloudflare Stream for video.
- Use Queues for durable asynchronous work and Workflows for multi-step, resumable operations.
- Use Workers Cache only for explicitly public responses. Authenticated, personalized, mutation, preview, draft, and unlisted responses must not be publicly cached.
- Prefer Secrets Store bindings for production secrets. Use local development variables only in ignored files.
- Validate upload size, MIME type, extension, dimensions, ownership, and state on the server.
- Never expose write-capable storage credentials to the browser.
- Apply rate limits at both broad request and sensitive action boundaries.
- Keep analytics free of message content, email addresses, tokens, and other direct personal data.

## Database and Drizzle

- D1 and SQLite constraints are the production truth. Do not design against PostgreSQL-only behavior.
- Define schema in src/db/schema first.
- Never edit generated schema migration SQL or files in drizzle/meta/.
- Generate migrations from the repository root:

```bash
bunx --bun drizzle-kit generate --name <migration-name>
```

- If a migration needs a data backfill, create a custom migration from the repository root:

```bash
bunx --bun drizzle-kit generate --custom --name <migration-name>
```

- Edit only the custom SQL file that this command creates.
- Test custom migrations against a populated SQLite database before deployment.
- Commit generated migration artifacts exactly as Drizzle produces them.
- Add foreign keys, unique constraints, check constraints, and indexes intentionally.
- Use transactions for domain changes that must be atomic.
- Use cursor pagination for feeds and large tables.
- Avoid unbounded joins and N+1 queries.
- Keep the retained legacy migration tables intact until their state is deliberately removed through the schema and generated Drizzle migration flow.

## Testing

- New behavior should include targeted unit or integration tests when practical.
- Test domain policy separately from UI.
- Test D1 repositories against a real SQLite-compatible test database, not mocked query builders.
- Test Better Auth request scoping, session behavior, email dispatch, captcha failures, and authorization boundaries.
- Test upload initiation, completion, validation, orphan cleanup, and unauthorized access.
- Test public, unlisted, draft, deleted, and moderated visibility separately.
- Use Playwright for critical journeys: sign in, create each post type, edit, react, comment, manage settings, moderate, and sign out.
- A phase is not complete until its listed exit criteria pass.

## Git and commits

- Never create a branch unless the user explicitly asks.
- Use Conventional Commit messages in the form type(scope): subject.
- Prefer feat, fix, docs, refactor, test, chore, ci, build, and perf.
- Keep the subject concise and imperative.
- Keep commits focused and stage only intended files.
- Never bypass hooks.
- Never use -n or any other option to skip Lefthook or Git hooks.
- Wait for hooks to finish and fix failures at their source.
- Do not rewrite or discard user changes.

## Documentation

- Keep PLAN.md current as phases land.
- Update README.md when setup or top-level commands change.
- Document binding names and required secret names, but never secret values or Cloudflare resource IDs.
- Use natural, direct language. Do not use em dashes.
- Prefer short paragraphs, descriptive links, fenced commands, and compact tables.
- Record architectural decisions that future agents might otherwise reverse accidentally.

## React conventions

- Keep page structure, headings, navigation, labels, and independent content mounted while data loads.
- Show skeletons only for unresolved values, rows, and permission-dependent actions. Do not block a page on its slowest query.

## shadcn/ui

- For shadcn/ui work, use the `shadcn` skill and component documentation.

## Design skills

- For visual design work, use `frontend-design`.

## Cloudflare tooling

- Use `cf` for direct Cloudflare CLI commands. Prefer existing package scripts for project workflows.
- For new Cloudflare configuration, prefer `cloudflare.config.ts`. Preserve existing configuration formats during unrelated work.

## Analytics consent

- Ask for consent only for tracking that stores an identifier in the visitor's browser, such as a cookie, local storage, or session storage.
- Load cookieless analytics, such as Ahrefs Web Analytics and Cloudflare Web Analytics, on every page for every visitor. Do not put them behind the consent banner or leave them off some pages.
- Keep tracking that stores an identifier, such as PostHog with persistence, behind consent. When the visitor declines, stop it and delete what it stored.
- Keep the privacy policy, cookie policy, and consent banner text in line with this rule.
- Local development and tests must never call production endpoints. Put production analytics and telemetry settings, such as PostHog and the Better Auth identify URL, only in `.env.production`. Code must skip a service when its setting is missing.
- End-to-end tests import `test` from `tests/e2e/fixtures/production-hosts.ts`, which fails a test that requests a production host.
