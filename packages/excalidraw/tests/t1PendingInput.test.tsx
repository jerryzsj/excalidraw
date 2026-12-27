import { vi } from "vitest";

import { MIME_TYPES, resolvablePromise } from "@excalidraw/common";

import { actionLoadScene } from "../actions";
import { createPasteEvent } from "../clipboard";
import * as blob from "../data/blob";
import * as filesystem from "../data/filesystem";
import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { UI } from "./helpers/ui";
import { act, GlobalTestState, render, waitFor } from "./test-utils";

import type { ExcalidrawProps } from "../types";

const setup = async (props?: ExcalidrawProps) => {
  const pending = vi.fn();
  const { container } = await render(
    <Excalidraw autoFocus onPendingUserInputChange={pending} {...props} />,
  );
  const { ownerDocument } = container;
  const { h } = ownerDocument.defaultView!;
  return { h, ownerDocument, pending };
};

describe("pending user input during editor handoff", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays busy across overlapping pastes until the last one is cancelled", async () => {
    const first = resolvablePromise<boolean>();
    const second = resolvablePromise<boolean>();
    const onPaste = vi.fn(() => second).mockReturnValueOnce(first);
    const { h, ownerDocument, pending } = await setup({ onPaste });
    const previous = ownerDocument.elementFromPoint;
    ownerDocument.elementFromPoint = () => GlobalTestState.canvas;
    try {
      for (const text of ["accepted", "cancelled"]) {
        ownerDocument.dispatchEvent(
          createPasteEvent({ types: { "text/plain": text } }),
        );
      }
    } finally {
      ownerDocument.elementFromPoint = previous;
    }

    expect(pending.mock.calls).toEqual([[true]]);
    await waitFor(() => expect(onPaste).toHaveBeenCalledTimes(2));
    expect(h.elements).toHaveLength(0);
    first.resolve(true);
    await waitFor(() => expect(h.elements).toHaveLength(1));
    expect(pending.mock.calls).toEqual([[true]]);
    second.resolve(false);
    await waitFor(() => expect(pending.mock.calls).toEqual([[true], [false]]));
    expect(h.elements[0]).toMatchObject({ type: "text", text: "accepted" });
  });

  it.each(["drop", "open"])(
    "tracks a delayed scene %s until the replacement is applied",
    async (source) => {
      const { h, pending } = await setup();
      const read = resolvablePromise<File>();
      const element = API.createElement({ type: "rectangle" });
      const file = new h.app.ownerWindow.File(
        [
          JSON.stringify({
            type: "excalidraw",
            version: 2,
            elements: [element],
          }),
        ],
        "drawing.excalidraw",
        { type: MIME_TYPES.excalidraw },
      );
      const observed: number[] = [];
      pending.mockImplementation(() => observed.push(h.elements.length));
      if (source === "drop") {
        vi.spyOn(blob, "normalizeFile").mockReturnValueOnce(read);
        await API.drop([{ kind: "file", file }]);
      } else {
        vi.spyOn(filesystem, "fileOpen").mockReturnValueOnce(read);
        API.executeAction(actionLoadScene);
      }
      expect(pending.mock.calls).toEqual([[true]]);
      expect(h.elements).toHaveLength(0);
      read.resolve(file);
      await waitFor(() =>
        expect(pending.mock.calls).toEqual([[true], [false]]),
      );
      expect(observed).toEqual([0, 1]);
      expect(h.elements[0].id).toEqual(element.id);
    },
  );

  it("covers the image picker, placeholder and asynchronous initialization", async () => {
    const picker = resolvablePromise<File[]>();
    const fileId = resolvablePromise<string>();
    const generateIdForFile = vi.fn(() => fileId);
    const { h, pending } = await setup({ generateIdForFile });
    // jsdom has no layout. A zero-height canvas yields a zero-size image.
    h.state.height = 1000;
    vi.spyOn(h.app.renderEnvironment, "createImage").mockImplementation(() => {
      const image = h.app.ownerDocument.createElement("img");
      Object.defineProperties(image, {
        naturalWidth: { value: 100 },
        naturalHeight: { value: 100 },
      });
      h.app.ownerWindow.queueMicrotask(() =>
        image.dispatchEvent(new h.app.ownerWindow.Event("load")),
      );
      return image;
    });
    vi.spyOn(filesystem, "fileOpen").mockReturnValueOnce(picker);
    vi.spyOn(blob, "resizeImageFile").mockImplementation(async (file) => file);
    UI.clickExtraTool("image");
    expect(pending.mock.calls).toEqual([[true]]);
    picker.resolve([await API.loadFile("./fixtures/deer.png")]);
    await waitFor(() => expect(generateIdForFile).toHaveBeenCalledTimes(1));
    expect(h.elements[0]).toMatchObject({ type: "image", fileId: null });
    expect(pending.mock.calls).toEqual([[true]]);
    fileId.resolve("initialized");
    await waitFor(() => expect(pending.mock.calls).toEqual([[true], [false]]));
    expect(h.elements[0]).toMatchObject({
      type: "image",
      fileId: "initialized",
      isDeleted: false,
    });
  });

  it("releases the host on a rejected operation and propagates the error", async () => {
    const { h, pending } = await setup();
    const failure = new Error("read failed");
    await act(async () => {
      await expect(
        h.app.trackPendingUserInput(() => Promise.reject(failure)),
      ).rejects.toBe(failure);
    });
    expect(pending.mock.calls).toEqual([[true], [false]]);
    expect(h.elements).toHaveLength(0);
  });
});
