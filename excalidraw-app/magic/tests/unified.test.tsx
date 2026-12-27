import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { newElement } from "@excalidraw/element";

import { createDemoAdapters } from "../src/adapters";

import { MagicHost } from "../src/MagicHost";

import type { MagicBoardHandle } from "../src/magicBoardBridge";

// 统一画布 T1+T2 集成（快照：依赖 T1 当前未冻结的 MagicBoard）。
// 用 importOriginal 保留真实 MagicBoard/MagicBoardServer，仅桩掉 Excalidraw 组件。
const mocks = vi.hoisted(() => {
  let elements: any[] = [];
  const cbs = new Set<() => void>();
  const fakeApi = {
    getSceneElementsIncludingDeleted: () => elements,
    getSceneElements: () => elements.filter((e: any) => !e.isDeleted),
    getAppState: () => ({}),
    getFiles: () => ({}),
    updateScene: (data: any) => {
      if (data.elements) {
        elements = data.elements.slice();
        cbs.forEach((cb) => cb());
      }
    },
    onChange: (cb: () => void) => {
      cbs.add(cb);
      return () => cbs.delete(cb);
    },
  };
  return {
    fakeApi,
    reset: (initial: any[]) => {
      elements = initial.slice();
      cbs.clear();
    },
  };
});

vi.mock("@excalidraw/excalidraw", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@excalidraw/excalidraw")
  >();
  const React = await import("react");
  return {
    ...actual,
    Excalidraw: ({ onExcalidrawAPI }: any) => {
      React.useEffect(() => {
        onExcalidrawAPI?.(mocks.fakeApi);
      }, [onExcalidrawAPI]);
      return null;
    },
  };
});

const makeElement = (
  type: "rectangle" | "ellipse",
  id: string,
  over: object = {},
) => {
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

function renderUnified(onHandle: (h: MagicBoardHandle) => void) {
  const { adapters } = createDemoAdapters();
  const { scene: _scene, ...rest } = adapters;
  return render(
    <MagicHost enableMagicBoard adapters={rest} onMagicBoard={onHandle} />,
  );
}

describe("统一画布 T1+T2（同一实例，快照）", () => {
  it("T1 MagicBoard 写 → T2 场景读联动（scene-count）", async () => {
    mocks.reset([
      makeElement("rectangle", "r1"),
      makeElement("rectangle", "r2"),
    ]);
    let handle: MagicBoardHandle | null = null;
    renderUnified((h) => {
      handle = h;
    });

    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("2"),
    );
    expect(handle).toBeTruthy();

    const res = handle!.board.applyBatch(
      "ai",
      handle!.board.readScene().revision,
      [{ op: "add", element: makeElement("ellipse", "e1") }],
    );
    expect(res.status).toBe("applied");
    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("3"),
    );
  });

  it("写权：T2 开始批注 → 人持锁 → AI 写被拒", async () => {
    mocks.reset([makeElement("rectangle", "r1")]);
    let handle: MagicBoardHandle | null = null;
    renderUnified((h) => {
      handle = h;
    });

    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("1"),
    );

    fireEvent.click(screen.getByTestId("annotation-toggle")); // 开始批注
    await waitFor(() =>
      expect(screen.getByTestId("annotation-toggle").textContent).toBe(
        "结束批注",
      ),
    );

    const res = handle!.board.applyBatch(
      "ai",
      handle!.board.readScene().revision,
      [{ op: "add", element: makeElement("rectangle", "blocked") }],
    );
    expect(res.status).toBe("write_guard");
  });

  it("MCP 命令面经 JSON-RPC 驱动同一画布", async () => {
    mocks.reset([makeElement("rectangle", "r1")]);
    let handle: MagicBoardHandle | null = null;
    renderUnified((h) => {
      handle = h;
    });

    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("1"),
    );

    const read = handle!.server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "board.read_scene",
    });
    const rev = (read.result as any).revision;
    const r = handle!.server.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "board.apply_batch",
      params: {
        actor: "ai",
        baseRev: rev,
        ops: [{ op: "add", element: makeElement("ellipse", "m1") }],
      },
    });
    expect((r.result as any).status).toBe("applied");
    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("2"),
    );
  });

  it("元素增改删经 MagicBoard 写入并联动场景", async () => {
    mocks.reset([makeElement("rectangle", "r1")]);
    let handle: MagicBoardHandle | null = null;
    renderUnified((h) => {
      handle = h;
    });
    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("1"),
    );

    // add → 可见元素 +1
    const add = handle!.board.applyBatch(
      "ai",
      handle!.board.readScene().revision,
      [{ op: "add", element: makeElement("ellipse", "e1") }],
    );
    expect(add.status).toBe("applied");
    await waitFor(() =>
      expect(screen.getByTestId("scene-count").textContent).toContain("2"),
    );

    // update → 元素属性变更（总数不变）
    const upd = handle!.board.applyBatch(
      "ai",
      handle!.board.readScene().revision,
      [{ op: "update", id: "e1", patch: { x: 123 } }],
    );
    expect(upd.status).toBe("applied");
    expect(
      (handle!.board.readScene().elements as any[]).find((e) => e.id === "e1")
        .x,
    ).toBe(123);

    // remove → 软删除（含软删除总数不变，isDeleted=true）
    const rm = handle!.board.applyBatch(
      "ai",
      handle!.board.readScene().revision,
      [{ op: "remove", id: "e1" }],
    );
    expect(rm.status).toBe("applied");
    expect(
      (handle!.board.readScene().elements as any[]).find((e) => e.id === "e1")
        .isDeleted,
    ).toBe(true);
  });
});
