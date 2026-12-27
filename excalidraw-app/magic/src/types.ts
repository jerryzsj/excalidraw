// T2（产品界面 / MagicApp 宿主）领域类型与常量。
// 本模块零依赖（不依赖 React / Excalidraw），可独立单测。

/** Chat 消息的意图：纯对话（不触画布）或修改请求（须经 T1 写画布）。 */
export type ChatIntent = "chat" | "modify";

export type ChatAuthor = "user" | "assistant" | "system";

export type MessageStatus = "sending" | "streaming" | "done" | "error";

export interface ChatMessage {
  id: string;
  author: ChatAuthor;
  intent: ChatIntent;
  text: string;
  createdAt: number;
  status: MessageStatus;
  /** status === "error" 时的可见错误信息。 */
  error?: string;
}

/** 麦克风状态机（F2：语音转 prompt 与麦克风状态）。 */
export type MicState =
  | "idle"
  | "requesting" // 正在请求权限 / 初始化
  | "listening" // 正在聆听
  | "processing" // 转写中
  | "denied" // 权限被拒绝
  | "unsupported" // 环境不支持
  | "error";

export type MicEvent =
  | { type: "START" }
  | { type: "READY" }
  | { type: "DENIED" }
  | { type: "UNSUPPORTED" }
  | { type: "FAILED"; reason?: string }
  | { type: "STOP" }
  | { type: "TRANSCRIBED"; text: string }
  | { type: "SYNC"; state: MicState }
  | { type: "RESET" };

/** 批注阶段（F3：开始 / 结束批注按钮随状态切换）。 */
export type AnnotationPhase = "none" | "annotating";

export type AnnotationEvent =
  | { type: "REQUEST_BEGIN" }
  | { type: "BEGIN" }
  | { type: "REQUEST_END" }
  | { type: "END" }
  | { type: "FAILED"; reason?: string };

export interface AnnotationState {
  phase: AnnotationPhase;
  busy: boolean;
  lastError: string | null;
}

/** 回合 / 写权状态（来自 T3，T2 只读展示）。 */
export type TurnPhase =
  | "HumanDraft"
  | "HumanCommitted"
  | "AIPending"
  | "AIDraft"
  | "AICommitted";

export type WriteOwner = "human" | "ai" | "none";

export interface TurnState {
  phase: TurnPhase;
  writeOwner: WriteOwner;
  versionLabel: string | null;
  branchId: string | null;
  annotationPhase: AnnotationPhase;
  /** 若批注是从某个历史版本节点右键开始的，记录该节点 id。 */
  annotationFromNodeId?: string | null;
}

export interface VersionNode {
  id: string;
  parentId: string | null;
  branchId: string;
  versionLabel: string;
  actor: "user" | "ai";
  /**
   * 全局回合序号，仅用于同层排序。
   * 图中明确：同序号不代表完成时间先后，树序由父子关系决定。
   */
  turnIndex: number;
}

export interface BranchInfo {
  id: string;
  headNodeId: string | null;
  label: string;
}

export interface HistoryWorkspace {
  branches: BranchInfo[];
  nodes: VersionNode[];
}

export interface TreeNode extends VersionNode {
  children: TreeNode[];
}
