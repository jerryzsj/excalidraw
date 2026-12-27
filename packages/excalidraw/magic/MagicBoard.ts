import {
  hashElementsVersion,
  newElementWith,
} from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/history";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState } from "../types";

import type {
  Actor,
  ApplyResult,
  LockResult,
  MagicBoardApi,
  MagicOp,
  ReadSceneResult,
} from "./types";
import { DEFAULT_MAGIC_LIMITS, validateOps } from "./validate";

/**
 * 检测正在进行中的人类编辑手势。
 *
 * 与编辑器自身用于在手势期间阻止 undo/redo 的字段集合一致
 * (见 actions/actionHistory.tsx)。这是"人正在写"的最佳近似信号：
 * 权威的写权判定仍以 `acquireWriteLock` 的锁为准。
 */
export const hasInProgressHumanGesture = (
  appState: Pick<
    AppState,
    | "editingTextElement"
    | "newElement"
    | "resizingElement"
    | "selectedElementsAreBeingDragged"
    | "multiElement"
    | "selectionElement"
  >,
): boolean =>
  Boolean(
    appState.editingTextElement ||
      appState.newElement ||
      appState.resizingElement ||
      appState.selectedElementsAreBeingDragged ||
      appState.multiElement ||
      appState.selectionElement,
  );

/**
 * 深拷贝读回快照，切断与画布内部对象的引用，防止调用方直接改元素/
 * appState/files 而绕过 applyBatch 的历史与写权保护。
 */
const deepClone = <T>(value: T): T => {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // 含不可结构化克隆值时退回 JSON
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return Array.isArray(value)
      ? ([...value] as unknown as T)
      : ({ ...(value as object) } as T);
  }
};

/**
 * T1 核心：原生画布上的唯一 AI 写入口。
 *
 * - `readScene()` 读回元素、appState、files 与宿主持有的内容修订号，
 *   返回深拷贝快照（改动它不会影响画布）。
 * - `applyBatch()` 校验(版本/类型/有限坐标/ID/引用)→ 一次 `updateScene`
 *   以 `captureUpdate: IMMEDIATELY` 提交，使整批写入成为一条可撤销记录。
 * - `acquireWriteLock` / `releaseWriteLock` 提供人机互斥写权，
 *   供 T3(回合协调)在回合边界驱动。
 */
export class MagicBoard {
  private activeActor: Actor | null = null;

  constructor(
    private readonly api: MagicBoardApi,
    private readonly limits = DEFAULT_MAGIC_LIMITS,
  ) {}

  getActiveActor(): Actor | null {
    return this.activeActor;
  }

  isLocked(): boolean {
    return this.activeActor !== null;
  }

  acquireWriteLock(actor: Actor): LockResult {
    if (this.activeActor !== null && this.activeActor !== actor) {
      return { status: "conflict", heldBy: this.activeActor };
    }
    this.activeActor = actor;
    return { status: "acquired", actor };
  }

  releaseWriteLock(actor: Actor): LockResult {
    if (this.activeActor === null) {
      return { status: "not_held" };
    }
    if (this.activeActor !== actor) {
      return { status: "conflict", heldBy: this.activeActor };
    }
    const released = this.activeActor;
    this.activeActor = null;
    return { status: "released", actor: released };
  }

  /** 内容修订号：场景元素(含软删除)的顺序哈希。 */
  private currentRevision(): number {
    return hashElementsVersion(this.api.getSceneElementsIncludingDeleted());
  }

  readScene(): ReadSceneResult {
    // 深拷贝快照：改动返回的元素/appState/files 不会影响画布，也不会绕过
    // applyBatch 的写权/版本/历史保护。
    return {
      elements: deepClone(this.api.getSceneElementsIncludingDeleted()),
      appState: deepClone(this.api.getAppState()),
      files: deepClone(this.api.getFiles()),
      revision: this.currentRevision(),
      activeActor: this.activeActor,
    };
  }

  isHumanGestureInProgress(): boolean {
    return hasInProgressHumanGesture(this.api.getAppState());
  }

  /** 触发宿主接入的原生撤销（验证工具；生产由人工 Ctrl+Z 完成）。 */
  undo(): void {
    this.api.undo?.();
  }

  /** 触发宿主接入的原生重做（验证工具；生产由人工 Ctrl+Shift+Z 完成）。 */
  redo(): void {
    this.api.redo?.();
  }

  applyBatch(
    actor: Actor,
    baseRev: number,
    ops: readonly MagicOp[],
  ): ApplyResult {
    // 1. 写权：锁被另一方持有
    if (this.activeActor !== null && this.activeActor !== actor) {
      return {
        status: "write_guard",
        actor,
        heldBy: this.activeActor,
        reason: "lock",
      };
    }
    // 2. 写权：人类手势进行中，AI 不得并发写
    if (actor === "ai" && this.isHumanGestureInProgress()) {
      return {
        status: "write_guard",
        actor,
        heldBy: "human",
        reason: "human_gesture",
      };
    }

    // 3. 乐观并发：修订号必须与读回的一致
    const actualRev = this.currentRevision();
    if (baseRev !== actualRev) {
      return { status: "conflict", baseRev, actualRev };
    }

    // 4. 校验 —— 失败不得产生副作用
    const current = this.api.getSceneElementsIncludingDeleted();
    const existingIds = new Set(current.map((el) => el.id));
    const { errors } = validateOps(ops, existingIds, this.limits);
    if (errors.length) {
      return { status: "invalid", errors };
    }

    // 5. 构造完整候选场景
    const next = this.buildNext(current, ops);
    if (next.length > this.limits.maxElements) {
      return {
        status: "invalid",
        errors: [`too many elements: ${next.length} > ${this.limits.maxElements}`],
      };
    }

    // 6. 一次原子、可撤销写入
    this.api.updateScene({
      elements: next,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });

    return {
      status: "applied",
      baseRev,
      newRev: this.currentRevision(),
      elementCount: next.length,
    };
  }

  private buildNext(
    current: readonly ExcalidrawElement[],
    ops: readonly MagicOp[],
  ): ExcalidrawElement[] {
    const map = new Map<string, ExcalidrawElement>();
    for (const el of current) {
      map.set(el.id, el);
    }
    const order: string[] = current.map((el) => el.id);

    for (const op of ops) {
      if (op.op === "add") {
        map.set(op.element.id, op.element);
        order.push(op.element.id);
      } else if (op.op === "update") {
        const el = map.get(op.id);
        if (el) {
          map.set(op.id, newElementWith(el, op.patch));
        }
      } else {
        const el = map.get(op.id);
        if (el) {
          map.set(op.id, newElementWith(el, { isDeleted: true }));
        }
      }
    }

    return order.map((id) => map.get(id)!);
  }
}
