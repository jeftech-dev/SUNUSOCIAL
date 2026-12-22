import type { Metadata } from "next";

import { BecomeBloodDonor } from "@/components/blood/BecomeBloodDonor";
import { BeforeYouCome } from "@/components/blood/BeforeYouCome";
import { fr } from "@/lib/strings.fr";

export const metadata: Metadata = {
  title: `${fr.bloodInfo.title} — ${fr.app.name}`,
  description: fr.blood.donor.intro,
};

/**
 * Public explanation of the blood programme (DB-19). Static on purpose: alerts, hospitals' requests
 * and counts are only shown in the donor space (`/sang`), so this page must not query them.
 */
export default function BloodInfoPage() {
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="font-heading text-3xl font-extrabold text-brand-blue">
          {fr.bloodInfo.title}
        </h1>
        <p className="max-w-2xl text-muted-foreground">{fr.blood.donor.intro}</p>
      </header>

      <section aria-labelledby="blood-how" className="flex flex-col gap-3">
        <h2 id="blood-how" className="font-heading text-xl font-bold text-brand-blue">
          {fr.landing.howItWorks}
        </h2>
        <ol className="grid gap-3 sm:grid-cols-2">
          {fr.bloodInfo.steps.map((step, index) => (
            <li key={step.title} className="flex gap-3 rounded-xl border bg-card p-4">
              <span
                aria-hidden="true"
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-soft font-heading text-sm font-extrabold text-brand-blue"
              >
                {index + 1}
              </span>
              <div className="flex min-w-0 flex-col gap-1">
                <h3 className="font-heading font-bold">{step.title}</h3>
                <p className="text-sm text-muted-foreground">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <BecomeBloodDonor />
      <BeforeYouCome />

      <section className="flex flex-col gap-1 rounded-xl bg-primary-soft p-4 text-sm text-brand-blue">
        <h2 className="font-heading font-bold">{fr.bloodInfo.privacyTitle}</h2>
        <p>{fr.bloodInfo.privacy}</p>
      </section>
    </div>
  );
}
