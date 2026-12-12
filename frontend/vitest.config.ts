import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// The same "@/" the pages import with, and JSX for the tests that render components.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  esbuild: { jsx: "automatic" },
});
