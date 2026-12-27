// T1 传输服务器专项回归：无连接明确报错、死锁修复、派发后响应丢失语义、
// 多画布串写隔离、遗留队列清理、心跳重连、未知目标拒绝。
// 用原始 HTTP 模拟“外部客户端”与“浏览器宿主”，不依赖 Playwright。
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = "http://127.0.0.1:4202";
const TOKEN = "t1-local";

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
};

const server = spawn(process.execPath, [path.join(__dirname, "t1-transport-server.mjs")], {
  cwd: __dirname,
  env: {
    ...process.env,
    T1_TRANSPORT_PORT: "4202",
    T1_RESPONSE_TIMEOUT_MS: "1500",
    T1_HEARTBEAT_MS: "800",
  },
  stdio: ["ignore", "ignore", "pipe"],
});
await new Promise((r) => setTimeout(r, 600));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const jsonrpc = (id, method, params, target) => {
  const headers = { "content-type": "application/json", "x-board-token": TOKEN };
  if (target) headers["x-target-connection"] = target;
  return fetch(`${BASE}/jsonrpc`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
};

const poll = (connId) =>
  fetch(`${BASE}/poll`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-board-token": TOKEN,
      "x-connection-id": connId,
      origin: "http://127.0.0.1:4199",
    },
    body: "{}",
  });

const respond = (connId, id, result) =>
  fetch(`${BASE}/respond`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-board-token": TOKEN,
      "x-connection-id": connId,
      origin: "http://127.0.0.1:4199",
    },
    body: JSON.stringify({ id, result }),
  }).then((r) => r.json());

// 等待心跳过期后绑定新连接（释放上一绑定）
const bindFresh = async (connId) => {
  await sleep(900); // > HEARTBEAT_MS
  await poll(connId);
};

async function main() {
  // B) 无活跃画布：立即明确报错（不静默入队给后来画布）
  const rawB = await jsonrpc(2, "board.get_state", {});
  const respB = await rawB.json();
  record(
    "B: no canvas → immediate clear error",
    rawB.status === 503 && respB.error?.code === -32000 && /no canvas connected/.test(respB.error?.message),
    { status: rawB.status, respB },
  );

  // A) 绑定后正常交付（死锁回归）
  await bindFresh("conn-a");
  const clientA = jsonrpc(1, "board.get_state", {});
  await sleep(200);
  const polledA = await poll("conn-a");
  const polledABody = polledA.status === 200 ? await polledA.json() : null;
  const gotA = polledABody?.commands?.some((c) => c.id === 1);
  record("A: bound canvas retrieves command (no deadlock)", gotA, { polledABody });
  if (gotA) await respond("conn-a", 1, { status: "ok" });
  const respA = await (await clientA).json();
  record("A: client got response", !respA.error, { respA });

  // C) 已派发但响应丢失 → “结果未知”，明确原目标连接
  await bindFresh("conn-a2");
  const clientC = jsonrpc(3, "board.get_state", {});
  await sleep(150);
  const polledC = await poll("conn-a2");
  const polledCBody = polledC.status === 200 ? await polledC.json() : null;
  const dispatchedC = polledCBody?.commands?.some((c) => c.id === 3);
  record("C: command dispatched", dispatchedC, { polledCBody });
  const respC = await (await clientC).json(); // 不回 /respond，等超时
  record(
    "C: dispatched-but-lost → result unknown + target connection",
    respC.error?.code === -32002 && /result unknown/.test(respC.error?.message) && /conn-a2/.test(respC.error?.message),
    respC,
  );

  // D) 多画布串写隔离：第二个连接被拒
  await bindFresh("conn-d1");
  const pollD2 = await poll("conn-d2");
  const pollD2Body = pollD2.status === 403 ? await pollD2.json() : null;
  record(
    "D: second canvas rejected (no cross-write)",
    pollD2.status === 403 && /another canvas/.test(pollD2Body?.error || ""),
    { status: pollD2.status, body: pollD2Body },
  );

  // G) 遗留队列不被新画布消费：原连接断开后其命令被清理，新画布取不到
  await bindFresh("conn-g1");
  const clientG = jsonrpc(5, "board.get_state", {}); // 绑定 conn-g1
  await sleep(900); // 心跳过期(800ms)，命令仍在队列
  const pollG2 = await poll("conn-g2"); // 触发释放 g1 + 清理 g1 命令 + 绑定 g2
  const pollG2Body = pollG2.status === 200 ? await pollG2.json() : null;
  const respG = await (await clientG).json();
  record(
    "G: leftover command not consumed by new canvas",
    respG.error?.code === -32000 &&
      /not delivered/.test(respG.error?.message) &&
      (pollG2Body?.commands || []).length === 0,
    { respG, pollG2Body },
  );

  // E) 心跳过期后重连
  await bindFresh("conn-e");
  const pollE = await poll("conn-e");
  record("E: reconnect after heartbeat ok", pollE.status === 200, { status: pollE.status });

  // F) 未知目标拒绝
  const rawF = await jsonrpc(4, "board.get_state", {}, "nonexistent");
  const respF = await rawF.json();
  record(
    "F: unknown target rejected",
    rawF.status === 403 && /unknown target/.test(respF.error || ""),
    { status: rawF.status, respF },
  );

  server.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nT1 transport regression: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error("TRANSPORT TEST FATAL:", e);
  server.kill();
  process.exit(2);
});
