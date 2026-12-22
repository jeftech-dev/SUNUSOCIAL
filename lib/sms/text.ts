// SMS text rules: one message is 160 characters of the GSM-7 alphabet. A single character outside
// it (ê, ç, «, no-break space, −…) would switch the whole message to Unicode, 70 characters. Texts
// are therefore written in normal French and reduced to GSM-7 when they are measured and sent.

export const SMS_MAX_LENGTH = 160;

const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
    "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);
/** Extension table: these take two characters. */
const GSM7_EXTENDED = new Set("^{}\\[~]|€");

const REPLACEMENTS: Record<string, string> = {
  "«": '"',
  "»": '"',
  "“": '"',
  "”": '"',
  "‘": "'",
  "’": "'",
  "–": "-",
  "—": "-",
  "−": "-", // the minus of blood groups ("O−")
  "…": "...",
  œ: "oe",
  Œ: "OE",
  ŋ: "n",
  Ŋ: "N",
};

const isGsm7 = (char: string) => GSM7_BASIC.has(char) || GSM7_EXTENDED.has(char);

/** The same text in GSM-7: accents it lacks are dropped (ê → e), unknown characters become "?". */
export function toGsm7(text: string): string {
  const spaced = text
    .normalize("NFC")
    .replace(/«\s+/g, "«")
    .replace(/\s+»/g, "»")
    .replace(/[^\S\r\n]/g, " ");
  let out = "";
  for (const char of spaced) {
    if (isGsm7(char)) {
      out += char;
      continue;
    }
    const replacement = REPLACEMENTS[char];
    if (replacement !== undefined) {
      out += replacement;
      continue;
    }
    if (/[\p{M}\p{Cf}]/u.test(char)) continue; // joiners and variation selectors (emoji)
    const base = char.normalize("NFD").replace(/\p{M}/gu, "");
    out += base !== "" && [...base].every(isGsm7) ? base : "?";
  }
  return out;
}

/** Characters `text` takes once sent. */
export function smsLength(text: string): number {
  let length = 0;
  for (const char of toGsm7(text)) length += GSM7_EXTENDED.has(char) ? 2 : 1;
  return length;
}

export function fitsInSms(text: string): boolean {
  return smsLength(text) <= SMS_MAX_LENGTH;
}

/**
 * Renders a template around a free-text name (cause title, organisation) and shortens only that
 * name, with "...", until the message fits. Amounts, dates and instructions are never cut.
 */
export function fitSms(render: (name: string) => string, name: string): string {
  const full = render(name);
  if (fitsInSms(full)) return full;
  const chars = [...name];
  for (let length = chars.length - 1; length > 0; length -= 1) {
    const text = render(`${chars.slice(0, length).join("").trimEnd()}...`);
    if (fitsInSms(text)) return text;
  }
  return render("...");
}
