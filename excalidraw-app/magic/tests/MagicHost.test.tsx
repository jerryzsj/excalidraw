import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { createDemoAdapters } from "../src/adapters";
import { MagicHost } from "../src/MagicHost";

// 用桩替换真实 Excalidraw，验证 MagicHost 的"同一真实画布"桥接：onCanvasApi + 场景读侧联动。
const mocks = vi.hoisted(() => {
  const elements: { id: string }[] = [{ id: "e1" }, { id: "e2" }];
  const cbs = new Set<() => void>();
  return {
    fakeApi: {
      getSceneElementsIncludingDeleted: () => elements,
      getSceneElements: () => elements,
      getAppState: () => ({}),
      getFiles: () => ({}),
      onChange: (cb: () => void) => {
        cbs.add(cb);
        return () => {
          cbs.delete(cb);
        };
      },
    },
    onCanvasApi: vi.fn(),
    pushElement: (el: { id: string }) => {
      elements.push(el);
      cbs.forEach((cb) => cb());
    },
    reset: () => {
      elements.splice(0, elements.length, { id: "e1" }, { id: "e2" });
      cbs.clear();
      mocks.onCanvasApi.mockClear();
    },
  };
});

vi.mock("@excalidraw/excalidraw", async () => {
  const React = await import("react");
  return {
    Excalidraw: ({
      onExcalidrawAPI,
    }: {
      onExcalidrawAPI?: (api: unknown) => void;
    }) => {
      React.useEffect(() => {
        onExcalidrawAPI?.(mocks.fakeApi);
      }, [onExcalidrawAPI]);
      return null;
    },
  };
});

describe("MagicHost 真实画布桥接（桩 Excalidraw）", () => {
  beforeEach(() => mocks.reset());

  it("onCanvasApi 触发，状态栏显示真实画布元素数", async () => {
    const { adapters } = createDemoAdapters();
    const { scene: _scene, ...rest } = adapters;

    render(<MagicHost adapters={rest} onCanvasApi={mocks.onCanvasApi} />);

    await waitFor(() =>
      expect(mocks.onCanvasApi).toHaveBeenCalledWith(mocks.fakeApi),
    );
    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("2"),
    );
  });

  it("真实画布 onChange 联动 UI 元素数", async () => {
    const { adapters } = createDemoAdapters();
    const { scene: _scene, ...rest } = adapters;

    render(<MagicHost adapters={rest} />);

    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("2"),
    );
    mocks.pushElement({ id: "e3" });
    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("3"),
    );
  });
});
