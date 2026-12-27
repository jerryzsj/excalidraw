// 场景桥：把 Excalidraw 命令式 API 包装成 T2 的只读 SceneReader。
// 纯模块（无 React），可在 jsdom 中单测"订阅早于 API 就绪"的时序。

import type { SceneReader, SceneSnapshot, Unsubscribe } from "./contracts";

/** ExcalidrawImperativeAPI 中 T2 用到的最小读侧子集。 */
export interface CanvasApiLike {
  /** 含软删除的全部元素（供只读快照透传）。 */
  getSceneElementsIncludingDeleted(): readonly unknown[];
  /** 仅可见（非软删除）元素，用于"画布元素数"显示。 */
  getSceneElements(): readonly unknown[];
  getAppState(): unknown;
  getFiles(): unknown;
  onChange(cb: () => void): Unsubscribe;
}

export type SceneBridge = SceneReader & {
  /** 画布命令式 API 就绪/卸载时调用；就绪后会把已订阅监听器补发一次。 */
  attach(api: CanvasApiLike | null): void;
};

export function createSceneReader(): SceneBridge {
  const listeners = new Set<() => void>();
  let api: CanvasApiLike | null = null;
  let unregister: Unsubscribe | null = null;

  const read = (): SceneSnapshot => {
    if (!api) {
      return { elements: [], appState: null, files: null, elementCount: 0 };
    }
    const elements = api.getSceneElementsIncludingDeleted();
    return {
      elements,
      appState: api.getAppState(),
      files: api.getFiles(),
      // 用户可见元素数（非软删除），与画布 getSceneElements() 对齐。
      elementCount: api.getSceneElements().length,
    };
  };

  return {
    read,
    subscribe: (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    attach: (a) => {
      if (unregister) {
        unregister();
        unregister = null;
      }
      api = a;
      if (api) {
        unregister = api.onChange(() => {
          listeners.forEach((cb) => cb());
        });
        // API 就绪后，让已在等待的订阅者立即读取到初始真实场景。
        listeners.forEach((cb) => cb());
      }
    },
  };
}
