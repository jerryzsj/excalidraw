import { describe, expect, it } from "vitest";

import { createSceneReader, type CanvasApiLike } from "../src/sceneBridge";

function fakeApi() {
  const elements: { id: string }[] = [];
  const cbs = new Set<() => void>();
  const api: CanvasApiLike = {
    getSceneElementsIncludingDeleted: () => elements,
    getSceneElements: () => elements,
    getAppState: () => ({}),
    getFiles: () => ({}),
    onChange: (cb) => {
      cbs.add(cb);
      return () => {
        cbs.delete(cb);
      };
    },
  };
  return { api, elements, emit: () => cbs.forEach((cb) => cb()) };
}

describe("createSceneReader（真实画布读侧桥）", () => {
  it("API 未就绪时 read 返回空，attach 后可读", () => {
    const bridge = createSceneReader();
    expect(bridge.read().elementCount).toBe(0);

    const { api, elements } = fakeApi();
    elements.push({ id: "e1" }, { id: "e2" });
    bridge.attach(api);
    expect(bridge.read().elementCount).toBe(2);
  });

  it("订阅早于 attach：attach 后立即补发一次（修复永久 no-op）", () => {
    const bridge = createSceneReader();
    const seen: number[] = [];
    bridge.subscribe(() => seen.push(bridge.read().elementCount));

    const { api, elements } = fakeApi();
    elements.push({ id: "a" }, { id: "b" }, { id: "c" });
    bridge.attach(api);
    expect(seen).toContain(3);
  });

  it("画布变化通过 onChange 通知订阅者", () => {
    const bridge = createSceneReader();
    const { api, elements, emit } = fakeApi();
    elements.push({ id: "a" });
    bridge.attach(api);

    const seen: number[] = [];
    bridge.subscribe(() => seen.push(bridge.read().elementCount));
    elements.push({ id: "b" });
    emit();
    expect(seen[seen.length - 1]).toBe(2);
  });

  it("退订后不再收到通知", () => {
    const bridge = createSceneReader();
    const { api, elements, emit } = fakeApi();
    elements.push({ id: "a" });
    bridge.attach(api);

    let count = 0;
    const off = bridge.subscribe(() => {
      count += 1;
    });
    off();
    elements.push({ id: "b" });
    emit();
    expect(count).toBe(0);
  });

  it("attach(null) 后 read 回到空", () => {
    const bridge = createSceneReader();
    const { api, elements } = fakeApi();
    elements.push({ id: "a" });
    bridge.attach(api);
    expect(bridge.read().elementCount).toBe(1);
    bridge.attach(null);
    expect(bridge.read().elementCount).toBe(0);
  });
});
