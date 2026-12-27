import { getSizeFromPoints } from "@excalidraw/common";
import {
  Scene,
  addElementsToFrame,
  deepCopyElement,
  elementOverlapsWithFrame,
  elementsAreInFrameBounds,
  fixBindingsAfterDeletion,
  getBaseFontSizeUpdate,
  getBoundTextElement,
  getContainerElement,
  getContainingFrame,
  getTextElementWithAccuratePosition,
  isArrowElement,
  isArrowEndInFrame,
  isBoundToContainer,
  isElbowArrow,
  isFrameLikeElement,
  isLineElement,
  isLinearElement,
  newArrowElement,
  newElement,
  newElementWith,
  newFreeDrawElement,
  newLinearElement,
  newTextElement,
  normalizeText,
  redrawTextBoundingBox,
  removeArrowsWithoutEndInFrame,
  removeElementsFromFrame,
  updateBoundElements,
} from "@excalidraw/element";
import { MAX_LINEAR_PX } from "@excalidraw/excalidraw/data/restore";
import { pointFrom } from "@excalidraw/math";

import type { RenderEnvironment } from "@excalidraw/element";
import type {
  ElementsMap,
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
} from "@excalidraw/element/types";
import type { LocalPoint } from "@excalidraw/math";

import {
  CanvasError,
  styleKeys,
  validCanvasString,
  validId,
} from "./contracts";

import type { InputElement, Patch } from "./contracts";

type NativePath = { points: LocalPoint[] };

function check(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new CanvasError("INVALID_ACTION", message);
  }
}

function record(value: unknown): asserts value is Record<string, unknown> {
  check(
    value &&
      typeof value === "object" &&
      (Object.getPrototypeOf(value) === Object.prototype ||
        Object.getPrototypeOf(value) === null),
    "Expected a JSON object",
  );
}

const only = (value: Record<string, unknown>, keys: readonly string[]) => {
  for (const key of Object.keys(value)) {
    check(
      keys.includes(key) && value[key] !== undefined,
      `Invalid field: ${key}`,
    );
  }
};

const coord = (n: unknown): n is number =>
  typeof n === "number" && Math.abs(n) <= 1e6;

/** The allowed properties depend on the target's real type, never a patch-supplied type. */
const properties = (type: unknown, data: unknown, create: boolean) => {
  record(data);
  const shape =
    type === "rectangle" || type === "ellipse" || type === "diamond";
  const line = type === "line" || type === "arrow";
  if (!shape && !line && type !== "text" && type !== "freedraw") {
    throw new CanvasError("UNSUPPORTED", "Unsupported canvas element type");
  }
  const size = shape || (line && create && !("points" in data));
  only(data, [
    ...styleKeys,
    "x",
    "y",
    ...(create ? ["type"] : []),
    ...(size
      ? ["width", "height"]
      : type === "text"
      ? ["text", "fontSize"]
      : ["points"]),
  ]);
  check(Object.keys(data).length, "Empty patch");
  for (const key of ["x", "y"]) {
    check((!create && !(key in data)) || coord(data[key]), `Invalid ${key}`);
  }
  for (const key of ["width", "height"]) {
    const n = data[key];
    if (size && (create || key in data)) {
      check(coord(n) && (!shape || n > 0), `Invalid ${key}`);
    }
  }
  for (const key of ["strokeColor", "backgroundColor"]) {
    const color = data[key];
    if (key in data) {
      check(
        typeof color === "string" &&
          /^(?:transparent|#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8}))$/i.test(
            color,
          ),
        `Invalid ${key}`,
      );
    }
  }
  const {
    text,
    fontSize,
    strokeWidth,
    strokeStyle,
    fillStyle,
    roughness,
    opacity,
  } = data;
  if (type === "text" && (create || "text" in data)) {
    check(validCanvasString(text, 50000), "Invalid text");
  }
  check(
    fontSize === undefined ||
      (coord(fontSize) && fontSize >= 1 && fontSize <= 512),
    "Invalid fontSize",
  );
  check(
    strokeWidth === undefined ||
      (coord(strokeWidth) && strokeWidth > 0 && strokeWidth <= 100),
    "Invalid strokeWidth",
  );
  check(
    strokeStyle === undefined ||
      (typeof strokeStyle === "string" &&
        ["solid", "dashed", "dotted"].includes(strokeStyle)),
    "Invalid strokeStyle",
  );
  check(
    fillStyle === undefined ||
      (typeof fillStyle === "string" &&
        ["solid", "hachure", "cross-hatch", "zigzag"].includes(fillStyle)),
    "Invalid fillStyle",
  );
  check(
    roughness === undefined ||
      roughness === 0 ||
      roughness === 1 ||
      roughness === 2,
    "Invalid roughness",
  );
  check(
    opacity === undefined || (coord(opacity) && opacity >= 0 && opacity <= 100),
    "Invalid opacity",
  );
  if ((line || type === "freedraw") && (create || "points" in data)) {
    const raw = size
      ? [
          [0, 0],
          [data.width, data.height],
        ]
      : data.points;
    check(
      Array.isArray(raw) && raw.length >= 2 && raw.length <= 10000,
      "Expected 2 to 10000 points",
    );
    const points = Array.from(raw, (p) => {
      check(
        Array.isArray(p) && p.length === 2 && coord(p[0]) && coord(p[1]),
        "Invalid point",
      );
      return pointFrom<LocalPoint>(p[0], p[1]);
    });
    check(
      points[0][0] === 0 && points[0][1] === 0,
      "Points must start at [0,0]",
    );
    const bounds = getSizeFromPoints(points);
    check(
      (bounds.width || bounds.height) &&
        coord(bounds.width) &&
        coord(bounds.height),
      "Invalid path dimensions",
    );
    return { ...data, ...bounds, points };
  }
  return data;
};

function build(data: unknown, renderEnvironment?: RenderEnvironment) {
  record(data);
  const fields = properties(data.type, data, true) as InputElement<NativePath>;
  const opts = { strokeColor: "#1971c2", ...fields };
  switch (opts.type) {
    case "text":
      return newTextElement({ ...opts, renderEnvironment });
    case "line":
      return newLinearElement({ ...opts, type: "line" });
    case "arrow":
      return newArrowElement({ ...opts, type: "arrow", endArrowhead: "arrow" });
    case "freedraw":
      return newFreeDrawElement({ ...opts, simulatePressure: true });
    default:
      return newElement(opts);
  }
}

const samePoints = (a: readonly LocalPoint[], b: readonly LocalPoint[]) =>
  a.length === b.length &&
  a.every(([x, y], i) => x === b[i][0] && y === b[i][1]);

function edit(element: ExcalidrawElement, data: unknown, before: ElementsMap) {
  const patch = properties(element.type, data, false) as Patch<NativePath>;
  const moving = patch.x !== undefined || patch.y !== undefined;
  if (
    (element.type === "arrow" &&
      (element.startBinding || element.endBinding || isElbowArrow(element)) &&
      (moving || patch.points)) ||
    (element.type === "text" && element.containerId && moving) ||
    (isLineElement(element) && element.polygon && patch.points)
  ) {
    throw new CanvasError(
      "UNSUPPORTED",
      "Cannot directly reposition bound text or reshape a constrained path",
    );
  }
  if (element.type === "text") {
    const { text: input, fontSize, ...rest } = patch;
    const style =
      fontSize === undefined
        ? rest
        : { ...rest, ...getBaseFontSizeUpdate(element, fontSize, before) };
    if (input === undefined) {
      return newElementWith(element, style);
    }
    const text = normalizeText(input);
    // For wrapped text the source and rendered strings differ. A repeat edit
    // must not produce a history event solely from undoing line wraps.
    return newElementWith(element, {
      ...style,
      text: text === element.originalText ? element.text : text,
      originalText: text,
    });
  }
  if (
    patch.points &&
    "points" in element &&
    samePoints(patch.points, element.points)
  ) {
    const { points, ...rest } = patch;
    return newElementWith(element, rest);
  }
  if (element.type === "freedraw" && patch.points) {
    return newElementWith(element, {
      ...patch,
      pressures: [],
      simulatePressure: true,
    });
  }
  return newElementWith(element, patch);
}

/** T1 moves have no drop cursor. Keep a partially overlapping child in its
 * frame and enter a new frame only when the destination is unambiguous. */
function reconcileFrames(scene: Scene, moved: ExcalidrawElement[]) {
  let ordered = scene.getElementsIncludingDeleted();
  const frames = scene.getNonDeletedFramesLikes();
  if (!moved.length || !frames.length) {
    return ordered;
  }
  const map = scene.getNonDeletedElementsMap();
  const entering = new Map<ExcalidrawFrameLikeElement, ExcalidrawElement[]>();
  const place = (el: ExcalidrawElement) => {
    const current = getContainingFrame(el, map);
    if (
      current &&
      (isArrowElement(el)
        ? isArrowEndInFrame(el, current, map)
        : elementOverlapsWithFrame(el, current, map))
    ) {
      return;
    }
    const targets = frames.filter(
      (frame) =>
        elementsAreInFrameBounds([el], frame, map) &&
        (!isArrowElement(el) || isArrowEndInFrame(el, frame, map)),
    );
    if (!el.frameId && !targets.length) {
      return;
    }
    if (el.groupIds.length || targets.length > 1) {
      throw new CanvasError(
        "UNSUPPORTED",
        "Cannot infer a frame for a group or overlapping frames",
      );
    }
    const [target] = targets;
    if (target?.locked) {
      throw new CanvasError("LOCKED", `Locked frame: ${target.id}`);
    }
    if (target) {
      const children = entering.get(target) ?? [];
      children.push(el);
      entering.set(target, children);
    } else {
      removeElementsFromFrame([el], map);
    }
  };
  // The native arrow-end check reads the frames of its bound shapes. Move
  // those first, regardless of where the arrow sits in the stacking order.
  for (const pass of [
    moved.filter((el) => !isArrowElement(el)),
    moved.filter(isArrowElement),
  ]) {
    pass.forEach(place);
    for (const [frame, children] of entering) {
      // Also reparents bound labels and assigns native fractional indices.
      ordered = addElementsToFrame(ordered, children, frame);
    }
    entering.clear();
  }
  removeArrowsWithoutEndInFrame(moved, map);
  return ordered;
}

/** Prepare the entire command in isolation. Only the gateway may commit the result. */
export function prepareOperations(
  elements: readonly ExcalidrawElement[],
  operations: unknown,
  renderEnvironment?: RenderEnvironment,
) {
  check(
    Array.isArray(operations) &&
      operations.length > 0 &&
      operations.length <= 500,
    "Expected 1 to 500 operations",
  );
  const before = new Map(elements.map((el) => [el.id, el]));
  const next = new Map(before);
  const created: Record<string, string> = Object.create(null);
  const targeted = new Set<string>();
  const remove = new Set<string>();
  const layout = new Set<string>();
  const assertEditable = (el: ExcalidrawElement) => {
    const parent =
      el.type === "text" && el.containerId
        ? before.get(el.containerId)
        : undefined;
    const frameId = parent?.frameId ?? el.frameId;
    if (
      el.locked ||
      parent?.locked ||
      (frameId && before.get(frameId)?.locked)
    ) {
      throw new CanvasError("LOCKED", `Locked element: ${el.id}`);
    }
  };

  for (const operation of operations as unknown[]) {
    record(operation);
    if (operation.op === "create") {
      only(operation, ["op", "ref", "element"]);
      const { ref } = operation;
      check(
        validCanvasString(ref, 128) && !Object.hasOwn(created, ref),
        "Invalid or duplicate create ref",
      );
      const el = build(operation.element, renderEnvironment);
      check(!next.has(el.id), "Generated ID collision");
      created[ref] = el.id;
      next.set(el.id, el);
      continue;
    }
    const { op, id } = operation;
    check(op === "update" || op === "delete", "Unknown operation");
    only(operation, op === "update" ? ["op", "id", "patch"] : ["op", "id"]);
    check(validId(id) && !targeted.has(id), "Expected a unique target ID");
    targeted.add(id);
    const el = before.get(id);
    if (!el || el.isDeleted) {
      throw new CanvasError("ELEMENT_NOT_FOUND", `Missing element: ${id}`);
    }
    assertEditable(el);
    if (op === "delete") {
      if (el.type === "frame" || el.type === "magicframe") {
        throw new CanvasError(
          "UNSUPPORTED",
          "Deleting a frame requires a child retention policy",
        );
      }
      remove.add(id);
    } else {
      const changed = edit(el, operation.patch, before);
      if (changed !== el) {
        next.set(id, changed);
        layout.add(id);
      }
    }
  }

  // Container deletion includes its label. Other bound elements (e.g. arrows)
  // survive, with their endpoint bindings repaired by the native helper.
  for (const el of elements) {
    if (
      !el.isDeleted &&
      el.type === "text" &&
      el.containerId &&
      remove.has(el.containerId)
    ) {
      check(!layout.has(el.id), "Cannot edit the label of a deleted container");
      remove.add(el.id);
    }
  }
  for (const id of remove) {
    next.set(id, newElementWith(before.get(id)!, { isDeleted: true }));
  }
  // Native index, text and arrow helpers can mutate their arguments. Keep
  // them off the live scene, even when a later validation rejects the batch.
  const copies = Array.from(next.values(), deepCopyElement);
  if (remove.size) {
    fixBindingsAfterDeletion(
      copies,
      copies.filter((el) => remove.has(el.id)),
    );
  }
  const containerHeights = new Map<string, number | null>();
  const scene = new Scene(copies, {
    skipValidation: true,
    cacheContainerHeight: (id, height) => containerHeights.set(id, height),
  });
  const map = scene.getNonDeletedElementsMap();
  for (const id of layout) {
    const el = map.get(id)!;
    const text = el.type === "text" ? el : getBoundTextElement(el, map);
    if (text) {
      const container = getContainerElement(text, map);
      redrawTextBoundingBox(text, container, scene, renderEnvironment);
      if (container) {
        layout.add(container.id);
      }
    }
  }
  for (const id of layout) {
    updateBoundElements(map.get(id)!, scene, { renderEnvironment });
  }

  const moved: ExcalidrawElement[] = [];
  for (const el of map.values()) {
    const prior = before.get(el.id);
    if (prior?.version === el.version) {
      continue;
    }
    // Restore recomputes spans from points. Check after binding updates too,
    // since moving a shape can stretch an arrow outside the request.
    if (isLinearElement(el)) {
      const { width, height } = getSizeFromPoints(el.points);
      check(
        width <= MAX_LINEAR_PX && height <= MAX_LINEAR_PX,
        `Line and arrow spans must not exceed ${MAX_LINEAR_PX} px on either axis`,
      );
    }
    if (
      prior &&
      !isBoundToContainer(el) &&
      !isFrameLikeElement(el) &&
      (el.x !== prior.x ||
        el.y !== prior.y ||
        el.width !== prior.width ||
        el.height !== prior.height ||
        ("points" in el &&
          "points" in prior &&
          !samePoints(el.points, prior.points)))
    ) {
      moved.push(el);
      // Native endpoint updates rewrap the label but leave x/y for the
      // renderer. Persist its final position in this same isolated batch.
      if (isArrowElement(el)) {
        const label = getBoundTextElement(el, map);
        if (label) {
          const positioned = getTextElementWithAccuratePosition(label, map);
          if (positioned !== label) {
            scene.mutateElement(label, { x: positioned.x, y: positioned.y });
          }
        }
      }
    }
  }

  const updated: string[] = [];
  const deleted: string[] = [];
  const result = reconcileFrames(scene, moved).map((el) => {
    const prior = before.get(el.id);
    if (prior) {
      if (prior.version === el.version) {
        return prior;
      }
      assertEditable(prior);
      (el.isDeleted ? deleted : updated).push(el.id);
    }
    return el;
  });
  return { elements: result, created, updated, deleted, containerHeights };
}
