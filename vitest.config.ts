import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts"],
    alias: {
      // The Workers runtime module is not available under Node; the worker graph is imported
      // by the auth tests, so point it at a stub.
      "cloudflare:workers": fileURLToPath(new URL("./tests/helpers/cloudflareWorkers.ts", import.meta.url)),
    },
    testTimeout: 15000,
  },
});
