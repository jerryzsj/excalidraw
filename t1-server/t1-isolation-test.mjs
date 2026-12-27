// T1 真实浏览器隔离实证：两真实画布 + 显式拒绝证据。
// 记录：(1) 额外连接被显式 403 拒绝及响应体；(2) 命令只投递到绑定的那个画布；
//       (3) 未投递到另一个画布（无串写）。
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = "t1-local";
const PORT = 4200;
const HOST = "http://127.0.0.1:4199";

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
};

const server = spawn(process.execPath, [path.join(__dirname, "t1-transport-server.mjs")], {
  cwd: __dirname,
  env: { ...process.env, T1_TRANSPORT_PORT: String(PORT) },
  stdio: ["ignore", "ignore", "ignore"],
});
await new Promise((r) => setTimeout(r, 600));

const browser = await chromium.launch({ channel: "chrome" });
const pageA = await browser.newPage();
const pageB = await browser.newPage();
for (const p of [pageA, pageB]) {
  await p.goto(HOST, { waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => window.__magicBoard != null, { timeout: 30000 });
}
await new Promise((r) => setTimeout(r, 1500)); // 两画布都开始轮询

// (1) 显式拒绝：第三个观察连接 /poll → 403 "another canvas"
const observer = await fetch(`http://127.0.0.1:${PORT}/poll`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-board-token": TOKEN,
    "x-connection-id": "observer",
    origin: HOST,
  },
  body: "{}",
});
const observerBody = observer.status === 403 ? await observer.json() : null;
record(
  "extra canvas explicitly rejected (403 + reason)",
  observer.status === 403 && /another canvas/.test(observerBody?.error || ""),
  { status: observer.status, body: observerBody },
);

// (2)+(3) 命令只投递到绑定的画布
const cmd = await fetch(`http://127.0.0.1:${PORT}/jsonrpc`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-board-token": TOKEN },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "board.acquire_write_lock",
    params: { actor: "human" },
  }),
}).then((r) => r.json());
await new Promise((r) => setTimeout(r, 800));
const actorA = await pageA.evaluate(() => window.__magicBoard.getActiveActor());
const actorB = await pageB.evaluate(() => window.__magicBoard.getActiveActor());
record(
  "command delivered to exactly one (bound) canvas",
  (actorA === "human") !== (actorB === "human"),
  { cmd, actorA, actorB },
);
record(
  "no cross-write to the other canvas",
  (actorA === "human" && actorB === null) || (actorB === "human" && actorA === null),
  { actorA, actorB },
);

await browser.close();
server.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\nT1 isolation summary: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
