import { fireEvent, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";

import { HistoryTree } from "../../t2/HistoryTree";

import type { HistoryNode } from "../../t2/HistoryTree";

const nodes: HistoryNode[] = [
  { id: "B", parentId: "A", label: "v0.3", branch: "主线", author: "ai" },
  { id: "A", parentId: null, label: "v0.2", branch: "主线", author: "ai" },
  { id: "C", parentId: "A", label: "v0.2_2", branch: "分支 2", author: "user" },
];

const setup = () => {
  const actions = {
    onPreview: vi.fn(),
    onBranch: vi.fn(),
    onAnnotate: vi.fn(),
    onClose: vi.fn(),
    onSnapshot: vi.fn(),
  };
  const canvasEvent = vi.fn();
  const tree = (previewId: string | null, disabled = false) => (
    <div
      onContextMenu={canvasEvent}
      onKeyDown={canvasEvent}
      onPointerDown={canvasEvent}
    >
      <HistoryTree
        nodes={nodes}
        activeId="B"
        previewId={previewId}
        disabled={disabled}
        {...actions}
      />
      <button type="button">面板外</button>
    </div>
  );
  const { rerender } = render(tree(null));
  return {
    ...actions,
    canvasEvent,
    update: (previewId: string | null, disabled = false) =>
      rerender(tree(previewId, disabled)),
    root: screen.getByRole("button", { name: "预览 v0.2，主线" }),
    head: screen.getByRole("button", { name: "预览 v0.3，主线" }),
    fork: screen.getByRole("button", { name: "预览 v0.2_2，分支 2" }),
    more: screen.getByRole("button", { name: "v0.2_2 的更多操作" }),
    snapshot: screen.getByRole("button", { name: "保存快照" }),
  };
};

describe("T2 版本树", () => {
  it("按父节点组织分支，区分当前工作节点和只读预览", () => {
    const view = setup();
    const parent = within(view.root.closest("li")!);
    expect(parent.getByText("v0.2_2")).toBeVisible();
    expect(parent.queryByText("v0.3")).toBeNull();
    fireEvent.click(view.snapshot);
    expect(view.onSnapshot).toHaveBeenCalledTimes(1);
    fireEvent.click(view.fork);
    expect(view.onPreview).toHaveBeenCalledWith("C");
    expect(view.onBranch).not.toHaveBeenCalled();
    view.update("C");
    expect(view.fork).toHaveAttribute("aria-pressed", "true");
    expect(view.head).toHaveAttribute("aria-current", "true");
    expect(view.snapshot).toBeDisabled();
  });

  it("右键只打开节点菜单，两项分别作用于实际点击的版本", () => {
    const view = setup();
    view.update("C");
    for (const [button, action, callback, id] of [
      [view.root, "开始批注", view.onAnnotate, "A"],
      [view.head, "创建分支", view.onBranch, "B"],
    ] as const) {
      fireEvent.pointerDown(button, { button: 2 });
      expect(
        fireEvent.contextMenu(button, {
          clientX: 400,
          clientY: 550,
          button: 2,
        }),
      ).toBe(false);
      expect(screen.getAllByRole("menuitem")).toHaveLength(2);
      fireEvent.click(screen.getByRole("menuitem", { name: action }));
      expect(callback).toHaveBeenCalledWith(id);
      expect(callback).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("menu")).toBeNull();
    }
    expect(view.canvasEvent).not.toHaveBeenCalled();
    expect(view.onPreview).not.toHaveBeenCalled();
  });

  it("支持键盘浏览、关闭和触屏更多按钮，菜单操作不传播到画布", () => {
    const view = setup();
    fireEvent.keyDown(view.fork, { key: "F10", shiftKey: true });
    const first = screen.getByRole("menuitem", { name: "开始批注" });
    const second = screen.getByRole("menuitem", { name: "创建分支" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "Escape" });
    expect(view.fork).toHaveFocus();
    expect(view.onClose).not.toHaveBeenCalled();
    fireEvent.click(view.more);
    fireEvent.click(screen.getByRole("menuitem", { name: "创建分支" }));
    expect(view.onBranch).toHaveBeenCalledWith("C");
    fireEvent.keyDown(view.more, { key: "Escape" });
    expect(view.onClose).toHaveBeenCalledTimes(1);
    expect(view.canvasEvent).not.toHaveBeenCalled();
  });

  it("点外部或切换权限关闭菜单，失去操作权限后不发出请求", () => {
    const view = setup();
    fireEvent.click(view.more);
    expect(screen.getByRole("menu")).toBeVisible();
    fireEvent.pointerDown(screen.getByText("面板外"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(view.root);
    view.update(null, true);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(view.root);
    fireEvent.click(view.more);
    fireEvent.click(view.root);
    fireEvent.click(view.snapshot);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(view.onPreview).not.toHaveBeenCalled();
    expect(view.onSnapshot).not.toHaveBeenCalled();
  });
});
