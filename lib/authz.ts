// Client-side route helpers. They only steer navigation: every Convex function re-checks the
// role, MFA state and ownership on the server (convex/lib/guards.ts).

import type { Role } from "./types";

/** Where each role lands after signing in. */
export const HOME_FOR_ROLE: Record<Role, string> = {
  donor: "/causes",
  structure: "/structure",
  hospital: "/hopital",
  moderator: "/file",
};

/**
 * Path prefixes of the main app that need a session (the moderation app is guarded separately).
 * `/causes` and `/don-de-sang` are public (DB-19). `/dons` and `/paiement` are guarded by the donor
 * layout and by the ownership check of every donation function.
 */
export const PROTECTED_PREFIXES = ["/profil", "/sang", "/structure", "/hopital"];

/** `path` is `prefix` itself or a page below it (`/sang/x`, but not `/sangria`). */
function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** Whether a main-app pathname needs a session (proxy.ts). */
export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => isUnder(pathname, prefix));
}

/** Hosts of the moderation subdomain: `moderation.<domain>`, and `moderation.localhost` in dev. */
export function isModerationHost(host: string | null | undefined): boolean {
  return (host ?? "").toLowerCase().startsWith("moderation.");
}

const NEXT_PATH_BASE = "http://next-path.invalid";

/**
 * A same-site path to go back to after login, or null. The value is resolved the way the browser
 * would (which drops tabs and newlines, so "/\t/evil.example" means "//evil.example") and kept
 * only if it stays on the same origin.
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/")) return null;
  let url: URL;
  try {
    url = new URL(next, NEXT_PATH_BASE);
  } catch {
    return null;
  }
  if (url.origin !== NEXT_PATH_BASE) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `href` with a `next` page to return to after login or signup, if it is a same-site path. */
export function withNext(href: string, next: string | null | undefined): string {
  const path = safeNextPath(next);
  if (!path) return href;
  return `${href}${href.includes("?") ? "&" : "?"}next=${encodeURIComponent(path)}`;
}

/**
 * The page a visitor returns to after signing in from the header of a public page, filters included.
 * From the blood page, a donor signs in to see the alerts.
 */
export function visitorNextPath(pathname: string, search: string): string {
  if (pathname === "/don-de-sang") return "/sang";
  return search ? `${pathname}?${search}` : pathname;
}

/**
 * Where to go once signed in: the requested page, or the role's home. A structure or hospital only
 * returns to pages of its own space, so signing in from a public page opens its dashboard.
 */
export function afterLoginPath(role: Role, next: string | null | undefined): string {
  const home = HOME_FOR_ROLE[role];
  const path = safeNextPath(next);
  if (!path) return home;
  if (role === "structure" || role === "hospital") {
    return isUnder(path.split(/[?#]/)[0], home) ? path : home;
  }
  return path;
}
