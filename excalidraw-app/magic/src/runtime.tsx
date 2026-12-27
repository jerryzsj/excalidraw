// T2 运行时：把适配器 + 纯状态机组装成可用的 UI 状态与动作。
// 本模块不 import Excalidraw，因此可在 jsdom 中测试。

import { useCallback, useEffect, useMemo, useReducer, useState } from "react";

import {
  capabilityList,
  type Capability,
  type SceneSnapshot,
  type T2Adapters,
} from "./contracts";
import {
  annotationReducer,
  buildTree,
  chatReducer,
  initialAnnotationState,
  initialChatState,
  initialMicState,
  makeUserMessage,
  micReducer,
  nextId,
} from "./state";

import type {
  AnnotationState,
  ChatIntent,
  ChatMessage,
  HistoryWorkspace,
  MicState,
  TreeNode,
  TurnState,
} from "./types";

export interface MagicRuntime {
  adapters: T2Adapters;
  capabilities: Capability[];
  demo: boolean;
  /** 当前真实画布元素数（来自 scene 适配器，随画布变化更新）。 */
  sceneElementCount: number;
  /** 语音转写能力是否可用（真实浏览器 STT）。 */
  voiceAvailable: boolean;
  voiceReason: string | undefined;

  // Chat（F1）
  chatIntent: ChatIntent;
  chatDraft: string;
  messages: ChatMessage[];
  chatBusy: boolean;
  setChatIntent(intent: ChatIntent): void;
  setChatDraft(text: string): void;
  send(): Promise<void>;

  // 语音（F2）
  micState: MicState;
  startMic(): Promise<void>;
  stopMic(): Promise<void>;
  resetMic(): void;

  // 批注 / 回合（F3）
  annotation: AnnotationState;
  turnState: TurnState;
  beginAnnotation(fromNodeId?: string): Promise<void>;
  endAnnotation(): Promise<void>;
  endTurn(): Promise<void>;

  // 历史（F4）
  history: HistoryWorkspace;
  tree: TreeNode[];
  historyLoading: boolean;
  selectedNodeId: string | null;
  preview: SceneSnapshot | null;
  previewError: string | null;
  selectNode(id: string | null): Promise<void>;
  forkBranch(nodeId: string): Promise<void>;

  notices: string[];
}

export function useMagic(adapters: T2Adapters): MagicRuntime {
  const [chat, chatDispatch] = useReducer(chatReducer, initialChatState);
  const [micState, micDispatch] = useReducer(micReducer, initialMicState);
  const [annotation, annotationDispatch] = useReducer(
    annotationReducer,
    initialAnnotationState,
  );
  const [turnState, setTurnState] = useState<TurnState>(
    adapters.turn.getTurnState(),
  );
  const [history, setHistory] = useState<HistoryWorkspace>({
    branches: [],
    nodes: [],
  });
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [preview, setPreview] = useState<SceneSnapshot | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [sceneElementCount, setSceneElementCount] = useState<number>(
    () => adapters.scene.read().elementCount,
  );
  const [notices, setNotices] = useState<string[]>([]);

  const notify = useCallback((msg: string) => {
    setNotices((prev) => [...prev.slice(-9), msg]);
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    const res = await adapters.store.load();
    if (res.ok && res.value) {
      setHistory(res.value);
    } else {
      setHistory({ branches: [], nodes: [] });
    }
    setHistoryLoading(false);
  }, [adapters.store]);

  // 订阅 T3 / T4 状态变化。
  useEffect(() => {
    const syncTurn = () => setTurnState(adapters.turn.getTurnState());
    syncTurn();
    const offTurn = adapters.turn.subscribe(syncTurn);
    const offStore = adapters.store.subscribe(() => {
      void loadHistory();
    });
    return () => {
      offTurn();
      offStore();
    };
  }, [adapters.turn, adapters.store, loadHistory]);

  // 订阅真实画布变化，联动 UI（例如"纯对话不改画布"可观察）。
  useEffect(() => {
    const update = () =>
      setSceneElementCount(adapters.scene.read().elementCount);
    update();
    return adapters.scene.subscribe(update);
  }, [adapters.scene]);

  // 订阅语音转写的异步状态（权限拒绝、识别自动结束、出错），避免 UI 卡在 listening。
  useEffect(() => {
    return adapters.voice.subscribe((u) => {
      micDispatch({ type: "SYNC", state: u.state });
      if (u.transcript) {
        chatDispatch({ type: "MERGE_DRAFT", text: u.transcript });
      }
    });
  }, [adapters.voice]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const send = useCallback(async () => {
    const text = chat.draft.trim();
    if (!text || chat.busy) {
      return;
    }
    const intent = chat.intent;
    const userMsg = makeUserMessage(text, intent);
    chatDispatch({ type: "APPEND", message: userMsg });
    chatDispatch({ type: "SET_DRAFT", text: "" });
    chatDispatch({ type: "SET_BUSY", busy: true });

    const reply: ChatMessage = {
      id: nextId("msg"),
      author: "assistant",
      intent,
      text: "",
      createdAt: Date.now(),
      status: "streaming",
    };
    chatDispatch({ type: "APPEND", message: reply });

    let acc = "";
    const res = await adapters.ai.submitMessage(userMsg, {
      onChunk: (c) => {
        acc += c;
        chatDispatch({ type: "PATCH", id: reply.id, patch: { text: acc } });
      },
    });

    if (res.ok) {
      chatDispatch({
        type: "PATCH",
        id: reply.id,
        patch: { text: res.value ?? acc, status: "done" },
      });
      if (intent === "modify") {
        notify(
          "修改请求已提交 → 画布写入路径 T5→T1 唯一入口；当前 T5/T1 未接入，画布未变",
        );
      }
    } else {
      chatDispatch({
        type: "PATCH",
        id: reply.id,
        patch: {
          text: acc,
          status: "error",
          error: res.error ?? "请求失败",
        },
      });
      notify(`请求失败：${res.error ?? "未知错误"}`);
    }
    chatDispatch({ type: "SET_BUSY", busy: false });
  }, [chat.draft, chat.intent, chat.busy, adapters.ai, notify]);

  const startMic = useCallback(async () => {
    micDispatch({ type: "START" });
    const res = await adapters.voice.start();
    if (res.ok) {
      micDispatch({ type: "READY" });
    } else if (res.code === "denied") {
      micDispatch({ type: "DENIED" });
      notify(`麦克风权限被拒绝：${res.error ?? ""}`);
    } else if (res.code === "unsupported") {
      micDispatch({ type: "UNSUPPORTED" });
      notify(`语音转写不可用：${res.error ?? ""}`);
    } else {
      micDispatch({ type: "FAILED", reason: res.error });
      notify(`语音初始化失败：${res.error ?? "未知错误"}`);
    }
  }, [adapters.voice, notify]);

  const stopMic = useCallback(async () => {
    micDispatch({ type: "STOP" });
    const res = await adapters.voice.stop();
    if (res.ok && res.value) {
      const text = res.value;
      const merged = chat.draft ? `${chat.draft} ${text}` : text;
      chatDispatch({ type: "SET_DRAFT", text: merged });
      micDispatch({ type: "TRANSCRIBED", text });
    } else {
      micDispatch({ type: "FAILED", reason: res.error });
      notify(`语音转写失败：${res.error ?? "未知错误"}`);
    }
  }, [adapters.voice, notify, chat.draft]);

  const resetMic = useCallback(() => {
    adapters.voice.abort();
    micDispatch({ type: "RESET" });
  }, [adapters.voice]);

  const beginAnnotation = useCallback(
    async (fromNodeId?: string) => {
      annotationDispatch({ type: "REQUEST_BEGIN" });
      const res = await adapters.turn.beginAnnotation(fromNodeId);
      if (res.ok) {
        annotationDispatch({ type: "BEGIN" });
        setTurnState(adapters.turn.getTurnState());
      } else {
        annotationDispatch({ type: "FAILED", reason: res.error });
        notify(`开始批注失败：${res.error ?? "未知错误"}`);
      }
    },
    [adapters.turn, notify],
  );

  const endAnnotation = useCallback(async () => {
    annotationDispatch({ type: "REQUEST_END" });
    const res = await adapters.turn.endAnnotation();
    if (res.ok) {
      annotationDispatch({ type: "END" });
      setTurnState(adapters.turn.getTurnState());
    } else {
      annotationDispatch({ type: "FAILED", reason: res.error });
      notify(`结束批注失败：${res.error ?? "未知错误"}`);
    }
  }, [adapters.turn, notify]);

  const endTurn = useCallback(async () => {
    const res = await adapters.turn.endTurn();
    if (res.ok) {
      setTurnState(adapters.turn.getTurnState());
      notify("本轮结束（互斥交接与版本节点由 T3 负责，当前未接入）");
    } else {
      notify(`结束本轮失败：${res.error ?? "未知错误"}`);
    }
  }, [adapters.turn, notify]);

  const selectNode = useCallback(
    async (id: string | null) => {
      setSelectedNodeId(id);
      setPreview(null);
      setPreviewError(null);
      if (!id) {
        return;
      }
      const res = await adapters.store.getTurn(id);
      if (res.ok && res.value) {
        setPreview(res.value);
      } else {
        setPreviewError(res.error ?? "无法读取快照");
      }
    },
    [adapters.store],
  );

  const forkBranch = useCallback(
    async (nodeId: string) => {
      const res = await adapters.turn.forkBranch(nodeId);
      if (res.ok) {
        notify("已请求创建分支（真实分支由 T3/T4 负责，当前未接入）");
        await loadHistory();
      } else {
        notify(`创建分支失败：${res.error ?? "未知错误"}`);
      }
    },
    [adapters.turn, loadHistory, notify],
  );

  const setChatDraft = useCallback((text: string) => {
    chatDispatch({ type: "SET_DRAFT", text });
  }, []);

  const setChatIntent = useCallback((intent: ChatIntent) => {
    chatDispatch({ type: "SET_INTENT", intent });
  }, []);

  const capabilities = useMemo(() => capabilityList(adapters), [adapters]);
  const tree = useMemo(() => buildTree(history.nodes), [history.nodes]);

  return {
    adapters,
    capabilities,
    demo: adapters.mode === "demo",
    sceneElementCount,
    voiceAvailable: adapters.voice.status === "available",
    voiceReason: adapters.voice.reason,
    chatIntent: chat.intent,
    chatDraft: chat.draft,
    messages: chat.messages,
    chatBusy: chat.busy,
    setChatIntent,
    setChatDraft,
    send,
    micState,
    startMic,
    stopMic,
    resetMic,
    annotation,
    turnState,
    beginAnnotation,
    endAnnotation,
    endTurn,
    history,
    tree,
    historyLoading,
    selectedNodeId,
    preview,
    previewError,
    selectNode,
    forkBranch,
    notices,
  };
}
