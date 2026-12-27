# PistonPost

PistonPost is a small social feed for sharing art, images, videos, jokes, and everyday posts with familiar people. It uses TanStack Start, React 19, shadcn/ui on Base UI, Bun, Effect, Drizzle, and Cloudflare.

The implementation roadmap is in [PLAN.md](./PLAN.md). Agents and contributors must read [AGENTS.md](./AGENTS.md) before changing the repository.

## Repository layout

PistonPost is one Bun package and one deployable Cloudflare Worker:

- `src`: application routes, components, server code, auth, domain logic, database code, email, and shared utilities.
- `src/components/ui`: shadcn/ui components and Base UI primitives.
- `wasm/image-sanitizer`: the Rust source for client and Worker image sanitization.
- `drizzle`: generated D1 migrations and Drizzle metadata.
- `tests`: shared browser and DOM test setup.
- `docs`: operator and architecture documentation.

The folders under `src` keep architectural concerns visible without creating separate workspace packages.

## Development

Install dependencies and start the application:

```bash
bun install
bun run dev
```

The Cloudflare Vite development server runs on port 3000. Add shadcn components from the repository root:

```bash
bunx --bun shadcn@latest add <component>
```

Run the complete local CI gate with:

```bash
bun run ci
```

Useful focused commands include:

```bash
bun run test:web
bun run typecheck:web
bun run cf:typegen
bun run db:check
bun run cf:dry-run
```

### Generate database schemas

If the Better Auth configuration changes, regenerate its Drizzle schema from the repository root:

```bash
bunx --bun auth@latest generate \
  --config ./auth-schema.config.ts \
  --output ./src/db/schema/auth.generated.ts \
  --yes
```

After any database schema change, create a named Drizzle migration:

```bash
bunx --bun drizzle-kit@latest generate --name <migration-name>
```

For a data backfill that a schema diff cannot create, generate a custom migration:

```bash
bunx --bun drizzle-kit@latest generate --custom --name <migration-name>
```

Edit only the SQL file that this command creates. Do not edit generated schema migrations or files in `drizzle/meta`.

The generated image sanitizer is checked in so normal Bun installs do not require Rust. After
changing `wasm/image-sanitizer`, install the `wasm32-unknown-unknown` Rust target and regenerate it:

```bash
rustup target add wasm32-unknown-unknown
bun run wasm:build
```

The Worker exposes a shallow `GET /health` endpoint. Anonymous public documents use `Cache-Control: no-cache` so browsers and Cloudflare revalidate HTML before using it. Authenticated, mutation, auth, admin, draft, preview, and unlisted responses stay private or `no-store`.

## Push notifications

Web Push uses one VAPID key pair per deployed environment. Generate a pair once:

```bash
bunx --bun web-push generate-vapid-keys --json
```

Put the public key in `VAPID_PUBLIC_KEY` for the relevant `cloudflare.config.ts` environment. Put the
private key in the ignored `.dev.vars` file as `VAPID_PRIVATE_KEY`; production uses a Secrets Store
secret with the same name. The two values must come from the same pair. Keep
`VAPID_SUBJECT=mailto:support@pistonmaster.net` unless the monitored contact address changes.

Push stays unavailable in the interface when the public key is blank. After changing a binding,
run `bun run cf:typegen`. The existing `JOBS` Queue handles push delivery, retries, and expired
subscription cleanup without another Worker.

## Updating the copied auth UI

[The component list](./auth-registry.json) records the registry items, local adapters and
optional copies. Dash imports the organization plugin even when organization activity is off.
Keep the plugin and its imports. The two-factor card belongs to this app. The auth plugin also
registers TypeScript types without a runtime import.

Run `bun run knip` after changing the list or importing a new feature. Keep the optional entry
points in `knip.json` and `preserve` in sync. A file under `preserve` does not enable a product
feature. The email templates intentionally expose named and default exports.

Use the [registry comparison](https://github.com/better-auth-ui/better-auth-ui/blob/main/CONTRIBUTING.md#compare-a-copied-installation)
from a Better Auth UI checkout before updating copies. Review the diff, run `bun run ci` and
run the sign-in and authoring browser tests with a fresh local database.

## Browser analytics

Post views and aggregate operational events use Cloudflare Analytics Engine. PistonPost also supports
PostHog page, product, and error analytics behind a cookie banner. The
tracked `.env.production` file enables PostHog in production builds with its public project token and
[managed reverse proxy](https://posthog.com/docs/advanced/proxy). Local development and tests leave
PostHog off, so they never send events to the production project. Use `.env.local` with your own
project when you need to test analytics locally. PostHog's `cookieless_mode: "on_reject"` captures nothing until the visitor
answers, uses cookies after an acceptance, and switches to cookieless capture after a decline. The
PostHog project must keep cookieless server hash mode enabled. Events carry anonymous route categories
without dynamic post IDs, usernames, tag names, page titles, referrers, or query strings. Custom
events go through the typed catalog in `src/lib/integrations/analytics-events.ts`. Update
`.env.production` and redeploy when either public value changes.

The browser disables page-leave and performance capture. Do not infer exit rates from
missing leave events. For a blocked post, compare `post_submission_attempted` with
`post_submission_failed` and `post_created`. The failure event records the stage and a
fixed reason such as `tags_missing` or `upload`. It never includes the entered text or an
error message. Count distinct visitors as well as attempts.

Production builds upload source maps to PistonPost's EU PostHog project (`225703`).
Set `POSTHOG_PERSONAL_API_KEY` as a secret in the GitHub `production` environment.
Use a separate personal API key with error tracking write and organization read access.
The build removes source maps after upload and uses the commit SHA as the release version.
This key stays in the build environment and is never a Worker binding or browser variable.
Local and pull-request builds skip uploads when the key is absent.
To upload from a local build, set `POSTHOG_PERSONAL_API_KEY` in the command environment.

See [Cloudflare resource provisioning](./docs/cloudflare-resources.md) before creating staging or production resources.
The [email compliance controls](./docs/email-compliance.md) document records message classification,
unsubscribe behavior, sender configuration, key rotation, and the live mailbox verification runbook.

Production releases use the `Deploy production` GitHub Actions workflow. It runs after CI succeeds
for a push to `main` and deploys the commit that CI tested. The workflow loads non-secret deployment
configuration from `.env.production`, reads the Cloudflare API token and PostHog upload key from the
protected GitHub environment, builds the Worker with the production environment selected, applies
D1 migrations, deploys the Worker, and runs smoke tests. Complete the provisioning and backup guides
before merging the first change that should reach production.

## Installed app and sharing

PistonPost offers installation help in the sidebar. The browser decides whether to show its
native install prompt. The manifest includes desktop and mobile screenshots captured with local
test content. Push notifications remain a separate opt-in.

- The service worker registers without notification permission. Push subscription setup waits
  for an active worker. The production URL stays `/push-sw.js` so existing subscriptions keep
  their registration.
- `vite-plugin-pwa` builds the custom worker with `injectManifest` and handles browser registration.
  Precache injection is disabled to preserve the offline-only cache policy. Worker updates do not
  reload open pages. The root route links the existing `public/manifest.json`.
- Offline navigation shows a generic fallback. Only its HTML, CSS, and script are cached. Feeds,
  private pages, API responses, and media are not saved by the service worker.
- Supported installed apps show an unnumbered activity badge when push arrives with no visible
  PistonPost window. Returning to the app or opening the notification clears it. This does not
  represent unread notifications.
- Native sharing sends post links or an individual image. Copy-link controls remain available.
  Image sharing has a prepare step followed by a separate share tap to preserve user activation.
- Installed share targets accept text, HTTP(S) links, and JPEG, PNG, GIF, WebP, or AVIF images.
  Desktop file handlers use the same image intake where supported. Each share is limited to
  20 images, 15 MB per image, and 50 MB total. The regular composer retains its 150-image limit.
- Incoming content stays in IndexedDB until the user adds or discards it, with at most three
  pending shares and a one-hour expiry. Anonymous shares survive sign-in and then belong to
  that account. The composer sanitizes images before upload. Importing never posts or uploads.
- Text and post details autosave locally and remain recoverable for seven days after the last
  save, separately from server drafts. Recovery requires the same account. Files and upload
  progress are not restored.
  Signing out or changing accounts clears previous account data. Expiry cleanup runs on access;
  browser eviction or clearing site data can remove drafts sooner.

These are progressive enhancements. Browser and OS support differs, especially for badges,
share targets, and desktop file handling. No background posting, background upload queue,
periodic sync, protocol handler, or offline feed replication is implemented.

Run `bun run test:e2e tests/e2e/pwa.spec.ts` for offline and incoming-share checks. The authoring
suite covers draft recovery and confirmed image intake. Test native OS share menus, installation,
push badges, and file associations on actual installed apps before release.

References: [MDN PWA reference](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Reference),
[Badging API](https://developer.mozilla.org/en-US/docs/Web/API/Badging_API),
[Web Share API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Share_API),
[share targets](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target),
and [file handlers](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/file_handlers).

## Cloudflare CLI migration

`cloudflare.config.ts` owns the Worker configuration.

Local D1 commands use a stable development UUID and keep their state in `.cloudflare/state/`.
The development UUID differs from the legacy database name. Existing checkouts
need a local database copy before the first run with the new configuration.

## Contributing and support

Read [the contribution guide](CONTRIBUTING.md) for development and review.
Use [the support guide](SUPPORT.md) for questions and issue routing.
