// T2 展示组件（纯 UI，经 props 消费 MagicRuntime）。可在 jsdom 中测试。

import { useState } from "react";

import type { MicState, TreeNode } from "./types";
import type { MagicRuntime } from "./runtime";

const MIC_LABEL: Record<MicState, string> = {
  idle: "语音输入",
  requesting: "请求麦克风…（点击取消）",
  listening: "聆听中…（点击停止）",
  processing: "转写中…",
  denied: "麦克风被拒绝（点击重试）",
  unsupported: "语音不可用",
  error: "语音出错（点击重试）",
};

export function ChatPanel({ runtime }: { runtime: MagicRuntime }) {
  return (
    <div className="magic-chat" data-testid="chat-panel">
      <div className="magic-chat__intent" role="group" aria-label="消息意图">
        <button
          type="button"
          data-testid="intent-chat"
          className={runtime.chatIntent === "chat" ? "is-active" : ""}
          onClick={() => runtime.setChatIntent("chat")}
        >
          纯对话
        </button>
        <button
          type="button"
          data-testid="intent-modify"
          className={runtime.chatIntent === "modify" ? "is-active" : ""}
          onClick={() => runtime.setChatIntent("modify")}
        >
          修改请求
        </button>
      </div>

      <div className="magic-chat__messages" data-testid="chat-messages">
        {runtime.messages.length === 0 && (
          <div className="magic-chat__empty">
            纯对话：只回复文字、不改画布；修改请求：AI 修改经 T1 写入画布。
          </div>
        )}
        {runtime.messages.map((m) => (
          <div
            key={m.id}
            className={`magic-chat__msg magic-chat__msg--${m.author}`}
            data-testid="chat-message"
            data-author={m.author}
            data-status={m.status}
          >
            <div className="magic-chat__msg-meta">
              {m.author === "user" ? "我" : "AI"}
              {m.intent === "modify" ? " · 修改请求" : ""}
              {m.status === "streaming" ? " · 生成中…" : ""}
              {m.status === "error" ? " · 出错" : ""}
            </div>
            <div className="magic-chat__msg-text">
              {m.text || (m.status === "streaming" ? "…" : "")}
            </div>
            {m.status === "error" && m.error && (
              <div className="magic-chat__msg-error">{m.error}</div>
            )}
          </div>
        ))}
      </div>

      <div className="magic-chat__input">
        <textarea
          data-testid="chat-input"
          value={runtime.chatDraft}
          placeholder={
            runtime.chatIntent === "modify"
              ? "描述要修改画布的内容…"
              : "输入问题（纯对话，不改画布）…"
          }
          onChange={(e) => runtime.setChatDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void runtime.send();
            }
          }}
        />
        <button
          type="button"
          data-testid="chat-send"
          disabled={runtime.chatBusy || !runtime.chatDraft.trim()}
          onClick={() => void runtime.send()}
        >
          发送
        </button>
      </div>
    </div>
  );
}

export function MicButton({ runtime }: { runtime: MagicRuntime }) {
  const disabled = runtime.micState === "processing";
  const onClick = () => {
    if (runtime.micState === "listening") {
      void runtime.stopMic();
    } else if (runtime.micState === "requesting") {
      runtime.resetMic(); // 取消请求权限 / 初始化
    } else if (runtime.micState === "processing") {
      // 忽略
    } else {
      void runtime.startMic();
    }
  };
  return (
    <>
      <button
        type="button"
        data-testid="mic-button"
        data-mic-state={runtime.micState}
        disabled={disabled}
        className="magic-mic"
        onClick={onClick}
      >
        {runtime.micState === "listening" ? "🔴" : "🎤"}{" "}
        {MIC_LABEL[runtime.micState]}
      </button>
      {runtime.voiceAvailable && runtime.voiceReason && (
        <div className="magic-mic__note" data-testid="mic-note">
          {runtime.voiceReason}
        </div>
      )}
    </>
  );
}

export function AnnotationBar({ runtime }: { runtime: MagicRuntime }) {
  const annotating = runtime.annotation.phase === "annotating";
  const ownerLabel =
    runtime.turnState.writeOwner === "human"
      ? "用户编辑中 · AI 暂停"
      : runtime.turnState.writeOwner === "ai"
      ? "AI 工作中 · 用户暂停"
      : "等待中";
  return (
    <div className="magic-annotation" data-testid="annotation-bar">
      <span className="magic-annotation__status" data-testid="turn-status">
        {ownerLabel}
        {runtime.turnState.versionLabel
          ? ` · ${runtime.turnState.versionLabel}`
          : " · 未发号"}
        {runtime.turnState.branchId
          ? ` · 分支 ${runtime.turnState.branchId}`
          : ""}
        {runtime.turnState.annotationFromNodeId
          ? ` · 从 ${runtime.turnState.annotationFromNodeId} 批注`
          : ""}
      </span>
      <button
        type="button"
        data-testid="annotation-toggle"
        disabled={runtime.annotation.busy}
        onClick={() =>
          annotating
            ? void runtime.endAnnotation()
            : void runtime.beginAnnotation()
        }
      >
        {annotating ? "结束批注" : "开始批注"}
      </button>
      <button
        type="button"
        data-testid="end-turn"
        onClick={() => void runtime.endTurn()}
      >
        结束本轮
      </button>
    </div>
  );
}

export function StatusBar({ runtime }: { runtime: MagicRuntime }) {
  return (
    <div className="magic-status" data-testid="status-bar">
      <span className="magic-status__scene" data-testid="scene-count">
        画布 {runtime.sceneElementCount} 元素
      </span>
      {runtime.demo && (
        <span className="magic-status__demo" data-testid="demo-banner">
          演示模式：外部能力为本地演示，未接入真实后端
        </span>
      )}
      {runtime.capabilities.map((c) => (
        <span
          key={c.id}
          className={`magic-status__cap magic-status__cap--${c.status}`}
          data-testid="capability"
          data-cap-id={c.id}
          title={c.reason ?? ""}
        >
          {c.label}: {c.status === "available" ? "可用" : "未接入"}
        </span>
      ))}
    </div>
  );
}

function TreeBranch({
  node,
  depth,
  runtime,
  onContext,
}: {
  node: TreeNode;
  depth: number;
  runtime: MagicRuntime;
  onContext: (nodeId: string, x: number, y: number) => void;
}) {
  return (
    <div className="magic-tree__branch">
      <button
        type="button"
        data-testid="history-node"
        data-node-id={node.id}
        className={runtime.selectedNodeId === node.id ? "is-selected" : ""}
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
        onClick={() => void runtime.selectNode(node.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          onContext(node.id, e.clientX, e.clientY);
        }}
      >
        <span className="magic-tree__label">{node.versionLabel}</span>
        <span className="magic-tree__actor">
          {node.actor === "user" ? "人" : "AI"}
        </span>
      </button>
      {node.children.map((c) => (
        <TreeBranch
          key={c.id}
          node={c}
          depth={depth + 1}
          runtime={runtime}
          onContext={onContext}
        />
      ))}
    </div>
  );
}

export function HistoryPanel({ runtime }: { runtime: MagicRuntime }) {
  const [menu, setMenu] = useState<{
    nodeId: string;
    x: number;
    y: number;
  } | null>(null);

  const closeMenu = () => setMenu(null);

  return (
    <div className="magic-history" data-testid="history-panel">
      <div className="magic-history__title">
        历史 / 版本
        <button
          type="button"
          data-testid="history-close"
          onClick={() => void runtime.selectNode(null)}
        >
          关闭
        </button>
      </div>
      {runtime.historyLoading && (
        <div className="magic-history__loading">加载中…</div>
      )}
      <div className="magic-history__tree" data-testid="history-tree">
        {runtime.tree.length === 0 && !runtime.historyLoading && (
          <div className="magic-history__empty">暂无历史数据（T4 未接入）</div>
        )}
        {runtime.tree.map((n) => (
          <TreeBranch
            key={n.id}
            node={n}
            depth={0}
            runtime={runtime}
            onContext={(nodeId, x, y) => setMenu({ nodeId, x, y })}
          />
        ))}
      </div>
      <div className="magic-history__hint">
        点击：只读回看 · 右键：开始批注 / 创建分支
      </div>

      <div className="magic-history__preview" data-testid="history-preview">
        {runtime.previewError && (
          <div className="magic-history__preview-error">
            {runtime.previewError}
          </div>
        )}
        {runtime.preview && !runtime.previewError && (
          <div>
            只读快照 · {runtime.preview.elementCount} 个元素
            {runtime.selectedNodeId ? ` · ${runtime.selectedNodeId}` : ""}
          </div>
        )}
        {!runtime.preview && !runtime.previewError && (
          <div className="magic-history__preview-empty">
            选择节点查看只读快照
          </div>
        )}
      </div>

      {menu && (
        <>
          <div
            className="magic-context__backdrop"
            data-testid="context-backdrop"
            onClick={closeMenu}
          />
          <div
            className="magic-context"
            data-testid="context-menu"
            style={{ left: menu.x, top: menu.y }}
          >
            <button
              type="button"
              data-testid="menu-annotate"
              onClick={() => {
                void runtime.beginAnnotation(menu.nodeId);
                closeMenu();
              }}
            >
              开始批注
            </button>
            <button
              type="button"
              data-testid="menu-branch"
              onClick={() => {
                void runtime.forkBranch(menu.nodeId);
                closeMenu();
              }}
            >
              创建分支
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function Notices({ runtime }: { runtime: MagicRuntime }) {
  if (runtime.notices.length === 0) {
    return null;
  }
  return (
    <div className="magic-notices" data-testid="notices">
      {runtime.notices.map((n, i) => (
        <div key={i} className="magic-notices__item">
          {n}
        </div>
      ))}
    </div>
  );
}
