import { Excalidraw } from "@excalidraw/excalidraw";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import {
  getTextEditor,
  updateTextEditor,
} from "@excalidraw/excalidraw/tests/queries/dom";
import { Keyboard, Pointer, UI } from "@excalidraw/excalidraw/tests/helpers/ui";
import {
  act,
  fireEvent,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  waitFor,
} from "@excalidraw/excalidraw/tests/test-utils";
import { createPasteEvent } from "@excalidraw/excalidraw/clipboard";
import { resolvablePromise } from "@excalidraw/common";
import {
  convertToExcalidrawElements,
  getOriginalContainerHeightFromCache,
  newElementWith,
  newFrameElement,
  resetOriginalContainerCache,
  shouldApplyFrameClip,
  updateOriginalContainerCache,
} from "@excalidraw/element";

import type { ExcalidrawProps } from "@excalidraw/excalidraw/types";

import { useCanvasHost } from "../../canvas-gateway/useCanvasHost";

import type {
  CanvasAccess,
  CanvasResult,
} from "../../canvas-gateway/contracts";

const setup = async (props: ExcalidrawProps = {}) => {
  let host!: ReturnType<typeof useCanvasHost>;
  const Harness = () => {
    host = useCanvasHost(true);
    return (
      <Excalidraw
        autoFocus
        handleKeyboardGlobally
        {...props}
        {...host.editorProps}
      />
    );
  };
  const result = await render(<Harness />);
  await waitFor(() => expect(host.ready).toBe(true));
  const { ownerDocument } = result.container;
  const { h } = ownerDocument.defaultView!;
  let serial = 0;
  const grant = (mode: CanvasAccess["mode"], sceneId = "local") => {
    let accepted = false;
    act(() => {
      accepted = host.setAccess({ sceneId, mode, turnId: `turn-${++serial}` });
    });
    return accepted;
  };
  const send = async (command: unknown) => {
    let promise!: Promise<CanvasResult>;
    act(() => {
      promise = host.dispatch(command);
    });
    return promise;
  };
  const read = async () => {
    const result = await send({ command: "canvas.read" });
    if (!result.ok || !("elements" in result)) {
      throw new Error(JSON.stringify(result));
    }
    return result;
  };
  const request = async (operations: unknown[]) => {
    const { revision, turnId } = await read();
    return {
      command: "canvas.apply",
      requestId: `req-${++serial}`,
      turnId,
      baseRevision: revision,
      operations,
    };
  };
  const apply = async (...ops: unknown[]) => {
    const receipt = await send(await request(ops));
    if (!receipt.ok || !("created" in receipt)) {
      throw new Error(JSON.stringify(receipt));
    }
    return receipt;
  };
  return {
    h,
    read,
    grant,
    send,
    request,
    apply,
    ownerDocument,
    result,
    dispatch: host.dispatch,
  };
};

const add = {
  op: "create",
  ref: "b",
  element: { type: "ellipse", x: 40, y: 65, width: 80, height: 60 },
};

describe("T1 commands on a mounted Excalidraw editor", () => {
  beforeEach(() => mockBoundingClientRect({ width: 800, height: 600 }));
  afterEach(() => restoreOriginalGetBoundingClientRect());

  it("reads the rendered arrow label even when a reopened file stores stale coordinates", async () => {
    const elements = convertToExcalidrawElements([
      {
        type: "arrow",
        x: 80,
        y: 140,
        width: 400,
        height: 0,
        label: { text: "X", labelPosition: 0.25 },
      },
    ]).map((el) =>
      el.type === "text" ? newElementWith(el, { x: 1100, y: -800 }) : el,
    );
    const { h, read, send } = await setup({ initialData: { elements } });
    const label = h.app.getSceneElements().find((el) => el.type === "text")!;
    expect(label).toMatchObject({ x: 1100, y: -800 });
    const original = JSON.stringify(h.app.getSceneElementsIncludingDeleted());
    const depth = API.getUndoStack().length;
    const scene = await read();
    const actual = scene.elements.find((el) => el.id === label.id)!;
    expect(actual.x + actual.width / 2).toBeCloseTo(180);
    expect(actual.y + actual.height / 2).toBeCloseTo(140);
    expect(
      await send({ command: "canvas.getElements", ids: [label.id] }),
    ).toMatchObject({
      elements: [actual],
      viewport: { intersectingIds: [label.id] },
    });
    Object.assign(actual, { x: 999 });
    const again = await read();
    expect(again.revision).toBe(scene.revision);
    expect(again.elements.find((el) => el.id === label.id)!.x).not.toBe(999);
    expect(JSON.stringify(h.app.getSceneElementsIncludingDeleted())).toBe(
      original,
    );
    expect(API.getUndoStack()).toHaveLength(depth);
  });

  it("tracks the arrow label when both ends move, on label edit and through undo and redo", async () => {
    const elements = convertToExcalidrawElements(
      [
        { type: "rectangle", id: "a", x: 20, y: 50, width: 80, height: 80 },
        { type: "rectangle", id: "b", x: 370, y: 50, width: 80, height: 80 },
        {
          type: "arrow",
          id: "link",
          x: 106,
          y: 90,
          width: 258,
          height: 0,
          start: { id: "a" },
          end: { id: "b" },
          label: { text: "A", labelPosition: 0.5 },
        },
      ],
      { regenerateIds: false },
    );
    const { apply, grant, read, send } = await setup({
      initialData: { elements },
    });
    const checkLabel = async (text: string, visible: boolean) => {
      const scene = await read();
      const arrow = scene.elements.find((el) => el.id === "link")!;
      expect(arrow).toMatchObject({
        startBinding: { elementId: "a" },
        endBinding: { elementId: "b" },
      });
      const label = scene.elements.find((el) => el.type === "text")!;
      expect(label).toMatchObject({ text, containerId: arrow.id });
      expect(label.x + label.width / 2).toBeCloseTo(arrow.x + arrow.width / 2);
      expect(label.y + label.height / 2).toBeCloseTo(arrow.y);
      expect(scene.viewport.intersectingIds.includes(label.id)).toBe(visible);
      expect(
        await send({ command: "canvas.getElements", ids: [label.id] }),
      ).toMatchObject({
        elements: [label],
        viewport: { intersectingIds: visible ? [label.id] : [] },
      });
      return label.id;
    };
    const labelId = await checkLabel("A", true);
    grant("ai");
    const depth = API.getUndoStack().length;
    await apply(
      { op: "update", id: "a", patch: { x: 920, y: 130 } },
      { op: "update", id: "b", patch: { x: 1270, y: 130 } },
    );
    await checkLabel("A", false);
    await apply({
      op: "update",
      id: labelId,
      patch: { text: "Beta", fontSize: 28 },
    });
    await checkLabel("Beta", false);
    expect(API.getUndoStack()).toHaveLength(depth + 2);
    grant("human");
    Keyboard.undo();
    await checkLabel("A", false);
    Keyboard.undo();
    await checkLabel("A", true);
    Keyboard.redo();
    await checkLabel("A", false);
    Keyboard.redo();
    await checkLabel("Beta", false);
  });

  it("moves the shape and label across frames without clipping, including undo and redo", async () => {
    const left = newFrameElement({ x: 0, y: 0, width: 250, height: 200 });
    const right = newFrameElement({ x: 500, y: 0, width: 250, height: 200 });
    const children = convertToExcalidrawElements([
      {
        type: "rectangle",
        x: 40,
        y: 40,
        width: 100,
        height: 60,
        label: { text: "A" },
      },
    ]).map((el) => newElementWith(el, { frameId: left.id }));
    const { grant, apply, h } = await setup({
      initialData: { elements: [...children, left, right] },
    });
    const [shape, label] = children;
    grant("ai");
    const receipt = await apply({
      op: "update",
      id: shape.id,
      patch: { x: 540 },
    });
    const checkMove = () => {
      const map = h.app.scene.getNonDeletedElementsMap();
      expect(
        shouldApplyFrameClip(map.get(shape.id)!, left, h.app.state, map),
      ).toBe(false);
      expect(h.app.getSceneElements()).toMatchObject([
        { id: left.id },
        { id: shape.id, x: 540, frameId: right.id },
        { id: label.id, frameId: right.id },
        { id: right.id },
      ]);
    };
    checkMove();
    expect(receipt.updated).toEqual([shape.id, label.id]);
    grant("human");
    Keyboard.undo();
    expect(h.app.getSceneElements()).toMatchObject([
      { id: shape.id, x: 40, frameId: left.id },
      { id: label.id, frameId: left.id },
      { id: left.id },
      { id: right.id },
    ]);
    Keyboard.redo();
    checkMove();
  });

  it("keeps the original height cache unchanged on a rejected label expansion", async () => {
    const elements = convertToExcalidrawElements([
      {
        type: "rectangle",
        x: 10,
        y: 10,
        width: 150,
        height: 60,
        label: { text: "A" },
      },
    ]);
    const [box, label] = elements;
    const { grant, read, apply, send, request } = await setup({
      initialData: { elements },
    });
    grant("ai");
    const before = await read();
    const depth = API.getUndoStack().length;
    const grow = {
      op: "update",
      id: label.id,
      patch: { text: "A\nB\nC\nD\nE\nF" },
    };
    updateOriginalContainerCache(box.id, 45);
    try {
      const result = await send(
        await request([
          grow,
          {
            op: "create",
            ref: "oversized",
            element: { type: "line", x: 0, y: 0, width: 75_001, height: 0 },
          },
        ]),
      );
      expect(result).toMatchObject({ ok: false, code: "INVALID_ACTION" });
      expect(await read()).toEqual(before);
      expect(API.getUndoStack()).toHaveLength(depth);
      expect(getOriginalContainerHeightFromCache(box.id)).toBe(45);
      await apply(grow);
      const expanded = (await read()).elements.find((el) => el.id === box.id)!;
      expect(expanded.height).toBeGreaterThan(box.height);
      expect(getOriginalContainerHeightFromCache(box.id)).toBe(expanded.height);
    } finally {
      resetOriginalContainerCache(box.id);
    }
  });

  it("changes a sticky note label's chosen size and recomputes its geometry", async () => {
    const elements = convertToExcalidrawElements([
      {
        type: "stickynote",
        x: 40,
        y: 40,
        width: 300,
        height: 300,
        label: { text: "A", fontSize: 20 },
      },
    ]);
    const { grant, apply, read } = await setup({ initialData: { elements } });
    const label = async () =>
      (await read()).elements.find((el) => el.type === "text")!;
    const initial = await label();
    expect(initial).toMatchObject({ fontSize: 20, baseFontSize: 20 });
    grant("ai");
    const resize = { op: "update", id: initial.id, patch: { fontSize: 36 } };
    await apply(resize);
    const changed = await label();
    expect(changed).toMatchObject({ fontSize: 36, baseFontSize: 36 });
    expect(changed.height).toBeGreaterThan(initial.height);
    expect((await apply(resize)).updated).toEqual([]);
    grant("human");
    Keyboard.undo();
    expect(await label()).toMatchObject({
      fontSize: 20,
      baseFontSize: 20,
      height: initial.height,
    });
    Keyboard.redo();
    expect(await label()).toMatchObject({
      fontSize: 36,
      baseFontSize: 36,
      height: changed.height,
    });
  });

  it("rejects an oversized arrow update without committing the batch or history", async () => {
    const { grant, read, request, send, apply, h } = await setup();
    grant("ai");
    const { created } = await apply({
      op: "create",
      ref: "arrow",
      element: { type: "arrow", x: 30, y: 40, width: 60, height: 0 },
    });
    const before = await read();
    const depth = API.getUndoStack().length;
    const result = await send(
      await request([
        add,
        {
          op: "update",
          id: created.arrow,
          patch: {
            points: [
              [0, 0],
              [-40_000, 0],
              [35_001, 0],
            ],
          },
        },
      ]),
    );
    expect(result).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    expect(await read()).toEqual(before);
    expect(h.app.getSceneElements()).toEqual(before.elements);
    expect(API.getUndoStack()).toHaveLength(depth);
  });

  it("reads native ids, scene coordinates, viewport and detached data", async () => {
    const { read, send, h } = await setup();
    const a = UI.createElement("rectangle", { x: 45, y: 20, size: 30 });
    const b = UI.createElement("ellipse", { x: 900, y: 200, size: 60 });
    const scene = await read();
    expect(scene.elements).toEqual(h.app.getSceneElements());
    expect(scene.elements.map((el) => el.id)).toEqual([a.id, b.id]);
    expect(scene.viewport.intersectingIds).toEqual([a.id]);
    Object.assign(scene.elements[0], { x: 700 });
    expect(a.x).toBe(45);
    API.updateScene({ appState: { scrollX: -850 } });
    const panned = await read();
    expect(panned.revision).toBe(scene.revision);
    expect(panned.viewport.intersectingIds).toEqual([b.id]);
    expect(
      await send({ command: "canvas.getElements", ids: [b.id] }),
    ).toMatchObject({
      elements: [{ id: b.id, x: 900 }],
    });
  });

  it("keeps one mixed batch separate from the preceding human undo entry", async () => {
    const { grant, read, apply, h } = await setup();
    const a = UI.createElement("rectangle", { x: 30, y: 45, size: 50 });
    const c = UI.createElement("diamond", { x: 130, y: 145, size: 60 });
    const cId = c.id;
    const initial = API.getUndoStack().length;
    expect(grant("ai")).toBe(true);
    const receipt = await apply(
      add,
      { op: "update", id: a.id, patch: { x: 330, strokeColor: "#1971c2" } },
      { op: "delete", id: cId },
    );
    expect(API.getUndoStack()).toHaveLength(initial + 1);
    expect(receipt.deleted).toEqual([cId]);
    expect(receipt.updated).toEqual([a.id]);
    expect((await read()).revision).toBe(receipt.revision);
    expect(h.app.getSceneElements()).toMatchObject([
      { id: a.id, x: 330 },
      { id: receipt.created.b, type: "ellipse" },
    ]);
    expect(grant("human")).toBe(true);
    Keyboard.undo();
    expect(h.app.getSceneElements()).toMatchObject([
      { id: a.id, x: 30 },
      { id: cId },
    ]);
    Keyboard.undo();
    expect(h.app.getSceneElements()).toMatchObject([{ id: a.id, x: 30 }]);
    Keyboard.redo();
    Keyboard.redo();
    expect(h.app.getSceneElements()).toMatchObject([
      { id: a.id, x: 330 },
      { id: receipt.created.b },
    ]);
  });

  it("records separate create, update and delete commands; deleted ids survive undo", async () => {
    const { grant, read, apply, send } = await setup();
    grant("ai");
    const {
      created: { b },
    } = await apply(add);
    await apply({ op: "update", id: b, patch: { x: 190 } });
    await apply({ op: "delete", id: b });
    expect((await read()).elements).toEqual([]);
    expect(
      await send({ command: "canvas.getElements", ids: [b] }),
    ).toMatchObject({ code: "ELEMENT_NOT_FOUND" });
    grant("human");
    for (const expected of [[{ id: b, x: 190 }], [{ id: b, x: 40 }], []]) {
      Keyboard.undo();
      expect((await read()).elements).toMatchObject(expected);
    }
    for (const expected of [[{ id: b, x: 40 }], [{ id: b, x: 190 }], []]) {
      Keyboard.redo();
      expect((await read()).elements).toMatchObject(expected);
    }
  });

  it("denies AI during human edits, history preview and stale AI turns", async () => {
    const { grant, read, request, send } = await setup();
    UI.clickTool("rectangle");
    const mouse = new Pointer("mouse");
    mouse.down(50, 50);
    mouse.moveTo(90, 100);
    expect(grant("ai")).toBe(false);
    expect(await send(await request([add]))).toMatchObject({
      code: "WRITE_DENIED",
    });
    mouse.up();
    expect((await read()).elements).toHaveLength(1);
    expect(grant("ai")).toBe(true);
    const delayed = await request([add]);
    grant("history");
    expect(await send(delayed)).toMatchObject({ code: "READ_ONLY" });
    grant("ai", "different-branch");
    expect(await send(delayed)).toMatchObject({ code: "WRITE_DENIED" });
    expect((await read()).elements).toHaveLength(1);
  });

  it("denies human strokes, paste, keyboard deletion and undo during AI access", async () => {
    const { grant, apply, read, ownerDocument, result } = await setup();
    UI.createElement("rectangle", { x: 10, y: 20, size: 40 });
    grant("ai");
    await apply(add);
    const before = await read();
    Keyboard.undo();
    Keyboard.keyPress("Delete");
    Keyboard.keyPress("r");
    const mouse = new Pointer("mouse");
    mouse.down(300, 300);
    mouse.moveTo(350, 350);
    mouse.up();
    const canvas = result.container.querySelector("canvas.interactive")!;
    fireEvent.drop(canvas, {
      dataTransfer: { files: [], types: ["text/plain"], getData: () => "test" },
    });
    ownerDocument.dispatchEvent(
      createPasteEvent({ types: { "text/plain": "no" } }),
    );
    expect((await read()).elements).toEqual(before.elements);
    grant("human");
    Keyboard.undo();
    expect((await read()).elements).toHaveLength(1);
  });

  it("refuses a handoff while a previously started paste awaits its handler", async () => {
    const gate = resolvablePromise<boolean>();
    const { grant, ownerDocument, result, read } = await setup({
      onPaste: () => gate,
    });
    const previous = ownerDocument.elementFromPoint;
    ownerDocument.elementFromPoint = () =>
      result.container.querySelector("canvas.static")!;
    try {
      ownerDocument.dispatchEvent(
        createPasteEvent({ types: { "text/plain": "human" } }),
      );
      expect(grant("ai")).toBe(false);
      gate.resolve(true);
      await waitFor(async () =>
        expect((await read()).elements).toMatchObject([{ text: "human" }]),
      );
      expect(grant("ai")).toBe(true);
    } finally {
      ownerDocument.elementFromPoint = previous;
    }
  });

  it("waits for manual text editing to finish and preserves the human text on undo", async () => {
    const { grant, read, apply } = await setup();
    const text = API.createElement({
      type: "text",
      text: "before",
      x: 45,
      y: 60,
    });
    API.setElements([text]);
    API.setSelectedElements([text]);
    Keyboard.keyPress("Enter");
    const editor = await getTextEditor();
    updateTextEditor(editor, "人工内容");
    expect(grant("ai")).toBe(false);
    Keyboard.exitTextEditor(editor);
    await waitFor(async () =>
      expect((await read()).elements).toMatchObject([
        { originalText: "人工内容" },
      ]),
    );
    expect(grant("ai")).toBe(true);
    await apply({ op: "update", id: text.id, patch: { text: "AI 内容" } });
    grant("human");
    Keyboard.undo();
    expect((await read()).elements).toMatchObject([
      { id: text.id, originalText: "人工内容" },
    ]);
  });

  it("does not allow a second writer or a mode change during native commit", async () => {
    const { grant, read, request, dispatch } = await setup();
    grant("ai");
    const batch = await request([add]);
    let first!: Promise<CanvasResult>;
    let second!: Promise<CanvasResult>;
    act(() => {
      first = dispatch(batch);
      second = dispatch({ ...batch, requestId: "second" });
      expect(grant("human")).toBe(false);
    });
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: false, code: "BUSY" });
    expect((await read()).elements).toHaveLength(1);
    expect(grant("human")).toBe(true);
  });

  it("keeps no-op updates out of history and invalidates same-turn plans after an editor change", async () => {
    const { grant, apply, read, request, send } = await setup();
    grant("ai");
    const {
      created: { b },
    } = await apply(add);
    const initial = await read();
    const receipt = await apply({ op: "update", id: b, patch: { x: 40 } });
    expect(receipt).toMatchObject({ updated: [], revision: initial.revision });
    const before = await request([add]);
    API.updateScene({ appState: { viewBackgroundColor: "#dddddd" } });
    expect(await send(before)).toMatchObject({ code: "STALE_SCENE" });
    expect(API.getUndoStack()).toHaveLength(1);
  });

  it("rejects invalid, stale or replayed mutations without changing history", async () => {
    const { grant, read, request, send, result } = await setup();
    grant("ai");
    const first = await request([add]);
    const receipt = await send(first);
    expect(receipt.ok).toBe(true);
    expect(await send(first)).toEqual(receipt);
    expect(await send({ ...first, requestId: "late" })).toMatchObject({
      code: "STALE_SCENE",
    });
    expect(await send({ ...first, operations: [add, add] })).toMatchObject({
      code: "DUPLICATE_REQUEST",
    });
    expect(await send({ ...first, mode: "ai" })).toMatchObject({
      code: "INVALID_ACTION",
    });
    expect(API.getUndoStack()).toHaveLength(1);
    grant("human");
    Keyboard.undo();
    grant("ai");
    expect(
      await send(await request([add, { op: "delete", id: "missing" }])),
    ).toMatchObject({ code: "ELEMENT_NOT_FOUND" });
    expect((await read()).elements).toEqual([]);
    expect(API.getRedoStack()).toHaveLength(1);
    result.unmount();
    expect(await send(first)).toMatchObject({ code: "NOT_READY" });
  });
});
