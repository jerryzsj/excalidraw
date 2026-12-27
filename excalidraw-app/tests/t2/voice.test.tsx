import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { VoiceInput } from "../../t2/VoiceInput";
import { localVoice } from "../../t2/voice";

import type { VoiceEvents } from "../../t2/voice";

const button = (name: string) => screen.getByRole("button", { name });

const mount = () => {
  const controls = { stop: vi.fn(), cancel: vi.fn() };
  const adapter = vi.fn((_window: Window, _events: VoiceEvents) => controls);
  const onPrompt = vi.fn();
  const props = { adapter, onPrompt, sessionKey: "main", disabled: false };
  const view = render(<VoiceInput {...props} />);
  const start = button("语音输入");
  fireEvent.click(start);
  expect(adapter.mock.calls[0][0]).toBe(start.ownerDocument.defaultView);
  return { ...view, props, controls, events: adapter.mock.calls[0][1] };
};

describe("T2 voice input", () => {
  it("shows mic state and submits a final prompt exactly once", () => {
    const { events, controls, props } = mount();
    expect(screen.getByRole("status")).toHaveTextContent("正在检查");
    act(() => events.phase("requesting"));
    expect(screen.getByRole("status")).toHaveTextContent("麦克风权限");
    act(() => events.phase("starting"));
    expect(button("麦克风已启用，正在准备…")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    act(() => {
      events.phase("listening");
      events.interim("画一个");
    });
    expect(screen.getByRole("status")).toHaveTextContent("画一个");
    const stop = button("停止并提交语音");
    expect(stop).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(stop);
    expect(controls.stop).toHaveBeenCalledOnce();
    expect(stop).toBeDisabled();
    expect(stop).toHaveAttribute("aria-pressed", "true");
    expect(button("取消语音输入")).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("麦克风仍在使用");
    act(() => events.phase("finishing"));
    expect(stop).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("status")).toHaveTextContent("正在转写");
    expect(props.onPrompt).not.toHaveBeenCalled();
    act(() => {
      events.complete(" 画一个圆 ");
      events.complete("迟到的结果");
    });
    expect(props.onPrompt).toHaveBeenCalledOnce();
    expect(props.onPrompt).toHaveBeenCalledWith("画一个圆");
    expect(button("语音输入")).toBeEnabled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reports denial and empty results without sending either", () => {
    const { events, props } = mount();
    act(() => events.error("麦克风权限被拒绝"));
    expect(screen.getByRole("status")).toHaveTextContent("被拒绝");
    fireEvent.click(button("语音输入"));
    act(() => props.adapter.mock.calls[1][1].complete(" "));
    expect(screen.getByRole("status")).toHaveTextContent("未识别到");
    fireEvent.click(button("关闭语音提示"));
    expect(screen.queryByRole("status")).toBeNull();
    expect(props.onPrompt).not.toHaveBeenCalled();
  });

  it.each(["cancel", "switch", "disable", "unmount"])(
    "cancels and ignores stale speech callbacks on %s",
    (action) => {
      const { controls, events, props, unmount, rerender } = mount();
      act(() => events.phase("listening"));
      if (action === "cancel") {
        fireEvent.click(button("取消语音输入"));
      } else if (action === "switch") {
        rerender(<VoiceInput {...props} sessionKey="branch" />);
        fireEvent.click(button("语音输入"));
      } else if (action === "disable") {
        rerender(<VoiceInput {...props} disabled />);
        expect(button("语音输入")).toBeDisabled();
      } else {
        unmount();
      }
      act(() => {
        events.interim("旧结果");
        events.complete("旧结果");
      });
      expect(controls.cancel).toHaveBeenCalledOnce();
      expect(screen.queryByText("旧结果")).toBeNull();
      expect(props.onPrompt).not.toHaveBeenCalled();
    },
  );
});

// A window-shaped test double. No device APIs or remote recognizers are used.
const recognition = (availability: string) => {
  const engine = {
    processLocally: false,
    lang: "",
    start: vi.fn(),
    stop: vi.fn(),
    abort: vi.fn(),
    onresult: vi.fn(),
    onend: vi.fn(),
    onerror: vi.fn(),
  };
  const Recognizer = Object.assign(
    class {
      constructor() {
        return engine;
      }
    },
    { available: vi.fn(async () => availability) },
  );
  const events = {
    phase: vi.fn(),
    interim: vi.fn(),
    complete: vi.fn(),
    error: vi.fn(),
  };
  const host = { SpeechRecognition: Recognizer } as unknown as Window;
  const controls = localVoice(host, events);
  return { engine, Recognizer, events, controls };
};

describe("T2 local recognition policy", () => {
  it("requires the Chinese on-device pack without downloading it", async () => {
    const { engine, Recognizer, events } = recognition("downloadable");
    await Promise.resolve();
    expect(Recognizer.available).toHaveBeenCalledWith({
      langs: ["zh-CN"],
      processLocally: true,
    });
    expect(engine.start).not.toHaveBeenCalled();
    expect(events.error).toHaveBeenCalledWith(expect.stringContaining("本地"));
  });

  it("does not start after cancellation during the availability check", async () => {
    const { controls, engine } = recognition("available");
    controls.cancel();
    await Promise.resolve();
    expect(engine.start).not.toHaveBeenCalled();
  });

  it("refuses an engine without an enforceable local-only setting", async () => {
    const { engine, events } = recognition("available");
    Reflect.deleteProperty(engine, "processLocally");
    await Promise.resolve();
    expect(engine.start).not.toHaveBeenCalled();
    expect(events.error).toHaveBeenCalledWith(expect.stringContaining("本地"));
  });

  it("keeps recognition local and submits only final segments on end", async () => {
    const { controls, engine, events } = recognition("available");
    await Promise.resolve();
    expect(engine.start).toHaveBeenCalledOnce();
    expect(engine.processLocally).toBe(true);
    expect(engine.lang).toBe("zh-CN");
    const first = { isFinal: true, 0: { transcript: "添加" } };
    engine.onresult({ results: [first] });
    engine.onresult({
      results: [
        first,
        { isFinal: true, 0: { transcript: "标题" } },
        { isFinal: false, 0: { transcript: "栏" } },
      ],
    });
    expect(events.interim).toHaveBeenLastCalledWith("添加标题栏");
    controls.stop();
    expect(engine.stop).toHaveBeenCalledOnce();
    engine.onend();
    engine.onend();
    expect(events.complete).toHaveBeenCalledOnce();
    expect(events.complete).toHaveBeenCalledWith("添加标题");
  });

  it("does not submit after a microphone error", async () => {
    const { engine, events } = recognition("available");
    await Promise.resolve();
    engine.onerror({ error: "not-allowed" });
    engine.onend();
    expect(events.error).toHaveBeenCalledWith(expect.stringContaining("拒绝"));
    expect(events.complete).not.toHaveBeenCalled();
  });
});
