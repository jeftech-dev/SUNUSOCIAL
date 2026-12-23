import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// Only the session is faked: the handler under test is the real one.
const session = { authenticated: false };
vi.mock("@convex-dev/auth/nextjs/server", async () => {
  const { NextResponse } = await import("next/server");
  type Handler = (
    request: NextRequest,
    ctx: { convexAuth: { isAuthenticated: () => Promise<boolean> } },
  ) => Promise<Response | undefined>;
  return {
    convexAuthNextjsMiddleware: (handler: Handler) => (request: NextRequest) =>
      handler(request, { convexAuth: { isAuthenticated: async () => session.authenticated } }),
    nextjsMiddlewareRedirect: (request: NextRequest, path: string) =>
      NextResponse.redirect(new URL(path, request.url)),
  };
});

const MAIN = "https://sunusocial.example";
const MODERATION = "https://moderation.sunusocial.example";

/** What the proxy does with a URL: "next", "404", "rewrite /x" or "redirect /x". */
async function route(url: string, { moderationOnly = "", authenticated = false } = {}) {
  vi.stubEnv("MODERATION_ONLY", moderationOnly);
  vi.resetModules(); // the variable is read when the module loads
  session.authenticated = authenticated;
  const proxy = (await import("./proxy")).default as unknown as (
    request: NextRequest,
  ) => Promise<Response | undefined>;
  const response = await proxy(new NextRequest(url, { headers: { host: new URL(url).host } }));
  if (!response) return "next";
  const path = (target: string) => new URL(target).pathname + new URL(target).search;
  const rewrite = response.headers.get("x-middleware-rewrite");
  if (rewrite) return `rewrite ${path(rewrite)}`;
  const location = response.headers.get("location");
  if (location) return `redirect ${path(location)}`;
  return String(response.status);
}

afterEach(() => vi.unstubAllEnvs());

describe("the main host", () => {
  it("never serves the moderation app, even to a signed-in user", async () => {
    for (const authenticated of [false, true]) {
      for (const path of ["/moderation", "/moderation/file", "/moderation/versements"]) {
        expect(await route(MAIN + path, { authenticated }), path).toBe("404");
      }
    }
  });

  it("serves public pages and asks for a session on the others", async () => {
    expect(await route(`${MAIN}/causes`)).toBe("next");
    expect(await route(`${MAIN}/don-de-sang`)).toBe("next");
    expect(await route(`${MAIN}/sang?x=1`)).toBe("redirect /connexion?next=%2Fsang%3Fx%3D1");
    expect(await route(`${MAIN}/sang`, { authenticated: true })).toBe("next");
  });
});

describe.each([
  ["the moderation subdomain", MODERATION, ""],
  ["a MODERATION_ONLY deployment on any host", MAIN, "1"],
])("%s", (_label, origin, moderationOnly) => {
  it("serves only the moderation app", async () => {
    const signedIn = { moderationOnly, authenticated: true };
    expect(await route(`${origin}/`, { moderationOnly })).toBe("rewrite /moderation");
    expect(await route(`${origin}/mot-de-passe`, { moderationOnly })).toBe(
      "rewrite /moderation/mot-de-passe",
    );
    expect(await route(`${origin}/versements`, signedIn)).toBe("rewrite /moderation/versements");
    // Main app pages lead into /moderation/*, where they do not exist.
    for (const path of ["/causes", "/connexion", "/don-de-sang", "/structure"]) {
      expect(await route(origin + path, signedIn), path).toBe(`rewrite /moderation${path}`);
    }
  });

  it("sends signed-out visitors to its login page and drops the /moderation prefix", async () => {
    expect(await route(`${origin}/versements`, { moderationOnly })).toBe("redirect /");
    expect(await route(`${origin}/causes`, { moderationOnly })).toBe("redirect /");
    expect(await route(`${origin}/moderation/file`, { moderationOnly })).toBe("redirect /file");
  });
});

it("only turns moderation-only mode on with the value 1", async () => {
  for (const moderationOnly of ["", "0", "false"]) {
    expect(await route(`${MAIN}/causes`, { moderationOnly })).toBe("next");
  }
});
