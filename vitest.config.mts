import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "lib",
          include: ["*.test.ts", "lib/**/*.test.ts", "components/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        // Convex functions run in a V8 isolate: convex-test needs the edge runtime.
        extends: true,
        test: {
          name: "convex",
          include: ["convex/**/*.test.ts"],
          environment: "edge-runtime",
          server: { deps: { inline: ["convex-test"] } },
          // Password hashing (scrypt) takes over 5 s, the default, on a loaded machine.
          testTimeout: 20_000,
        },
      },
    ],
  },
});
