import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// T2 隔离开发配置：独立 root / 端口 / outDir，不触碰 excalidraw-app/vite.config.mts。
const root = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  plugins: [react()],
  resolve: {
    // 与主应用一致：workspace 包解析到源码（excalidraw-source 条件）。
    conditions: ["excalidraw-source"],
  },
  server: {
    port: 5174,
    strictPort: false,
    watch: {
      // 忽略编辑工具产生的临时文件（tmpdir+rename），避免 watcher EBUSY 崩溃。
      ignored: ["**/*.tmp", "**/*.tmpdir/**", "**/.tmpdir/**"],
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2020",
  },
});
