"use client";

import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { useMe } from "@/hooks/useMe";
import { withNext } from "@/lib/authz";
import { fr } from "@/lib/strings.fr";

const DONOR_BLOOD_PATH = "/sang";

/**
 * "Devenir donneur": signup for a visitor, the donor's own blood space once signed in. Structures
 * and hospitals have no donor profile, so they get no button.
 */
export function BecomeBloodDonor() {
  const me = useMe();
  if (me && me.user.role !== "donor") return null;
  return (
    <section className="flex flex-col items-start gap-3 rounded-xl border border-[var(--line-warm)] bg-card p-5">
      <h2 className="font-heading text-xl font-bold text-brand-blue">{fr.bloodInfo.ctaTitle}</h2>
      <p className="text-sm text-muted-foreground">{fr.bloodInfo.ctaBody}</p>
      <Link
        href={me ? DONOR_BLOOD_PATH : withNext("/inscription", DONOR_BLOOD_PATH)}
        className={buttonVariants({ variant: "cta", size: "lg" })}
      >
        {me ? fr.bloodInfo.ctaDonor : fr.bloodInfo.cta}
      </Link>
      {me === null && (
        <p className="text-sm text-muted-foreground">
          {fr.auth.signup.hasAccount}{" "}
          <Link href={withNext("/connexion", DONOR_BLOOD_PATH)} className="font-semibold">
            {fr.nav.login}
          </Link>
        </p>
      )}
    </section>
  );
}
