import { useCallback, useEffect, useRef, useState } from "react";

import { VoiceInput } from "./VoiceInput";

import type { Input, Intent } from "./prompt";
import type { Conversation } from "./session";
import type { VoiceAdapter } from "./voice";

const modes = { question: "对话", change: "修改", note: "批注" } as const;

type Draft = {
  text: Record<Intent, string>;
  intent: Intent;
  voice: readonly { text: string; intent: Intent; uncertain: boolean }[];
};

export type DraftStore = Map<string, Draft>;

type Props = {
  conversation: Conversation;
  open: boolean;
  onOpen: (open: boolean) => void;
  onSend: (input: Input) => Promise<boolean>;
  onNew: () => void;
  annotating: boolean;
  disabled: boolean;
  pending: boolean;
  connected: boolean;
  voice?: VoiceAdapter;
  draftStore?: DraftStore;
  draftKey?: string;
  readOnlySnapshot?: boolean;
};

export function Chat({
  conversation,
  open,
  onOpen,
  onSend,
  onNew,
  annotating,
  disabled,
  pending,
  connected,
  voice,
  draftStore,
  draftKey = conversation.id,
  readOnlySnapshot = false,
}: Props) {
  // The host keys Chat by conversation and preview. Keep only unsent content across remounts.
  const [draft, setDraft] = useState<Draft>(
    () =>
      draftStore?.get(draftKey) ?? {
        text: { question: "", change: "", note: "" },
        intent: "question",
        voice: [],
      },
  );
  const latest = useRef(draft);
  const readOnly = readOnlySnapshot && !annotating;
  const mode = annotating ? "note" : readOnly ? "question" : draft.intent;
  const draftText = draft.text[mode];
  const recovery = draft.voice[0];
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const sending = useRef(false);

  const updateDraft = useCallback(
    (change: Partial<Draft>) => {
      const next = { ...latest.current, ...change };
      latest.current = next;
      if (Object.values(next.text).some(Boolean) || next.voice.length) {
        draftStore?.set(draftKey, next);
      } else {
        draftStore?.delete(draftKey);
      }
      setDraft(next);
    },
    [draftKey, draftStore],
  );

  // Temporary annotation and preview modes must not overwrite another
  // intent's text or silently reinterpret the user's next submission.
  const editText = (value: string) =>
    updateDraft({ text: { ...latest.current.text, [mode]: value } });

  useEffect(() => {
    if (annotating && draft.intent === "note") {
      updateDraft({ intent: "question" });
    }
  }, [annotating, draft.intent, updateDraft]);
  useEffect(() => {
    if (open && log.current) {
      log.current.scrollTop = log.current.scrollHeight;
    }
  }, [open, conversation.messages]);

  const submit = async (text: string, source: Input["source"]) => {
    const prompt = text.trim();
    if (!prompt) {
      return;
    }
    const keepVoice = (uncertain: boolean) => {
      if (source === "voice") {
        updateDraft({
          voice: [
            ...latest.current.voice,
            { text: prompt, intent: mode, uncertain },
          ],
        });
      }
    };
    if (disabled || pending || sending.current) {
      keepVoice(false);
      return;
    }
    sending.current = true;
    onOpen(true);
    try {
      const accepted = await onSend({ intent: mode, text: prompt, source });
      if (!accepted) {
        keepVoice(false);
      } else if (source === "text" && latest.current.text[mode] === text) {
        editText("");
      }
    } catch {
      // A rejected handoff may have reached the recipient. Never replay it.
      keepVoice(true);
    } finally {
      sending.current = false;
    }
  };

  return (
    <section
      className="t2-chat"
      aria-label="Chat"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          onOpen(false);
          input.current?.blur();
        }
      }}
      onKeyUp={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
      onCopy={(e) => e.stopPropagation()}
      onCut={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {open && (
        <div className="t2-thread">
          <div className="t2-row">
            <strong>Chat</strong>
            <span className="t2-caption">
              {connected ? "" : "AI 未接入 · 仅本地"}
            </span>
            <button
              type="button"
              className="t2-link"
              onClick={onNew}
              disabled={disabled || annotating}
            >
              ＋ 新对话
            </button>
            <button
              className="t2-close"
              type="button"
              aria-label="收起对话"
              onClick={() => onOpen(false)}
            >
              ×
            </button>
          </div>
          {readOnly && (
            <div className="t2-readonly-hint">
              只读快照 ·
              仅可查询。当前画布的草稿另行保留。请先开始批注或返回当前画布再修改。
            </div>
          )}
          <div className="t2-log" role="log" aria-label="对话消息" ref={log}>
            {conversation.messages.length === 0 && (
              <div className="t2-tips">
                {annotating
                  ? "在画布上标记或输入意见，发送“结束批注”完成本轮。"
                  : readOnly
                  ? "查询此快照中的元素或文字。"
                  : connected
                  ? "输入问题或修改要求。"
                  : "当前可直接查询这张画布。通用问答和修改请求不会发送。"}
                {(!connected || readOnly) && !annotating && (
                  <div>
                    {["画布上有什么？", "列出画布文字"].map((text) => (
                      <button
                        key={text}
                        disabled={disabled}
                        onClick={() => {
                          const { text: drafts } = latest.current;
                          updateDraft({
                            text: {
                              ...drafts,
                              question: [drafts.question, text]
                                .filter(Boolean)
                                .join("\n"),
                            },
                            intent: readOnly ? draft.intent : "question",
                          });
                          input.current?.focus();
                        }}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {conversation.messages.map((m) => (
              <div className="t2-message" key={m.id} data-author={m.from}>
                <small>
                  {m.from}
                  {m.source === "voice" ? " · 语音" : ""}
                </small>
                <div>{m.text}</div>
              </div>
            ))}
            {pending && <small>处理中…</small>}
          </div>
          {recovery && (
            <div className="t2-voice-draft">
              <div role="status">
                <strong>
                  {recovery.uncertain
                    ? "语音提交未确认，请先检查对话"
                    : "语音未提交"}
                  {draft.voice.length > 1 && `（共 ${draft.voice.length} 条）`}
                </strong>
                <span>{recovery.text}</span>
                {mode !== recovery.intent && (
                  <small>请切换到“{modes[recovery.intent]}”再插入草稿。</small>
                )}
              </div>
              <button
                type="button"
                disabled={disabled || pending || mode !== recovery.intent}
                onClick={() => {
                  updateDraft({
                    text: {
                      ...draft.text,
                      [mode]: [draftText, recovery.text]
                        .filter(Boolean)
                        .join("\n"),
                    },
                    voice: draft.voice.slice(1),
                  });
                  input.current?.focus();
                }}
              >
                插入草稿
              </button>
              <button
                type="button"
                onClick={() => updateDraft({ voice: draft.voice.slice(1) })}
              >
                丢弃语音
              </button>
            </div>
          )}
        </div>
      )}
      <div className="t2-compose">
        <button
          className="t2-chat-open"
          aria-label="展开或收起 Chat"
          title="Chat"
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 20v-4a8 8 0 0 1-1-4C3 7.3 7 4 12 4s9 3.3 9 8-4 8-9 8a10 10 0 0 1-4-.9L4 20Z" />
            <path d="M8 10h8m-8 4h5" />
          </svg>
        </button>
        <select
          aria-label="输入意图"
          value={mode}
          disabled={disabled || readOnly}
          onChange={(e) => {
            const intent = e.target.value as Intent;
            updateDraft({ intent });
            onOpen(true);
            input.current?.focus();
          }}
        >
          {Object.entries(modes).map(([key, label]) => (
            <option
              key={key}
              value={key}
              disabled={
                (annotating && key !== "note") ||
                (readOnly && key !== "question")
              }
            >
              {label}
            </option>
          ))}
        </select>
        <textarea
          ref={input}
          aria-label="Chat 输入"
          rows={1}
          placeholder={
            mode === "question"
              ? "询问画布…"
              : mode === "change"
              ? "描述要修改的内容…"
              : "输入意见或“结束批注”…"
          }
          disabled={disabled && !pending}
          readOnly={pending}
          value={draftText}
          onFocus={() => onOpen(true)}
          onChange={(e) => editText(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault();
              if (!e.repeat) {
                void submit(draftText, "text");
              }
            }
          }}
        />
        <VoiceInput
          sessionKey={[
            conversation.id,
            conversation.head,
            mode,
            readOnly,
            annotating,
          ].join(":")}
          adapter={voice}
          disabled={disabled}
          onPrompt={(text) => void submit(text, "voice")}
        />
        <button
          className="t2-send"
          type="button"
          aria-label="发送"
          disabled={disabled || !draftText.trim()}
          onClick={() => void submit(draftText, "text")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 20V4M5 11l7-7 7 7" />
          </svg>
        </button>
      </div>
    </section>
  );
}
