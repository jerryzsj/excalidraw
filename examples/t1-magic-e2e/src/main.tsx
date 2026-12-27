import React from "react";
import { createRoot } from "react-dom/client";

// examples/t1-magic-e2e 不是 workspace 包（无 @excalidraw/* 软链），
// 直接相对引用工作区源码；源码内部的 @excalidraw/* 依赖在各自包的
// node_modules 下解析，配合 vite `excalidraw-source` 条件使用源码。
import { newElement } from "../../../packages/element/src/index";
import {
  Excalidraw,
  MagicBoard,
  MagicBoardServer,
  connectMagicBoardTransport,
} from "../../../packages/excalidraw/index";

import type { ExcalidrawImperativeAPI } from "../../../packages/excalidraw/types";
import type { MagicBoardApi } from "../../../packages/excalidraw/magic/types";

const boardApi = (api: ExcalidrawImperativeAPI): MagicBoardApi => ({
  getSceneElementsIncludingDeleted: () => api.getSceneElementsIncludingDeleted(),
  getAppState: () => api.getAppState(),
  getFiles: () => api.getFiles(),
  updateScene: (data) => api.updateScene(data),
  // dev 模式接入原生撤销/重做动作，供 board.undo/board.redo 验证工具使用。
  // 生产由人工 Ctrl+Z/Ctrl+Shift+Z 完成，此处依赖 window.h 仅为验证接线。
  undo: () => {
    const h = (window as any).h;
    h?.app?.actionManager?.executeAction?.(h.app.actionManager.actions.undo);
  },
  redo: () => {
    const h = (window as any).h;
    h?.app?.actionManager?.executeAction?.(h.app.actionManager.actions.redo);
  },
});

function Host() {
  return (
    <Excalidraw
      onExcalidrawAPI={(api) => {
        if (api && !(window as any).__magicBoard) {
          (window as any).__excalidrawAPI = api;
          (window as any).__magicBoard = new MagicBoard(boardApi(api));
          (window as any).__magicServer = new MagicBoardServer(
            (window as any).__magicBoard,
          );
          (window as any).__t1 = {
            makeElement: (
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
            },
          };

          // 正式传输接线：显式开启（去掉下面这段即不对外服务）。
          const TRANSPORT_URL =
            (window as any).__T1_TRANSPORT_URL || "http://127.0.0.1:4200";
          const TOKEN = (window as any).__T1_BOARD_TOKEN || "t1-local";
          (window as any).__disconnectTransport = connectMagicBoardTransport(
            (window as any).__magicServer,
            { url: TRANSPORT_URL, token: TOKEN },
          );
        }
      }}
    />
  );
}

createRoot(document.getElementById("root")!).render(<Host />);
