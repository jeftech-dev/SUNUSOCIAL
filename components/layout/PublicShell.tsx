"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { AppShell } from "@/components/layout/AppShell";
import type { NavItem } from "@/components/layout/BottomNav";
import { DONOR_NAV } from "@/components/layout/DonorNav";
import { buttonVariants } from "@/components/ui/button";
import { useMe } from "@/hooks/useMe";
import { HOME_FOR_ROLE, visitorNextPath, withNext } from "@/lib/authz";
import { fr } from "@/lib/strings.fr";

const VISITOR_NAV: NavItem[] = [
  { href: "/causes", label: fr.nav.causes },
  { href: "/don-de-sang", label: fr.nav.blood },
];

/**
 * Frame of the public pages (DB-19). A donor keeps the donor navigation, a structure or hospital
 * gets a way back to its space, and a visitor gets the login and signup links.
 */
export function PublicShell({ children }: { children: ReactNode }) {
  const me = useMe();
  if (me?.user.role === "donor") {
    return (
      <AppShell home="/causes" nav={DONOR_NAV}>
        {children}
      </AppShell>
    );
  }
  if (me) {
    // Moderators work on their own host, where these pages are not served: no space to link to here.
    const nav =
      me.user.role === "moderator"
        ? VISITOR_NAV
        : [...VISITOR_NAV, { href: HOME_FOR_ROLE[me.user.role], label: fr.nav.mySpace }];
    return (
      <AppShell home="/" nav={nav}>
        {children}
      </AppShell>
    );
  }
  return (
    <AppShell
      home="/"
      nav={VISITOR_NAV}
      // Nothing while the session loads, so a signed-in donor never sees "Se connecter" flash by.
      // Suspense: Next.js requires it around useSearchParams on a prerendered page.
      actions={
        me === null ? (
          <Suspense fallback={null}>
            <VisitorActions />
          </Suspense>
        ) : null
      }
    >
      {children}
    </AppShell>
  );
}

function VisitorActions() {
  const next = visitorNextPath(usePathname(), useSearchParams().toString());
  return (
    <div className="flex items-center gap-2">
      <Link
        href={withNext("/connexion", next)}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        {fr.nav.login}
      </Link>
      <Link
        href={withNext("/inscription", next)}
        className={buttonVariants({ size: "sm", className: "max-sm:hidden" })}
      >
        {fr.nav.signup}
      </Link>
    </div>
  );
}
