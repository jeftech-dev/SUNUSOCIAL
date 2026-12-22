import { describe, expect, it } from "vitest";

import { slotLabel } from "../bloodSlots";
import { formatFCFA } from "../money";
import { fr } from "../strings.fr";
import { fitSms, fitsInSms, SMS_MAX_LENGTH, smsLength, toGsm7 } from "./text";

describe("toGsm7", () => {
  it("keeps the French characters GSM-7 has", () => {
    expect(toGsm7("Santé à Thiès, où ça ? É")).toBe("Santé à Thiès, où ca ? É");
  });

  it("replaces typography and accents GSM-7 lacks", () => {
    expect(toGsm7("«\u00a0Forêt d’école\u00a0»\u00a0: cœur… – fin")).toBe(
      `"Foret d'école" : coeur... - fin`,
    );
  });

  it("keeps the sign of blood groups", () => {
    expect(toGsm7(Object.values(fr.bloodTypes).join(" "))).toContain("A+ A- B+ B- AB+ AB- O+ O-");
  });

  it("marks what it cannot write, once per emoji", () => {
    expect(toGsm7("Merci ❤️ سلام")).toBe("Merci ? ????");
  });

  it("counts extension characters twice", () => {
    expect(smsLength("a€")).toBe(3);
  });
});

describe("fitSms", () => {
  it("shortens only the name, up to exactly the limit", () => {
    const text = fitSms((name) => `Cause ${name} : 500 FCFA`, "x".repeat(300));
    expect(smsLength(text)).toBe(SMS_MAX_LENGTH);
    expect(text).toMatch(/^Cause x+\.\.\. : 500 FCFA$/);
  });

  it("leaves a message that fits alone", () => {
    expect(fitSms((name) => `Cause ${name}`, "Forêt")).toBe("Cause Forêt");
  });
});

describe("SMS copy", () => {
  // The longest values the app accepts: 120-character titles and names, eight blood groups.
  const long = "Reconstruction de l'école ".repeat(5).slice(0, 120);
  const amount = formatFCFA(100_000_000);
  const groups = Object.values(fr.bloodTypes).slice(0, 8).join(", ");
  const slot = slotLabel(Date.UTC(2026, 11, 22, 16), Date.UTC(2026, 11, 1));
  const communes = ["Dieuppeul-Derklé", "Parcelles Assainies", "Médina", "Grand Yoff"];

  const samples: Record<keyof typeof fr.sms, { text: string; keeps: string[] }> = {
    bloodAlert: {
      text: fr.sms.bloodAlert(long, groups, fr.bloodAlertLevels.vitale, communes),
      keeps: [groups, "Urgence vitale", "Dieuppeul-Derklé et 3 autres", "sunusocial.sn/sang"],
    },
    bloodReminder: { text: fr.sms.bloodReminder(long, slot), keeps: [slot] },
    bloodClosed: { text: fr.sms.bloodClosed(long), keeps: ["plus besoin de venir"] },
    bloodThanks: {
      text: fr.sms.bloodThanks(long, "Merci ".repeat(50)),
      keeps: ["sunusocial.sn/sang"],
    },
    code: { text: fr.sms.code("123456"), keeps: ["123456", "Ne le communiquez à personne"] },
    accountExists: { text: fr.sms.accountExists, keeps: ["Mot de passe oublié"] },
    structureApproved: { text: fr.sms.structureApproved(long), keeps: ["est vérifiée"] },
    fundsReleased: { text: fr.sms.fundsReleased(long, amount, 7), keeps: [amount, "7 jours"] },
    refundApproved: { text: fr.sms.refundApproved(long, amount), keeps: [amount] },
    causeDeletedRefund: { text: fr.sms.causeDeletedRefund(long, amount), keeps: [amount] },
    proofPublished: { text: fr.sms.proofPublished(long), keeps: ["sunusocial.sn/profil"] },
    proofReminder: {
      text: fr.sms.proofReminder(long, "22 décembre 2026"),
      keeps: ["22 décembre 2026", "lever la suspension"],
    },
    suspensionLifted: { text: fr.sms.suspensionLifted(long), keeps: ["est levée"] },
    lateRefund: { text: fr.sms.lateRefund(long, amount), keeps: [amount, "clôturée", "/causes"] },
  };

  it.each(Object.entries(samples))("%s fits in one SMS and keeps its facts", (_name, sample) => {
    expect(smsLength(sample.text)).toBeLessThanOrEqual(SMS_MAX_LENGTH);
    expect(toGsm7(sample.text)).not.toContain("?");
    for (const fact of sample.keeps) expect(sample.text).toContain(fact);
  });

  it("leaves room to recognise the cause or organisation", () => {
    for (const { text } of Object.values(samples)) {
      if (text.includes("...")) expect(text).toMatch(/Reconstructi.*\.\.\./);
    }
  });

  it("lists every commune when they fit", () => {
    const text = fr.sms.bloodAlert("Hôpital Principal", "O−", "Urgent", ["Médina", "Pikine"]);
    expect(text).toContain("à Médina, Pikine.");
  });

  it("sends the hospital's own thanks when they fit", () => {
    expect(fr.sms.bloodThanks("Hôpital", "Merci à vous !")).toBe("Merci à vous !");
    expect(fitsInSms("Merci à vous !")).toBe(true);
  });
});
