import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  test: {
    // jsdom for component tests; individual test files can override to "node"
    // for pure-logic tests that don't need a DOM.
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
    globals: true,
  },
  resolve: {
    alias: {
      // Mirror the @/* path alias from tsconfig so imports resolve identically
      // in tests and in the Next build.
      "@": path.resolve(__dirname, "."),
    },
  },
});
