// T1 正式 MCP 客户端测试：以独立外部进程 spawn 传输服务器 + MCP stdio server，
// 经真实 HTTP/stdio 传输调用同一真实画布，验证 MCP 协议合规与画布读写。
//
// 前置：Vite 宿主已在 4199 运行并已 connectMagicBoardTransport 接入 4200。
//   node t1-client-test.mjs
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.T1_BASE_URL || "http://127.0.0.1:4199";
const TRANSPORT = process.env.T1_TRANSPORT_URL || "http://127.0.0.1:4200";
const TOKEN = process.env.T1_BOARD_TOKEN || "t1-local";

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
};

const el = (type, id, over = {}) => ({
  id,
  type,
  x: 0,
  y: 0,
  width: 100,
  height: 80,
  angle: 0,
  strokeColor: "#1e1e1e",
  backgroundColor: "transparent",
  fillStyle: "hachure",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  seed: 1234,
  roundness: null,
  version: 1,
  versionNonce: Math.floor(Math.random() * 1e6),
  index: null,
  isDeleted: false,
  groupIds: [],
  frameId: null,
  boundElements: null,
  updated: Date.now(),
  created: Date.now(),
  link: null,
  locked: false,
  ...(type === "ellipse" ? { arc: null } : {}),
  ...over,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 启动传输服务器（4200，带浏览器）与一个无浏览器的 4201（断连超时用）----
function spawnTransport(port, extraEnv = {}) {
  return spawn(
    process.execPath,
    [path.join(__dirname, "t1-transport-server.mjs")],
    {
      cwd: __dirname,
      env: { ...process.env, T1_TRANSPORT_PORT: String(port), ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
const transport = spawnTransport(4200);
const transportNoBrowser = spawnTransport(4201, {
  T1_RESPONSE_TIMEOUT_MS: "1500",
});
await sleep(600);

// 打开真实浏览器加载宿主（宿主内 connectMagicBoardTransport 以 fetch 轮询传输服务器）。
// Playwright 仅作“打开浏览器”，正式传输是宿主内 HTTP fetch，而非 page.evaluate 模拟。
const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
const page = await browser.newPage();
await page.goto(HOST, { waitUntil: "domcontentloaded" });
await page.waitForFunction(
  () => window.__magicBoard != null && window.__excalidrawAPI != null,
  { timeout: 60000 },
);

// ---- 启动 MCP stdio server ----
const mcp = spawn(process.execPath, [path.join(__dirname, "t1-mcp-server.mjs")], {
  cwd: __dirname,
  env: { ...process.env, T1_TRANSPORT_URL: TRANSPORT, T1_BOARD_TOKEN: TOKEN },
  stdio: ["pipe", "pipe", "pipe"],
});

let mcpId = 1;
const pending = new Map();
const stdoutLines = [];
let mcpBuf = "";
mcp.stdout.on("data", (chunk) => {
  mcpBuf += chunk.toString();
  let nl;
  while ((nl = mcpBuf.indexOf("\n")) >= 0) {
    const line = mcpBuf.slice(0, nl).trim();
    mcpBuf = mcpBuf.slice(nl + 1);
    if (!line) {
      continue;
    }
    stdoutLines.push(line);
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      record("stdout only protocol messages", false, { badLine: line });
      continue;
    }
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      msg.error ? p.reject(msg.error) : p.resolve(msg.result);
    }
  }
});

function mcpRequest(method, params, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const id = mcpId++;
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject({ code: -32000, message: "client timeout waiting for response" });
      }
    }, timeoutMs);
    pending.set(id, {
      resolve: (r) => {
        clearTimeout(timer);
        resolve(r);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}
// 通知：无 id、无响应
function mcpNotify(method, params) {
  mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}
const callTool = async (name, args) => {
  const r = await mcpRequest("tools/call", { name, arguments: args });
  return JSON.parse(r.content[0].text);
};
const readIds = async () => {
  const s = await callTool("board.read_scene", {});
  return s.elements.filter((e) => !e.isDeleted).map((e) => e.id);
};
const readRev = async () => (await callTool("board.read_scene", {})).revision;

async function main() {
  // 1. initialize 版本协商
  const init = await mcpRequest("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "t1-client-test", version: "0.1.0" },
  });
  record(
    "initialize version negotiation",
    init.protocolVersion === "2024-11-05" && init.serverInfo?.name === "magic-board",
    init,
  );

  // 2. initialized 之前调用应被拒（-32002）
  const pre = await mcpRequest("tools/list", {}).catch((e) => e);
  record(
    "reject call before initialized",
    pre && pre.code === -32002,
    pre,
  );

  // 3. initialized 通知（无响应）
  mcpNotify("notifications/initialized", {});
  await sleep(100);

  // 4. ping / 未知方法
  const ping = await mcpRequest("ping", {});
  record("ping ok", ping && Object.keys(ping).length === 0, ping);
  const unknown = await mcpRequest("no.such.method", {}).catch((e) => e);
  record("unknown method error -32601", unknown && unknown.code === -32601, unknown);

  // 5. tools/list 与 schema
  const listed = await mcpRequest("tools/list", {});
  const names = (listed.tools || []).map((t) => t.name);
  const applySchema = (listed.tools || []).find((t) => t.name === "board.apply_batch")?.inputSchema;
  record(
    "tools/list schema matches",
    names.includes("board.apply_batch") &&
      names.includes("board.read_scene") &&
      applySchema?.required?.includes("actor") &&
      applySchema?.required?.includes("baseRev") &&
      applySchema?.required?.includes("ops"),
    { names, applySchema },
  );

  // 6. 读 ID（空画布）
  const empty = await readIds();
  record("read ids (empty)", Array.isArray(empty) && empty.length === 0, { empty });

  // 7. CRUD 增改删
  let rev = await readRev();
  const add = await callTool("board.apply_batch", {
    actor: "ai",
    baseRev: rev,
    ops: [{ op: "add", element: el("rectangle", "r1") }],
  });
  const afterAdd = await readIds();
  record("CRUD add", add.status === "applied" && afterAdd.includes("r1"), { add, afterAdd });

  rev = await readRev();
  const upd = await callTool("board.apply_batch", {
    actor: "ai",
    baseRev: rev,
    ops: [{ op: "update", id: "r1", patch: { x: 123 } }],
  });
  const r1x = (await callTool("board.read_scene", {})).elements.find((e) => e.id === "r1").x;
  record("CRUD update", upd.status === "applied" && r1x === 123, { upd, r1x });

  // 8. 人工 undo/redo（经宿主接入的原生撤销动作）
  rev = await readRev();
  await callTool("board.apply_batch", {
    actor: "ai",
    baseRev: rev,
    ops: [{ op: "add", element: el("ellipse", "e1", { x: 10, y: 10 }) }],
  });
  const beforeUndo = await readIds();
  await callTool("board.undo", {});
  const afterUndo = await readIds();
  record(
    "undo reverts AI write",
    beforeUndo.includes("e1") && !afterUndo.includes("e1"),
    { beforeUndo, afterUndo },
  );
  await callTool("board.redo", {});
  const afterRedo = await readIds();
  record("redo restores AI write", afterRedo.includes("e1"), { afterRedo });

  // 9. 锁冲突
  const acq = await callTool("board.acquire_write_lock", { actor: "human" });
  rev = await readRev();
  const blocked = await callTool("board.apply_batch", {
    actor: "ai",
    baseRev: rev,
    ops: [{ op: "add", element: el("rectangle", "blocked") }],
  });
  const afterBlock = await readIds();
  record(
    "lock conflict rejects AI write",
    acq.status === "acquired" && blocked.status === "write_guard" && !afterBlock.includes("blocked"),
    { acq, blocked, afterBlock },
  );
  await callTool("board.release_write_lock", { actor: "human" });

  // 10. 失败不写：过期修订号 + 非法批次
  rev = await readRev();
  const stale = await callTool("board.apply_batch", {
    actor: "ai",
    baseRev: rev - 1,
    ops: [{ op: "add", element: el("rectangle", "stale") }],
  });
  const afterStale = await readIds();
  record(
    "stale rev conflicts, no write",
    stale.status === "conflict" && !afterStale.includes("stale"),
    { stale, afterStale },
  );

  rev = await readRev();
  const invalid = await callTool("board.apply_batch", {
    actor: "ai",
    baseRev: rev,
    ops: [{ op: "add", element: el("rectangle", "r1") }], // 重复 id
  });
  record("invalid batch writes nothing", invalid.status === "invalid", { invalid });

  // 11. 删除
  rev = await readRev();
  const rm = await callTool("board.apply_batch", {
    actor: "ai",
    baseRev: rev,
    ops: [{ op: "remove", id: "e1" }],
  });
  const afterRm = await readIds();
  record("CRUD remove", rm.status === "applied" && !afterRm.includes("e1"), { rm, afterRm });

  // 12. 安全：错误 token / 错误 Origin 被拒（直接 HTTP 到传输服务器）
  const badToken = await fetch(`${TRANSPORT}/poll`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-board-token": "wrong", origin: HOST },
    body: "{}",
  });
  record("wrong board token rejected (403)", badToken.status === 403, { status: badToken.status });

  const badOrigin = await fetch(`${TRANSPORT}/poll`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-board-token": TOKEN, origin: "http://evil.example" },
    body: "{}",
  });
  record("wrong origin rejected (403)", badOrigin.status === 403, { status: badOrigin.status });

  // 13. 无画布连接：4201 无浏览器，/jsonrpc 应立即返回“no canvas connected”
  const t0 = Date.now();
  const noCanvasResp = await fetch("http://127.0.0.1:4201/jsonrpc", {
    method: "POST",
    headers: { "content-type": "application/json", "x-board-token": TOKEN },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "board.get_state", params: {} }),
  }).then((r) => r.json());
  const elapsed = Date.now() - t0;
  record(
    "no canvas connected → immediate clear error (not a 30s timeout)",
    noCanvasResp.error?.code === -32000 &&
      /no canvas connected/.test(noCanvasResp.error?.message) &&
      elapsed < 1400,
    { noCanvasResp, elapsed },
  );

  // 14. stdout 仅协议消息
  const nonJson = stdoutLines.filter((l) => {
    try {
      JSON.parse(l);
      return false;
    } catch {
      return true;
    }
  });
  record("stdout only protocol messages", nonJson.length === 0, { lines: stdoutLines.length, nonJson });

  mcp.kill();
  transport.kill();
  transportNoBrowser.kill();
  await browser.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\nT1 MCP client summary: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error("CLIENT TEST FATAL:", e);
  mcp.kill();
  transport.kill();
  transportNoBrowser.kill();
  browser?.close().catch(() => {});
  process.exit(2);
});
