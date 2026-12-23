/**
 * Runs one task at a time: a call made while another is running is ignored. For buttons, whose
 * `disabled` state only takes effect at the next render.
 */
export function createSingleFlight() {
  let running = false;
  return async (task: () => Promise<void>): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await task();
    } finally {
      running = false;
    }
  };
}
