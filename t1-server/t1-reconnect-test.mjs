// T1 真实浏览器补充实证：客户端意图选非绑定画布（未知目标）、画布失联后重连。
// 覆盖 transport-test.mjs（HTTP 层）之外的真实浏览器场景。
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
  env: { ...process.env, T1_TRANSPORT_PORT: String(PORT), T1_HEARTBEAT_MS: "1500" },
  stdio: ["ignore", "ignore", "ignore"],
});
await new Promise((r) => setTimeout(r, 600));

const browser = await chromium.launch({ channel: "chrome" });

async function openCanvas(name) {
  const page = await browser.newPage();
  await page.goto(HOST, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__magicBoard != null, { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 1200)); // 让轮询开始
  return page;
}

const jsonrpc = (id, method, params, target) => {
  const headers = { "content-type": "application/json", "x-board-token": TOKEN };
  if (target) headers["x-target-connection"] = target;
  return fetch(`http://127.0.0.1:${PORT}/jsonrpc`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
};

async function main() {
  // 画布 A 绑定
  const pageA = await openCanvas("A");

  // (1) 客户端意图选非绑定画布 B → 403 "unknown target connection"
  const rawSelB = await jsonrpc(1, "board.get_state", {}, "b-intended");
  const selBBody = await rawSelB.json();
  record(
    "client intent to select non-bound canvas → 403 unknown target",
    rawSelB.status === 403 && /unknown target/.test(selBBody?.error || ""),
    { status: rawSelB.status, body: selBBody },
  );

  // (2) A 失联（关闭页面）→ 心跳过期 → B 重连绑定并收到命令
  const cmdA = jsonrpc(2, "board.acquire_write_lock", { actor: "human" });
  const respA = await (await cmdA).json(); // A 仍在，应成功
  record("command delivered to A while bound", respA.result?.status === "acquired", { respA });

  await pageA.close(); // A 失联
  await new Promise((r) => setTimeout(r, 2500)); // > HEARTBEAT_MS 1500，释放绑定

  const pageB = await openCanvas("B"); // B 重连
  const cmdB = jsonrpc(3, "board.acquire_write_lock", { actor: "ai" });
  const respB = await (await cmdB).json();
  const actorB = await pageB.evaluate(() => window.__magicBoard.getActiveActor());
  record(
    "after A disconnect, B reconnects and receives commands",
    respB.result?.status === "acquired" && actorB === "ai",
    { respB, actorB },
  );

  await browser.close();
  server.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nT1 reconnect summary: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error("RECONNECT TEST FATAL:", e);
  browser?.close().catch(() => {});
  server.kill();
  process.exit(2);
});
