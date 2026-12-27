import { useEffect, useRef, useState } from "react";

import type { BinaryFiles } from "@excalidraw/excalidraw/types";

import { Chat } from "./Chat";
import { HistoryTree } from "./HistoryTree";
import { Preview } from "./Preview";
import { isEnd, localAnswer, replyToPrompt } from "./prompt";
import {
  fork,
  head,
  message,
  newSession,
  readSnapshot,
  sameScene,
  saveSnapshot,
  stash,
  withMessages,
} from "./session";

import "./workspace.scss";

import type { ReactNode } from "react";

import type { CanvasAccess, CanvasDispatch } from "../canvas-gateway/contracts";
import type { DraftStore } from "./Chat";
import type { Session, Snapshot, Version } from "./session";
import type { ConversationPort, Input } from "./prompt";

export type WorkspaceProps = {
  dispatch: CanvasDispatch;
  access: CanvasAccess;
  ready: boolean;
  readFiles: () => BinaryFiles;
  // The host can deny a preview while another edit is in flight.
  onPreviewChange: (preview: boolean) => boolean;
  accessControl: ReactNode;
  coordinator?: ConversationPort;
};

const busyText = "画布正在处理操作，请完成编辑后重试。";
const detachedText =
  "本地分支保留了原快照，可查询或添加文字批注。恢复旧画布需要版本服务，当前画布未被替换。";

// Only one live Excalidraw instance. Historical forks can retain their own
// notes and conversations, but never replay a scene through a write shortcut.
export function Workspace({
  dispatch,
  access,
  ready,
  readFiles,
  onPreviewChange,
  accessControl,
  coordinator,
}: WorkspaceProps) {
  const [session, setSession] = useState(newSession);
  const [liveId, setLiveId] = useState(session.current.id);
  const [preview, setPreview] = useState<Version | null>(null);
  const [notes, setNotes] = useState<string[] | null>(null);
  const [history, setHistory] = useState(false);
  const [chat, setChat] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const draftStore = useRef<DraftStore>(new Map());
  const [initialRead, setInitialRead] = useState<
    "loading" | "failed" | "ready"
  >("loading");
  const files = useRef(readFiles);
  files.current = readFiles;
  const accessPanel = useRef<HTMLDetailsElement>(null);
  const handoff = useRef({
    ai: false,
    before: null as Snapshot | null,
    missingReturn: false,
    tail: Promise.resolve(),
  });
  const [syncing, setSyncing] = useState(false);
  // A detached conversation opens at its own head. Explicit historical
  // queries have a separate draft even when previewing the live head.
  const draftKey = JSON.stringify([
    session.current.id,
    preview &&
    (session.current.id === liveId || preview.id !== session.current.head)
      ? preview.id
      : null,
  ]);
  const annotating = notes !== null;
  const active = head(session);
  const human = access.mode === "human";
  const canBrowse = human || !!preview;
  const unavailable = busy || !ready || initialRead !== "ready";
  const blocked = unavailable || syncing;
  const snapshot = () => readSnapshot(dispatch, files.current());

  useEffect(() => {
    if (!ready || initialRead !== "loading") {
      return;
    }
    let current = true;
    void readSnapshot(dispatch, files.current())
      .then(({ snapshot }) => {
        if (current) {
          setSession((s) => ({
            ...s,
            nodes: s.nodes.map((node, i) =>
              i === 0 ? { ...node, snapshot } : node,
            ),
          }));
          setInitialRead("ready");
        }
      })
      .catch(() => {
        if (current) {
          setInitialRead("failed");
          setNotice("初始场景暂未就绪，请重试。");
        }
      });
    return () => {
      current = false;
    };
  }, [dispatch, ready, initialRead]);

  useEffect(() => {
    const turn = handoff.current;
    const ai = access.mode === "ai";
    if (!ready || initialRead !== "ready" || ai === turn.ai) {
      return;
    }
    turn.ai = ai;
    // Read at each boundary immediately. Only serialize the commits, so a
    // new grant cannot discard or misattribute an earlier pending return.
    const captured = readSnapshot(dispatch, files.current()).then(
      (data) => data.snapshot,
      () => null,
    );
    setSyncing(true);
    const commit = turn.tail.then(async () => {
      const scene = await captured;
      const before = turn.before;
      turn.before = ai ? scene : null;
      if (!scene) {
        if (!ai) {
          turn.missingReturn = true;
        }
        setNotice(
          ai
            ? "未能读取交接前的场景，交还后请核对历史并手动保存。"
            : "请在历史面板手动保存本次结果。",
        );
      } else if (turn.missingReturn || (!ai && !before)) {
        turn.missingReturn = false;
        setSession((s) => stash(s, scene, "交接后补存", "unknown"));
        setNotice(
          "交接时读取失败，无法确认改动来源。请核对历史，必要时手动保存。",
        );
      } else if (ai) {
        setSession((s) => stash(s, scene, "交接前的人工编辑"));
      } else if (before && !sameScene(before, scene)) {
        setSession((s) => saveSnapshot(s, scene, "本地工具写入", [], "ai"));
      }
    });
    turn.tail = commit;
    void commit.then(() => {
      if (turn.tail === commit) {
        setSyncing(false);
      }
    });
  }, [access.mode, dispatch, ready, initialRead]);

  useEffect(() => {
    if (accessPanel.current) {
      accessPanel.current.open = false;
    }
  }, [access.mode]);

  const run = async (action: () => Promise<void>) => {
    if (working.current || blocked) {
      return false;
    }
    working.current = true;
    setBusy(true);
    setNotice("");
    try {
      await action();
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : busyText);
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  function requestPreview(target: Version | null) {
    if (!!target !== !!preview && !onPreviewChange(!!target)) {
      throw new Error(busyText);
    }
    setPreview(target);
  }

  const showHistory = () => {
    setHistory(!history);
    setChat(false);
  };
  const showChat = (open: boolean) => {
    setChat(open);
    if (open) {
      setHistory(false);
    }
  };
  const byId = (id: string) => session.nodes.find((n) => n.id === id)!;

  const preserveLive = (live: Session, scene: Snapshot) =>
    handoff.current.missingReturn
      ? stash(live, scene, "交接后补存", "unknown")
      : stash(live, scene);

  const switchTo = (id: string) =>
    run(async () => {
      const current = session.conversations.find((c) => c.id === id)!;
      let next = { ...session, current };
      let resume = id === liveId;
      if (!resume) {
        const { snapshot: visible } = await snapshot();
        // Reuse the mounted editor only if the target is already on screen.
        // No write command, version restore or change to the original node.
        resume = sameScene(visible, head(next).snapshot);
        if (resume) {
          const original = session.conversations.find((c) => c.id === liveId)!;
          next = {
            ...preserveLive({ ...session, current: original }, visible),
            current,
          };
        }
      }
      requestPreview(resume ? null : head(next));
      setSession(next);
      if (resume) {
        setLiveId(id);
      } else {
        setNotice(detachedText);
      }
      setHistory(false);
      setChat(false);
    });

  const branch = (from?: Version, annotate = false) =>
    run(async () => {
      const { snapshot: live } = await snapshot();
      const original = session.conversations.find((c) => c.id === liveId)!;
      const preserved = preserveLive({ ...session, current: original }, live);
      const base = from ?? preview ?? head(preserved);
      const next = fork(preserved, base);
      const matches = sameScene(live, base.snapshot);
      requestPreview(matches ? null : head(next));
      if (matches) {
        setLiveId(next.current.id);
      }
      setSession(next);
      setNotes(annotate ? [] : null);
      showChat(true);
      setNotice(matches ? "已创建本地分支，历史快照保持不变。" : detachedText);
    });

  const finish = async (input?: Input) => {
    if (!notes) {
      return;
    }
    const data = preview ? null : await snapshot();
    const saved = saveSnapshot(
      session,
      data?.snapshot ?? preview!.snapshot,
      notes.length ? `${notes.length} 条文字批注` : "批注结束",
      notes,
    );
    const messages = input ? [message("我", input.text, input.source)] : [];
    if (data && coordinator) {
      messages.push(
        await replyToPrompt(
          coordinator,
          {
            input: input ?? {
              text: "结束批注",
              source: "text",
              intent: "note",
            },
            annotation: notes,
            endingAnnotation: true,
            baseNodeId: active.id,
            conversationId: session.current.id,
            turnId: data.turnId,
            sceneId: data.sceneId,
            revision: data.revision,
          },
          data.snapshot,
        ),
      );
    } else {
      messages.push(
        message("系统", "批注已结束，已保留本地快照。未发送给 AI。"),
      );
    }
    setSession(withMessages(saved, ...messages));
    if (preview) {
      setPreview(head(saved));
    }
    setNotes(null);
    setNotice(
      coordinator && !preview
        ? "批注已结束。"
        : "批注已保留在本次会话，未发送给 AI。",
    );
  };

  const send = (input: Input) =>
    run(async () => {
      if (notes && isEnd(input.text)) {
        await finish(input);
      } else if (preview && !annotating) {
        if (input.intent !== "question") {
          throw new Error("快照仅支持查询。请先开始批注或返回当前画布。");
        }
        const answer = localAnswer(input.text, preview.snapshot);
        const label = `${preview.branch} · ${preview.label}`;
        setSession((s) =>
          withMessages(
            s,
            message("我", input.text, input.source),
            answer
              ? message("本地查询", `${label} · ${answer}`)
              : message(
                  "系统",
                  `${label} 仅支持本地画布查询，问题未发送给 AI。`,
                ),
          ),
        );
      } else if (input.intent === "note" || notes) {
        setNotes([...(notes ?? []), input.text]);
        setSession(
          withMessages(session, message("文本批注", input.text, input.source)),
        );
      } else {
        const data = await snapshot();
        const update = (s: Session) =>
          withMessages(s, message("我", input.text, input.source));
        setSession(update);
        const response = await replyToPrompt(
          coordinator,
          {
            input,
            annotation: active.notes,
            endingAnnotation: false,
            baseNodeId: active.id,
            conversationId: session.current.id,
            turnId: data.turnId,
            sceneId: data.sceneId,
            revision: data.revision,
          },
          data.snapshot,
        );
        setSession((s) => withMessages(s, response));
      }
    });

  const startOrEnd = () => {
    if (annotating) {
      void run(() => finish());
    } else if (preview) {
      void branch(preview, true);
    } else {
      setNotice("");
      setNotes([]);
      setHistory(false);
    }
  };

  const status = !ready
    ? "正在连接"
    : annotating
    ? preview
      ? "文字批注中"
      : "批注中 · AI 暂停"
    : preview
    ? "历史只读"
    : access.mode === "ai"
    ? "AI 写权 · CLI/MCP"
    : human
    ? "人工编辑"
    : "只读";
  return (
    <div
      className="t2-workspace"
      data-preview={!!preview}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
    >
      <header className="t2-bar">
        <div className="t2-title">
          <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <rect width="32" height="32" rx="9" fill="#5b51c8" />
            <path d="m7 22 1-5L20 5l5 5-12 12-6 1Z" fill="white" />
            <path d="m16 9 5 5" stroke="#5b51c8" strokeWidth="2" />
            <path
              d="M22 17q.2 5.7 6 6-5.8.1-6 6-.2-5.9-6-6 5.8-.3 6-6"
              fill="#ffd196"
            />
          </svg>
          <strong>魔法白板</strong>
        </div>
        <label className="t2-branch">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="6" cy="5" r="2.5" />
            <circle cx="6" cy="19" r="2.5" />
            <circle cx="18" cy="5" r="2.5" />
            <path d="M6 8v8M18 8q0 6-12 6" />
          </svg>
          <select
            aria-label="切换对话分支"
            disabled={blocked || annotating || !canBrowse}
            value={session.current.id}
            onChange={(e) => void switchTo(e.target.value)}
          >
            {session.conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <span className="t2-version">{preview?.label ?? active.label}</span>
        <span
          className="t2-local"
          title="画布沿用原生缓存。快照、对话和分支仅在本次会话保留，尚未接入版本服务。"
        >
          本地会话 · {coordinator ? "" : "AI 未接入"}
        </span>
        {initialRead === "failed" && (
          <button
            className="t2-return"
            type="button"
            title="重新读取初始画布"
            disabled={!ready}
            onClick={() => {
              setNotice("");
              setInitialRead("loading");
            }}
          >
            重试
          </button>
        )}
        {preview && !annotating && (
          <button
            className="t2-return"
            disabled={busy}
            onClick={() => void switchTo(liveId)}
          >
            返回当前画布
          </button>
        )}
        <details
          ref={accessPanel}
          className="t2-access"
          data-mode={annotating ? "note" : access.mode}
        >
          <summary aria-label="画布写权" title="查看本地写权">
            <span />
            {status}
          </summary>
          <div className="t2-pop">
            {preview || annotating || unavailable ? (
              <span>
                {annotating
                  ? "请先结束批注"
                  : preview
                  ? "请先返回当前画布"
                  : "正在准备画布"}
              </span>
            ) : (
              accessControl
            )}
            <small>
              本机 CLI 和 MCP 共用写权。交给 AI
              不会启动模型。会话记录和分支在刷新后清空。
            </small>
          </div>
        </details>
        <button
          type="button"
          className="t2-annotate"
          data-active={annotating}
          disabled={blocked || !canBrowse}
          onClick={startOrEnd}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d={
                annotating
                  ? "m4 12 5 5L20 6"
                  : "m4 16 12-12 4 4-12 12-5 1ZM14 6l4 4"
              }
            />
          </svg>
          {annotating ? "结束批注" : "开始批注"}
        </button>
      </header>
      {preview && <Preview key={preview.id} version={preview} />}
      {notice && (
        <div className="t2-notice" role="status">
          <span>{notice}</span>
          <button
            aria-label="关闭提示"
            className="t2-close"
            onClick={() => setNotice("")}
          >
            ×
          </button>
        </div>
      )}
      <div className="t2-history-anchor">
        {history && (
          <HistoryTree
            nodes={session.nodes}
            activeId={active.id}
            previewId={preview?.id ?? null}
            disabled={blocked || !canBrowse || annotating}
            onPreview={(id) => void run(async () => requestPreview(byId(id)))}
            onClose={() => setHistory(false)}
            onAnnotate={(id) => void branch(byId(id), true)}
            onBranch={(id) => void branch(byId(id))}
            onSnapshot={() =>
              void run(async () => {
                const data = await snapshot();
                const recovered = handoff.current.missingReturn;
                handoff.current.missingReturn = false;
                setSession(
                  saveSnapshot(
                    session,
                    data.snapshot,
                    "手动保存",
                    [],
                    recovered ? "unknown" : "user",
                  ),
                );
                setNotice("快照已保留在本次会话。");
              })
            }
          />
        )}
      </div>
      <button
        className="t2-history-toggle"
        aria-label="历史版本"
        aria-expanded={history}
        onClick={showHistory}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l4 2" />
        </svg>
        <span>历史</span>
        <small>{session.nodes.length}</small>
      </button>
      <Chat
        key={draftKey}
        draftKey={draftKey}
        conversation={session.current}
        draftStore={draftStore.current}
        readOnlySnapshot={!!preview && !annotating}
        annotating={annotating}
        open={chat}
        onOpen={showChat}
        pending={busy}
        connected={!!coordinator && !preview}
        disabled={blocked || !canBrowse}
        onSend={send}
        onNew={() => void branch()}
      />
    </div>
  );
}
