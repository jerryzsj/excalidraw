// 真实浏览器语音转写（Web Speech API）。
// 音频来源：麦克风实时输入（不读取任何本地音频文件或私人凭据）。
// 识别路径：浏览器 SpeechRecognition → 浏览器/系统内置识别后端（通常为厂商云服务，需要网络）。
// 因此本能力不是"离线"；接入 UI 时已通过 voice.reason 明确提示可能经浏览器/服务商处理。

import type { MicUpdate, Result, VoiceTranscriber } from "./contracts";

interface SpeechRecognitionResultItem {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultItem>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = globalThis as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function createBrowserSpeechTranscriber(): VoiceTranscriber {
  const listeners = new Set<(u: MicUpdate) => void>();
  const emit = (u: MicUpdate) => listeners.forEach((cb) => cb(u));

  const Ctor = getSpeechRecognitionCtor();

  if (!Ctor) {
    return {
      status: "unavailable",
      reason: "当前环境不支持浏览器语音识别（SpeechRecognition）",
      start: async () => ({
        ok: false,
        code: "unsupported",
        error: "浏览器不支持语音识别",
      }),
      stop: async () => ({
        ok: false,
        code: "unsupported",
        error: "浏览器不支持语音识别",
      }),
      abort: () => {},
      subscribe: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };
  }

  let rec: SpeechRecognitionLike | null = null;
  let finalTranscript = "";
  let pendingResolve: ((r: Result<string>) => void) | null = null;
  let active = false; // 是否处于一次识别会话中

  const finish = (r: Result<string>) => {
    if (pendingResolve) {
      pendingResolve(r);
      pendingResolve = null;
    }
  };

  return {
    status: "available",
    reason:
      "浏览器原生语音识别；识别后端可能由浏览器/系统或服务商云端处理（非离线），需网络",
    subscribe: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    start: async () => {
      return new Promise<Result>((resolve) => {
        try {
          rec = new Ctor();
          rec.lang = "zh-CN";
          rec.interimResults = false;
          rec.continuous = false;
          finalTranscript = "";
          active = true;
          rec.onresult = (event) => {
            for (let i = event.resultIndex; i < event.results.length; i++) {
              const r = event.results[i];
              if (r.isFinal) {
                finalTranscript += r[0].transcript;
              }
            }
          };
          rec.onerror = (e) => {
            const code =
              e.error === "not-allowed" || e.error === "service-not-allowed"
                ? "denied"
                : "error";
            active = false;
            rec = null;
            emit({ state: code === "denied" ? "denied" : "error" });
            finish({ ok: false, code, error: e.error });
          };
          rec.onend = () => {
            if (!active) {
              return; // 已由 error/abort 处理
            }
            active = false;
            rec = null;
            if (pendingResolve) {
              finish({ ok: true, value: finalTranscript.trim() });
            } else {
              // 识别自动结束：推送 idle 并携带已识别文本；随后清空避免二次投递。
              emit({ state: "idle", transcript: finalTranscript.trim() });
              finalTranscript = "";
            }
          };
          rec.start();
          emit({ state: "listening" });
          resolve({ ok: true });
        } catch (err) {
          active = false;
          rec = null;
          resolve({ ok: false, code: "error", error: String(err) });
        }
      });
    },
    stop: async () => {
      return new Promise<Result<string>>((resolve) => {
        if (!active || !rec) {
          // 已结束 / 无活动识别：直接返回已累积文本，避免悬挂。
          resolve({ ok: true, value: finalTranscript.trim() });
          return;
        }
        pendingResolve = resolve;
        try {
          rec.stop(); // 触发 onend → finish
        } catch {
          pendingResolve = null;
          active = false;
          rec = null;
          resolve({ ok: false, error: "停止失败" });
        }
      });
    },
    abort: () => {
      try {
        rec?.abort();
      } catch {
        // 忽略
      }
      active = false;
      rec = null;
      finish({ ok: false, code: "cancelled", error: "已取消" });
      emit({ state: "idle" });
    },
  };
}
