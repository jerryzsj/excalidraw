import { useLayoutEffect, useRef, useState } from "react";
import {
  CloseIcon,
  DotsHorizontalIcon,
  PlusIcon,
  pencilIcon,
} from "@excalidraw/excalidraw/components/icons";

import "./history.scss";

import type { KeyboardEvent, ReactNode } from "react";

export type HistoryNode = {
  id: string;
  parentId: string | null;
  label: string;
  branch: string;
  author: "user" | "ai" | "unknown";
  detail?: string;
};

type HistoryProps = {
  nodes: readonly HistoryNode[];
  activeId: string;
  previewId: string | null;
  disabled: boolean;
  onPreview: (id: string) => void;
  onAnnotate: (id: string) => void;
  onBranch: (id: string) => void;
  onClose: () => void;
  onSnapshot: () => void;
};

type MenuTarget = {
  node: HistoryNode;
  trigger: HTMLElement;
  x: number;
  y: number;
};

export const HistoryTree = ({
  nodes,
  activeId,
  previewId,
  disabled,
  onPreview,
  onAnnotate,
  onBranch,
  onClose,
  onSnapshot,
}: HistoryProps) => {
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const hasTarget =
    menu && !disabled && nodes.some((node) => node.id === menu.node.id);

  useLayoutEffect(() => {
    activeButton.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  useLayoutEffect(() => {
    if (!menu) {
      return;
    }
    const box = menuRef.current;
    const panel = box?.parentElement;
    if (!box || !panel || !hasTarget) {
      setMenu(null);
      return;
    }
    // The menu lives outside the scrolling list, within the panel's bounds.
    const bounds = panel.getBoundingClientRect();
    const fit = (offset: number, max: number) =>
      Math.max(4, Math.min(offset, max - 4));
    box.style.left = `${fit(
      menu.x - bounds.left,
      panel.clientWidth - box.offsetWidth,
    )}px`;
    box.style.top = `${fit(
      menu.y - bounds.top,
      panel.clientHeight - box.offsetHeight,
    )}px`;
    box.querySelector("button")?.focus({ preventScroll: true });

    const outside = (event: Event) => {
      const path = event.composedPath();
      if (!path.includes(box) && !path.includes(menu.trigger)) {
        setMenu(null);
      }
    };
    const doc = panel.ownerDocument;
    const hide = () => setMenu(null);
    doc.addEventListener("pointerdown", outside, true);
    doc.addEventListener("focusin", outside, true);
    doc.defaultView?.addEventListener("resize", hide);
    return () => {
      doc.removeEventListener("pointerdown", outside, true);
      doc.removeEventListener("focusin", outside, true);
      doc.defaultView?.removeEventListener("resize", hide);
    };
  }, [menu, hasTarget]);

  const openAtButton = (node: HistoryNode, trigger: HTMLElement) => {
    const rect = trigger.getBoundingClientRect();
    setMenu({ node, trigger, x: rect.left, y: rect.bottom });
  };

  const dismiss = () => {
    setMenu(null);
    menu?.trigger.focus({ preventScroll: true });
  };

  const handleKey = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      if (menu) {
        dismiss();
      } else {
        onClose();
      }
    } else if (menu && menuRef.current) {
      const items = Array.from(menuRef.current.querySelectorAll("button"));
      const index = items.findIndex((item) => item === event.target);
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const step = event.key === "ArrowUp" ? -1 : 1;
        items[(index + step + items.length) % items.length]?.focus();
      }
    }
  };

  // A long series of edits on one branch occupies a single column. Only
  // diverging children start indented lists. Labels never determine lineage.
  const ids = new Set(nodes.map((node) => node.id));
  const children = new Map<string | null, HistoryNode[]>();
  for (const node of nodes) {
    const parent =
      node.parentId && ids.has(node.parentId) ? node.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(node);
    children.set(parent, siblings);
  }

  const renderLane = (first: HistoryNode): ReactNode => {
    const rows: ReactNode[] = [];
    let node: HistoryNode | undefined = first;
    while (node) {
      const item: HistoryNode = node;
      const next: HistoryNode[] = children.get(item.id) ?? [];
      const continuation: HistoryNode | undefined = next.find(
        (child) => child.branch === item.branch,
      );
      const isPreview = item.id === previewId;
      const isActive = item.id === activeId;
      const expanded = menu?.node.id === item.id;
      rows.push(
        <li key={item.id}>
          <div
            className="t2-history-row"
            data-preview={isPreview}
            data-active={isActive}
            onContextMenu={(event) => {
              event.preventDefault();
              if (!disabled) {
                const trigger = event.currentTarget.querySelector("button")!;
                setMenu({
                  node: item,
                  trigger,
                  x: event.clientX,
                  y: event.clientY,
                });
              }
            }}
            onKeyDown={(event) => {
              if (
                event.key === "ContextMenu" ||
                (event.shiftKey && event.key === "F10")
              ) {
                event.preventDefault();
                event.stopPropagation();
                if (!disabled) {
                  openAtButton(
                    item,
                    event.currentTarget.querySelector("button")!,
                  );
                }
              }
            }}
          >
            <button
              ref={isActive ? activeButton : undefined}
              className="t2-history-preview"
              type="button"
              aria-label={`预览 ${item.label}，${item.branch}`}
              aria-current={isActive ? "true" : undefined}
              aria-pressed={isPreview}
              title={item.detail}
              disabled={disabled}
              onClick={() => onPreview(item.id)}
            >
              <span className="t2-history-dot" data-author={item.author} />
              <span className="t2-history-name">
                <strong>{item.label}</strong>
                <small>
                  {item.branch} ·{" "}
                  {item.author === "ai"
                    ? "AI"
                    : item.author === "unknown"
                    ? "来源待确认"
                    : "我"}
                  {item.detail && ` · ${item.detail}`}
                </small>
              </span>
              {(isPreview || isActive) && (
                <em>{isPreview ? "预览" : "当前"}</em>
              )}
            </button>
            <button
              type="button"
              aria-label={`${item.label} 的更多操作`}
              aria-haspopup="menu"
              aria-expanded={expanded}
              disabled={disabled}
              onClick={(event) => {
                if (expanded) {
                  dismiss();
                } else {
                  openAtButton(item, event.currentTarget);
                }
              }}
            >
              {DotsHorizontalIcon}
            </button>
          </div>
          {next.filter((child) => child !== continuation).map(renderLane)}
        </li>,
      );
      node = continuation;
    }
    return <ol key={first.id}>{rows}</ol>;
  };

  return (
    <section
      aria-label="历史版本"
      className="t2-history"
      onKeyDown={handleKey}
      onKeyUp={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <header>
        <strong>历史版本</strong>
        <button
          type="button"
          onClick={onSnapshot}
          disabled={disabled || previewId !== null}
        >
          {PlusIcon}保存快照
        </button>
        <button type="button" aria-label="关闭历史版本" onClick={onClose}>
          {CloseIcon}
        </button>
      </header>
      <div
        role="group"
        aria-label="版本树"
        className="t2-history-list"
        onScroll={() => setMenu(null)}
      >
        {nodes.length ? (
          (children.get(null) ?? []).map(renderLane)
        ) : (
          <p>还没有快照</p>
        )}
      </div>
      {menu && (
        <div
          className="t2-history-menu"
          role="menu"
          aria-label={menu.node.label}
          ref={menuRef}
        >
          <button
            role="menuitem"
            type="button"
            onClick={() => {
              dismiss();
              onAnnotate(menu.node.id);
            }}
          >
            {pencilIcon}开始批注
          </button>
          <button
            role="menuitem"
            type="button"
            onClick={() => {
              dismiss();
              onBranch(menu.node.id);
            }}
          >
            <svg
              viewBox="0 0 20 20"
              stroke="currentColor"
              strokeWidth="1.6"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="5" cy="4" r="2" />
              <circle cx="5" cy="16" r="2" />
              <circle cx="15" cy="4" r="2" />
              <path d="M5 6v8M15 6c0 6-10 1-10 8" />
            </svg>
            创建分支
          </button>
        </div>
      )}
    </section>
  );
};
