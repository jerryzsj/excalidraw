import { randomId } from "@excalidraw/common";

import type { BinaryFiles } from "@excalidraw/excalidraw/types";

import type { HistoryNode } from "./HistoryTree";
import type { CanvasDispatch, CanvasRead } from "../canvas-gateway/contracts";

// This session is deliberately ephemeral. Local labels have no relationship
// to product version numbers, Git branches or an AI turn coordinator.
export type Snapshot = Pick<CanvasRead, "elements" | "viewBackgroundColor"> & {
  files: BinaryFiles;
};
export type Version = HistoryNode & {
  snapshot: Snapshot;
  notes: readonly string[];
};
export type Message = {
  id: string;
  from: "我" | "本地查询" | "系统" | "AI" | "文本批注";
  text: string;
  source?: "voice" | "text";
};
export type Conversation = {
  id: string;
  name: string;
  head: string;
  messages: Message[];
};
export type Session = {
  nodes: Version[];
  conversations: Conversation[];
  current: Conversation;
};

export const newSession = (): Session => {
  const current: Conversation = {
    id: "local",
    name: "主线",
    head: "root",
    messages: [],
  };
  return {
    current,
    conversations: [current],
    nodes: [
      {
        id: "root",
        parentId: null,
        label: "初始画布",
        branch: current.name,
        author: "user",
        notes: [],
        snapshot: { elements: [], viewBackgroundColor: "#ffffff", files: {} },
      },
    ],
  };
};

export const head = (session: Session) =>
  session.nodes.find((node) => node.id === session.current.head)!;

export const withMessages = (
  session: Session,
  ...messages: Message[]
): Session => {
  const current = {
    ...session.current,
    messages: [...session.current.messages, ...messages],
  };
  return {
    ...session,
    current,
    conversations: session.conversations.map((c) =>
      c.id === current.id ? current : c,
    ),
  };
};

export const message = (
  from: Message["from"],
  text: string,
  source?: Message["source"],
): Message => ({
  id: randomId(),
  from,
  text,
  source,
});

// canvas.read already deep-copies native elements. Read only the associated
// file bytes from the mounted editor; T1 deliberately exposes file IDs only.
export async function readSnapshot(
  dispatch: CanvasDispatch,
  files: BinaryFiles,
) {
  const data = await dispatch({ command: "canvas.read" });
  if (!data.ok || !("elements" in data)) {
    throw new Error("画布尚未就绪，请结束当前操作后重试");
  }
  const snapshot: Snapshot = {
    elements: data.elements,
    viewBackgroundColor: data.viewBackgroundColor,
    files: {},
  };
  for (const id of data.fileIds) {
    if (!files[id]) {
      throw new Error("图片仍在加载，请稍后重试");
    }
    snapshot.files[id] = { ...files[id] };
  }
  return {
    snapshot,
    revision: data.revision,
    turnId: data.turnId,
    sceneId: data.sceneId,
  };
}

export function sameScene(a: Snapshot, b: Snapshot) {
  return (
    a.viewBackgroundColor === b.viewBackgroundColor &&
    a.elements.length === b.elements.length &&
    Object.keys(a.files).length === Object.keys(b.files).length &&
    a.elements.every(
      (e, i) =>
        e.id === b.elements[i].id &&
        e.version === b.elements[i].version &&
        e.versionNonce === b.elements[i].versionNonce,
    ) &&
    Object.keys(a.files).every(
      (id) => a.files[id].dataURL === b.files[id]?.dataURL,
    )
  );
}

export function saveSnapshot(
  session: Session,
  snapshot: Snapshot,
  detail: string,
  notes: readonly string[] = [],
  author: HistoryNode["author"] = "user",
): Session {
  const node: Version = {
    id: randomId(),
    label: `快照 ${session.nodes.length}`,
    parentId: session.current.head,
    branch: session.current.name,
    detail,
    author,
    snapshot,
    notes,
  };
  const current = { ...session.current, head: node.id };
  return {
    ...session,
    current,
    nodes: [...session.nodes, node],
    conversations: session.conversations.map((c) =>
      c.id === current.id ? current : c,
    ),
  };
}

export function stash(
  session: Session,
  snapshot: Snapshot,
  detail = "切换前保留",
  author: HistoryNode["author"] = "user",
) {
  return sameScene(head(session).snapshot, snapshot)
    ? session
    : saveSnapshot(session, snapshot, detail, [], author);
}

export function fork(session: Session, base: Version): Session {
  const current: Conversation = {
    id: randomId(),
    name: `分支 ${session.conversations.length}`,
    head: base.id,
    messages: [],
  };
  return saveSnapshot(
    { ...session, current, conversations: [...session.conversations, current] },
    base.snapshot,
    `源自 ${base.label}`,
    base.notes,
    base.author,
  );
}
