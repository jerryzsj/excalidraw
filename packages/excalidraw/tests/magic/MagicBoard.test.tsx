import React from "react";
import { describe, it, expect } from "vitest";

import { newElement } from "@excalidraw/element";

import { Excalidraw } from "../../index";
import { MagicBoard, MagicBoardServer } from "../../magic";
import type {
  Actor,
  MagicBoard as MagicBoardType,
  MagicBoardApi,
  MagicOp,
} from "../../magic";
import { createUndoAction, createRedoAction } from "../../actions/actionHistory";
import { render, act } from "../test-utils";

const h = window.h;

/** 用 @excalidraw/element 的 `newElement` 构造带指定 id 的合法元素。 */
const makeElement = (type: "rectangle" | "ellipse", id: string, over: object = {}) => {
  const el = newElement({
    type,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    ...over,
  }) as any;
  el.id = id;
  return el;
};

/** 把原生 App 实例适配为 MagicBoard 依赖的最小接口。 */
const boardApi = (): MagicBoardApi => ({
  getSceneElementsIncludingDeleted: () =>
    h.app.getSceneElementsIncludingDeleted(),
  getAppState: () => h.app.state,
  getFiles: () => h.app.files,
  updateScene: (data) => h.app.updateScene(data as any),
});

async function setup(initialData?: { elements: any[] }) {
  await render(<Excalidraw initialData={initialData} />);
  return new MagicBoard(boardApi()) as MagicBoardType;
}

function apply(
  board: MagicBoardType,
  actor: Actor,
  baseRev: number,
  ops: MagicOp[],
) {
  let result: any;
  act(() => {
    result = board.applyBatch(actor, baseRev, ops);
  });
  return result;
}

const ids = () => h.app.getSceneElements().map((e) => e.id);

describe("MagicBoard (integration, real canvas)", () => {
  it("F1: readScene returns the same elements the canvas shows", async () => {
    await setup({
      elements: [
        makeElement("rectangle", "r1"),
        makeElement("ellipse", "e1"),
      ],
    });

    const board = new MagicBoard(boardApi());
    const scene = board.readScene();

    // 内容与画布一致，但返回的是浅拷贝而非内部数组
    expect(scene.elements).toEqual(h.app.getSceneElementsIncludingDeleted());
    expect(scene.elements).not.toBe(h.app.getSceneElementsIncludingDeleted());
    expect(scene.elements.map((e) => e.id).sort()).toEqual(["r1", "e1"].sort());
    // 深拷贝后 appState/files 为等值副本而非同一引用
    expect(scene.appState).toEqual(h.app.state);
    expect(scene.appState).not.toBe(h.app.state);
    expect(scene.files).toEqual(h.app.files);
    expect(typeof scene.revision).toBe("number");
    expect(scene.activeActor).toBeNull();
  });

  it("F2: AI add/update/remove is visible on the canvas", async () => {
    const board = await setup({
      elements: [makeElement("rectangle", "r1", { x: 0, y: 0 })],
    });

    let res = apply(board, "ai", board.readScene().revision, [
      { op: "add", element: makeElement("ellipse", "e1", { x: 10, y: 10 }) },
      { op: "update", id: "r1", patch: { x: 50 } },
    ]);
    expect(res.status).toBe("applied");
    expect(ids()).toEqual(expect.arrayContaining(["r1", "e1"]));
    expect(h.app.getSceneElements().find((e) => e.id === "r1")!.x).toBe(50);

    res = apply(board, "ai", board.readScene().revision, [
      { op: "remove", id: "e1" },
    ]);
    expect(res.status).toBe("applied");
    expect(ids()).not.toContain("e1");
    expect(
      h.app.getSceneElementsIncludingDeleted().find((e) => e.id === "e1")!
        .isDeleted,
    ).toBe(true);
  });

  it("F3: AI write enters native undo; human undo/redo restores content", async () => {
    const board = await setup({
      elements: [makeElement("rectangle", "r1")],
    });
    const undo = createUndoAction(h.history);
    const redo = createRedoAction(h.history);
    const before = ids();

    const res = apply(board, "ai", board.readScene().revision, [
      { op: "add", element: makeElement("ellipse", "e1") },
    ]);
    expect(res.status).toBe("applied");

    // the AI batch landed in the native undo stack
    expect(h.history.undoStack.length).toBe(1);

    act(() => h.app.actionManager.executeAction(undo));
    expect(ids()).toEqual(before);

    act(() => h.app.actionManager.executeAction(redo));
    expect(ids()).toEqual([...before, "e1"]);
  });

  it("F4: AI write is rejected while the human holds the write lock", async () => {
    const board = await setup();
    expect(board.acquireWriteLock("human")).toEqual({
      status: "acquired",
      actor: "human",
    });

    const res = apply(board, "ai", board.readScene().revision, [
      { op: "add", element: makeElement("rectangle", "x") },
    ]);
    expect(res.status).toBe("write_guard");
    expect(ids()).not.toContain("x");
    expect(h.history.undoStack.length).toBe(0);

    expect(board.releaseWriteLock("human")).toEqual({
      status: "released",
      actor: "human",
    });
    const res2 = apply(board, "ai", board.readScene().revision, [
      { op: "add", element: makeElement("rectangle", "x") },
    ]);
    expect(res2.status).toBe("applied");
    expect(ids()).toContain("x");
  });

  it("F4: AI write is rejected while a human gesture is in progress", async () => {
    const board = await setup();
    act(() => {
      h.setState({ selectedElementsAreBeingDragged: true } as any);
    });

    const res = apply(board, "ai", board.readScene().revision, [
      { op: "add", element: makeElement("rectangle", "x") },
    ]);
    expect(res.status).toBe("write_guard");
    expect(ids()).not.toContain("x");
  });

  it("readScene deep copy: mutating the snapshot does not affect the canvas/history/future reads", async () => {
    const board = await setup({
      elements: [makeElement("rectangle", "r1", { x: 10 })],
    });
    const scene = board.readScene();

    const liveX = () =>
      h.app.getSceneElements().find((e) => e.id === "r1")!.x;
    const before = liveX();
    const undoLenBefore = h.history.undoStack.length;

    // 污染返回的元素对象与数组
    (scene.elements.find((e) => e.id === "r1") as any).x = 999999;
    (scene.elements as any[]).push(makeElement("rectangle", "intruder"));
    (scene.appState as any).viewBackgroundColor = "#000000";

    // 画布内部对象不受影响
    expect(liveX()).toBe(before);
    expect(ids()).not.toContain("intruder");
    // 历史栈不受影响
    expect(h.history.undoStack.length).toBe(undoLenBefore);
    // 后续读取仍是干净状态（内容与画布一致，且是新的深拷贝）
    const scene2 = board.readScene();
    expect(scene2.elements.find((e) => e.id === "r1")!.x).toBe(before);
    expect(scene2.elements).toEqual(h.app.getSceneElementsIncludingDeleted());
    expect(scene2.elements).not.toBe(scene.elements);
  });

  it("MCP: board.apply_batch over JSON-RPC mutates the real canvas", async () => {
    await setup({ elements: [makeElement("rectangle", "r1")] });
    const board = new MagicBoard(boardApi());
    const server = new MagicBoardServer(board);

    const read = server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "board.read_scene",
    });
    const revision = (read.result as any).revision;

    let applied: any;
    act(() => {
      applied = server.handle({
        jsonrpc: "2.0",
        id: 2,
        method: "board.apply_batch",
        params: {
          actor: "ai",
          baseRev: revision,
          ops: [
            { op: "add", element: makeElement("ellipse", "e1") },
          ],
        },
      });
    });
    expect(applied.result.status).toBe("applied");
    expect(ids()).toContain("e1");

    const unknown = server.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "board.nope",
    });
    expect(unknown.error?.message).toContain("unknown method");

    // 非法参数应返回清晰的 JSON-RPC 回执，且不触碰画布
    const before = ids();
    const bad = server.handle({
      jsonrpc: "2.0",
      id: 4,
      method: "board.apply_batch",
      params: { actor: "ai", baseRev: "nope", ops: [] },
    });
    expect(bad.error?.code).toBe(-32602);
    expect(bad.error?.message).toContain("invalid params");
    expect(ids()).toEqual(before);
  });
});
