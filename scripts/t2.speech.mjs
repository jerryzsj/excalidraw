import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const maxBytes = 16000 * 2 * 30;
const script = readFileSync(
  new URL("./t2.speech.ps1", import.meta.url),
  "utf8",
);
const command = Buffer.from(script, "utf16le").toString("base64");

// Only the fixed script goes on the command line. Audio and text stay in pipes.
const recognize = (pcm, res) =>
  new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      reject(new Error("Unavailable"));
      return;
    }
    const root = process.env.SystemRoot;
    const home = join(root, "System32", "WindowsPowerShell", "v1.0");
    const child = execFile(
      join(home, "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", command],
      {
        windowsHide: true,
        timeout: pcm ? 45000 : 8000,
        maxBuffer: 65536,
        env: {
          SystemRoot: root,
          windir: root,
          PSModulePath: join(home, "Modules"),
        },
      },
      (error, stdout) => {
        res.off("close", cancel);
        if (error) {
          reject(error);
        } else {
          resolve(stdout.replace(/[\r\n]+/g, " ").trim());
        }
      },
    );
    const cancel = () => child.kill();
    res.once("close", cancel);
    // An engine initialization failure can close the pipe before end().
    child.stdin.once("error", cancel);
    child.stdin.end(pcm);
  });

async function readPCM(req, res) {
  const chunks = [];
  let size = 0;
  const timer = setTimeout(() => {
    if (!res.writableEnded && !res.destroyed) {
      res.setHeader("Connection", "close");
      res.writeHead(408).end("{}", () => req.destroy());
    }
  }, 10000);
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if (res.writableEnded || res.destroyed) {
        return;
      }
      size += chunk.length;
      if (size > maxBytes) {
        req.resume();
        res.writeHead(413).end("{}");
        return;
      }
      chunks.push(chunk);
    }
    if (res.writableEnded || res.destroyed) {
      return;
    }
    if (!size || size % 2) {
      res.writeHead(400).end("{}");
      return;
    }
    return Buffer.concat(chunks, size);
  } finally {
    clearTimeout(timer);
  }
}

export const speechPlugin = () => ({
  name: "t2-local-speech",
  apply: "serve",
  configureServer(server) {
    let busy = false;
    server.middlewares.use(async (req, res, next) => {
      if (req.url !== "/__t2/speech") {
        return next();
      }
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      const host = `127.0.0.1:${req.socket.localPort}`;
      const check = req.method === "GET";
      const { headers } = req;
      if (
        req.socket.remoteAddress !== "127.0.0.1" ||
        headers.host !== host ||
        headers["sec-fetch-site"] !== "same-origin" ||
        ((!check || headers.origin !== undefined) &&
          headers.origin !== `http://${host}`)
      ) {
        return res.writeHead(403).end("{}");
      }
      if (!check && req.method !== "POST") {
        return res.writeHead(405).end("{}");
      }
      if (Number(headers["content-length"]) > (check ? 0 : maxBytes)) {
        req.resume();
        return res.writeHead(413).end("{}");
      }
      if (
        !check &&
        (headers["content-type"] !== "application/octet-stream" ||
          headers["x-t2-speech"] !== "local" ||
          headers["content-encoding"])
      ) {
        return res.writeHead(415).end("{}");
      }
      if (busy) {
        return res.writeHead(429).end("{}");
      }
      busy = true;
      try {
        const pcm = check ? undefined : await readPCM(req, res);
        if (res.writableEnded || res.destroyed) {
          return;
        }
        const text = await recognize(pcm, res);
        res.end(JSON.stringify(check ? { available: true } : { text }));
      } catch (error) {
        if (!res.writableEnded && !res.destroyed) {
          res.statusCode = check ? 200 : error?.killed ? 504 : 503;
          res.end(JSON.stringify({ available: false }));
        }
      } finally {
        busy = false;
      }
    });
  },
});
