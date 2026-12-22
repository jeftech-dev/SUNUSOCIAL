import { BloodNavBadge } from "@/components/blood/BloodNavBadge";
import type { NavItem } from "@/components/layout/BottomNav";
import { fr } from "@/lib/strings.fr";

/** The donor's navigation, the same in the donor space and on the public pages. */
export const DONOR_NAV: NavItem[] = [
  { href: "/causes", label: fr.nav.causes },
  { href: "/sang", label: fr.nav.blood, badge: <BloodNavBadge /> },
  { href: "/profil", label: fr.nav.profile },
];
