import { clientIp } from "./http";

/**
 * Works out which device a request came from, for the "Devices" screen.
 *
 * Sources, best first:
 *  - UA Client Hints (Sec-CH-UA-Model / -Platform / -Platform-Version): the
 *    only reliable way to learn an Android phone's model, because Chrome
 *    freezes the model in the User-Agent string to "K". These are sent when
 *    the site asks for them (see Accept-CH in vercel.json).
 *  - The User-Agent string, for OS, browser and a model when it is still there.
 *  - Vercel's geo headers for the place.
 * iPhones and iPads never reveal their exact model to websites, so they show
 * as "iPhone" / "iPad" with the iOS version — same limit Telegram has on the web.
 */
export interface DeviceInfo {
  name: string;
  model: string | null;
  type: "phone" | "tablet" | "desktop";
  os: string | null;
  os_version: string | null;
  browser: string | null;
  browser_version: string | null;
  ip: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  user_agent: string;
  device_id: string | null;
}

const unquote = (v: string | null) => (v ?? "").replace(/^"+|"+$/g, "").trim();
const major = (v: string | undefined) => (v ?? "").split(/[._]/)[0] ?? "";
const safeDecode = (v: string | null) => {
  if (!v) return null;
  try { return decodeURIComponent(v).trim() || null; } catch { return v.trim() || null; }
};

function brandFor(model: string): string | null {
  if (/^(SM|GT|SCH|SGH)-/i.test(model)) return "Samsung";
  if (/^Pixel\b/i.test(model)) return "Google";
  if (/^CPH\d/i.test(model)) return "OPPO";
  if (/^RMX\d/i.test(model)) return "realme";
  return null;
}

export function parseDevice(req: Request, deviceId: string | null = null): DeviceInfo {
  const h = req.headers;
  const ua = h.get("user-agent") ?? "";

  /* ---- OS ---- */
  const hintPlatform = unquote(h.get("sec-ch-ua-platform"));
  const hintPlatformVersion = unquote(h.get("sec-ch-ua-platform-version"));
  let os: string | null = null;
  let osVersion: string | null = null;
  if (/iPhone|iPod/.test(ua)) { os = "iOS"; osVersion = (ua.match(/OS ([\d_]+)/)?.[1] ?? "").replace(/_/g, ".") || null; }
  else if (/iPad/.test(ua)) { os = "iPadOS"; osVersion = (ua.match(/OS ([\d_]+)/)?.[1] ?? "").replace(/_/g, ".") || null; }
  else if (/Android/.test(ua) || hintPlatform === "Android") { os = "Android"; osVersion = hintPlatformVersion ? major(hintPlatformVersion) : ua.match(/Android ([\d.]+)/)?.[1] ?? null; }
  else if (/Windows/.test(ua) || hintPlatform === "Windows") {
    os = "Windows";
    osVersion = hintPlatformVersion ? (Number(major(hintPlatformVersion)) >= 13 ? "11" : "10") : "10/11";
  }
  else if (/CrOS/.test(ua) || hintPlatform === "Chrome OS") os = "ChromeOS";
  else if (/Mac OS X|Macintosh/.test(ua) || hintPlatform === "macOS") { os = "macOS"; osVersion = hintPlatformVersion || (ua.match(/Mac OS X ([\d_]+)/)?.[1] ?? "").replace(/_/g, ".") || null; }
  else if (/Linux/.test(ua) || hintPlatform === "Linux") os = "Linux";

  /* ---- browser ---- */
  let browser: string | null = null;
  let browserVersion: string | null = null;
  const pick = (name: string, re: RegExp) => { const m = ua.match(re); if (m) { browser = name; browserVersion = major(m[1]); return true; } return false; };
  pick("Edge", /\bEdgA?\/([\d.]+)/) || pick("Opera", /\bOPR\/([\d.]+)/) || pick("Samsung Internet", /SamsungBrowser\/([\d.]+)/) ||
    pick("Firefox", /\b(?:Firefox|FxiOS)\/([\d.]+)/) || pick("Chrome", /\b(?:Chrome|CriOS)\/([\d.]+)/) ||
    (/Safari\//.test(ua) && pick("Safari", /Version\/([\d.]+)/));

  /* ---- type ---- */
  const mobileHint = h.get("sec-ch-ua-mobile") === "?1";
  let type: DeviceInfo["type"] = "desktop";
  if (/iPad|Tablet/i.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) type = "tablet";
  else if (/iPhone|iPod|Mobile/.test(ua) || mobileHint) type = "phone";

  /* ---- model ---- */
  let model: string | null = unquote(h.get("sec-ch-ua-model")) || null;
  if (!model && os === "Android") {
    const m = ua.match(/Android [\d.]+;\s*([^;)]+?)(?:\s+Build\/|[;)])/);
    const candidate = m?.[1]?.trim();
    if (candidate && candidate !== "K" && !/^(Mobile|wv|U)$/i.test(candidate)) model = candidate;
  }

  /* ---- friendly name ---- */
  let name: string;
  if (model) {
    const brand = brandFor(model);
    name = brand && !model.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${model}` : model;
  } else if (os === "iOS") name = "iPhone";
  else if (os === "iPadOS") name = "iPad";
  else if (os === "Android") name = type === "tablet" ? "Android tablet" : "Android phone";
  else if (os === "Windows") name = "Windows PC";
  else if (os === "macOS") name = "Mac";
  else if (os === "ChromeOS") name = "Chromebook";
  else if (os === "Linux") name = "Linux PC";
  else name = "Unknown device";

  return {
    name, model, type, os, os_version: osVersion, browser, browser_version: browserVersion,
    ip: (() => { const ip = clientIp(req); return ip && ip !== "unknown" ? ip : null; })(),
    city: safeDecode(h.get("x-vercel-ip-city")),
    region: safeDecode(h.get("x-vercel-ip-country-region")),
    country: h.get("x-vercel-ip-country")?.slice(0, 8) ?? null,
    user_agent: ua.slice(0, 400),
    device_id: deviceId,
  };
}
