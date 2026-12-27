import { afterEach, describe, expect, it, vi } from "vitest";

import { newElement } from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/history";

import {
  boardApiFrom,
  probeMagicBoardTransport,
} from "../src/magicBoardBridge";

describe("boardApiFrom（类型安全桥接）", () => {
  it("转发 elements / 部分 appState / captureUpdate 到原生 updateScene", () => {
    const received: any[] = [];
    const fakeApi = {
      getSceneElementsIncludingDeleted: () => [] as any[],
      getAppState: () => ({}),
      getFiles: () => ({}),
      updateScene: (data: any) => {
        received.push(data);
      },
    };
    const bridge = boardApiFrom(fakeApi as any);

    const el = newElement({
      type: "rectangle",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    }) as any;
    el.id = "r1";

    bridge.updateScene({
      elements: [el],
      appState: { name: "x" } as any, // 部分 AppState
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });

    expect(received).toHaveLength(1);
    expect(received[0].elements).toHaveLength(1);
    expect(received[0].elements[0].id).toBe("r1");
    expect(received[0].appState).toEqual({ name: "x" });
    // captureUpdate 转发是"AI 写进入原生 undo 栈"的关键机制（真实 undo/redo 由 T1 F3 + 浏览器 e2e 验证）。
    expect(received[0].captureUpdate).toBe(CaptureUpdateAction.IMMEDIATELY);
  });

  it("不传 appState 时也能安全转发（MagicBoard 实际只传 elements+captureUpdate）", () => {
    const received: any[] = [];
    const fakeApi = {
      getSceneElementsIncludingDeleted: () => [] as any[],
      getAppState: () => ({}),
      getFiles: () => ({}),
      updateScene: (data: any) => {
        received.push(data);
      },
    };
    const bridge = boardApiFrom(fakeApi as any);

    bridge.updateScene({
      elements: [],
      captureUpdate: CaptureUpdateAction.NEVER,
    });

    expect(received[0].appState).toBeUndefined();
    expect(received[0].captureUpdate).toBe(CaptureUpdateAction.NEVER);
  });
});

describe("probeMagicBoardTransport（外部传输探活）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("往返成功 → ok", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
    );
    const r = await probeMagicBoardTransport({ url: "http://x", token: "t" });
    expect(r.ok).toBe(true);
  });

  it("HTTP 非 2xx → 不 ok 且带错误", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 403, json: async () => ({}) }),
    );
    const r = await probeMagicBoardTransport({ url: "http://x", token: "t" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("403");
  });

  it("回执含 error → 不 ok", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ error: { message: "no canvas connected" } }),
      }),
    );
    const r = await probeMagicBoardTransport({ url: "http://x", token: "t" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("no canvas connected");
  });
});
