"use client";

import { useAction } from "convex/react";
import { useState } from "react";

import { api } from "@/convex/_generated/api";
import { type NumberRequests, numberCodeStatus } from "@/lib/codeNotice";
import { createSingleFlight } from "@/lib/singleFlight";

/**
 * Sends a `payout_number` code to the number typed in a form and says what became of it. The status
 * always concerns the number in the field: a code only proves the number it was sent to.
 */
export function useNumberCode(phone: string) {
  const sendCode = useAction(api.otp.send);
  const [requests, setRequests] = useState<NumberRequests>({ sent: null, refused: null });
  const [singleFlight] = useState(createSingleFlight);

  /** Throws when the request is refused. */
  const send = () =>
    singleFlight(async () => {
      try {
        const { to } = await sendCode({ purpose: "payout_number", phone: phone.trim() });
        setRequests({ sent: { phone, to }, refused: null });
      } catch (e) {
        setRequests((r) => ({ ...r, refused: phone }));
        throw e;
      }
    });

  return { send, status: numberCodeStatus(phone, requests) };
}
