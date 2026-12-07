/**
 * Cloudflare Workers entry point.
 *
 * The existing handlers in `api/` are already web-standard
 * `(Request) => Response` functions, so they run here unchanged. This file is
 * only the router: /api/* goes to the handlers, everything else is served by
 * the static-assets binding (the Vite `dist/` build, with SPA fallback).
 *
 * Secrets/vars are exposed to `process.env` by the
 * `nodejs_compat_populate_process_env` flag in wrangler.jsonc, which is what
 * api/_lib/env.ts reads.
 */

type ApiHandler = (request: Request) => Promise<Response> | Response;

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const MAX_REQUEST_BYTES = 2 * 1024 * 1024;

const apiRoutes: Record<string, () => Promise<{ default: ApiHandler }>> = {
  "/api/auth/login": () => import("../api/auth/login"),
  "/api/auth/logout": () => import("../api/auth/logout"),
  "/api/auth/mfa": () => import("../api/auth/mfa"),
  "/api/auth/session": () => import("../api/auth/session"),
  "/api/auth/update-profile": () => import("../api/auth/update-profile"),
  "/api/health": () => import("../api/health"),
  "/api/public-apply": () => import("../api/public-apply"),
  "/api/public-branding": () => import("../api/public-branding"),
  "/api/push/config": () => import("../api/push/config"),
  "/api/push/subscribe": () => import("../api/push/subscribe"),
  "/api/push/unsubscribe": () => import("../api/push/unsubscribe"),
  "/api/storage/presign": () => import("../api/storage/presign"),
  "/api/rpc": () => import("../api/rpc/[fn]"),
};

function errorResponse(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * Rebuild the request with the proxy headers the handlers expect
 * (they were written for Vercel). Client-supplied values are overwritten.
 */
function withProxyHeaders(request: Request, url: URL): Request {
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));

  const ip = request.headers.get("cf-connecting-ip");
  if (ip) {
    headers.set("x-real-ip", ip);
    headers.set("x-forwarded-for", ip);
  }

  // Cloudflare geo -> the header names api/_lib/device.ts reads.
  const cf = (request as unknown as { cf?: Record<string, unknown> }).cf;
  headers.delete("x-vercel-ip-city");
  headers.delete("x-vercel-ip-country-region");
  headers.delete("x-vercel-ip-country");
  if (cf) {
    if (typeof cf.city === "string") headers.set("x-vercel-ip-city", encodeURIComponent(cf.city));
    if (typeof cf.regionCode === "string") headers.set("x-vercel-ip-country-region", cf.regionCode);
    if (typeof cf.country === "string") headers.set("x-vercel-ip-country", cf.country);
  }

  return new Request(request, { headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    const loader = pathname.startsWith("/api/rpc/") ? apiRoutes["/api/rpc"] : apiRoutes[pathname];
    if (!loader) return errorResponse(404, "not_found", "API route not found.");

    if (request.method !== "GET" && request.method !== "HEAD") {
      const declared = Number(request.headers.get("content-length") || 0);
      if (declared > MAX_REQUEST_BYTES) {
        return errorResponse(413, "invalid_request", "Request body is too large.");
      }
    }

    try {
      const module = await loader();
      return await module.default(withProxyHeaders(request, url));
    } catch (error) {
      console.error("[worker] API request failed:", error);
      return errorResponse(500, "server_error", "The server could not complete this request.");
    }
  },
};
