// T2 宿主：在同一个真实 Excalidraw 画布实例上叠加 T2 界面。
// 可选接入 T1 的 MagicBoard/MagicBoardServer（唯一 AI 写入口 + 写权锁），
// 通过 onCanvasApi 把命令式 API 暴露给 T1 宿主，实现"同一画布"联调。
// 可选接入外部 CLI/MCP 传输（transport prop，默认关闭、卸载清理、状态可见）。

import { useEffect, useMemo, useRef, useState } from "react";

import { connectMagicBoardTransport, Excalidraw } from "@excalidraw/excalidraw";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  createMagicBoardCanvasWrite,
  createMagicBoardHandle,
  createWriteLockTurnCoordinator,
  probeMagicBoardTransport,
  type MagicBoardHandle,
  type MagicTransportConfig,
} from "./magicBoardBridge";
import { createSceneReader } from "./sceneBridge";
import { MagicShell } from "./MagicShell";

import type { T2Adapters } from "./contracts";

type TransportStatus = "off" | "configured" | "connected" | "error";

export interface MagicHostProps {
  /** 除 scene 外的适配器（scene 由本组件从真实画布注入）。 */
  adapters: Omit<T2Adapters, "scene">;
  /** T1 宿主拿到同一个画布命令式 API 的接缝。 */
  onCanvasApi?: (api: ExcalidrawImperativeAPI) => void;
  /** 接入 T1 MagicBoard/MCP：真实画布写入口状态 + 写权锁。 */
  enableMagicBoard?: boolean;
  onMagicBoard?: (handle: MagicBoardHandle) => void;
  /** 暴露 window.__magicBoard/__magicServer/__excalidrawAPI 供浏览器 e2e。 */
  exposeForE2E?: boolean;
  /** 外部 CLI/MCP 传输配置；缺省不接线（边界安全）。 */
  transport?: MagicTransportConfig;
}

export function MagicHost({
  adapters,
  onCanvasApi,
  enableMagicBoard = false,
  onMagicBoard,
  exposeForE2E = false,
  transport,
}: MagicHostProps) {
  const sceneBridge = useMemo(createSceneReader, []);
  const createdRef = useRef(false);
  const [boardHandle, setBoardHandle] = useState<MagicBoardHandle | null>(null);
  const [transportStatus, setTransportStatus] =
    useState<TransportStatus>("off");
  const stopTransportRef = useRef<(() => void) | null>(null);

  const fullAdapters = useMemo<T2Adapters>(() => {
    const base: T2Adapters = { ...adapters, scene: sceneBridge };
    if (boardHandle) {
      return {
        ...base,
        canvasWrite: createMagicBoardCanvasWrite(),
        turn: createWriteLockTurnCoordinator(boardHandle.board),
      };
    }
    return base;
  }, [adapters, sceneBridge, boardHandle]);

  useEffect(() => {
    if (!boardHandle || !transport) {
      return () => {};
    }
    stopTransportRef.current = connectMagicBoardTransport(
      boardHandle.server,
      transport,
    );
    setTransportStatus("configured");

    let cancelled = false;
    const probe = async () => {
      const r = await probeMagicBoardTransport(transport);
      if (!cancelled) {
        setTransportStatus(r.ok ? "connected" : "error");
      }
    };
    void probe();
    const id = window.setInterval(() => void probe(), 2000);

    return () => {
      cancelled = true;
      window.clearInterval(id);
      stopTransportRef.current?.();
      stopTransportRef.current = null;
    };
  }, [boardHandle, transport]);

  return (
    <div
      className="magic-host"
      style={{ height: "100%", position: "relative" }}
    >
      <Excalidraw
        onExcalidrawAPI={(api) => {
          sceneBridge.attach(api ?? null);
          if (api && onCanvasApi) {
            onCanvasApi(api);
          }
          if (api && enableMagicBoard && !createdRef.current) {
            createdRef.current = true;
            const handle = createMagicBoardHandle(api);
            setBoardHandle(handle);
            onMagicBoard?.(handle);
            if (exposeForE2E) {
              const w = window as unknown as Record<string, unknown>;
              w.__excalidrawAPI = api;
              w.__magicBoard = handle.board;
              w.__magicServer = handle.server;
            }
          } else if (!api) {
            createdRef.current = false;
            setBoardHandle(null);
          }
        }}
      />
      {transport && (
        <div
          className="magic-transport"
          data-testid="transport-status"
          data-status={transportStatus}
        >
          外部 CLI/MCP：
          {transportStatus === "connected"
            ? "已连接"
            : transportStatus === "configured"
            ? "连接中…"
            : transportStatus === "error"
            ? "断开/被拒"
            : "未配置"}
        </div>
      )}
      <MagicShell adapters={fullAdapters} />
    </div>
  );
}
