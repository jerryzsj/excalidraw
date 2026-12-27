import type { ExcalidrawElement } from "@excalidraw/element/types";

export const styleKeys = [
  "strokeColor",
  "backgroundColor",
  "strokeWidth",
  "strokeStyle",
  "fillStyle",
  "roughness",
  "opacity",
] as const;

type Style = Partial<Pick<ExcalidrawElement, typeof styleKeys[number]>>;
type Position = { x: number; y: number };
type Size = { width: number; height: number };
type Path = { points: readonly (readonly [number, number])[] };
type Text = { text: string; fontSize?: number };
export type InputElement<P, L = P> = Position &
  Style &
  (
    | ({ type: "rectangle" | "ellipse" | "diamond" } & Size)
    | ({ type: "text" } & Text)
    | ({ type: "arrow" | "line" } & L)
    | ({ type: "freedraw" } & P)
  );
export type Patch<P = Path> = Style & Partial<Position & Size & P & Text>;

export type CanvasOperation =
  | { op: "create"; ref: string; element: InputElement<Path, Path | Size> }
  | { op: "update"; id: string; patch: Patch }
  | { op: "delete"; id: string };

export type CanvasAccess = Readonly<{
  sceneId: string;
  turnId: string;
  mode: "human" | "ai" | "history";
}>;

export type CanvasCommand =
  | { command: "canvas.read" }
  | { command: "canvas.getElements"; ids: string[] }
  | {
      command: "canvas.apply";
      requestId: string;
      turnId: string;
      baseRevision: string;
      operations: CanvasOperation[];
    };

export type CanvasRead = CanvasAccess & {
  ok: true;
  revision: string;
  elements: readonly ExcalidrawElement[];
  viewport: {
    bounds: readonly number[];
    zoom: number;
    scrollX: number;
    scrollY: number;
    intersectingIds: string[];
  };
  fileIds: string[];
  viewBackgroundColor: string;
};

export type CanvasReceipt = {
  ok: true;
  requestId: string;
  revision: string;
  created: Record<string, string>;
  updated: string[];
  deleted: string[];
};

export type CanvasCode =
  | "NOT_READY"
  | "WRITE_DENIED"
  | "BUSY"
  | "READ_ONLY"
  | "STALE_SCENE"
  | "DUPLICATE_REQUEST"
  | "NOT_CONFIRMED"
  | "INVALID_ACTION"
  | "ELEMENT_NOT_FOUND"
  | "LOCKED"
  | "UNSUPPORTED";

export class CanvasError extends Error {
  constructor(public readonly code: CanvasCode, message: string) {
    super(message);
  }
}

export type CanvasResult =
  | CanvasRead
  | CanvasReceipt
  | {
      ok: false;
      code: CanvasCode;
      message: string;
    };

/** The entire public capability handed to T2/T5. No editor or grant API. */
export type CanvasDispatch = (request: CanvasCommand) => Promise<CanvasResult>;

// JSON Schema maxLength counts code points. Keep the original string intact,
// including combining marks, and only iterate when surrogate pairs could matter.
export const validCanvasString = (
  value: unknown,
  limit: number,
): value is string =>
  typeof value === "string" &&
  (value.length <= limit ||
    (value.length <= 2 * limit && Array.from(value).length <= limit)) &&
  /\S/.test(value);

export const validId = (value: unknown): value is string =>
  validCanvasString(value, 256);

export const parseCommand = (input: unknown): CanvasCommand => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new CanvasError("INVALID_ACTION", "Expected a command object");
  }
  const data = input as Record<string, unknown>;
  const only = (...keys: string[]) =>
    Object.keys(data).every((key) => key === "command" || keys.includes(key));
  switch (data.command) {
    case "canvas.read":
      if (only()) {
        return { command: data.command };
      }
      break;
    case "canvas.getElements":
      if (
        only("ids") &&
        Array.isArray(data.ids) &&
        data.ids.length &&
        data.ids.every(validId)
      ) {
        return { command: data.command, ids: data.ids };
      }
      break;
    case "canvas.apply":
      if (
        only("requestId", "turnId", "baseRevision", "operations") &&
        validId(data.requestId) &&
        validId(data.turnId) &&
        validId(data.baseRevision) &&
        Array.isArray(data.operations) &&
        data.operations.length
      ) {
        // Operation fields are validated by prepareOperations before any edit.
        return {
          command: data.command,
          requestId: data.requestId,
          turnId: data.turnId,
          baseRevision: data.baseRevision,
          operations: data.operations,
        };
      }
  }
  throw new CanvasError("INVALID_ACTION", "Invalid command or arguments");
};
