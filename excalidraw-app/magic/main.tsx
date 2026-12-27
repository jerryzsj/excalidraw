// T2 隔离开发入口（独立页面 / 端口）。
// 最终统一入口待 T1 稳定后合并：MagicHost 已通过 onCanvasApi 暴露同一真实画布实例给 T1。
// 当前仅用于本地开发与人工验收 T2 界面；外部能力均为"本地演示 / 未接入"。

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { newElement } from "@excalidraw/element";

import "./styles.css";

import { createDemoAdapters, unavailableAdapters } from "./src/adapters";

import { MagicHost } from "./src/MagicHost";
import { createBrowserSpeechTranscriber } from "./src/voice";

import type { SceneReader, T2Adapters } from "./src/contracts";

function adaptersFor(mode: string | null): Omit<T2Adapters, "scene"> {
  const voice = createBrowserSpeechTranscriber();
  if (mode === "unavailable") {
    const placeholderScene: SceneReader = {
      read: () => ({
        elements: [],
        appState: null,
        files: null,
        elementCount: 0,
      }),
      subscribe: () => () => {},
    };
    const { scene: _scene, ...rest } = unavailableAdapters(placeholderScene);
    return { ...rest, voice };
  }
  const { adapters } = createDemoAdapters();
  const { scene: _scene, ...rest } = adapters;
  return { ...rest, voice };
}

const params = new URLSearchParams(window.location.search);
const mode = params.get("mode");
const unified = mode === "unified";
const transportUrl = params.get("transportUrl");
const transportToken = params.get("token") || "t1-local";
const transport = transportUrl
  ? { url: transportUrl, token: transportToken }
  : undefined;

if (unified) {
  // 供浏览器快照回归驱动 MagicBoard 的元素构造助手（非生产逻辑）。
  (window as unknown as Record<string, unknown>).__t2 = {
    makeElement: (
      type: "rectangle" | "ellipse",
      id: string,
      over: Record<string, unknown> = {},
    ) => {
      const el = newElement({
        type,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        ...over,
      }) as Record<string, unknown>;
      el.id = id;
      return el;
    },
  };
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <MagicHost
        adapters={adaptersFor(mode)}
        enableMagicBoard={unified}
        exposeForE2E={unified}
        transport={transport}
      />
    </StrictMode>,
  );
}
