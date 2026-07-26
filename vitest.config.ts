import { defineConfig } from "vitest/config";

// Tests cover the pure logic (analysis maths, input validation), so they run on
// plain Node rather than the Workers pool — fast, and no miniflare needed.
// esbuild's target is pinned here because tsconfig's es2024 predates esbuild's
// known targets and it warns on every transform otherwise.
export default defineConfig({
  esbuild: { target: "es2022" },
  test: { include: ["tests/**/*.test.ts"] },
});
