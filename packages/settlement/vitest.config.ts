import { defineConfig } from "vitest/config";

// Thresholds set about 5 points below the suite's coverage when the package
// was split out of the SDK (statements 88 / branches 87 / functions 65 /
// lines 88). The skeleton channels' methods only throw and are not all
// called. Coverage runs only with --coverage (CI and local opt-in).
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      thresholds: {
        lines: 83,
        branches: 80,
        functions: 60,
        statements: 83,
      },
    },
  },
});
