# Matif — AletCloud deployment copy

This is an isolated AletCloud-oriented copy of the Matif application. It keeps the
existing React/Vite frontend, Supabase-backed API handlers, authentication,
role checks, RPC allowlist, and R2 presigned-upload flow. It does **not** connect
to or modify the original GitHub repository.

## Runtime architecture

- Vite builds the browser application into `dist/`.
- The API handlers originally deployed as Vercel Edge Functions are bundled by
  esbuild into `server-dist/` and executed by a persistent Node.js server.
- The Node server serves the SPA and routes `/api/*` requests to the existing
  TypeScript API handlers.
- The server listens on `0.0.0.0` and uses the `PORT` environment variable
  supplied by the hosting platform (default: `3000` for local testing).

## AletCloud settings

Use a Node.js application/runtime (not static-site hosting).

| Setting | Value |
|---|---|
| Node version | 20.11 or newer (Node 22 recommended) |
| Install command | `npm ci` |
| Build command | `npm run build` |
| Start command | `npm start` |
| Port | use the platform-provided `PORT` |
| Bind address | `0.0.0.0` |

If the AletCloud project asks for a health-check path, use `/api/health`.

## Required environment variables

Set these in the AletCloud application environment settings. Do not commit real
values into `.env`, `.env.example`, or source files.

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL, e.g. `https://YOUR_REF.supabase.co` |
| `SUPABASE_ANON_KEY` | Supabase publishable/anon key used for user-scoped requests |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only service role key used for login and narrowly scoped admin operations |
| `SESSION_SECRET` | Random secret of at least 32 bytes used for session/CSRF signing |

Optional:
- `ALLOWED_ORIGIN`: additional comma-separated browser origins. Same-origin
  requests are already validated automatically.
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`: shared rate limiting
  across multiple app instances. Without these, rate limits are in-memory and
  per process.

Generate a session secret locally with:
`openssl rand -base64 48`

**Never** use a `VITE_` prefix for the server-side variables above. Vite embeds
`VITE_*` values in the public browser bundle.

## Supabase prerequisites

This app expects its existing Supabase database schema, migrations, Auth users,
and RPC functions to exist. The source tree contains the SQL migrations under
`supabase/migrations/` and the `r2-storage` / `push-notification` Edge Functions
under `supabase/functions/`.

Before testing the AletCloud deployment:

1. Confirm the Supabase project is active and the database migrations have been
   applied. The migration directory in this copy contains 118 SQL migration
   files; apply them in their intended order using the Supabase CLI or your
   established Supabase migration workflow.
2. Confirm the Supabase Auth configuration and user accounts are present.
3. Deploy the `r2-storage` Supabase Edge Function if student photos/documents
   are required. Configure its R2 credentials as Supabase Function secrets,
   not AletCloud frontend variables.
4. If push notifications are required, deploy/configure the `push-notification`
   Edge Function and the VAPID/push database settings.
5. Configure the Supabase Auth email/redirect settings for the AletCloud
   application domain if your Auth flow uses them.

This copy does not migrate or alter any live Supabase database. The code still
uses the existing project only when the correct environment variables are
configured.

## Local run

```bash
cp .env.example .env
# Fill in the four required server-side variables in .env.
npm ci
npm run build
npm start
```

Open `http://localhost:3000`. Check `http://localhost:3000/api/health` for
server configuration and database migration diagnostics.

## Important limitations / validation status

- This is a deployment adapter, not a database migration. Supabase schema,
  demo/production users, RLS policies, RPCs, R2 bucket, and Edge Functions are
  external prerequisites.
- `npm run build` compiles both the Vite frontend and the Node API server.
- The app has not been tested against your live Supabase project or deployed
  on AletCloud from this environment. Complete the deployment and smoke tests
  before using it with real school data.
- Do not deploy this copy with placeholder environment values.
