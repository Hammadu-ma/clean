# Cloudflare deployment (Workers + static assets)

`worker/index.ts` routes `/api/*` to the existing handlers in `api/` (unchanged); everything else is served from `dist/` with SPA fallback. Vercel and the Node server still work as before.

## Deploy
```
npm install
npx wrangler login
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put SESSION_SECRET      # 32+ random bytes
npm run cf:deploy
```
Optional secrets: `ALLOWED_ORIGIN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`.
Or connect the repo in Workers Builds with build command `npm run build:cf` and deploy command `npx wrangler deploy`.

Local: `npm run cf:dev` (put secrets in a `.dev.vars` file, which is git-ignored by `.env.*` rules only if you name it `.env.*`; do not commit it).
