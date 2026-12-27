import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { newElement, newTextElement } from "@excalidraw/element";

import { Chat } from "../../t2/Chat";
import { isEnd, localAnswer, replyToPrompt } from "../../t2/prompt";

import type { ConversationPort, Input } from "../../t2/prompt";
import type { Conversation, Snapshot } from "../../t2/session";
import type { VoiceEvents } from "../../t2/voice";

const conversation: Conversation = {
  id: "conversation-2",
  name: "分支 2",
  head: "node-5",
  messages: [],
};
const context = {
  conversationId: conversation.id,
  baseNodeId: conversation.head,
  sceneId: "scene-A",
  revision: "revision-3",
  turnId: "turn-8",
  annotation: ["标题左对齐"],
  endingAnnotation: false,
};
const snapshot: Snapshot = {
  viewBackgroundColor: "#ffffff",
  files: {},
  elements: [
    newElement({ type: "rectangle", x: 0, y: 0 }),
    newTextElement({ text: "标题", x: 10, y: 30 }),
    newTextElement({ text: "正文", x: 10, y: 50 }),
  ],
};

const button = (name: string) => screen.getByRole("button", { name });

const mountChat = (
  annotating = false,
  messages: Conversation["messages"] = [],
) => {
  const onSend = vi
    .fn<(_input: Input) => Promise<boolean>>()
    .mockResolvedValue(true);
  const onCanvasEvent = vi.fn();
  const voice = vi.fn((_host: Window, _events: VoiceEvents) => ({
    stop: vi.fn(),
    cancel: vi.fn(),
  }));
  const draftStore = new Map();
  const chat = ({
    id = conversation.id,
    open = true,
    readOnlySnapshot = false,
    disabled = false,
    isAnnotating = annotating,
  } = {}) => (
    <div onKeyDown={onCanvasEvent} onPaste={onCanvasEvent}>
      <Chat
        key={id}
        {...{ draftStore, readOnlySnapshot }}
        conversation={{ ...conversation, id, messages }}
        open={open}
        onOpen={vi.fn()}
        onNew={vi.fn()}
        onSend={onSend}
        annotating={isAnnotating}
        disabled={disabled}
        pending={false}
        connected={false}
        voice={voice}
      />
    </div>
  );
  const { rerender } = render(chat());
  const update = (opts?: Parameters<typeof chat>[0]) => rerender(chat(opts));
  const input = screen.getByRole("textbox", { name: "Chat 输入" });
  const mode = screen.getByRole("combobox", { name: "输入意图" });
  const type = (value: string) =>
    fireEvent.change(input, { target: { value } });
  return { input, mode, type, onSend, onCanvasEvent, voice, update };
};

describe("T2 Chat 输入组件", () => {
  it("按顺序展示语音消息、来源以及模拟 AI 回复", () => {
    mountChat(false, [
      { id: "1", from: "我", text: "三个方框的用途？", source: "voice" },
      { id: "2", from: "AI", text: "模拟回复" },
    ]);
    expect(screen.getByRole("log", { name: "对话消息" })).toHaveTextContent(
      /我 · 语音.*三个方框的用途？.*AI.*模拟回复/,
    );
  });

  it("允许中文输入法选词和 Shift+Enter 换行，隔离画布快捷键和粘贴", async () => {
    const { input, type, onSend, onCanvasEvent } = mountChat();
    type("这里");
    const enter = { key: "Enter" };
    fireEvent.keyDown(input, { ...enter, isComposing: true });
    fireEvent.keyDown(input, { ...enter, keyCode: 229 });
    expect(fireEvent.keyDown(input, { ...enter, shiftKey: true })).toBe(true);
    fireEvent.keyDown(input, { ...enter, repeat: true });
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    fireEvent.paste(input);
    expect(onSend).not.toHaveBeenCalled();
    expect(onCanvasEvent).not.toHaveBeenCalled();
    type("  这里\n有什么？  ");
    fireEvent.keyDown(input, enter);
    await waitFor(() => expect(input).toHaveValue(""));
    expect(onSend).toHaveBeenCalledOnce();
    expect(onSend).toHaveBeenCalledWith({
      text: "这里\n有什么？",
      source: "text",
      intent: "question",
    });
  });

  it("拦截空白和未完成的重复提交，失败时保留修改草稿", async () => {
    const { mode, type, input, onSend } = mountChat();
    type("   ");
    expect(button("发送")).toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    const pending = Promise.withResolvers<boolean>();
    onSend.mockReturnValueOnce(pending.promise);
    fireEvent.change(mode, { target: { value: "change" } });
    type("移动矩形");
    fireEvent.click(button("发送"));
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => pending.resolve(false));
    expect(onSend).toHaveBeenCalledOnce();
    expect(onSend).toHaveBeenCalledWith({
      text: "移动矩形",
      source: "text",
      intent: "change",
    });
    expect(input).toHaveValue("移动矩形");
  });

  it("明确显示未接入 AI，快捷问题只填入输入框", () => {
    const { type, input, mode, onSend } = mountChat();
    expect(screen.getByText(/AI 未接入/)).toBeVisible();
    fireEvent.change(mode, { target: { value: "change" } });
    type("改动");
    fireEvent.click(button("列出画布文字"));
    expect(input).toHaveValue("列出画布文字");
    expect(mode).toHaveValue("question");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("快捷问题追加到未发问题后，切换意图和会话均保留原文", () => {
    const { type, mode, update, onSend } = mountChat();
    type("已有问题");
    fireEvent.change(mode, { target: { value: "change" } });
    type("已有修改");
    fireEvent.click(button("列出画布文字"));
    const draft = () => screen.getByRole("textbox", { name: "Chat 输入" });
    expect(draft()).toHaveValue("已有问题\n列出画布文字");
    fireEvent.change(mode, { target: { value: "change" } });
    expect(draft()).toHaveValue("已有修改");
    fireEvent.click(button("画布上有什么？"));
    update({ id: "other" });
    expect(draft()).toHaveValue("");
    update();
    expect(draft()).toHaveValue("已有问题\n列出画布文字\n画布上有什么？");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("批注期间只能提交批注意图，可以用 Chat 告知结束", async () => {
    const { mode, input, type, onSend } = mountChat(true);
    expect(mode).toHaveValue("note");
    expect(screen.getByRole("option", { name: "修改" })).toBeDisabled();
    type("结束批注，按意见修改");
    fireEvent.click(button("发送"));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(onSend).toHaveBeenCalledWith({
      text: "结束批注，按意见修改",
      intent: "note",
      source: "text",
    });
  });

  it("模拟语音转写后，经 Chat 和 prompt 向模拟协调器提交一次修改", async () => {
    const { mode, type, input, onSend, voice } = mountChat();
    const submit = vi.fn<ConversationPort["submit"]>().mockResolvedValue({
      reply: "模拟答复",
    });
    onSend.mockImplementation(async (value) => {
      const reply = await replyToPrompt(
        { submit },
        { ...context, input: value },
        snapshot,
      );
      return reply.text === "模拟答复";
    });
    fireEvent.change(mode, { target: { value: "change" } });
    type("待补充");
    fireEvent.click(button("语音输入"));
    const events = voice.mock.calls[0][1];
    act(() => {
      events.phase("listening");
      events.interim("放大");
    });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(button("停止并提交语音"));
    await act(async () => {
      events.complete(" 放大矩形 ");
      events.complete("重复结果");
    });
    expect(onSend).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0]).toEqual({
      ...context,
      requestId: expect.any(String),
      input: { text: "放大矩形", source: "voice", intent: "change" },
    });
    expect(input).toHaveValue("待补充");
  });
});

describe("T2 Chat 语音和分支草稿", () => {
  const composer = () => screen.getByRole("textbox", { name: "Chat 输入" });

  it("按钮批注和只读预览各自保留草稿，退出后恢复原修改意图", async () => {
    const { mode, type, update, onSend } = mountChat();
    fireEvent.change(mode, { target: { value: "change" } });
    type("改大标题");
    update({ isAnnotating: true });
    expect(composer()).toHaveValue("");
    type("这是一条批注");
    fireEvent.click(button("发送"));
    await waitFor(() => expect(composer()).toHaveValue(""));
    update();
    expect(mode).toHaveValue("change");
    expect(composer()).toHaveValue("改大标题");
    update({ readOnlySnapshot: true });
    expect(composer()).toHaveValue("");
    type("快照问题");
    update();
    expect(composer()).toHaveValue("改大标题");
    fireEvent.click(button("发送"));
    await waitFor(() => expect(composer()).toHaveValue(""));
    expect(onSend.mock.calls.map(([v]) => [v.intent, v.text])).toEqual([
      ["note", "这是一条批注"],
      ["change", "改大标题"],
    ]);
  });

  it("从输入框开始批注后结束，切回原对话仍显示之后的问题草稿", () => {
    const { mode, type, update } = mountChat();
    fireEvent.change(mode, { target: { value: "note" } });
    update({ isAnnotating: true });
    update();
    expect(mode).toHaveValue("question");
    type("新的问题草稿");
    update({ id: "other" });
    update();
    expect(screen.getByRole("combobox", { name: "输入意图" })).toHaveValue(
      "question",
    );
    expect(composer()).toHaveValue("新的问题草稿");
  });

  it("收起或展开消息列表不应结束录音，最终结果只提交一次", async () => {
    const { voice, onSend, update } = mountChat();
    fireEvent.click(button("语音输入"));
    const events = voice.mock.calls[0][1];
    act(() => events.phase("listening"));
    update({ open: false });
    expect(button("停止并提交语音")).toBeEnabled();
    update({ open: true });
    expect(voice.mock.results[0].value.cancel).not.toHaveBeenCalled();
    await act(async () => events.complete("画布上有什么？"));
    update({ open: false });
    update();
    expect(onSend).toHaveBeenCalledOnce();
    expect(screen.queryByText(/语音未提交/)).toBeNull();
  });

  it.each(["模式", "对话", "禁用", "批注"])(
    "切换%s仍会结束录音，忽略迟到的语音",
    (action) => {
      const { mode, voice, onSend, update } = mountChat();
      fireEvent.click(button("语音输入"));
      const events = voice.mock.calls[0][1];
      act(() => events.phase("listening"));
      if (action === "模式") {
        fireEvent.change(mode, { target: { value: "change" } });
      } else if (action === "对话") {
        update({ id: "another" });
      } else if (action === "禁用") {
        update({ disabled: true });
      } else {
        update({ isAnnotating: true });
      }
      expect(voice.mock.results[0].value.cancel).toHaveBeenCalledOnce();
      act(() => events.complete("过期结果"));
      expect(onSend).not.toHaveBeenCalled();
    },
  );

  it("切换并重挂载对话时分别保留未发送文字，成功提交后清空", async () => {
    const { type, update, onSend } = mountChat();
    type("主线文字");
    update({ id: "other" });
    expect(composer()).toHaveValue("");
    fireEvent.change(composer(), { target: { value: "其他分支" } });
    update();
    expect(composer()).toHaveValue("主线文字");
    fireEvent.click(button("发送"));
    await waitFor(() => expect(composer()).toHaveValue(""));
    update({ id: "other" });
    expect(composer()).toHaveValue("其他分支");
    update();
    expect(composer()).toHaveValue("");
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("语音失败可恢复，切换分支不串内容，插入保留原文且绝不自动重发", async () => {
    const { type, voice, onSend, update } = mountChat();
    type("键入草稿");
    onSend.mockResolvedValueOnce(false);
    fireEvent.click(button("语音输入"));
    await act(async () => voice.mock.calls[0][1].complete("语音补充"));
    expect(screen.getByText(/语音未提交/)).toBeVisible();
    expect(screen.getByText("语音补充")).toBeVisible();
    expect(composer()).toHaveValue("键入草稿");
    update({ id: "other" });
    expect(screen.queryByText("语音补充")).toBeNull();
    update();
    fireEvent.click(button("插入草稿"));
    expect(composer()).toHaveValue("键入草稿\n语音补充");
    expect(screen.queryByText(/语音未提交/)).toBeNull();
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("提交抛错和拒绝均可恢复，保留每条的原意图并防止误发", async () => {
    const { voice, mode, onSend } = mountChat();
    onSend.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(false);
    fireEvent.change(mode, { target: { value: "change" } });
    fireEvent.click(button("语音输入"));
    await act(async () => voice.mock.calls[0][1].complete("移动标题"));
    expect(screen.getByText("移动标题")).toBeVisible();
    fireEvent.change(mode, { target: { value: "question" } });
    expect(button("插入草稿")).toBeDisabled();
    expect(screen.getByText(/请切换到“修改”/)).toBeVisible();
    fireEvent.click(button("语音输入"));
    await act(async () => voice.mock.calls[1][1].complete("画布有几张图"));
    expect(screen.getByText("移动标题")).toBeVisible();
    fireEvent.click(button("丢弃语音"));
    expect(screen.getByText("画布有几张图")).toBeVisible();
    fireEvent.click(button("插入草稿"));
    expect(composer()).toHaveValue("画布有几张图");
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it("快照只读时限制为纯查询，关闭快照后可以正常切换意图", async () => {
    const { mode, type, update, onSend } = mountChat();
    fireEvent.change(mode, { target: { value: "change" } });
    update({ readOnlySnapshot: true });
    expect(screen.getByText(/只读快照/)).toBeVisible();
    expect(mode).toHaveValue("question");
    expect(screen.getByRole("option", { name: "修改" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "批注" })).toBeDisabled();
    type("列出画布文字");
    fireEvent.click(button("发送"));
    await waitFor(() => expect(composer()).toHaveValue(""));
    expect(onSend).toHaveBeenCalledWith({
      text: "列出画布文字",
      intent: "question",
      source: "text",
    });
    update();
    expect(screen.getByRole("option", { name: "修改" })).toBeEnabled();
  });
});

describe("T2 prompt 路由", () => {
  it("本地回答真实元素数量及文本，保持场景内容不变", async () => {
    const before = JSON.stringify(snapshot);
    const input: Input = {
      source: "text",
      intent: "question",
      text: "画布上有什么？",
    };
    const result = await replyToPrompt(
      undefined,
      { ...context, input },
      snapshot,
    );
    expect(result.from).toBe("本地查询");
    expect(result.text).toContain("矩形 × 1");
    expect(result.text).toContain("文字 × 2");
    expect(localAnswer("列出画布文字", snapshot)).toBe("标题\n正文");
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it("缺少协调器时明示通用问答和修改未发送，不伪造 AI 回复", async () => {
    for (const intent of ["question", "change"] as const) {
      const input: Input = { source: "text", intent, text: "画一个圆" };
      const result = await replyToPrompt(
        undefined,
        { ...context, input },
        snapshot,
      );
      expect(result.from).toBe("系统");
      expect(result.text).toContain("未发送");
      expect(result.text).toContain(
        intent === "change" ? "AI 修改" : "AI 对话",
      );
    }
  });

  it("识别明确结束指令，保留提问和普通意见", () => {
    expect(isEnd("结束批注")).toBe(true);
    expect(isEnd(" 请结束本轮批注，放大标题 ")).toBe(true);
    expect(isEnd("如何结束批注？")).toBe(false);
    expect(isEnd("结束批注按钮移到右上角")).toBe(false);
  });

  it("模拟协调器拒绝请求时只提示未确认，不重试", async () => {
    const submit = vi
      .fn<ConversationPort["submit"]>()
      .mockRejectedValue(new Error());
    const input: Input = { source: "text", intent: "note", text: "结束批注" };
    const result = await replyToPrompt(
      { submit },
      { ...context, endingAnnotation: true, input },
      snapshot,
    );
    expect(result.from).toBe("系统");
    expect(result.text).toContain("未确认");
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0].endingAnnotation).toBe(true);
  });
});
