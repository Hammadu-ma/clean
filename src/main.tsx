import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./lib/queryClient";
import { startSessionKeepAlive } from "./lib/session";
import { applyTheme, getStoredTheme } from "./lib/theme";
import { cleanBustParam, reloadForNewVersion } from "./lib/chunkRecovery";

applyTheme(getStoredTheme());
cleanBustParam();
// Vite fires this when a preloaded chunk 404s (old tab after a redeploy).
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  reloadForNewVersion();
});

// A staff QR scan opens "#/check-in?t=TOKEN". If the person isn't signed in yet
// they get bounced to the login page, so keep the token for after sign-in.
try {
  const m = window.location.hash.match(/^#\/check-in\?(?:.*&)?t=([A-Za-z0-9]{16,128})/);
  if (m) sessionStorage.setItem("pending_checkin", m[1]);
} catch { /* storage unavailable */ }


startSessionKeepAlive();

// Flips the deferred Google Fonts stylesheet (media="print" in index.html)
// to active once it's loaded, without an inline onload= attribute — that
// approach is blocked by CSP script-src 'self'.
const fontLink = document.getElementById("google-fonts-stylesheet") as HTMLLinkElement | null;
fontLink?.addEventListener("load", () => {
  fontLink.media = "all";
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <App />
  </QueryClientProvider>
);
