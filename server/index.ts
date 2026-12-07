import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const HOST = "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;

type ApiHandler = (request: Request) => Promise<Response> | Response;

const apiRoutes: Record<string, () => Promise<{ default: ApiHandler }>> = {
  "/api/auth/login": () => import("../api/auth/login.ts"),
  "/api/auth/logout": () => import("../api/auth/logout.ts"),
  "/api/auth/mfa": () => import("../api/auth/mfa.ts"),
  "/api/auth/session": () => import("../api/auth/session.ts"),
  "/api/auth/update-profile": () => import("../api/auth/update-profile.ts"),
  "/api/health": () => import("../api/health.ts"),
  "/api/public-apply": () => import("../api/public-apply.ts"),
  "/api/public-branding": () => import("../api/public-branding.ts"),
  "/api/push/config": () => import("../api/push/config.ts"),
  "/api/push/subscribe": () => import("../api/push/subscribe.ts"),
  "/api/push/unsubscribe": () => import("../api/push/unsubscribe.ts"),
  "/api/storage/presign": () => import("../api/storage/presign.ts"),
  "/api/rpc": () => import("../api/rpc/[fn].ts"),
};

function send(res: ServerResponse, status: number, headers: Headers, body: Uint8Array | null) {
  res.statusCode = status;
  headers.forEach((value, key) => {
    if (key.toLowerCase() !== "set-cookie") res.setHeader(key, value);
  });

  // Node 20+ exposes individual Set-Cookie values without comma-splitting.
  const cookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  if (cookies.length) res.setHeader("Set-Cookie", cookies);

  if (!res.hasHeader("x-content-type-options")) res.setHeader("X-Content-Type-Options", "nosniff");
  if (!res.hasHeader("referrer-policy")) res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (body && status !== 204 && status !== 304) res.end(Buffer.from(body));
  else res.end();
}

async function readIncomingBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > MAX_REQUEST_BYTES) throw Object.assign(new Error("Request body too large"), { statusCode: 413 });

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += data.length;
    if (total > MAX_REQUEST_BYTES) throw Object.assign(new Error("Request body too large"), { statusCode: 413 });
    chunks.push(data);
  }
  return Buffer.concat(chunks);
}

function mimeType(file: string): string {
  const ext = path.extname(file).toLowerCase();
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".pdf": "application/pdf",
    ".txt": "text/plain; charset=utf-8",
  };
  return types[ext] || "application/octet-stream";
}

const STATIC_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'sha256-/TbOVu6YjJdC5ApezTlHozxH0YeOVacJgdKyvoAbSdg=' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; media-src 'self' data: blob:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://*.supabase.co https://*.r2.cloudflarestorage.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
};

async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400).end("Bad request");
    return;
  }

  const relative = decoded.replace(/^\/+/, "");
  let candidate = path.resolve(DIST, relative || "index.html");
  if (!candidate.startsWith(DIST + path.sep) && candidate !== path.join(DIST, "index.html")) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const info = await stat(candidate);
    if (!info.isFile()) throw new Error("Not a file");
  } catch {
    // Client-side routes are handled by React Router. Missing asset URLs remain 404s.
    if (path.extname(decoded)) {
      res.writeHead(404, { "Cache-Control": "no-store" }).end("Not found");
      return;
    }
    candidate = path.join(DIST, "index.html");
  }

  try {
    const data = await readFile(candidate);
    const headers: Record<string, string> = {
      ...STATIC_HEADERS,
      "Content-Type": mimeType(candidate),
      "Content-Length": String(data.length),
    };
    if (path.basename(candidate) === "sw.js") {
      headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0";
    } else if (path.basename(candidate) === "manifest.webmanifest") {
      headers["Cache-Control"] = "no-cache, max-age=0, must-revalidate";
    } else if (candidate.includes(`${path.sep}assets${path.sep}`)) {
      headers["Cache-Control"] = "public, max-age=31536000, immutable";
    } else {
      headers["Cache-Control"] = "public, max-age=0, must-revalidate";
    }
    res.writeHead(200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(data);
  } catch {
    res.writeHead(503, { "Cache-Control": "no-store" }).end("Application build not found. Run npm run build first.");
  }
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const method = req.method || "GET";
  const host = req.headers.host || "localhost";
  const proto = String(req.headers["x-forwarded-proto"] || (process.env.NODE_ENV === "production" ? "https" : "http")).split(",")[0].trim();
  const requestUrl = new URL(req.url || "/", `${proto}://${host}`);
  const pathname = requestUrl.pathname.replace(/\/+$/, "") || "/";

  if (pathname.startsWith("/api/")) {
    const loader = pathname.startsWith("/api/rpc/") ? apiRoutes["/api/rpc"] : apiRoutes[pathname];
    if (!loader) {
      send(res, 404, new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }), Buffer.from(JSON.stringify({ error: { code: "not_found", message: "API route not found." } })));
      return;
    }

    try {
      const body = await readIncomingBody(req);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) headers.set(key, value.join(", "));
        else if (value !== undefined) headers.set(key, value);
      }
      if (!headers.has("x-forwarded-host")) headers.set("x-forwarded-host", host);
      if (!headers.has("x-forwarded-proto")) headers.set("x-forwarded-proto", proto);
      const request = new Request(requestUrl, {
        method,
        headers,
        ...(body ? { body } : {}),
      });
      const module = await loader();
      const response = await module.default(request);
      const responseBody = method === "HEAD" ? null : new Uint8Array(await response.arrayBuffer());
      send(res, response.status, response.headers, responseBody);
    } catch (error) {
      const status = Number((error as { statusCode?: number })?.statusCode || 500);
      console.error("[server] API request failed:", error);
      send(res, status, new Headers({
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      }), Buffer.from(JSON.stringify({
        error: {
          code: status === 413 ? "invalid_request" : "server_error",
          message: status === 413 ? "Request body is too large." : "The server could not complete this request.",
        },
      })));
    }
    return;
  }

  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed");
    return;
  }
  await serveStatic(req, res, pathname);
}

const server = createServer((req, res) => {
  void handle(req, res);
});

server.listen(PORT, HOST, () => {
  console.log(`[matif] listening on http://${HOST}:${PORT}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
