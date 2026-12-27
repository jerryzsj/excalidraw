import { localVoice } from "./voice";

import type { VoiceAdapter } from "./voice";

const endpoint = "/__t2/speech";

// Select the offline Windows recognizer only on the explicit loopback host.
// A browser fallback must itself support on-device, no-download recognition.
export const dictate: VoiceAdapter = (ownerWindow, events) => {
  const win = ownerWindow as Window & typeof globalThis;
  if (
    win.location.hostname !== "127.0.0.1" ||
    win.top !== win ||
    !win.AudioWorkletNode
  ) {
    return localVoice(win, events);
  }
  const controller = new win.AbortController();
  const options = {
    signal: controller.signal,
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: { "X-T2-Speech": "local" },
  } as const;
  let media: MediaStream | undefined;
  let context: AudioContext | undefined;
  let recorder: AudioWorkletNode | undefined;
  let fallback: ReturnType<VoiceAdapter> | undefined;
  let timer: number | undefined;
  const close = () => {
    win.clearTimeout(timer);
    media?.getTracks().forEach((track) => track.stop());
    media = undefined;
    recorder?.disconnect();
    recorder?.port.close();
    recorder = undefined;
    void context?.close();
    context = undefined;
  };
  const fail = (reason: string) => {
    if (!controller.signal.aborted) {
      controller.abort();
      close();
      events.error(reason);
    }
  };
  const transcribe = async (audio: ArrayBuffer) => {
    close();
    if (controller.signal.aborted) {
      return;
    }
    if (audio.byteLength < 3200) {
      fail("录音太短，请说完后再停止。");
      return;
    }
    events.phase("finishing");
    timer = win.setTimeout(() => fail("本地转写超时，请重试。"), 45000);
    try {
      const response = await win.fetch(endpoint, {
        ...options,
        method: "POST",
        headers: {
          ...options.headers,
          "Content-Type": "application/octet-stream",
        },
        body: audio,
      });
      if (!response.ok) {
        throw new Error();
      }
      const result = await response.json();
      if (!controller.signal.aborted) {
        win.clearTimeout(timer);
        events.complete(typeof result.text === "string" ? result.text : "");
      }
    } catch {
      fail("本地语音识别失败，请重试或使用文字输入。");
    }
  };

  const start = async () => {
    let available = false;
    try {
      const response = await win.fetch(endpoint, options);
      available = response.ok && (await response.json()).available === true;
    } catch {
      // The T1-only launcher has no speech service.
    }
    if (controller.signal.aborted) {
      return;
    }
    if (!available) {
      fallback = localVoice(win, events);
      return;
    }
    events.phase("requesting");
    const stream = await win.navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      },
    });
    if (controller.signal.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    media = stream;
    events.phase("starting");
    const ctx = new win.AudioContext({ sampleRate: 16000 });
    context = ctx;
    await ctx.audioWorklet.addModule(
      new win.URL("./pcm.worklet.js", import.meta.url).href,
    );
    if (controller.signal.aborted) {
      return;
    }
    recorder = new win.AudioWorkletNode(ctx, "t2-local-dictation");
    recorder.port.onmessage = (event) => void transcribe(event.data);
    recorder.onprocessorerror = () => fail("录音中断，请重试。");
    stream.getAudioTracks()[0].onended = () => fail("麦克风连接已断开。");
    ctx
      .createMediaStreamSource(stream)
      .connect(recorder)
      .connect(ctx.destination);
    await ctx.resume();
    if (controller.signal.aborted) {
      return;
    }
    events.phase("listening");
    events.interim("在此电脑上识别，最长 30 秒");
    timer = win.setTimeout(() => fail("录音超时，请重试。"), 32000);
  };

  void start().catch((error) =>
    fail(
      error?.name === "NotAllowedError"
        ? "麦克风权限被拒绝，请允许访问或使用文字输入。"
        : "麦克风不可用，请检查设备或使用文字输入。",
    ),
  );
  return {
    stop: () => {
      fallback?.stop();
      if (recorder) {
        // Don't keep a live track until the recording limit if the worklet stalls.
        win.clearTimeout(timer);
        timer = win.setTimeout(
          () => fail("停止录音超时，已释放麦克风。"),
          2500,
        );
        recorder.port.postMessage("stop");
      }
    },
    cancel: () => {
      controller.abort();
      fallback?.cancel();
      close();
    },
  };
};
