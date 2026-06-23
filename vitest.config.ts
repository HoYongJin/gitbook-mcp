import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // src/index.ts is the process launcher (signals/exit) — exercised only by a
      // subprocess e2e, out of scope for unit coverage. Everything else counts,
      // including both transports.
      exclude: ["src/index.ts", "**/*.d.ts"],
      // Thresholds set ~5 pts below current actuals (stmts 87 / branch 80 /
      // funcs 84 / lines 89) so normal drift and coverage-provider version
      // bumps don't flip CI red, while still catching real coverage regressions.
      // Branch is lower because some http.ts reaper branches are timing-driven
      // and impractical to hit without flaky fake-timer tests.
      thresholds: {
        statements: 80,
        branches: 74,
        functions: 78,
        lines: 80,
      },
    },
  },
});
