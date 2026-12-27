import type {
  BinaryFiles,
  ExcalidrawElement,
} from "@excalidraw/element/types";
import type { ElementUpdate } from "@excalidraw/element";
import type { CaptureUpdateActionType } from "@excalidraw/history";
import type { AppState } from "../types";

/**
 * T1 唯一 AI 画布入口 —— 类型契约。
 *
 * 这是宿主(MagicApp/T2、AI 调度/T5)与原生 Excalidraw 画布之间唯一的写边界。
 * `MagicBoard` 复用原生 `updateScene` + `captureUpdate: IMMEDIATELY`，
 * 使 AI 的每一批写入都进入原生 undo 栈，可被人工 Ctrl+Z 撤销。
 */

/** 当前回合持有画布写权的一方。 */
export type Actor = "human" | "ai";

/** 一批操作中的单条操作。 */
export type AddOp = { op: "add"; element: ExcalidrawElement };
export type UpdateOp = {
  op: "update";
  id: string;
  patch: ElementUpdate<ExcalidrawElement>;
};
export type RemoveOp = { op: "remove"; id: string };
export type MagicOp = AddOp | UpdateOp | RemoveOp;

export type ApplyResult =
  | {
      status: "applied";
      /** 提交所基于的修订号。 */
      baseRev: number;
      /** 提交后的修订号。 */
      newRev: number;
      /** 提交后元素总数(含软删除)。 */
      elementCount: number;
    }
  | { status: "conflict"; baseRev: number; actualRev: number }
  | { status: "invalid"; errors: string[] }
  | {
      status: "write_guard";
      actor: Actor;
      heldBy: Actor | null;
      reason: "lock" | "human_gesture";
    };

export type ReadSceneResult = {
  /** 全部元素(含软删除)，与 `updateScene` 操作同一集合。 */
  elements: readonly ExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
  /** 宿主持有的内容修订号(当前场景哈希)。读后须原样回传为 `baseRev`。 */
  revision: number;
  /** 当前持有写权的一方(若有)。 */
  activeActor: Actor | null;
};

export type LockResult =
  | { status: "acquired"; actor: Actor }
  | { status: "released"; actor: Actor }
  | { status: "conflict"; heldBy: Actor }
  | { status: "not_held" };

/**
 * `MagicBoard` 依赖的原生画布接口子集。
 * 由 `ExcalidrawImperativeAPI` 或测试钩子 `window.h.app` 结构化满足。
 */
export interface MagicBoardApi {
  getSceneElementsIncludingDeleted(): readonly ExcalidrawElement[];
  getAppState(): AppState;
  getFiles(): BinaryFiles;
  updateScene(data: {
    elements?: readonly ExcalidrawElement[] | null;
    appState?: Partial<AppState> | null;
    captureUpdate?: CaptureUpdateActionType;
  }): void;
  /** 可选：宿主接入原生撤销/重做（供验证工具触发，默认 no-op）。 */
  undo?: () => void;
  redo?: () => void;
}
