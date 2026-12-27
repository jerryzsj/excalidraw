// T2 与 T1/T3/T4/T5 的显式契约（拟议接口）。
// 关键不变量：T2 只能"读"画布；任何画布写入（AI 修改请求）都必须经 T1 唯一入口。
// T1/T3/T4/T5 未实现时使用 unavailable 适配器，界面显示"可见不可用"状态，不伪造生产能力。

import type {
  ChatMessage,
  HistoryWorkspace,
  MicState,
  TurnState,
} from "./types";

export type CapabilityStatus = "available" | "unavailable";

export interface Capability {
  id: "canvasWrite" | "turn" | "store" | "ai" | "voice";
  label: string;
  status: CapabilityStatus;
  /** unavailable 时给出可见原因（例如"T1 未接入"）。 */
  reason?: string;
}

export interface Result<T = void> {
  ok: boolean;
  error?: string;
  /** 机器可读的错误码（例如 voice 的 "denied" / "unsupported"）。 */
  code?: string;
  value?: T;
}

export type Unsubscribe = () => void;

/** 只读场景快照。T2 不解释元素结构，仅透传并保留数量用于"画布未被修改"断言。 */
export interface SceneSnapshot {
  elements: readonly unknown[];
  appState: unknown;
  files: unknown;
  elementCount: number;
}

/**
 * T1 —— 画布唯一写入口的"读侧"。
 * 本接口刻意不含任何写方法：T2 无法写画布，从类型层面保证"AI 写不绕过 T1"。
 */
export interface SceneReader {
  read(): SceneSnapshot;
  subscribe(cb: () => void): Unsubscribe;
}

/** T1 —— 画布写入口的接入状态（T2 只展示，不持有写能力）。 */
export interface CanvasWriteBridge {
  status: CapabilityStatus;
  reason?: string;
}

/** T3 —— 回合协调（人机互斥写权、批注开始/结束、结束本轮、分支）。 */
export interface TurnCoordinator {
  status: CapabilityStatus;
  reason?: string;
  /** fromNodeId：从某个历史版本节点右键开始批注（可选，缺省为当前画布）。 */
  beginAnnotation(fromNodeId?: string): Promise<Result>;
  endAnnotation(): Promise<Result>;
  endTurn(): Promise<Result>;
  forkBranch(nodeId: string): Promise<Result<{ nodeId: string }>>;
  getTurnState(): TurnState;
  subscribe(cb: () => void): Unsubscribe;
}

/** T4 —— 工作区 / 历史树（只读预览 + 分支）。 */
export interface WorkspaceStore {
  status: CapabilityStatus;
  reason?: string;
  load(): Promise<Result<HistoryWorkspace>>;
  /** 读取某个版本节点的只读快照（历史预览）。 */
  getTurn(nodeId: string): Promise<Result<SceneSnapshot>>;
  subscribe(cb: () => void): Unsubscribe;
}

export interface AiSubmitOptions {
  signal?: AbortSignal;
  onChunk?: (chunk: string) => void;
}

/** T5 —— AI 调度。T2 只发消息并展示流式回复，不解析 / 不路由结果。 */
export interface AIOrchestrator {
  status: CapabilityStatus;
  reason?: string;
  submitMessage(
    message: ChatMessage,
    opts?: AiSubmitOptions,
  ): Promise<Result<string>>;
}

/** 语音转写器的异步状态更新（推送给 UI 同步麦克风状态）。 */
export interface MicUpdate {
  state: MicState;
  /** 识别自动结束时携带的转写文本（可选）。 */
  transcript?: string;
}

/** F2 语音转写器（浏览器 STT 或录音服务端转写，具体实现与 T2 解耦）。 */
export interface VoiceTranscriber {
  status: CapabilityStatus;
  reason?: string;
  start(): Promise<Result>;
  /** 停止并返回转写文本。 */
  stop(): Promise<Result<string>>;
  abort(): void;
  /** 推送异步状态（权限拒绝、识别自动结束、出错等），供 UI 同步麦克风状态。 */
  subscribe(cb: (update: MicUpdate) => void): Unsubscribe;
}

/** T2 宿主所需的全部适配器。 */
export interface T2Adapters {
  /** "demo" = 本地演示适配器（外部能力未接入）；"real" = 真实适配器。 */
  mode: "demo" | "real";
  scene: SceneReader;
  canvasWrite: CanvasWriteBridge;
  turn: TurnCoordinator;
  store: WorkspaceStore;
  ai: AIOrchestrator;
  voice: VoiceTranscriber;
}

/** 汇总各外部能力的接入状态，供状态栏 / 徽标展示。 */
export function capabilityList(adapters: T2Adapters): Capability[] {
  return [
    {
      id: "canvasWrite",
      label: "T1 画布写入口",
      status: adapters.canvasWrite.status,
      reason: adapters.canvasWrite.reason,
    },
    {
      id: "turn",
      label: "T3 回合/批注",
      status: adapters.turn.status,
      reason: adapters.turn.reason,
    },
    {
      id: "store",
      label: "T4 历史/工作区",
      status: adapters.store.status,
      reason: adapters.store.reason,
    },
    {
      id: "ai",
      label: "T5 AI 调度",
      status: adapters.ai.status,
      reason: adapters.ai.reason,
    },
    {
      id: "voice",
      label: "语音转写",
      status: adapters.voice.status,
      reason: adapters.voice.reason,
    },
  ];
}

export type { MicState };
