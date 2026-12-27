import { randomUUID } from "node:crypto";

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

const TIMEOUT_MS = 8000;
const MB = 1024 * 1024;

const fail = (
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
) => {
  res.statusCode = status;
  res.end(JSON.stringify({ ok: false, code, message }));
};

const body = async (req: IncomingMessage, limit: number) => {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw new Error("Too large");
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
};

// One local editor and one in-flight command. SSE has no replay buffer:
// a lost acknowledgement must never trigger an automatic second write.
export const createCanvasRelay = (timeoutMs = TIMEOUT_MS) => {
  const editors = new Set<ServerResponse>();
  let pending: {
    id: string;
    finish: (response?: unknown) => void;
  } | null = null;

  return async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => {
    if (!req.url?.startsWith("/__t1/")) {
      return next();
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    const host = `127.0.0.1:${req.socket.localPort}`;
    const origin = `http://${host}`;
    const cli = req.url === "/__t1/command";
    // Reject DNS rebinding, cross-origin subresources, forms and preflights.
    // Local processes on this machine are trusted in the opt-in dev mode.
    if (
      req.socket.remoteAddress !== "127.0.0.1" ||
      req.headers.host !== host ||
      (cli
        ? req.headers.origin !== undefined ||
          req.headers["sec-fetch-site"] !== undefined
        : req.headers["sec-fetch-site"] !== "same-origin" ||
          (req.headers.origin !== undefined && req.headers.origin !== origin))
    ) {
      return fail(res, 403, "FORBIDDEN", "Local T1 clients only");
    }
    if (req.url === "/__t1/events" && req.method === "GET") {
      res.setHeader("Content-Type", "text/event-stream");
      res.write(": connected\n\n");
      editors.add(res);
      res.on("close", () => editors.delete(res));
      return;
    }
    if (
      req.method !== "POST" ||
      req.headers["content-type"] !== "application/json" ||
      (cli ? req.headers["x-t1-client"] !== "cli" : req.url !== "/__t1/result")
    ) {
      return fail(res, 400, "INVALID_REQUEST", "Invalid T1 route or headers");
    }
    let data;
    try {
      data = await body(req, cli ? MB : 32 * MB);
    } catch {
      return fail(res, 400, "INVALID_REQUEST", "Invalid or oversized JSON");
    }

    if (!cli) {
      if (
        !pending ||
        data?.id !== pending.id ||
        typeof data?.response?.ok !== "boolean"
      ) {
        return fail(res, 409, "STALE_RESULT", "No matching pending command");
      }
      pending.finish(data.response);
      res.end("{}");
      return;
    }
    if (
      !["canvas.read", "canvas.getElements", "canvas.apply"].includes(
        data?.command,
      )
    ) {
      return fail(res, 400, "INVALID_REQUEST", "Unknown canvas command");
    }
    if (editors.size !== 1) {
      return fail(
        res,
        409,
        editors.size ? "MULTIPLE_EDITORS" : "NOT_READY",
        "Open exactly one T1 editor",
      );
    }
    if (pending) {
      return fail(res, 409, "BUSY", "A command is still in flight");
    }
    const [editor] = editors;
    const id = randomUUID();
    const lost = () => {
      if (pending?.id === id) {
        pending.finish();
      }
    };
    const timer = setTimeout(lost, timeoutMs);
    pending = {
      id,
      finish(response) {
        clearTimeout(timer);
        editor.off("close", lost);
        pending = null;
        if (response) {
          res.end(JSON.stringify(response));
        } else {
          fail(
            res,
            504,
            "RESULT_UNKNOWN",
            "Editor disconnected or timed out. Read the scene before retrying.",
          );
        }
      },
    };
    editor.once("close", lost);
    const deadline = Date.now() + timeoutMs;
    editor.write(
      `data: ${JSON.stringify({ id, deadline, request: data })}\n\n`,
    );
  };
};

export const t1Plugin = (): Plugin => ({
  name: "t1-local-canvas",
  apply: (_, env) => env.command === "serve" && env.mode === "t1",
  config: () => ({
    server: { host: "127.0.0.1", strictPort: true, open: false },
    // This single-editor mode has no collaboration backend. The upstream
    // Firebase module parses this JSON on import even with collab disabled.
    define: {
      "import.meta.env.VITE_APP_FIREBASE_CONFIG": JSON.stringify("{}"),
    },
  }),
  configureServer(server) {
    const relay = createCanvasRelay();
    server.middlewares.use((req, res, next) => {
      relay(req, res, next).catch(next);
    });
  },
});
