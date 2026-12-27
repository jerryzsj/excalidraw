import { afterEach, describe, expect, it } from "vitest";

import { createBrowserSpeechTranscriber } from "../src/voice";

import type { MicUpdate } from "../src/contracts";

type Global = typeof globalThis & {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
};

// 可控的假识别器：start/stop/abort 均为 no-op，测试显式驱动 onresult/onerror/onend。
class FakeSR {
  lang = "";
  interimResults = false;
  continuous = false;
  onresult: any = null;
  onerror: any = null;
  onend: any = null;
  static last: FakeSR | null = null;
  start() {
    FakeSR.last = this;
  }
  stop() {}
  abort() {}
}

afterEach(() => {
  FakeSR.last = null;
  delete (globalThis as Global).SpeechRecognition;
  delete (globalThis as Global).webkitSpeechRecognition;
});

function installFake() {
  (globalThis as Global).SpeechRecognition = FakeSR;
}

function createWithListener() {
  const v = createBrowserSpeechTranscriber();
  const updates: MicUpdate[] = [];
  v.subscribe((u) => updates.push(u));
  return { v, updates };
}

describe("createBrowserSpeechTranscriber（真实浏览器 STT 路径）", () => {
  it("无 SpeechRecognition 时返回不可用，不伪造转写", async () => {
    const v = createBrowserSpeechTranscriber();
    expect(v.status).toBe("unavailable");
    const s = await v.start();
    expect(s.ok).toBe(false);
    expect(s.code).toBe("unsupported");
  });

  it("停止：start → 结果 → stop → 返回识别文本", async () => {
    installFake();
    const { v } = createWithListener();
    await v.start();
    FakeSR.last!.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: "合成短句" } }],
    });
    const p = v.stop();
    FakeSR.last!.onend?.();
    const r = await p;
    expect(r.ok).toBe(true);
    expect(r.value).toBe("合成短句");
  });

  it("权限拒绝：onerror(not-allowed) → 推送 denied，后续 stop 不悬挂", async () => {
    installFake();
    const { v, updates } = createWithListener();
    await v.start();
    FakeSR.last!.onerror?.({ error: "not-allowed" });
    FakeSR.last!.onend?.(); // 浏览器在 error 后仍会触发 onend，应被忽略
    expect(updates.some((u) => u.state === "denied")).toBe(true);

    const r = await v.stop(); // 已结束 → 立即返回，不悬挂
    expect(r.ok).toBe(true);
  });

  it("识别自动结束：onend 无待处理 stop → 推送 idle + 转写文本", async () => {
    installFake();
    const { v, updates } = createWithListener();
    await v.start();
    FakeSR.last!.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: "合成短句" } }],
    });
    FakeSR.last!.onend?.(); // 自动结束，无 pendingResolve
    expect(
      updates.some((u) => u.state === "idle" && u.transcript === "合成短句"),
    ).toBe(true);
    // 自动结束后再次 stop 不悬挂（文本已清空，避免二次投递）。
    expect((await v.stop()).value).toBe("");
  });

  it("取消：abort 使待处理 stop 以 cancelled 结束并推送 idle", async () => {
    installFake();
    const { v, updates } = createWithListener();
    await v.start();
    const p = v.stop(); // 挂起，等待 onend
    v.abort();
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.code).toBe("cancelled");
    expect(updates.some((u) => u.state === "idle")).toBe(true);
  });

  it("再次启动：自动结束后可重新 start，旧 rec 不残留", async () => {
    installFake();
    const { v } = createWithListener();
    await v.start();
    const first = FakeSR.last;
    FakeSR.last!.onend?.(); // 自动结束
    await v.start();
    expect(FakeSR.last).toBeTruthy();
    expect(FakeSR.last).not.toBe(first);
  });
});
