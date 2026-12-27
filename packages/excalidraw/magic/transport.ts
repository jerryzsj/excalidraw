import type { MagicBoardServer } from "./mcp";

/**
 * 浏览器侧可复用的传输接线：让挂在真实画布上的 MagicBoardServer 对外服务。
 *
 * 宿主（含 T2 的统一画布）在挂载 Excalidraw 并建好 MagicBoardServer 后，
 * 调用 `connectMagicBoardTransport(server, { url, token })`，即可让外部客户端
 * 经 Node 传输服务器调用画布。默认不开启：只有宿主显式调用本函数才接线。
 *
 * 走 HTTP 轮询(fetch)，不依赖 Playwright；Playwright 仅用于端到端验证。
 * 每个接线实例生成唯一 connectionId，供传输服务器绑定单一画布、拒绝多画布串写。
 */
export type MagicTransportOptions = {
  /** Node 传输服务器地址，例如 http://127.0.0.1:4200 */
  url: string;
  /** 画布令牌，与服务端的 T1_BOARD_TOKEN 一致，防止连到错误的画布 */
  token: string;
  /** 轮询间隔(ms)，默认 50 */
  pollMs?: number;
  /** 单次 fetch 超时(ms)，默认 5000；超时中止，避免请求悬挂拖死轮询 */
  fetchTimeoutMs?: number;
};

const genConnectionId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function connectMagicBoardTransport(
  server: MagicBoardServer,
  options: MagicTransportOptions,
): () => void {
  const { url, token, pollMs = 50, fetchTimeoutMs = 5000 } = options;
  const connectionId = genConnectionId();
  let stopped = false;
  let timer: number | null = null;
  let inFlight: AbortController | null = null;

  const doFetch = async (path: string, body: unknown): Promise<Response> => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), fetchTimeoutMs);
    inFlight = controller;
    try {
      return await fetch(`${url}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-board-token": token,
          "x-connection-id": connectionId,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timeout);
      if (inFlight === controller) {
        inFlight = null;
      }
    }
  };

  const poll = async () => {
    if (stopped) {
      return;
    }
    let nextDelay = pollMs;
    try {
      const res = await doFetch("/poll", {});
      if (res.status === 403 || res.status === 409) {
        // 多画布歧义/被拒：退避重试，避免 50ms 忙轮询
        nextDelay = 2000;
      } else if (res.status !== 200) {
        throw new Error(`poll rejected: ${res.status}`);
      } else {
        const { commands } = (await res.json()) as {
          commands: { id: number; method: string; params?: unknown }[];
        };
        for (const cmd of commands) {
          const response = server.handle({
            jsonrpc: "2.0",
            id: cmd.id,
            method: cmd.method,
            params: cmd.params,
          });
          await doFetch("/respond", response);
        }
      }
    } catch {
      // 服务器不可达/超时：下轮重试
    }
    timer = window.setTimeout(poll, nextDelay);
  };

  poll();

  return () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
    }
    // 中止在途 fetch，避免 stop 后仍排队
    inFlight?.abort();
  };
}
