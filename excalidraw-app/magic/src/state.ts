// T2 纯状态逻辑：Chat / 麦克风 / 批注 / 历史树。全部为纯函数，可独立单测。

import type {
  AnnotationEvent,
  AnnotationState,
  ChatIntent,
  ChatMessage,
  MicEvent,
  MicState,
  TreeNode,
  VersionNode,
} from "./types";

let idCounter = 0;
export function nextId(prefix = "m"): string {
  idCounter += 1;
  return `${prefix}-${idCounter}-${Date.now().toString(36)}`;
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

export interface ChatState {
  intent: ChatIntent;
  draft: string;
  messages: ChatMessage[];
  busy: boolean;
}

export const initialChatState: ChatState = {
  intent: "chat",
  draft: "",
  messages: [],
  busy: false,
};

export type ChatAction =
  | { type: "SET_INTENT"; intent: ChatIntent }
  | { type: "SET_DRAFT"; text: string }
  | { type: "MERGE_DRAFT"; text: string }
  | { type: "APPEND"; message: ChatMessage }
  | { type: "PATCH"; id: string; patch: Partial<ChatMessage> }
  | { type: "SET_BUSY"; busy: boolean };

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "SET_INTENT":
      return { ...state, intent: action.intent };
    case "SET_DRAFT":
      return { ...state, draft: action.text };
    case "MERGE_DRAFT":
      return {
        ...state,
        draft: state.draft ? `${state.draft} ${action.text}` : action.text,
      };
    case "APPEND":
      return { ...state, messages: [...state.messages, action.message] };
    case "PATCH":
      return {
        ...state,
        messages: state.messages.map((m) =>
          m.id === action.id ? { ...m, ...action.patch } : m,
        ),
      };
    case "SET_BUSY":
      return { ...state, busy: action.busy };
    default:
      return state;
  }
}

export function makeUserMessage(text: string, intent: ChatIntent): ChatMessage {
  return {
    id: nextId("msg"),
    author: "user",
    intent,
    text,
    createdAt: Date.now(),
    status: "done",
  };
}

// ---------------------------------------------------------------------------
// 麦克风（F2）
// ---------------------------------------------------------------------------

export const initialMicState: MicState = "idle";

export function micReducer(state: MicState, event: MicEvent): MicState {
  switch (event.type) {
    case "START":
      // 允许从 idle / error / denied / unsupported 重试进入 requesting。
      return state === "listening" || state === "processing"
        ? state
        : "requesting";
    case "READY":
      return state === "requesting" ? "listening" : state;
    case "DENIED":
      return "denied";
    case "UNSUPPORTED":
      return "unsupported";
    case "FAILED":
      return "error";
    case "STOP":
      return state === "listening" ? "processing" : state;
    case "TRANSCRIBED":
      return "idle";
    case "SYNC":
      return event.state;
    case "RESET":
      return "idle";
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// 批注（F3）
// ---------------------------------------------------------------------------

export const initialAnnotationState: AnnotationState = {
  phase: "none",
  busy: false,
  lastError: null,
};

export function annotationReducer(
  state: AnnotationState,
  event: AnnotationEvent,
): AnnotationState {
  switch (event.type) {
    case "REQUEST_BEGIN":
      return { ...state, busy: true, lastError: null };
    case "BEGIN":
      return { phase: "annotating", busy: false, lastError: null };
    case "REQUEST_END":
      return { ...state, busy: true, lastError: null };
    case "END":
      return { phase: "none", busy: false, lastError: null };
    case "FAILED":
      return { ...state, busy: false, lastError: event.reason ?? "操作失败" };
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// 历史树（F4）
// ---------------------------------------------------------------------------

/** 由 parentId 构建树；同层按 turnIndex 排序（树序 = 父子关系，非版本号）。 */
export function buildTree(nodes: readonly VersionNode[]): TreeNode[] {
  const byId = new Map<string, TreeNode>();
  for (const n of nodes) {
    byId.set(n.id, { ...n, children: [] });
  }
  const roots: TreeNode[] = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const sortRec = (node: TreeNode) => {
    node.children.sort((a, b) => a.turnIndex - b.turnIndex);
    node.children.forEach(sortRec);
  };
  roots.sort((a, b) => a.turnIndex - b.turnIndex);
  roots.forEach(sortRec);
  return roots;
}

export function findNode(
  nodes: readonly VersionNode[],
  id: string,
): VersionNode | undefined {
  return nodes.find((n) => n.id === id);
}

/** 返回 nodeId 到根的祖先 id 列表（含直接父，不含自身）。 */
export function ancestorsOf(
  nodes: readonly VersionNode[],
  id: string,
): string[] {
  const out: string[] = [];
  let cur = findNode(nodes, id);
  while (cur?.parentId) {
    out.push(cur.parentId);
    cur = findNode(nodes, cur.parentId);
  }
  return out;
}

export function isDescendantOf(
  nodes: readonly VersionNode[],
  ancestorId: string,
  nodeId: string,
): boolean {
  return ancestorsOf(nodes, nodeId).includes(ancestorId);
}

// ---------------------------------------------------------------------------
// 版本号（仅用于展示排序；树序由 turnIndex 决定）
// ---------------------------------------------------------------------------

export interface ParsedVersionLabel {
  main: number[];
  branch: number;
}

export function parseVersionLabel(label: string): ParsedVersionLabel | null {
  const m = /^v(\d+(?:\.\d+)*)(?:_(\d+))?$/.exec(label);
  if (!m) {
    return null;
  }
  const main = m[1].split(".").map(Number);
  if (main.some((n) => !Number.isFinite(n))) {
    return null;
  }
  const branch = m[2] ? Number(m[2]) : 0;
  return { main, branch };
}

/** 按主号（0.x）再按分支后缀比较；无法解析者按字典序排后。 */
export function compareVersionLabel(a: string, b: string): number {
  const pa = parseVersionLabel(a);
  const pb = parseVersionLabel(b);
  if (!pa && !pb) {
    return a.localeCompare(b);
  }
  if (!pa) {
    return 1;
  }
  if (!pb) {
    return -1;
  }
  const len = Math.max(pa.main.length, pb.main.length);
  for (let i = 0; i < len; i++) {
    const x = pa.main[i] ?? 0;
    const y = pb.main[i] ?? 0;
    if (x !== y) {
      return x - y;
    }
  }
  return pa.branch - pb.branch;
}
