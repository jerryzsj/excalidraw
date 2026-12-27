// T1 标准 MCP stdio server（JSON-RPC 2.0，换行分隔），协议版本 2024-11-05。
// 正式入口：外部 MCP 客户端 spawn 本进程即可经 stdio 调用真实画布。
// 命令经 HTTP 传输服务器(t1-transport-server.mjs)转发到浏览器内的
// MagicBoardServer，复用唯一写入口与写权/版本保护。不依赖 Playwright。
//
// stdout 仅输出协议消息（换行分隔 JSON-RPC）；诊断信息只走 stderr。
import readline from "node:readline";

import { createHttpClient } from "./t1-http-client.mjs";

const BASE = process.env.T1_TRANSPORT_URL || "http://127.0.0.1:4200";
const TOKEN = process.env.T1_BOARD_TOKEN || "t1-local";
const PROTOCOL_VERSION = "2024-11-05";

const call = createHttpClient(BASE, TOKEN);

const tools = [
  {
    name: "board.read_scene",
    description:
      "读取当前画布：全部元素(含软删除)、appState、files 与内容修订号(revision)。",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "board.apply_batch",
    description:
      "以唯一 AI 写入口增/改/删元素。需持有写权且 baseRev 与当前修订号一致；整批写入进入原生 undo 栈。",
    inputSchema: {
      type: "object",
      properties: {
        actor: { type: "string", enum: ["human", "ai"] },
        baseRev: { type: "number" },
        ops: { type: "array" },
      },
      required: ["actor", "baseRev", "ops"],
    },
  },
  {
    name: "board.acquire_write_lock",
    description: "获取画布写权(供回合协调 T3 在回合边界调用)。",
    inputSchema: {
      type: "object",
      properties: { actor: { type: "string", enum: ["human", "ai"] } },
      required: ["actor"],
    },
  },
  {
    name: "board.release_write_lock",
    description: "释放画布写权。",
    inputSchema: {
      type: "object",
      properties: { actor: { type: "string", enum: ["human", "ai"] } },
      required: ["actor"],
    },
  },
  {
    name: "board.get_state",
    description: "返回当前写权与修订号。",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "board.undo",
    description:
      "触发宿主接入的原生撤销（验证 AI 写入进入原生 undo 栈；生产由人工 Ctrl+Z 完成）。",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "board.redo",
    description:
      "触发宿主接入的原生重做（验证用途；生产由人工 Ctrl+Shift+Z 完成）。",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
];

const write = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
const respondError = (id, code, message) =>
  write({ jsonrpc: "2.0", id, error: { code, message } });

let initialized = false;

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    respondError(null, -32700, "parse error");
    return;
  }
  handle(req).catch((e) => respondError(req.id ?? null, -32603, String(e)));
});

async function handle(req) {
  const { id, method, params } = req;

  if (method === "initialize") {
    const clientVersion = params?.protocolVersion;
    if (clientVersion && clientVersion !== PROTOCOL_VERSION) {
      // 版本协商失败：报告服务端支持版本，由客户端决定是否继续。
      respondError(id ?? null, -32602, `unsupported protocol version ${clientVersion}; server supports ${PROTOCOL_VERSION}`);
      return;
    }
    respond(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: "magic-board", version: "0.1.0" },
    });
    return;
  }

  if (method === "notifications/initialized") {
    initialized = true;
    return; // 通知无响应
  }

  if (method === "ping") {
    respond(id, {});
    return;
  }

  if (!initialized) {
    respondError(id ?? null, -32002, "server not initialized");
    return;
  }

  if (method === "tools/list") {
    respond(id, { tools });
    return;
  }

  if (method === "tools/call") {
    const { name, arguments: args } = params ?? {};
    try {
      const result = await call(name, args);
      respond(id, {
        content: [{ type: "text", text: JSON.stringify(result) }],
        isError: false,
      });
    } catch (e) {
      respond(id, {
        content: [{ type: "text", text: String(e) }],
        isError: true,
      });
    }
    return;
  }

  respondError(id ?? null, -32601, `unknown method: ${method}`);
}
