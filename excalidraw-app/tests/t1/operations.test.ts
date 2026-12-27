import {
  convertToExcalidrawElements,
  getOriginalContainerHeightFromCache,
  newElementWith,
  newFrameElement,
  newMagicFrameElement,
  resetOriginalContainerCache,
  updateOriginalContainerCache,
} from "@excalidraw/element";
import { restoreElements } from "@excalidraw/excalidraw/data/restore";

import { parseCommand } from "../../canvas-gateway/contracts";
import { prepareOperations } from "../../canvas-gateway/operations";

const box = {
  type: "rectangle",
  x: 10,
  y: 20,
  width: 180,
  height: 90,
} as const;
const make = (element: unknown, ref = "box") => ({
  op: "create",
  ref,
  element,
});
const edit = (id: string, patch: unknown) => ({ op: "update", id, patch });
const remove = (id: string) => ({ op: "delete", id });
const labeled = () =>
  convertToExcalidrawElements(
    [
      { ...box, id: "rect", label: { text: "label" } },
      {
        type: "arrow",
        id: "arrow",
        x: 200,
        y: 65,
        width: 180,
        height: 0,
        start: { id: "rect" },
      },
    ],
    { regenerateIds: false },
  );

describe("T1 native operation preparation", () => {
  it("counts Unicode code points in canvas IDs and preserves their exact spelling", () => {
    const id = "😀".repeat(256);
    const ids = [id, "e\u0301".repeat(128), "é".repeat(128)];
    const request = { command: "canvas.getElements", ids };
    expect(parseCommand(request)).toEqual(request);
    expect(() => parseCommand({ ...request, ids: [`${id}x`] })).toThrow();
    const apply = {
      command: "canvas.apply",
      requestId: id,
      turnId: id,
      baseRevision: id,
      operations: [remove(id)],
    };
    expect(parseCommand(apply)).toEqual(apply);
    for (const field of ["requestId", "turnId", "baseRevision"]) {
      expect(() => parseCommand({ ...apply, [field]: `${id}x` })).toThrow();
    }
    const scene = convertToExcalidrawElements([{ ...box, id }], {
      regenerateIds: false,
    });
    expect(prepareOperations(scene, [edit(id, { x: 30 })]).updated).toEqual([
      id,
    ]);
    expect(prepareOperations(scene, [remove(id)]).deleted).toEqual([id]);
    expect(() => prepareOperations(scene, [remove(`${id}x`)])).toThrow(
      "Expected a unique target ID",
    );
  });

  it("accepts exact Unicode limits for refs and text and rejects one extra code point", () => {
    const ref = "😀".repeat(128);
    const text = "😀".repeat(50000);
    const label = { type: "text", x: 0, y: 0, text };
    const result = prepareOperations([], [make(label, ref)]);
    const id = result.created[ref];
    expect(result.elements[0]).toMatchObject({ id, originalText: text });
    const updated = "e\u0301".repeat(25000);
    const next = prepareOperations(result.elements, [
      edit(id, { text: updated }),
    ]);
    expect(next.elements[0]).toMatchObject({ id, originalText: updated });
    expect(() => prepareOperations([], [make(box, `${ref}x`)])).toThrow(
      "Invalid or duplicate create ref",
    );
    expect(() =>
      prepareOperations([], [make({ ...label, text: `${text}x` })]),
    ).toThrow("Invalid text");
    expect(() =>
      prepareOperations(result.elements, [edit(id, { text: `${updated}x` })]),
    ).toThrow("Invalid text");
  });

  it.each(["line", "arrow"])(
    "round-trips accepted %s spans through native restore",
    (type) => {
      const origin = { type, x: 900_000, y: -900_000 };
      const initial = prepareOperations(
        [],
        [
          make({ ...origin, width: 74_999, height: 0 }, "near"),
          make({ ...origin, width: 75_000, height: -75_000 }, "limit"),
          make({ ...origin, width: 1, height: 10 }, "updated"),
        ],
      );
      const { elements } = prepareOperations(initial.elements, [
        edit(initial.created.updated, {
          points: [
            [0, 0],
            [-40_000, 10],
            [35_000, 15],
          ],
        }),
      ]);
      const reopened = restoreElements(
        JSON.parse(JSON.stringify(elements)),
        null,
        {
          repairBindings: true,
          deleteInvisibleElements: true,
        },
      );
      expect(reopened).toMatchObject(
        elements.map((el) => ({
          ...origin,
          id: el.id,
          width: el.width,
          height: el.height,
          points: "points" in el && el.points,
          isDeleted: false,
        })),
      );
      expect(reopened.map((el) => el.width)).toEqual([74_999, 75_000, 75_000]);
    },
  );

  it.each(["line", "arrow"])(
    "rejects %s spans above the restore limit on either axis",
    (type) => {
      const origin = { type, x: 80, y: 90 };
      for (const size of [
        { width: 75_001, height: 0 },
        { width: 0, height: -75_000.1 },
        { width: 1_000_000, height: 0 },
        {
          points: [
            [0, 0],
            [0, -40_000],
            [0, 35_001],
          ],
        },
      ]) {
        expect(() =>
          prepareOperations([], [make({ ...origin, ...size })]),
        ).toThrow(expect.objectContaining({ code: "INVALID_ACTION" }));
      }
    },
  );

  it("rejects a move that would stretch a bound arrow past the restore limit", () => {
    const source = labeled();
    const before = JSON.stringify(source);
    expect(() =>
      prepareOperations(source, [edit("rect", { x: -90_000 })]),
    ).toThrow(expect.objectContaining({ code: "INVALID_ACTION" }));
    expect(JSON.stringify(source)).toBe(before);
  });

  it("keeps the independent size limits for shapes and freehand paths", () => {
    const { elements } = prepareOperations(
      [],
      [
        make({ ...box, width: 75_001 }),
        make(
          {
            type: "freedraw",
            x: 0,
            y: 0,
            points: [
              [0, 0],
              [75_001, 0],
            ],
          },
          "ink",
        ),
      ],
    );
    expect(elements.map((el) => el.width)).toEqual([75_001, 75_001]);
  });

  it("keeps partial overlap, detaches on exit, and enters a magic frame with the label", () => {
    const left = newFrameElement({ x: 0, y: 0, width: 250, height: 200 });
    const right = newMagicFrameElement({
      x: 600,
      y: 0,
      width: 250,
      height: 200,
    });
    const children = convertToExcalidrawElements([
      { ...box, label: { text: "A" } },
    ]).map((el) => newElementWith(el, { frameId: left.id }));
    const [shape, label] = children;
    const source = [...children, left, right];
    const original = JSON.stringify(source);
    const partial = prepareOperations(source, [edit(shape.id, { x: 200 })]);
    expect(partial.elements.slice(0, 2).map((el) => el.frameId)).toEqual([
      left.id,
      left.id,
    ]);
    const outside = prepareOperations(partial.elements, [
      edit(shape.id, { x: 300 }),
    ]);
    expect(outside.elements.slice(0, 2).map((el) => el.frameId)).toEqual([
      null,
      null,
    ]);
    const entered = prepareOperations(outside.elements, [
      edit(shape.id, { x: 620 }),
    ]);
    expect(entered.elements).toMatchObject([
      { id: left.id },
      { id: shape.id, frameId: right.id },
      { id: label.id, frameId: right.id },
      { id: right.id },
    ]);
    const indices = entered.elements.map((el) => el.index);
    expect(indices).toEqual([...indices].sort());
    expect(new Set(indices).size).toBe(4);
    expect(JSON.stringify(source)).toBe(original);
  });

  it("does not assign frames on a style edit or split groups or enter locked or ambiguous frames", () => {
    const [shape] = convertToExcalidrawElements([box]);
    const bounds = { x: 0, y: 0, width: 300, height: 200 };
    const frame = newFrameElement(bounds);
    const style = prepareOperations(
      [shape, frame],
      [edit(shape.id, { opacity: 60 })],
    );
    expect(style.elements[0].frameId).toBeNull();
    const move = [make(box), edit(shape.id, { x: 30 })];
    for (const { source, code } of [
      {
        source: [shape, newElementWith(frame, { locked: true })],
        code: "LOCKED",
      },
      { source: [shape, frame, newFrameElement(bounds)], code: "UNSUPPORTED" },
      {
        source: [newElementWith(shape, { groupIds: ["g"] }), frame],
        code: "UNSUPPORTED",
      },
    ]) {
      const original = JSON.stringify(source);
      expect(() => prepareOperations(source, move)).toThrow(
        expect.objectContaining({ code }),
      );
      expect(JSON.stringify(source)).toBe(original);
    }
  });

  it.each([250, 450])(
    "checks both arrow ends after its bound shape leaves a %i-px frame",
    (width) => {
      const frame = newFrameElement({ x: 0, y: 0, width, height: 200 });
      const source = labeled().map((el) =>
        newElementWith(el, { frameId: frame.id }),
      );
      const result = prepareOperations(
        [...source, frame],
        [edit("rect", { y: 400 })],
      );
      const arrow = result.elements.find((el) => el.id === "arrow")!;
      expect(arrow.frameId).toBe(width === 250 ? null : frame.id);
      expect(arrow).toMatchObject({ startBinding: { elementId: "rect" } });
    },
  );

  it("moves a connector and its label with both endpoints into the new frame", () => {
    const left = newFrameElement({ x: 0, y: 0, width: 500, height: 250 });
    const right = newFrameElement({ x: 600, y: 0, width: 500, height: 250 });
    const source = convertToExcalidrawElements(
      [
        { ...box, id: "a", width: 100 },
        { ...box, id: "b", x: 360, width: 100 },
        {
          type: "arrow",
          id: "link",
          x: 120,
          y: 65,
          width: 230,
          height: 0,
          start: { id: "a" },
          end: { id: "b" },
          label: { text: "link" },
        },
      ],
      { regenerateIds: false },
    ).map((el) => newElementWith(el, { frameId: left.id }));
    const { elements } = prepareOperations(
      [...source, left, right],
      [edit("a", { x: 610 }), edit("b", { x: 960 })],
    );
    expect(elements.find((el) => el.id === "link")).toMatchObject({
      frameId: right.id,
      startBinding: { elementId: "a" },
      endBinding: { elementId: "b" },
    });
    expect(elements.find((el) => el.type === "text")).toMatchObject({
      containerId: "link",
      frameId: right.id,
    });
  });

  it("stores the final arrow label position and includes it in a move receipt", () => {
    const source = convertToExcalidrawElements(
      [
        { ...box, id: "a", width: 100 },
        { ...box, id: "b", x: 360, width: 100 },
        {
          type: "arrow",
          id: "link",
          x: 116,
          y: 65,
          width: 238,
          height: 0,
          start: { id: "a" },
          end: { id: "b" },
          label: { text: "edge", labelPosition: 0.5 },
        },
      ],
      { regenerateIds: false },
    );
    const before = JSON.stringify(source);
    const { elements, updated } = prepareOperations(source, [
      edit("a", { x: 670, y: 140 }),
      edit("b", { x: 1020, y: 140 }),
    ]);
    const reopened = restoreElements(
      JSON.parse(JSON.stringify(elements)),
      null,
      {
        repairBindings: true,
        deleteInvisibleElements: true,
      },
    );
    for (const scene of [elements, reopened]) {
      const arrow = scene.find((el) => el.id === "link")!;
      const label = scene.find((el) => el.type === "text")!;
      expect(label.x + label.width / 2).toBeCloseTo(arrow.x + arrow.width / 2);
      expect(label.y + label.height / 2).toBeCloseTo(arrow.y);
      expect(updated).toContain(label.id);
    }
    expect(JSON.stringify(source)).toBe(before);
  });

  it("isolates both new heights and arrow cache resets during a rejected layout", () => {
    const source = convertToExcalidrawElements(
      [
        { ...box, id: "shape", label: { text: "A" } },
        {
          type: "arrow",
          id: "edge",
          x: 205,
          y: 65,
          width: 180,
          height: 0,
          start: { id: "shape" },
          label: { text: "B" },
        },
      ],
      { regenerateIds: false },
    );
    const label = source.find(
      (el) => el.type === "text" && el.containerId === "shape",
    )!;
    const grow = [
      edit(label.id, { text: "A\nB\nC\nD\nE\nF" }),
      edit("shape", { y: 240 }),
    ];
    resetOriginalContainerCache("shape");
    updateOriginalContainerCache("edge", 67);
    try {
      const locked = source.map((el) =>
        el.id === "edge" ? newElementWith(el, { locked: true }) : el,
      );
      expect(() => prepareOperations(locked, grow)).toThrow(
        expect.objectContaining({ code: "LOCKED" }),
      );
      expect(getOriginalContainerHeightFromCache("shape")).toBeNull();
      expect(getOriginalContainerHeightFromCache("edge")).toBe(67);
      const prepared = prepareOperations(source, grow);
      expect(prepared.containerHeights.get("shape")).toBeGreaterThan(
        box.height,
      );
      expect(prepared.containerHeights.get("edge")).toBeNull();
      expect(getOriginalContainerHeightFromCache("shape")).toBeNull();
      expect(getOriginalContainerHeightFromCache("edge")).toBe(67);
    } finally {
      resetOriginalContainerCache("shape");
      resetOriginalContainerCache("edge");
    }
  });

  it("fits long sticky text and keeps the chosen ceiling after shortening and restore", () => {
    const source = convertToExcalidrawElements([
      {
        type: "stickynote",
        x: 40,
        y: 40,
        width: 220,
        height: 220,
        label: { text: "A", fontSize: 20 },
      },
    ]);
    const label = source.find((el) => el.type === "text")!;
    const long = prepareOperations(source, [
      edit(label.id, { text: "A\nB\nC\nD\nE\nF\nG\nH\nI\nJ", fontSize: 36 }),
    ]);
    const fitted = long.elements.find((el) => el.type === "text")!;
    expect(fitted.baseFontSize).toBe(36);
    expect(fitted.fontSize).toBeLessThan(36);
    const same = prepareOperations(long.elements, [
      edit(label.id, { fontSize: 36 }),
    ]);
    expect(same.updated).toEqual([]);
    const lowered = prepareOperations(long.elements, [
      edit(label.id, { fontSize: fitted.fontSize }),
    ]);
    expect(lowered.elements.find((el) => el.id === label.id)).toMatchObject({
      fontSize: fitted.fontSize,
      baseFontSize: fitted.fontSize,
    });
    const short = prepareOperations(long.elements, [
      edit(label.id, { text: "A" }),
    ]);
    const reopened = restoreElements(
      JSON.parse(JSON.stringify(short.elements)),
      null,
      {
        repairBindings: true,
        deleteInvisibleElements: true,
      },
    );
    expect(reopened.find((el) => el.id === label.id)).toMatchObject({
      fontSize: 36,
      baseFontSize: 36,
      text: "A",
    });
    expect(reopened.find((el) => el.type === "stickynote")).toMatchObject({
      height: 220,
    });
  });

  it("assigns ordered native IDs, preserves prior references and tombstones", () => {
    const initial = prepareOperations(
      [],
      [make(box), make({ ...box, type: "ellipse" }, "ellipse")],
    );
    const [a, b] = initial.elements;
    const deleted = prepareOperations(initial.elements, [remove(b.id)]);
    const result = prepareOperations(deleted.elements, [
      edit(a.id, { x: 150, strokeColor: "#abc" }),
      make({ ...box, type: "diamond" }, "new"),
    ]);
    expect(result.updated).toEqual([a.id]);
    expect(result.elements.map((el) => el.id)).toEqual([
      initial.created.box,
      initial.created.ellipse,
      result.created.new,
    ]);
    expect(result.elements[1]).toBe(deleted.elements[1]);
    expect(result.elements[1].isDeleted).toBe(true);
    expect(result.elements[0]).toMatchObject({
      x: 150,
      strokeColor: "#abc",
      version: a.version + 1,
    });
    expect(a.x).toBe(10);
    const indices = result.elements.map((el) => el.index);
    expect(indices.every(Boolean)).toBe(true);
    expect(new Set(indices).size).toBe(3);
    expect(indices).toEqual([...indices].sort());
    expect(() => prepareOperations(result.elements, [remove(b.id)])).toThrow(
      expect.objectContaining({ code: "ELEMENT_NOT_FOUND" }),
    );
  });

  it("measures text and produces native paths with local points", () => {
    const points = [
      [0, 0],
      [-50, 10],
      [30, 20],
    ];
    const { elements } = prepareOperations(
      [],
      [
        make({ type: "text", x: 10, y: 20, text: "a" }, "title"),
        make({ type: "arrow", x: 0, y: 0, width: 100, height: 0 }, "arrow"),
        make({ type: "line", x: 0, y: 0, points }, "line"),
        make({ type: "freedraw", x: 0, y: 0, points }, "ink"),
      ],
    );
    const [title, arrow, line, ink] = elements;
    expect(arrow).toMatchObject({
      endArrowhead: "arrow",
      points: [
        [0, 0],
        [100, 0],
      ],
      height: 0,
    });
    expect(line).toMatchObject({ width: 80, height: 20, points });
    expect(ink).toMatchObject({
      width: 80,
      height: 20,
      points,
      simulatePressure: true,
    });
    points[1][0] = 5;
    const changed = prepareOperations(elements, [
      edit(title.id, { text: "标题\r\nsecond line", fontSize: 28 }),
      edit(ink.id, {
        points: [
          [0, 0],
          [25, 100],
        ],
      }),
      edit(line.id, {
        points: [
          [0, 0],
          [-50, 10],
          [30, 20],
        ],
      }),
      edit(arrow.id, { x: 0 }),
    ]);
    expect(changed.updated).toEqual([title.id, ink.id]);
    expect(changed.elements[0]).toMatchObject({
      text: "标题\nsecond line",
      originalText: "标题\nsecond line",
      fontSize: 28,
    });
    expect(changed.elements[0].height).toBeGreaterThan(title.height);
    expect(changed.elements[3]).toMatchObject({
      width: 25,
      height: 100,
      pressures: [],
    });
    expect(changed.elements[2]).toBe(line);
  });

  it("repositions a bound label and repairs bindings on container deletion", () => {
    const source = labeled();
    const snapshot = JSON.stringify(source);
    const label = source.find((el) => el.type === "text")!;
    const moved = prepareOperations(source, [edit("rect", { y: 120 })]);
    expect(moved.elements.find((el) => el.id === label.id)!.y).toBeCloseTo(
      label.y + 100,
    );
    const result = prepareOperations(moved.elements, [remove("rect")]);
    expect(result.deleted).toEqual(["rect", label.id]);
    expect(result.elements.find((el) => el.id === "arrow")).toMatchObject({
      startBinding: null,
      isDeleted: false,
    });
    expect(result.updated).toContain("arrow");
    expect(JSON.stringify(source)).toBe(snapshot);
    expect(moved.elements.find((el) => el.id === "arrow")).toMatchObject({
      startBinding: { elementId: "rect" },
    });
  });

  it("rejects an indirect write to a locked element without mutating its graph", () => {
    const source = labeled().map((el) =>
      el.type === "text" ? newElementWith(el, { locked: true }) : el,
    );
    const before = JSON.stringify(source);
    expect(() => prepareOperations(source, [remove("rect")])).toThrow(
      expect.objectContaining({ code: "LOCKED" }),
    );
    expect(JSON.stringify(source)).toBe(before);
  });

  it("guards a locked container's text, including direct edits by label ID", () => {
    const source = labeled().map((el) =>
      el.id === "rect" ? newElementWith(el, { locked: true }) : el,
    );
    const label = source.find((el) => el.type === "text")!;
    expect(() =>
      prepareOperations(source, [edit(label.id, { text: "replacement" })]),
    ).toThrow(expect.objectContaining({ code: "LOCKED" }));
    expect(() => prepareOperations(source, [edit("arrow", { x: 45 })])).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED" }),
    );
  });

  it("does not count an unchanged wrapped label as a document update", () => {
    const source = labeled();
    const text = source.find((el) => el.type === "text")!;
    const label = "label ".repeat(45);
    const changed = prepareOperations(source, [edit(text.id, { text: label })]);
    expect(changed.updated).toContain(text.id);
    const repeated = prepareOperations(changed.elements, [
      edit(text.id, { text: label }),
    ]);
    expect(repeated.updated).toEqual([]);
  });

  it.each(
    [
      [],
      [null],
      [make(box), make(box)],
      [make({ ...box, id: "override" })],
      [make({ ...box, width: 0 })],
      [make({ ...box, type: "image" })],
      [
        make({
          type: "arrow",
          x: 0,
          y: 0,
          points: [
            [1, 2],
            [3, 4],
          ],
        }),
      ],
      [
        make({
          type: "freedraw",
          x: 0,
          y: 0,
          points: [
            [0, 0],
            [3, NaN],
          ],
        }),
      ],
      [make({ type: "text", x: 0, y: 0, text: "  " })],
      [edit("rect", { version: 5 })],
      [edit("rect", { isDeleted: true })],
      [edit("rect", { x: Infinity })],
      [edit("rect", { strokeColor: "url(bad)" })],
      [edit("rect", { x: 12 }), remove("rect")],
      [edit("rect", { x: 12 }), remove("missing")],
    ].map((ops) => ({ ops })),
  )("rejects invalid batches atomically ($ops)", ({ ops }) => {
    const source = convertToExcalidrawElements([{ ...box, id: "rect" }], {
      regenerateIds: false,
    });
    const before = JSON.stringify(source);
    expect(() => prepareOperations(source, ops)).toThrow();
    expect(JSON.stringify(source)).toBe(before);
  });
});
