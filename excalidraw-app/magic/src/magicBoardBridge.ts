// 统一画布桥接：把 T1 的 MagicBoard / MagicBoardServer（唯一 AI 写入口）
// 接到真实 Excalidraw 命令式 API，并派生 T2 的写权回合协调器。
// 依赖 T1 的 packages/excalidraw/magic/（当前为未冻结快照，冻结后需复验）。

import { MagicBoard, MagicBoardServer } from "@excalidraw/excalidraw";

import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { MagicBoardApi } from "@excalidraw/excalidraw";
import type { CaptureUpdateActionType } from "@excalidraw/history";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import type { CanvasWriteBridge, TurnCoordinator } from "./contracts";
import type { TurnState } from "./types";

export interface MagicBoardHandle {
  board: MagicBoard;
  server: MagicBoardServer;
}

/** 把 ExcalidrawImperativeAPI 适配为 MagicBoard 依赖的最小接口（同 T1 示例）。 */
export function boardApiFrom(api: ExcalidrawImperativeAPI): MagicBoardApi {
  return {
    getSceneElementsIncludingDeleted: () =>
      api.getSceneElementsIncludingDeleted(),
    getAppState: () => api.getAppState(),
    getFiles: () => api.getFiles(),
    updateScene: (data) => {
      // 类型收窄依据：
      // - 原生 updateScene 是泛型 `<K extends keyof AppState>({ appState?: Pick<AppState, K> | null })`，
      //   运行时把传入的 appState 按"部分字段合并"处理（缺失字段沿用当前状态，见 App.tsx updateScene）。
      // - T1 的 MagicBoardApi 用非泛型 `Partial<AppState>` 表达同一"部分合并"语义。
      // - MagicBoard.applyBatch 实际只传 `elements + captureUpdate`、从不传 appState，
      //   因此这里的 `Pick<AppState, keyof AppState>` 收窄仅影响类型层，运行时语义不变。
      api.updateScene(
        data as {
          elements?: readonly ExcalidrawElement[] | null;
          appState?: Pick<AppState, keyof AppState> | null;
          captureUpdate?: CaptureUpdateActionType;
        },
      );
    },
  };
}

export function createMagicBoardHandle(
  api: ExcalidrawImperativeAPI,
): MagicBoardHandle {
  const board = new MagicBoard(boardApiFrom(api));
  const server = new MagicBoardServer(board);
  return { board, server };
}

/** T1 画布写入口已接入（真实）。 */
export function createMagicBoardCanvasWrite(): CanvasWriteBridge {
  return {
    status: "available",
    reason: "T1 MagicBoard/MCP 唯一写入口已接入",
  };
}

/**
 * 写权经 T1 MagicBoard 锁的回合协调器。
 * 开始/结束批注真实驱动人机互斥写权；版本节点/结束本轮/分支仍待 T3。
 */
export function createWriteLockTurnCoordinator(
  board: MagicBoard,
): TurnCoordinator {
  return {
    status: "unavailable",
    reason: "写权经 T1 MagicBoard 锁（真实互斥）；版本节点/结束本轮/分支待 T3",
    beginAnnotation: async () => {
      const r = board.acquireWriteLock("human");
      return r.status === "acquired"
        ? { ok: true }
        : {
            ok: false,
            error: `无法获取写权（当前 ${
              r.status === "conflict" ? r.heldBy : "未知"
            } 持有）`,
          };
    },
    endAnnotation: async () => {
      const r = board.releaseWriteLock("human");
      return r.status === "released" || r.status === "not_held"
        ? { ok: true }
        : { ok: false, error: "无法释放写权" };
    },
    endTurn: async () => ({
      ok: false,
      error: "T3 未接入：结束本轮（版本节点）待实现",
    }),
    forkBranch: async () => ({
      ok: false,
      error: "T3 未接入：创建分支待实现",
    }),
    getTurnState: (): TurnState => {
      const actor = board.getActiveActor();
      return {
        phase: "HumanDraft",
        writeOwner:
          actor === "human" ? "human" : actor === "ai" ? "ai" : "none",
        versionLabel: null,
        branchId: null,
        annotationPhase: actor === "human" ? "annotating" : "none",
        annotationFromNodeId: null,
      };
    },
    subscribe: () => () => {},
  };
}

// ---------------------------------------------------------------------------
// 外部 CLI/MCP 传输（正式接线；默认关闭）
// ---------------------------------------------------------------------------

export interface MagicTransportConfig {
  /** Node 传输服务器地址，例如 http://127.0.0.1:4200 */
  url: string;
  /** 画布令牌，与服务端 T1_BOARD_TOKEN 一致；临时值，不持久化、不提交。 */
  token: string;
  pollMs?: number;
  fetchTimeoutMs?: number;
}

/** 经传输服务器做一次只读 get_state 往返，确认外部 CLI/MCP 路径连通。 */
export async function probeMagicBoardTransport(
  config: MagicTransportConfig,
  timeoutMs = 4000,
): Promise<{ ok: boolean; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.url}/jsonrpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-board-token": config.token,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: `probe-${Date.now().toString(36)}-${Math.random()
          .toString(36)
          .slice(2)}`,
        method: "board.get_state",
        params: {},
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { error?: { message: string } };
    if (data.error) {
      return { ok: false, error: data.error.message };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}
