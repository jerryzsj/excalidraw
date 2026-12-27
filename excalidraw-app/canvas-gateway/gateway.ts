import { arrayToMap, randomId } from "@excalidraw/common";
import {
  cacheContainerHeight,
  deepCopyElement,
  getTextElementWithAccuratePosition,
  getVisibleSceneBounds,
  isElementInViewport,
} from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/history";

import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import { CanvasError, parseCommand } from "./contracts";
import { prepareOperations } from "./operations";

import type {
  CanvasAccess,
  CanvasCommand,
  CanvasRead,
  CanvasReceipt,
  CanvasResult,
} from "./contracts";

type Apply = Extract<CanvasCommand, { command: "canvas.apply" }>;

const inputInProgress = (state: AppState) =>
  !!(
    state.cursorButton === "down" ||
    state.newElement ||
    state.multiElement ||
    state.editingTextElement ||
    state.editingFrame ||
    state.selectedElementsAreBeingDragged ||
    state.resizingElement ||
    state.isResizing ||
    state.isRotating ||
    state.isCropping ||
    state.selectionElement ||
    state.openDialog
  );

/** One instance per mounted editor. An absent lease means no access during handoff. */
export const createCanvasGateway = (
  api: ExcalidrawImperativeAPI,
  container: HTMLElement,
  getAccess: () => CanvasAccess | null,
) => {
  const doc = container.ownerDocument;
  const win = doc.defaultView!;
  const environment = {
    document: doc,
    createCanvas: () => doc.createElement("canvas"),
    createImage: () => new win.Image(),
    createPath: (path: string) => new win.Path2D(path),
  };
  const instance = randomId();
  let serial = 0;
  let stamp = "";
  let disposed = false;
  let cancel: (() => void) | null = null;
  const receipts = new Map<
    string,
    { payload: string; receipt: CanvasReceipt }
  >();

  const access = () => {
    const lease = getAccess();
    if (disposed || !lease || api.isDestroyed || api.getAppState().isLoading) {
      throw new CanvasError("NOT_READY", "Editor or turn is not ready");
    }
    return lease;
  };

  // Compare exact ordered native versions, including tombstones. Viewport-only
  // changes do not invalidate an AI plan. This is not a product version.
  const revision = (lease: CanvasAccess) => {
    const next = JSON.stringify([
      lease.sceneId,
      lease.turnId,
      lease.mode,
      api.getAppState().viewBackgroundColor,
      api
        .getSceneElementsIncludingDeleted()
        .map((el) => [
          el.id,
          el.version,
          el.versionNonce,
          el.index,
          el.isDeleted,
        ]),
    ]);
    if (stamp !== next) {
      stamp = next;
      serial++;
    }
    return `${instance}-${serial}`;
  };

  const read = (lease: CanvasAccess, ids?: string[]): CanvasRead => {
    const state = api.getAppState();
    const all = api.getSceneElements();
    const map = arrayToMap(all);
    const elements = ids
      ? [...new Set(ids)].map((id) => {
          const element = map.get(id);
          if (!element) {
            throw new CanvasError("ELEMENT_NOT_FOUND", `Missing element ${id}`);
          }
          return element;
        })
      : all;
    return {
      ok: true,
      ...lease,
      revision: revision(lease),
      // Arrow labels are placed along the path at render time. Resolve them
      // against the whole scene even when only the label ID was requested.
      elements: elements.map((el) =>
        deepCopyElement(
          el.type === "text" ? getTextElementWithAccuratePosition(el, map) : el,
        ),
      ),
      viewBackgroundColor: state.viewBackgroundColor,
      fileIds: [
        ...new Set(
          elements.flatMap((el) =>
            el.type === "image" && el.fileId ? [el.fileId] : [],
          ),
        ),
      ],
      viewport: {
        bounds: getVisibleSceneBounds(state),
        zoom: state.zoom.value,
        scrollX: state.scrollX,
        scrollY: state.scrollY,
        intersectingIds: elements
          .filter((el) =>
            isElementInViewport(el, state.width, state.height, state, map),
          )
          .map((el) => el.id),
      },
    };
  };

  const checkWrite = (request: Apply) => {
    const lease = access();
    if (lease.mode === "history") {
      throw new CanvasError("READ_ONLY", "History is read only");
    }
    if (lease.mode !== "ai" || lease.turnId !== request.turnId) {
      throw new CanvasError("WRITE_DENIED", "No AI write grant for this turn");
    }
    const state = api.getAppState();
    if (!state.viewModeEnabled || inputInProgress(state) || cancel) {
      throw new CanvasError("BUSY", "Wait for editor handoff or pending edits");
    }
    return lease;
  };

  const apply = async (request: Apply): Promise<CanvasReceipt> => {
    const lease = checkWrite(request);
    const payload = JSON.stringify(request);
    const cached = receipts.get(request.requestId);
    if (cached) {
      if (cached.payload !== payload) {
        throw new CanvasError(
          "DUPLICATE_REQUEST",
          "Request ID reused with different arguments",
        );
      }
      return copyReceipt(cached.receipt);
    }
    if (request.baseRevision !== revision(lease)) {
      throw new CanvasError(
        "STALE_SCENE",
        "Read the current scene before applying",
      );
    }
    const { elements, containerHeights, ...changes } = prepareOperations(
      api.getSceneElementsIncludingDeleted(),
      request.operations,
      environment,
    );
    const ids = [
      ...Object.values(changes.created),
      ...changes.updated,
      ...changes.deleted,
    ];
    if (request.baseRevision !== revision(checkWrite(request))) {
      throw new CanvasError(
        "STALE_SCENE",
        "Scene changed while preparing edits",
      );
    }

    if (ids.length) {
      const expected = arrayToMap(elements);
      // Subscribe before updateScene (React can commit synchronously). Wait
      // for this batch's history delta AND the editor's subsequent change.
      await new Promise<void>((resolve, reject) => {
        let recorded = false;
        const offIncrement = api.onIncrement((event) => {
          if (
            event.type === "durable" &&
            ids.every((id) => Object.hasOwn(event.change.elements, id))
          ) {
            recorded = true;
          }
        });
        const offChange = api.onChange(() => {
          if (!recorded) {
            return;
          }
          const actual = api.getSceneElementsMapIncludingDeleted();
          if (
            ids.every((id) => {
              const wanted = expected.get(id)!;
              const current = actual.get(id);
              return (
                current?.version === wanted.version &&
                current.versionNonce === wanted.versionNonce &&
                current.isDeleted === wanted.isDeleted
              );
            })
          ) {
            finish();
          } else {
            cancel?.();
          }
        });
        const finish = (error?: unknown) => {
          win.clearTimeout(timer);
          offChange();
          offIncrement();
          cancel = null;
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        };
        cancel = () =>
          finish(
            new CanvasError(
              "NOT_CONFIRMED",
              "Read the scene to check the outcome",
            ),
          );
        const timer = win.setTimeout(cancel, 4000);
        try {
          api.updateScene({
            elements,
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
        } catch (error) {
          finish(error);
        }
      });
      // Publish label layout effects only after the editor confirms the batch.
      for (const [id, height] of containerHeights) {
        cacheContainerHeight(id, height);
      }
    }
    const receipt: CanvasReceipt = {
      ok: true,
      requestId: request.requestId,
      revision: revision(access()),
      ...changes,
    };
    if (receipts.size >= 128) {
      receipts.delete(receipts.keys().next().value!);
    }
    receipts.set(request.requestId, { payload, receipt });
    return copyReceipt(receipt);
  };

  const dispatch = async (input: unknown): Promise<CanvasResult> => {
    try {
      const request = parseCommand(input);
      if (request.command === "canvas.apply") {
        return await apply(request);
      }
      return read(
        access(),
        request.command === "canvas.getElements" ? request.ids : undefined,
      );
    } catch (error) {
      if (error instanceof CanvasError) {
        return { ok: false, code: error.code, message: error.message };
      }
      return {
        ok: false,
        code: "NOT_CONFIRMED",
        message: "Unexpected editor error. Read the current scene.",
      };
    }
  };

  return {
    dispatch,
    canHandoff: () =>
      !disposed &&
      !cancel &&
      !api.getAppState().isLoading &&
      !inputInProgress(api.getAppState()),
    invalidate: () => {
      stamp = "";
      receipts.clear();
    },
    dispose: () => {
      disposed = true;
      cancel?.();
      receipts.clear();
    },
  };
};

const copyReceipt = (receipt: CanvasReceipt): CanvasReceipt => ({
  ...receipt,
  created: { ...receipt.created },
  updated: [...receipt.updated],
  deleted: [...receipt.deleted],
});
