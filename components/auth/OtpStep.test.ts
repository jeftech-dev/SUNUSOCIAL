import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { codeNotice, numberCodeStatus } from "@/lib/codeNotice";
import { fr } from "@/lib/strings.fr";

import { OtpStep } from "./OtpStep";

const TO = "+221 77 ••• •• 01";
const PAYOUT = "+221 78 ••• •• 02";

const render = (to: string | null) =>
  renderToStaticMarkup(
    createElement(OtpStep, {
      to,
      submitLabel: "Valider",
      onSubmit: async () => null,
      onResend: async () => {},
    }),
  );

describe("OtpStep", () => {
  it("does not claim a code was sent when the login code was refused", () => {
    const html = render(null);
    expect(html).not.toContain("a été envoyé");
    expect(html).toContain("pour cette connexion");
    // An earlier code can still be typed, and a new one asked for at once.
    expect(html).toContain('autoComplete="one-time-code"');
    expect(html).toContain(fr.auth.otp.resend);
    expect(html).not.toContain("Renvoyer le code dans");
  });

  it("says where the code went, and makes the next one wait", () => {
    const html = render(TO);
    expect(html).toContain(`a été envoyé par SMS au ${TO}`);
    expect(html).toContain("Renvoyer le code dans");
  });
});

describe("codeNotice", () => {
  it("replaces the confirmation once a new code is refused", () => {
    expect(codeNotice({ to: TO, refused: false })).toBe(fr.auth.otp.sentTo(TO));
    const refused = codeNotice({ to: TO, refused: true });
    expect(refused).not.toContain("envoyé par SMS");
    expect(refused).toContain("essayez le dernier");
  });

  it("never promises that an earlier code still works: it may be locked", () => {
    for (const text of [
      codeNotice({ to: null, refused: true }),
      codeNotice({ to: TO, refused: true }),
      codeNotice({ to: TO, second: PAYOUT, refused: true }),
    ]) {
      expect(text).not.toMatch(/valable|valide/);
    }
  });

  it("does not say which of two codes was missed: either may have gone out", () => {
    expect(codeNotice({ to: TO, second: PAYOUT, refused: false })).toContain(PAYOUT);
    const refused = codeNotice({ to: TO, second: PAYOUT, refused: true });
    expect(refused).not.toContain("ont été envoyés");
    expect(refused).toContain("chaque numéro");
  });
});

describe("numberCodeStatus", () => {
  const A = "77 123 45 67";
  const B = "78 123 45 67";
  const sent = { phone: A, to: TO };

  it("says nothing about a code sent to another number", () => {
    expect(numberCodeStatus(B, { sent, refused: null })).toBeNull();
    expect(numberCodeStatus(B, { sent, refused: B })).toBeNull();
  });

  it("follows the number, however it is typed", () => {
    expect(numberCodeStatus("+221771234567", { sent, refused: null })).toEqual({
      to: TO,
      refused: false,
    });
    expect(numberCodeStatus(A, { sent, refused: "771234567" })).toEqual({ to: TO, refused: true });
    // A refusal for B leaves what is known about A.
    expect(numberCodeStatus(A, { sent, refused: B })).toEqual({ to: TO, refused: false });
  });
});
