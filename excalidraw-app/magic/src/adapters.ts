// T2 适配器：不可用（真实后端未接入）+ 本地演示（仅用于让界面可操作/可测试）。
// 重要：演示适配器 status 仍为 "unavailable"，方法只做本地行为，绝不代表 T1/T3/T4/T5 已集成。

import type {
  AIOrchestrator,
  CanvasWriteBridge,
  SceneReader,
  SceneSnapshot,
  T2Adapters,
  TurnCoordinator,
  Unsubscribe,
  VoiceTranscriber,
  WorkspaceStore,
} from "./contracts";
import type { HistoryWorkspace, TurnState, VersionNode } from "./types";

export const noopUnsubscribe: Unsubscribe = () => {};

const emptySnapshot: SceneSnapshot = {
  elements: [],
  appState: null,
  files: null,
  elementCount: 0,
};

// ---------------------------------------------------------------------------
// 不可用适配器
// ---------------------------------------------------------------------------

export const unavailableCanvasWrite: CanvasWriteBridge = {
  status: "unavailable",
  reason: "T1 CLI/MCP 画布唯一写入口尚未接入",
};

export const unavailableTurn: TurnCoordinator = {
  status: "unavailable",
  reason: "T3 回合协调（互斥写权/版本节点）尚未接入",
  beginAnnotation: async () => ({
    ok: false,
    error: "T3 未接入：无法开始批注",
  }),
  endAnnotation: async () => ({ ok: false, error: "T3 未接入：无法结束批注" }),
  endTurn: async () => ({ ok: false, error: "T3 未接入：无法结束本轮" }),
  forkBranch: async () => ({ ok: false, error: "T3 未接入：无法创建分支" }),
  getTurnState: () => ({
    phase: "HumanDraft",
    writeOwner: "human",
    versionLabel: null,
    branchId: null,
    annotationPhase: "none",
  }),
  subscribe: () => noopUnsubscribe,
};

export const unavailableStore: WorkspaceStore = {
  status: "unavailable",
  reason: "T4 工作区 / 历史树尚未接入",
  load: async () => ({ ok: false, error: "T4 未接入：无历史数据" }),
  getTurn: async () => ({ ok: false, error: "T4 未接入：无法读取快照" }),
  subscribe: () => noopUnsubscribe,
};

export const unavailableAi: AIOrchestrator = {
  status: "unavailable",
  reason: "T5 AI 调度尚未接入",
  submitMessage: async () => ({ ok: false, error: "T5 未接入：无法请求 AI" }),
};

export const unavailableVoice: VoiceTranscriber = {
  status: "unavailable",
  reason: "语音转写尚未接入（需浏览器 STT 或录音服务端转写）",
  start: async () => ({
    ok: false,
    error: "语音转写不可用",
    code: "unsupported",
  }),
  stop: async () => ({
    ok: false,
    error: "语音转写不可用",
    code: "unsupported",
  }),
  abort: () => {},
  subscribe: () => noopUnsubscribe,
};

export function unavailableAdapters(scene: SceneReader): T2Adapters {
  return {
    mode: "real",
    scene,
    canvasWrite: unavailableCanvasWrite,
    turn: unavailableTurn,
    store: unavailableStore,
    ai: unavailableAi,
    voice: unavailableVoice,
  };
}

// ---------------------------------------------------------------------------
// 本地演示适配器
// ---------------------------------------------------------------------------

export interface DemoSeed {
  nodes?: VersionNode[];
  transcript?: string;
  reply?: (userText: string) => string;
  voiceUnsupported?: boolean;
}

export interface DemoAdapters {
  adapters: T2Adapters;
  /** 供测试读取/断言的共享内存引用。 */
  snapshot: SceneSnapshot;
  turnState: TurnState;
  nodes: VersionNode[];
}

export const defaultDemoNodes: VersionNode[] = [
  {
    id: "n1",
    parentId: null,
    branchId: "main",
    versionLabel: "v0.1-AI",
    actor: "ai",
    turnIndex: 1,
  },
  {
    id: "n2",
    parentId: "n1",
    branchId: "main",
    versionLabel: "v0.2-AI",
    actor: "ai",
    turnIndex: 2,
  },
  {
    id: "n3",
    parentId: "n2",
    branchId: "main",
    versionLabel: "v0.3-AI",
    actor: "ai",
    turnIndex: 3,
  },
  {
    id: "n4",
    parentId: "n2",
    branchId: "b2",
    versionLabel: "v0.3_2-AI",
    actor: "ai",
    turnIndex: 4,
  },
  {
    id: "n5",
    parentId: "n4",
    branchId: "b2",
    versionLabel: "v0.4_2-AI",
    actor: "ai",
    turnIndex: 5,
  },
];

function branchesOf(nodes: VersionNode[]): HistoryWorkspace["branches"] {
  const map = new Map<
    string,
    { id: string; head: string | null; maxTurn: number }
  >();
  for (const n of nodes) {
    const b = map.get(n.branchId) ?? {
      id: n.branchId,
      head: null,
      maxTurn: -1,
    };
    if (n.turnIndex > b.maxTurn) {
      b.maxTurn = n.turnIndex;
      b.head = n.id;
    }
    map.set(n.branchId, b);
  }
  return [...map.values()].map((b) => ({
    id: b.id,
    headNodeId: b.head,
    label: b.id === "main" ? "主线" : `分支 ${b.id}`,
  }));
}

export function createDemoAdapters(seed: DemoSeed = {}): DemoAdapters {
  const snapshot: SceneSnapshot = { ...emptySnapshot, elements: [] };
  const sceneListeners = new Set<() => void>();
  const scene: SceneReader = {
    read: () => ({ ...snapshot, elements: [...snapshot.elements] }),
    subscribe: (cb) => {
      sceneListeners.add(cb);
      return () => sceneListeners.delete(cb);
    },
  };

  const turnState: TurnState = {
    phase: "HumanDraft",
    writeOwner: "human",
    versionLabel: "v0.1-User",
    branchId: "main",
    annotationPhase: "none",
    annotationFromNodeId: null,
  };
  const turnListeners = new Set<() => void>();
  const emitTurn = () => turnListeners.forEach((cb) => cb());

  const turn: TurnCoordinator = {
    status: "unavailable",
    reason: "本地演示模式；真实 T3 回合协调未接入",
    beginAnnotation: async (fromNodeId) => {
      turnState.annotationPhase = "annotating";
      turnState.writeOwner = "human";
      turnState.annotationFromNodeId = fromNodeId ?? null;
      emitTurn();
      return { ok: true };
    },
    endAnnotation: async () => {
      turnState.annotationPhase = "none";
      turnState.annotationFromNodeId = null;
      emitTurn();
      return { ok: true };
    },
    endTurn: async () => {
      turnState.phase =
        turnState.phase === "HumanDraft" ? "HumanCommitted" : "HumanDraft";
      emitTurn();
      return { ok: true };
    },
    forkBranch: async (nodeId) => {
      const base = nodes.find((n) => n.id === nodeId);
      if (!base) {
        return { ok: false, error: "节点不存在" };
      }
      const newId = `n${nodes.length + 1}-b${Date.now().toString(36)}`;
      nodes.push({
        id: newId,
        parentId: nodeId,
        branchId: `b${nodes.length + 1}`,
        versionLabel: `${base.versionLabel}_2`,
        actor: "user",
        turnIndex: nodes.length + 1,
      });
      emitStore();
      return { ok: true, value: { nodeId: newId } };
    },
    getTurnState: () => ({ ...turnState }),
    subscribe: (cb) => {
      turnListeners.add(cb);
      return () => turnListeners.delete(cb);
    },
  };

  const nodes: VersionNode[] = (seed.nodes ?? defaultDemoNodes).map((n) => ({
    ...n,
  }));
  const storeListeners = new Set<() => void>();
  const emitStore = () => storeListeners.forEach((cb) => cb());

  const store: WorkspaceStore = {
    status: "unavailable",
    reason: "本地演示模式；真实 T4 工作区未接入",
    load: async () => ({
      ok: true,
      value: {
        branches: branchesOf(nodes),
        nodes: nodes.map((n) => ({ ...n })),
      },
    }),
    getTurn: async (nodeId) => {
      const n = nodes.find((x) => x.id === nodeId);
      if (!n) {
        return { ok: false, error: "节点不存在" };
      }
      return {
        ok: true,
        value: { ...snapshot, elements: [], elementCount: n.turnIndex + 1 },
      };
    },
    subscribe: (cb) => {
      storeListeners.add(cb);
      return () => storeListeners.delete(cb);
    },
  };

  const ai: AIOrchestrator = {
    status: "unavailable",
    reason: "本地演示模式；真实 T5 AI 调度未接入（回显，不写画布）",
    submitMessage: async (msg, opts) => {
      const reply = (seed.reply ?? ((t: string) => `（演示回显）已收到：${t}`))(
        msg.text,
      );
      if (opts?.onChunk && reply) {
        for (let i = 0; i < reply.length; i += 4) {
          opts.onChunk(reply.slice(i, i + 4));
          await new Promise((r) => setTimeout(r, 1));
        }
      }
      return { ok: true, value: reply };
    },
  };

  const voiceUnsupported = seed.voiceUnsupported ?? false;
  const voice: VoiceTranscriber = {
    status: "unavailable",
    reason: voiceUnsupported
      ? "本地演示：模拟环境不支持语音转写"
      : "本地演示：模拟转写（非真实语音）",
    start: async () =>
      voiceUnsupported
        ? { ok: false, code: "unsupported", error: "语音转写不可用" }
        : { ok: true },
    stop: async () =>
      voiceUnsupported
        ? { ok: false, code: "unsupported", error: "语音转写不可用" }
        : { ok: true, value: seed.transcript ?? "（演示转写）" },
    abort: () => {},
    subscribe: () => noopUnsubscribe,
  };

  return {
    adapters: {
      mode: "demo",
      scene,
      canvasWrite: unavailableCanvasWrite,
      turn,
      store,
      ai,
      voice,
    },
    snapshot,
    turnState,
    nodes,
  };
}
