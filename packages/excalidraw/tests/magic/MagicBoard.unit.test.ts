import { describe, it, expect, vi } from "vitest";

import { MagicBoard } from "../../magic";
import type { MagicBoardApi, MagicLimits } from "../../magic";

const el = (id: string, versionNonce = 1) =>
  ({
    id,
    type: "rectangle",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    angle: 0,
    opacity: 100,
    strokeWidth: 2,
    seed: 1,
    version: 1,
    versionNonce,
  }) as any;

/** 仿真原生 updateScene 全量替换语义 + 可注入 spy。 */
const fakeApi = (opts: {
  elements?: any[];
  state?: Record<string, unknown>;
  updateScene?: ReturnType<typeof vi.fn>;
} = {}) => {
  const scene = { elements: opts.elements ?? [] };
  return {
    getSceneElementsIncludingDeleted: () => scene.elements,
    getAppState: () => opts.state ?? {},
    getFiles: () => ({}),
    updateScene: (data: { elements?: any[] | null }) => {
      if (data.elements) {
        scene.elements = data.elements;
      }
      opts.updateScene?.(data);
    },
  } as unknown as MagicBoardApi;
};

describe("MagicBoard (unit, fake api)", () => {
  it("rejects stale baseRev with conflict and no write", () => {
    const elements = [el("a")];
    const updateScene = vi.fn();
    const board = new MagicBoard(fakeApi({ elements, updateScene }));

    const base = board.readScene().revision;
    // 在读取与写入之间发生外部编辑
    elements[0].versionNonce = 999;

    const res = board.applyBatch("ai", base, [{ op: "add", element: el("b") }]);
    expect(res.status).toBe("conflict");
    if (res.status === "conflict") {
      expect(res.baseRev).toBe(base);
      expect(res.actualRev).not.toBe(base);
    }
    expect(updateScene).not.toHaveBeenCalled();
  });

  it("rejects invalid ops with no write", () => {
    const updateScene = vi.fn();
    const board = new MagicBoard(fakeApi({ elements: [el("a")], updateScene }));
    const base = board.readScene().revision;

    const res = board.applyBatch("ai", base, [
      { op: "add", element: el("a") }, // duplicate id
    ]);
    expect(res.status).toBe("invalid");
    expect(updateScene).not.toHaveBeenCalled();
  });

  it("rejects the whole batch when any op is invalid (no partial write)", () => {
    const updateScene = vi.fn();
    const board = new MagicBoard(fakeApi({ elements: [el("a")], updateScene }));
    const base = board.readScene().revision;

    const res = board.applyBatch("ai", base, [
      { op: "add", element: el("good", 5) }, // valid
      { op: "add", element: el("a") }, // duplicate -> invalid
    ]);
    expect(res.status).toBe("invalid");
    expect(updateScene).not.toHaveBeenCalled();
  });

  it("rejects a batch that would exceed maxElements", () => {
    const updateScene = vi.fn();
    const limits: MagicLimits = { maxOps: 100, maxElements: 2 };
    const board = new MagicBoard(
      fakeApi({ elements: [el("a")], updateScene }),
      limits,
    );
    const base = board.readScene().revision;

    const res = board.applyBatch("ai", base, [
      { op: "add", element: el("b", 2) },
      { op: "add", element: el("c", 3) },
    ]);
    expect(res.status).toBe("invalid");
    expect(updateScene).not.toHaveBeenCalled();
  });

  it("rejects AI write during an in-progress human gesture", () => {
    const updateScene = vi.fn();
    const board = new MagicBoard(
      fakeApi({
        elements: [el("a")],
        state: { editingTextElement: { id: "t" } },
        updateScene,
      }),
    );
    const base = board.readScene().revision;

    const res = board.applyBatch("ai", base, [{ op: "add", element: el("b") }]);
    expect(res.status).toBe("write_guard");
    expect(updateScene).not.toHaveBeenCalled();
  });

  it("rejects a write when the lock is held by the other actor", () => {
    const board = new MagicBoard(fakeApi({ elements: [el("a")] }));
    expect(board.acquireWriteLock("human")).toEqual({
      status: "acquired",
      actor: "human",
    });

    const res = board.applyBatch("ai", board.readScene().revision, [
      { op: "add", element: el("b") },
    ]);
    expect(res.status).toBe("write_guard");
  });

  it("allows the lock holder to write and releases cleanly", () => {
    const updateScene = vi.fn();
    const board = new MagicBoard(fakeApi({ elements: [el("a")], updateScene }));

    expect(board.acquireWriteLock("ai")).toEqual({
      status: "acquired",
      actor: "ai",
    });
    const res = board.applyBatch("ai", board.readScene().revision, [
      { op: "add", element: el("b", 7) },
    ]);
    expect(res.status).toBe("applied");
    expect(updateScene).toHaveBeenCalledTimes(1);

    expect(board.releaseWriteLock("human")).toEqual({
      status: "conflict",
      heldBy: "ai",
    });
    expect(board.releaseWriteLock("ai")).toEqual({
      status: "released",
      actor: "ai",
    });
    expect(board.releaseWriteLock("ai")).toEqual({ status: "not_held" });
  });

  it("revision changes across add/update/remove (content is covered)", () => {
    const elements = [el("a")];
    const board = new MagicBoard(fakeApi({ elements, updateScene: vi.fn() }));

    const r0 = board.readScene().revision;
    board.applyBatch("ai", r0, [{ op: "add", element: el("b", 5) }]);
    const r1 = board.readScene().revision;
    expect(r1).not.toBe(r0);

    board.applyBatch("ai", r1, [{ op: "update", id: "a", patch: { x: 5 } }]);
    const r2 = board.readScene().revision;
    expect(r2).not.toBe(r1);

    board.applyBatch("ai", r2, [{ op: "remove", id: "b" }]);
    const r3 = board.readScene().revision;
    expect(r3).not.toBe(r2);
  });

  it("readScene returns a deep copy, detached from internal objects", () => {
    const elements = [el("a")];
    const board = new MagicBoard(fakeApi({ elements }));
    const scene = board.readScene();

    expect(scene.elements).not.toBe(elements);
    expect(scene.elements[0]).not.toBe(elements[0]);

    // 改动返回的元素对象不影响画布内部对象（不能绕过 applyBatch）
    (scene.elements[0] as any).x = 999999;
    expect((elements[0] as any).x).toBe(0);
    // 元素数量也不受返回数组增删影响
    (scene.elements as any[]).push(el("intruder", 99));
    expect(elements.length).toBe(1);
  });
});
