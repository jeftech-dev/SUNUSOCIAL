import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { codeNotice } from "@/lib/codeNotice";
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
    expect(refused).toContain("10 minutes");
  });

  it("does not say which of two codes was missed: either may have gone out", () => {
    expect(codeNotice({ to: TO, second: PAYOUT, refused: false })).toContain(PAYOUT);
    const refused = codeNotice({ to: TO, second: PAYOUT, refused: true });
    expect(refused).not.toContain("ont été envoyés");
    expect(refused).toContain("chaque numéro");
  });
});
