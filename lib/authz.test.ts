import { describe, expect, it } from "vitest";

import {
  afterLoginPath,
  isModerationHost,
  isProtectedPath,
  safeNextPath,
  visitorNextPath,
  withNext,
} from "./authz";
import { parseFeedParams } from "./feedParams";

describe("safeNextPath", () => {
  it("keeps same-site paths only", () => {
    expect(safeNextPath("/causes?x=1")).toBe("/causes?x=1");
    expect(safeNextPath("https://evil.example")).toBeNull();
    expect(safeNextPath("//evil.example")).toBeNull();
    expect(safeNextPath("/\\evil.example")).toBeNull();
    expect(safeNextPath(null)).toBeNull();
  });

  it("refuses paths the browser would turn into another origin", () => {
    expect(safeNextPath("/\t/evil.example")).toBeNull();
    expect(safeNextPath("/\n/evil.example")).toBeNull();
    expect(safeNextPath("/\r\n/evil.example")).toBeNull();
    expect(safeNextPath("/\t\\evil.example")).toBeNull();
    expect(safeNextPath("/%2F%2Fevil.example")).toBe("/%2F%2Fevil.example");
  });
});

describe("isModerationHost", () => {
  it("recognises the moderation subdomain", () => {
    expect(isModerationHost("moderation.localhost:3000")).toBe(true);
    expect(isModerationHost("moderation.sunusocial.sn")).toBe(true);
    expect(isModerationHost("sunusocial.sn")).toBe(false);
    expect(isModerationHost(null)).toBe(false);
  });
});

describe("isProtectedPath", () => {
  it("opens the causes and the blood information page (DB-19)", () => {
    for (const path of ["/", "/causes", "/causes/abc", "/don-de-sang", "/connexion"]) {
      expect(isProtectedPath(path), path).toBe(false);
    }
  });

  it("keeps every role's space behind a session", () => {
    for (const path of [
      "/profil",
      "/sang",
      "/sang/x",
      "/structure",
      "/structure/causes/nouvelle",
      "/structure/preuve/abc",
      "/hopital",
      "/hopital/alerte",
    ]) {
      expect(isProtectedPath(path), path).toBe(true);
    }
  });

  it("matches whole path segments", () => {
    expect(isProtectedPath("/sangria")).toBe(false);
    expect(isProtectedPath("/structures")).toBe(false);
  });
});

describe("withNext", () => {
  it("adds the page to return to", () => {
    expect(withNext("/connexion", "/causes/abc")).toBe("/connexion?next=%2Fcauses%2Fabc");
    expect(withNext("/inscription?role=org", "/sang")).toBe("/inscription?role=org&next=%2Fsang");
  });

  it("drops a missing or foreign page", () => {
    expect(withNext("/connexion", null)).toBe("/connexion");
    expect(withNext("/connexion", "https://evil.example")).toBe("/connexion");
  });
});

describe("visitorNextPath", () => {
  it("brings a donor back to the filtered feed", () => {
    const search = new URLSearchParams({ categorie: "Santé", filtre: "urgent", q: "eau & riz" });
    const login = withNext("/connexion", visitorNextPath("/causes", search.toString()));
    const next = new URL(login, "http://localhost").searchParams.get("next");
    const landing = new URL(afterLoginPath("donor", next), "http://localhost");
    expect(landing.pathname).toBe("/causes");
    expect(parseFeedParams(Object.fromEntries(landing.searchParams))).toEqual({
      category: "Santé",
      filter: "urgent",
      query: "eau & riz",
    });
  });

  it("keeps a plain path, and opens the donor space from the blood page", () => {
    expect(visitorNextPath("/causes/abc", "")).toBe("/causes/abc");
    expect(visitorNextPath("/don-de-sang", "x=1")).toBe("/sang");
  });

  it("stays on this site whatever the query string holds", () => {
    const next = visitorNextPath("/causes", "next=https://evil.example&q=//evil.example");
    expect(safeNextPath(next)).toMatch(/^\/causes\?/);
  });
});

describe("afterLoginPath", () => {
  it("returns a donor to the cause they came from", () => {
    expect(afterLoginPath("donor", "/causes/abc")).toBe("/causes/abc");
    expect(afterLoginPath("donor", null)).toBe("/causes");
    expect(afterLoginPath("donor", "//evil.example")).toBe("/causes");
  });

  it("opens the dashboard of an organisation that signs in from a public page", () => {
    expect(afterLoginPath("structure", "/causes/abc")).toBe("/structure");
    expect(afterLoginPath("hospital", "/sang")).toBe("/hopital");
    expect(afterLoginPath("structure", "/structure/preuve/abc?x=1")).toBe(
      "/structure/preuve/abc?x=1",
    );
    expect(afterLoginPath("structure", "/structure?x=1")).toBe("/structure?x=1");
  });

  it("keeps the moderator's requested page", () => {
    expect(afterLoginPath("moderator", "/alertes")).toBe("/alertes");
    expect(afterLoginPath("moderator", null)).toBe("/file");
  });
});
