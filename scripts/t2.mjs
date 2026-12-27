#!/usr/bin/env node
// node scripts/t2.mjs
import { fileURLToPath, pathToFileURL } from "node:url";

import { createServer } from "vite";
import checker from "vite-plugin-checker";

import { t1Plugin } from "../excalidraw-app/canvas-gateway/transport/plugin.ts";

import { speechPlugin } from "./t2.speech.mjs";

const fromRoot = (path) =>
  fileURLToPath(new URL(`../${path}`, import.meta.url));
const host = "127.0.0.1";

const entry = {
  name: "t2-entry",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const path = req.url?.split("?")[0];
      if (path === "/" || path === "/index.html") {
        res.writeHead(302, { Location: "/t2.html" });
        res.end();
        return;
      }
      next();
    });
  },
};

/** Serve the T2 UI and an isolated instance of the real T1 local relay. */
export async function startT2(port = 5272) {
  const server = await createServer({
    root: fromRoot("excalidraw-app"),
    mode: "t1",
    plugins: [
      entry,
      t1Plugin(),
      speechPlugin(),
      {
        ...checker({
          root: fromRoot("./"),
          typescript: true,
          overlay: { initialIsOpen: false, badgeStyle: "bottom: 120px" },
        }),
        // Use the checker's own external module under a same-origin CSP.
        transformIndexHtml: () => [
          {
            tag: "script",
            attrs: {
              type: "module",
              src: "/@vite-plugin-checker-runtime-entry",
            },
          },
        ],
      },
    ],
    appType: "mpa",
    configFile: false,
    envFile: false,
    publicDir: false,
    cacheDir: fromRoot("node_modules/.t2-vite"),
    resolve: { conditions: ["excalidraw-source"] },
    // The installed React plugin calls loadEnv even with envFile disabled.
    esbuild: { jsx: "automatic" },
    css: {
      preprocessorOptions: {
        scss: { api: "modern-compiler", silenceDeprecations: ["mixed-decls"] },
      },
    },
    optimizeDeps: {
      entries: ["t2.html"],
      include: ["react", "react-dom/client", "react/jsx-runtime"],
    },
    server: {
      host,
      port,
      // Absolute local asset URLs also avoid the editor's fallback font CDN.
      origin: `http://${host}:${port}`,
      strictPort: true,
      cors: false,
      watch: null,
      headers: {
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "unload=(self)",
        "Content-Security-Policy": [
          "default-src 'self'",
          "script-src 'self' 'wasm-unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self' data: blob:",
          "worker-src 'self' blob:",
          `connect-src 'self' data: blob: ws://${host}:${port}`,
          "frame-src 'none'",
          "object-src 'none'",
          "form-action 'none'",
          "base-uri 'none'",
        ].join("; "),
      },
    },
  });
  try {
    await server.listen();
    return server;
  } catch (error) {
    await server.close();
    throw error;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const server = await startT2();
  process.stdout.write(`T2 · ${server.resolvedUrls.local[0]}t2.html\n`);
}
