import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { createDemoAdapters, unavailableAdapters } from "../src/adapters";

import { MagicShell } from "../src/MagicShell";

import type {
  MicUpdate,
  Result,
  SceneReader,
  T2Adapters,
  VoiceTranscriber,
} from "../src/contracts";

afterEach(cleanup);

const stubScene: SceneReader = {
  read: () => ({ elements: [], appState: null, files: null, elementCount: 0 }),
  subscribe: () => () => {},
};

function renderShell(adapters: T2Adapters) {
  return render(<MagicShell adapters={adapters} />);
}

describe("T2 界面（演示适配器）", () => {
  it("纯对话：显示回复，画布不被修改（F1 测试1）", async () => {
    const d = createDemoAdapters();
    d.snapshot.elementCount = 5;
    const before = d.adapters.scene.read().elementCount;

    renderShell(d.adapters);

    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "你好" },
    });
    fireEvent.click(screen.getByTestId("chat-send"));

    await waitFor(() => {
      const assistant = screen
        .getAllByTestId("chat-message")
        .find((m) => m.dataset.author === "assistant");
      expect(assistant?.dataset.status).toBe("done");
    });

    const after = d.adapters.scene.read().elementCount;
    expect(after).toBe(before); // 画布未被修改
    const assistant = screen
      .getAllByTestId("chat-message")
      .find((m) => m.dataset.author === "assistant");
    expect(assistant?.textContent).toContain("你好");
  });

  it("修改请求入口：发送后提示走 T1，且不直接写画布（F1）", async () => {
    const d = createDemoAdapters();
    d.snapshot.elementCount = 3;
    renderShell(d.adapters);

    fireEvent.click(screen.getByTestId("intent-modify"));
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "把框改成蓝色" },
    });
    fireEvent.click(screen.getByTestId("chat-send"));

    await waitFor(() => {
      const user = screen
        .getAllByTestId("chat-message")
        .find((m) => m.dataset.author === "user");
      expect(user?.textContent).toContain("修改请求");
    });
    expect(d.adapters.scene.read().elementCount).toBe(3); // 仍未直接写画布
  });

  it("语音：开始→聆听，停止→转写填入输入框（F2）", async () => {
    const d = createDemoAdapters();
    renderShell(d.adapters);

    fireEvent.click(screen.getByTestId("mic-button"));
    await waitFor(() =>
      expect(screen.getByTestId("mic-button")).toHaveAttribute(
        "data-mic-state",
        "listening",
      ),
    );

    fireEvent.click(screen.getByTestId("mic-button"));
    await waitFor(() =>
      expect(screen.getByTestId("chat-input")).toHaveValue("（演示转写）"),
    );
  });

  it("语音不可用时显示不可用状态（F2）", async () => {
    const d = createDemoAdapters({ voiceUnsupported: true });
    renderShell(d.adapters);

    fireEvent.click(screen.getByTestId("mic-button"));
    await waitFor(() =>
      expect(screen.getByTestId("mic-button")).toHaveAttribute(
        "data-mic-state",
        "unsupported",
      ),
    );
  });

  it("开始/结束批注按钮随状态切换（F3）", async () => {
    const d = createDemoAdapters();
    renderShell(d.adapters);

    const toggle = screen.getByTestId("annotation-toggle");
    expect(toggle.textContent).toBe("开始批注");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByTestId("annotation-toggle").textContent).toBe(
        "结束批注",
      ),
    );
    fireEvent.click(screen.getByTestId("annotation-toggle"));
    await waitFor(() =>
      expect(screen.getByTestId("annotation-toggle").textContent).toBe(
        "开始批注",
      ),
    );
  });

  it("历史树渲染、点击只读预览、右键含两入口（F4）", async () => {
    const d = createDemoAdapters();
    renderShell(d.adapters);

    await waitFor(() =>
      expect(screen.getAllByTestId("history-node")).toHaveLength(5),
    );

    // 点击节点 → 只读预览
    fireEvent.click(screen.getAllByTestId("history-node")[0]); // n1
    await waitFor(() =>
      expect(screen.getByTestId("history-preview").textContent).toContain(
        "只读快照",
      ),
    );

    // 右键 n2 → 两个入口可见
    const n2 = screen
      .getAllByTestId("history-node")
      .find((el) => el.dataset.nodeId === "n2");
    expect(n2).toBeTruthy();
    fireEvent.contextMenu(n2!, { clientX: 10, clientY: 20 });
    expect(screen.getByTestId("menu-annotate")).toBeTruthy();
    expect(screen.getByTestId("menu-branch")).toBeTruthy();
  });

  it("右键→开始批注：从版本进入批注态（F4）", async () => {
    const d = createDemoAdapters();
    renderShell(d.adapters);

    await waitFor(() =>
      expect(screen.getAllByTestId("history-node")).toHaveLength(5),
    );
    const n2 = screen
      .getAllByTestId("history-node")
      .find((el) => el.dataset.nodeId === "n2");
    fireEvent.contextMenu(n2!, { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByTestId("menu-annotate"));

    await waitFor(() =>
      expect(screen.getByTestId("annotation-toggle").textContent).toBe(
        "结束批注",
      ),
    );
  });

  it("右键→创建分支：历史树增加节点（F4）", async () => {
    const d = createDemoAdapters();
    renderShell(d.adapters);

    await waitFor(() =>
      expect(screen.getAllByTestId("history-node")).toHaveLength(5),
    );
    const n2 = screen
      .getAllByTestId("history-node")
      .find((el) => el.dataset.nodeId === "n2");
    fireEvent.contextMenu(n2!, { clientX: 10, clientY: 20 });
    fireEvent.click(screen.getByTestId("menu-branch"));

    await waitFor(() =>
      expect(screen.getAllByTestId("history-node")).toHaveLength(6),
    );
  });

  it("演示模式显示醒目的演示横幅", () => {
    const d = createDemoAdapters();
    renderShell(d.adapters);
    expect(screen.getByTestId("demo-banner")).toBeTruthy();
  });

  it("状态栏显示画布元素数（scene 联动）", () => {
    const d = createDemoAdapters();
    d.snapshot.elementCount = 3;
    renderShell(d.adapters);
    expect(screen.getByTestId("scene-count").textContent).toContain("3");
  });

  it("右键菜单点击外部（遮罩）关闭", async () => {
    const d = createDemoAdapters();
    renderShell(d.adapters);
    await waitFor(() =>
      expect(screen.getAllByTestId("history-node")).toHaveLength(5),
    );
    const n2 = screen
      .getAllByTestId("history-node")
      .find((el) => el.dataset.nodeId === "n2");
    fireEvent.contextMenu(n2!, { clientX: 10, clientY: 20 });
    expect(screen.getByTestId("context-menu")).toBeTruthy();
    fireEvent.click(screen.getByTestId("context-backdrop"));
    expect(screen.queryByTestId("context-menu")).toBeNull();
  });

  it("麦克风 requesting 可取消", async () => {
    const pendingVoice: VoiceTranscriber = {
      status: "available",
      reason: "test",
      start: () => new Promise<Result>(() => {}), // 永不 resolve，模拟等待权限
      stop: async () => ({ ok: true, value: "x" }),
      abort: () => {},
      subscribe: () => () => {},
    };
    const d = createDemoAdapters();
    const adapters: T2Adapters = { ...d.adapters, voice: pendingVoice };
    renderShell(adapters);

    fireEvent.click(screen.getByTestId("mic-button"));
    await waitFor(() =>
      expect(screen.getByTestId("mic-button")).toHaveAttribute(
        "data-mic-state",
        "requesting",
      ),
    );
    fireEvent.click(screen.getByTestId("mic-button")); // 取消
    await waitFor(() =>
      expect(screen.getByTestId("mic-button")).toHaveAttribute(
        "data-mic-state",
        "idle",
      ),
    );
  });
});

describe("T2 界面（不可用适配器，真实后端未接入）", () => {
  it("纯对话发消息 → 显示 T5 未接入错误，画布不变", async () => {
    const a = unavailableAdapters(stubScene);
    const before = a.scene.read().elementCount;
    renderShell(a);

    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "你好" },
    });
    fireEvent.click(screen.getByTestId("chat-send"));

    await waitFor(() => {
      const err = screen
        .getAllByTestId("chat-message")
        .find((m) => m.dataset.author === "assistant");
      expect(err?.dataset.status).toBe("error");
      expect(err?.textContent).toContain("T5 未接入");
    });
    expect(a.scene.read().elementCount).toBe(before);
  });

  it("开始批注失败 → 状态保持，显示通知", async () => {
    const a = unavailableAdapters(stubScene);
    renderShell(a);

    fireEvent.click(screen.getByTestId("annotation-toggle"));
    await waitFor(() => {
      expect(screen.getByTestId("notices").textContent).toContain(
        "开始批注失败",
      );
    });
    expect(screen.getByTestId("annotation-toggle").textContent).toBe(
      "开始批注",
    );
  });
});

describe("语音 SYNC/MERGE 与提示（真实转写路径经 subscribe）", () => {
  function createScriptedVoice(): {
    voice: VoiceTranscriber;
    emit: (u: MicUpdate) => void;
  } {
    let listener: ((u: MicUpdate) => void) | null = null;
    const voice: VoiceTranscriber = {
      status: "available",
      reason: "识别后端可能经浏览器/服务商处理（非离线）",
      start: async () => {
        listener?.({ state: "listening" });
        return { ok: true };
      },
      stop: async () => ({ ok: true, value: "x" }),
      abort: () => {},
      subscribe: (cb) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
    };
    return { voice, emit: (u) => listener?.(u) };
  }

  it("语音自动结束 → SYNC idle + MERGE_DRAFT 合并入输入框", async () => {
    const scripted = createScriptedVoice();
    const d = createDemoAdapters();
    renderShell({ ...d.adapters, voice: scripted.voice });

    // 先填已有草稿，验证 MERGE（追加而非覆盖）
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "你好" },
    });
    fireEvent.click(screen.getByTestId("mic-button"));
    await waitFor(() =>
      expect(screen.getByTestId("mic-button")).toHaveAttribute(
        "data-mic-state",
        "listening",
      ),
    );

    scripted.emit({ state: "idle", transcript: "合成短句" }); // 识别自动结束
    await waitFor(() =>
      expect(screen.getByTestId("chat-input")).toHaveValue("你好 合成短句"),
    );
    expect(screen.getByTestId("mic-button")).toHaveAttribute(
      "data-mic-state",
      "idle",
    );
  });

  it("语音权限拒绝 → SYNC 推到 denied", async () => {
    const scripted = createScriptedVoice();
    const d = createDemoAdapters();
    renderShell({ ...d.adapters, voice: scripted.voice });

    fireEvent.click(screen.getByTestId("mic-button"));
    await waitFor(() =>
      expect(screen.getByTestId("mic-button")).toHaveAttribute(
        "data-mic-state",
        "listening",
      ),
    );
    scripted.emit({ state: "denied" });
    await waitFor(() =>
      expect(screen.getByTestId("mic-button")).toHaveAttribute(
        "data-mic-state",
        "denied",
      ),
    );
  });

  it("语音可用时显示识别路径提示（非离线）", () => {
    const scripted = createScriptedVoice();
    const d = createDemoAdapters();
    renderShell({ ...d.adapters, voice: scripted.voice });

    expect(screen.getByTestId("mic-note")).toBeTruthy();
    expect(screen.getByTestId("mic-note").textContent).toContain("非离线");
  });
});
