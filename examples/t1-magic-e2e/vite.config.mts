import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";

// 最小化的 Excalidraw 源码宿主：与 excalidraw-app 相同的 source 解析与 scss 配置。
export default defineConfig({
  plugins: [react(), svgr()],
  css: {
    preprocessorOptions: {
      scss: {
        api: "modern-compiler",
      },
    },
  },
  resolve: {
    // 让 @excalidraw/* 解析到工作区源码而非 dist
    conditions: ["excalidraw-source"],
  },
  server: {
    host: "127.0.0.1",
    port: 4199,
    strictPort: true,
    open: false,
    fs: {
      // 允许访问仓库根下被相对引用的 packages 源码
      allow: ["../.."],
    },
    watch: {
      // 忽略编辑工具产生的临时文件，避免 EBUSY 崩溃
      ignored: ["**/*.tmp", "**/*.tmpdir/**", "**/.tmpdir/**"],
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      target: "es2022",
    },
  },
});
