import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./test/setup.ts"],
    include: ["./app/__tests__/**/*.test.{ts,tsx}", "./app/**/__tests__/**/*.test.{ts,tsx}"],
    pool: 'forks',
  },
  oxc: {
    jsx: {
      runtime: "automatic",
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./"),
      "@memo/api-client": path.resolve(__dirname, "../../packages/api-client/src/index.ts"),
      "@memo/domain": path.resolve(__dirname, "../../packages/domain/src/index.ts"),
      // Longer key FIRST: vite string aliases prefix-match at '/' boundaries,
      // so '@memo/phone' would swallow '@memo/phone/components' otherwise.
      "@memo/phone/components": path.resolve(__dirname, "../../packages/phone/src/components.ts"),
      "@memo/phone": path.resolve(__dirname, "../../packages/phone/src/index.ts"),
      "@memo/url-state": path.resolve(__dirname, "../../packages/url-state/src/index.ts"),
    },
  },
});
