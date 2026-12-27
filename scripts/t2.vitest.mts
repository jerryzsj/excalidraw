import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

import base from "../vitest.config.mts";

const fromRoot = (path: string) =>
  fileURLToPath(new URL(`../${path}`, import.meta.url));

const allTests = process.env.T2_FULL === "1";

export default defineConfig({
  ...base,
  root: fromRoot("./"),
  envDir: fromRoot("node_modules/.t2-no-env"),
  cacheDir: fromRoot("node_modules/.t2-vitest"),
  css: {
    preprocessorOptions: {
      scss: { api: "modern-compiler", silenceDeprecations: ["mixed-decls"] },
    },
  },
  test: {
    ...base.test,
    maxWorkers: allTests ? 2 : 1,
    minWorkers: 1,
    include: allTests
      ? configDefaults.include
      : [
          "excalidraw-app/tests/t2/**/*.test.{ts,tsx}",
          "packages/excalidraw/tests/{interactivity,contextmenu,history,viewMode,crossDocument,t1PendingInput,excalidraw}.test.tsx",
          "excalidraw-app/tests/t1/**/*.test.{ts,tsx}",
        ],
  },
});
