// T1 传输服务器（Node，仅内置 http）：真实 JSON-RPC over HTTP 传输。
//
// 安全边界：
//  - 默认不启动：本进程需显式运行（不与宿主/测试自动拉起）。
//  - 仅监听 127.0.0.1，不暴露到局域网。
//  - 校验画布令牌 x-board-token（默认 t1-local），防止连到错误画布。
//  - 浏览器端点 /poll、/respond 校验 Origin，拒绝跨站页面劫持。
//
// 端点：
//  - POST /jsonrpc  外部客户端（MCP/CLI）发命令，等待浏览器响应。
//  - POST /poll     浏览器拉取待处理命令。
//  - POST /respond  浏览器回传命令结果。
import http from "node:http";

const PORT = Number(process.env.T1_TRANSPORT_PORT || 4200);
const TOKEN = process.env.T1_BOARD_TOKEN || "t1-local";
const RESPONSE_TIMEOUT_MS = Number(process.env.T1_RESPONSE_TIMEOUT_MS || 30000);
const ALLOWED_ORIGINS = (process.env.T1_ALLOWED_ORIGINS || "http://127.0.0.1:4199,http://localhost:4199")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const pendingCommands = [];
const pendingResponses = new Map();
const dispatched = new Set();
let nextId = 1;

// 单一画布绑定：同一传输服务器只服务一个浏览器画布，防止多画布串写。
let activeConnectionId = null;
let lastPollAt = 0;
const HEARTBEAT_MS = Number(process.env.T1_HEARTBEAT_MS || 5000);

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });

const ok = (res, obj, code = 200) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
};

const forbidden = (res, why) => ok(res, { error: why }, 403);

const hasToken = (req) => req.headers["x-board-token"] === TOKEN;
const originAllowed = (req) => {
  const origin = req.headers["origin"];
  if (origin === undefined) {
    return false;
  }
  return ALLOWED_ORIGINS.includes(origin);
};

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "content-type,x-board-token,x-connection-id,x-target-connection",
  );
  res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    const url = new URL(req.url, "http://127.0.0.1");
    const body = await readBody(req);

    if (url.pathname === "/jsonrpc" && req.method === "POST") {
      // 外部客户端：Node 客户端通常不带 Origin；浏览器跨站请求会带 Origin，拒绝。
      const origin = req.headers["origin"];
      if (origin !== undefined && !ALLOWED_ORIGINS.includes(origin)) {
        return forbidden(res, "origin not allowed");
      }
      if (!hasToken(req)) {
        return forbidden(res, "invalid board token");
      }
      const target = req.headers["x-target-connection"];
      if (target && target !== activeConnectionId) {
        return forbidden(res, "unknown target connection");
      }
      if (activeConnectionId === null) {
        // 无活跃画布：立即明确报错，而不是入队后被后来的画布误消费
        return ok(
          res,
          {
            jsonrpc: "2.0",
            id: body.id ?? nextId++,
            error: { code: -32000, message: "no canvas connected" },
          },
          503,
        );
      }
      const id = body.id ?? nextId++;
      // 命令绑定入队时的活跃连接；无活跃连接则 connectionId 为 null，永不投递（超时“未投递”）
      const command = {
        id,
        method: body.method,
        params: body.params,
        connectionId: activeConnectionId,
      };
      // 先入队，再等待浏览器响应（否则浏览器无命令可取，死锁）
      pendingCommands.push(command);
      const response = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingResponses.delete(id);
          if (dispatched.has(id)) {
            // 已派发但响应丢失：结果未知，不虚称未执行、不回滚。
            // 明确原目标连接，避免在别的画布上重读误当成本画布写入结果。
            dispatched.delete(id);
            resolve({
              jsonrpc: "2.0",
              id,
              error: {
                code: -32002,
                message: `timeout: result unknown (command dispatched to connection ${command.connectionId}); re-read that same canvas to verify, not another canvas`,
              },
            });
          } else {
            // 未投递：从队列移除，避免之后被浏览器捡起而误执行
            const idx = pendingCommands.findIndex((c) => c.id === id);
            if (idx >= 0) {
              pendingCommands.splice(idx, 1);
            }
            resolve({
              jsonrpc: "2.0",
              id,
              error: {
                code: -32000,
                message: "timeout: command not delivered (canvas unreachable)",
              },
            });
          }
        }, RESPONSE_TIMEOUT_MS);
        pendingResponses.set(id, (r) => {
          clearTimeout(timer);
          resolve(r);
        });
      });
      return ok(res, response);
    }

    if (url.pathname === "/poll" && req.method === "POST") {
      if (!originAllowed(req)) {
        return forbidden(res, "origin not allowed");
      }
      if (!hasToken(req)) {
        return forbidden(res, "invalid board token");
      }
      const connId = req.headers["x-connection-id"];
      if (!connId) {
        return forbidden(res, "missing connection id");
      }
      const now = Date.now();
      // 心跳超时释放旧绑定，允许断线后重连；并清理旧连接的未投递命令
      if (activeConnectionId !== null && now - lastPollAt > HEARTBEAT_MS) {
        const old = activeConnectionId;
        activeConnectionId = null;
        for (let i = pendingCommands.length - 1; i >= 0; i--) {
          if (pendingCommands[i].connectionId === old) {
            const c = pendingCommands.splice(i, 1)[0];
            const resolve = pendingResponses.get(c.id);
            if (resolve) {
              pendingResponses.delete(c.id);
              resolve({
                jsonrpc: "2.0",
                id: c.id,
                error: { code: -32000, message: "timeout: command not delivered (canvas disconnected)" },
              });
            }
          }
        }
      }
      if (activeConnectionId === null) {
        activeConnectionId = connId; // 绑定唯一画布
      } else if (activeConnectionId !== connId) {
        // 多画布歧义：安全拒绝，不把命令送到错误的画布
        return forbidden(res, "another canvas is already connected");
      }
      lastPollAt = now;
      // 只投递给绑定到本连接的命令，避免把上一连接的遗留命令送到新画布
      const commands = [];
      for (let i = 0; i < pendingCommands.length && commands.length < 10; i++) {
        if (pendingCommands[i].connectionId === connId) {
          commands.push(pendingCommands.splice(i, 1)[0]);
          i--;
        }
      }
      for (const c of commands) {
        dispatched.add(c.id);
      }
      return ok(res, { commands });
    }

    if (url.pathname === "/respond" && req.method === "POST") {
      if (!originAllowed(req)) {
        return forbidden(res, "origin not allowed");
      }
      if (!hasToken(req)) {
        return forbidden(res, "invalid board token");
      }
      if (req.headers["x-connection-id"] !== activeConnectionId) {
        return forbidden(res, "unknown connection");
      }
      const { id, result, error } = body;
      const resolve = pendingResponses.get(id);
      if (resolve) {
        pendingResponses.delete(id);
        dispatched.delete(id);
        resolve({ jsonrpc: "2.0", id, result, error });
      }
      return ok(res, { ok: true });
    }

    res.writeHead(404);
    res.end("not found");
  } catch (e) {
    ok(res, { error: String(e) }, 400);
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`t1-transport-server http://127.0.0.1:${PORT} (token ${TOKEN ? "set" : "unset"})`);
});
