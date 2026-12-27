import type { Actor, MagicOp } from "./types";
import type { MagicBoard } from "./MagicBoard";

/**
 * T1 的 MCP/JSON-RPC 命令面(传输无关)。
 *
 * 这是 AI 侧(T5 调度/路由)与 T1 之间的工具协议。任何具体传输
 * (stdio MCP server、HTTP、CLI)只需把请求 JSON 交给 `handle()`，
 * 把返回的响应 JSON 原样回传即可。
 */

export type JsonRpcRequest = {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params?: unknown;
};

export type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

/** JSON-RPC 2.0 标准错误码。 */
const ERR_INVALID_PARAMS = -32602;
const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INTERNAL = -32603;

class JsonRpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export const MAGIC_MCP_TOOLS = [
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
] as const;

export class MagicBoardServer {
  constructor(private readonly board: MagicBoard) {}

  listTools() {
    return MAGIC_MCP_TOOLS;
  }

  handle(request: JsonRpcRequest): JsonRpcResponse {
    const { id, method } = request;
    try {
      return { jsonrpc: "2.0", id, result: this.dispatch(method, request.params) };
    } catch (error) {
      const code =
        error instanceof JsonRpcError ? error.code : ERR_INTERNAL;
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code,
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  private dispatch(method: string, params: unknown): unknown {
    switch (method) {
      case "board.read_scene":
        return this.board.readScene();
      case "board.apply_batch": {
        const p = this.asParams(params);
        if (
          !this.isActor(p?.actor) ||
          typeof p?.baseRev !== "number" ||
          !Number.isFinite(p?.baseRev) ||
          !Array.isArray(p?.ops)
        ) {
          throw new JsonRpcError(
            ERR_INVALID_PARAMS,
            "invalid params for board.apply_batch: need {actor: 'human'|'ai', baseRev: finite number, ops: array}",
          );
        }
        return this.board.applyBatch(p.actor, p.baseRev, p.ops as MagicOp[]);
      }
      case "board.acquire_write_lock": {
        const p = this.asParams(params);
        if (!this.isActor(p?.actor)) {
          throw new JsonRpcError(
            ERR_INVALID_PARAMS,
            "invalid params for board.acquire_write_lock: need {actor: 'human'|'ai'}",
          );
        }
        return this.board.acquireWriteLock(p.actor);
      }
      case "board.release_write_lock": {
        const p = this.asParams(params);
        if (!this.isActor(p?.actor)) {
          throw new JsonRpcError(
            ERR_INVALID_PARAMS,
            "invalid params for board.release_write_lock: need {actor: 'human'|'ai'}",
          );
        }
        return this.board.releaseWriteLock(p.actor);
      }
      case "board.get_state": {
        const scene = this.board.readScene();
        return {
          activeActor: scene.activeActor,
          revision: scene.revision,
          elementCount: scene.elements.length,
        };
      }
      case "board.undo":
        this.board.undo();
        return { status: "ok" };
      case "board.redo":
        this.board.redo();
        return { status: "ok" };
      default:
        throw new JsonRpcError(
          ERR_METHOD_NOT_FOUND,
          `unknown method: ${method}`,
        );
    }
  }

  private asParams(params: unknown): Record<string, unknown> | null {
    if (params === null || typeof params !== "object") {
      return null;
    }
    return params as Record<string, unknown>;
  }

  private isActor(v: unknown): v is Actor {
    return v === "human" || v === "ai";
  }
}

export const createMagicBoardServer = (board: MagicBoard) =>
  new MagicBoardServer(board);
