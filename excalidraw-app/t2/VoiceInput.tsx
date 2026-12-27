import { useLayoutEffect, useRef, useState } from "react";

import {
  microphoneIcon,
  microphoneMutedIcon,
  stop,
} from "@excalidraw/excalidraw/components/icons";

import { dictate } from "./dictation";

import "./voice.scss";

import type { VoiceAdapter, VoicePhase } from "./voice";

const labels = {
  checking: "正在检查本地语音识别…",
  requesting: "正在请求麦克风权限…",
  starting: "麦克风已启用，正在准备…",
  listening: "麦克风录音中，停止后提交",
  stopping: "正在停止，麦克风仍在使用",
  finishing: "正在转写…",
};

type Props = {
  onPrompt: (text: string) => void;
  disabled: boolean;
  sessionKey: string;
  adapter?: VoiceAdapter;
};

type Session = { controls?: ReturnType<VoiceAdapter> };

export const VoiceInput = ({
  onPrompt,
  disabled,
  sessionKey,
  adapter = dictate,
}: Props) => {
  const [phase, setPhase] = useState<
    VoicePhase | "stopping" | "idle" | "error"
  >("idle");
  const [text, setText] = useState("");
  const session = useRef<Session | null>(null);

  useLayoutEffect(() => {
    setPhase("idle");
    setText("");
    return () => {
      const previous = session.current;
      session.current = null;
      previous?.controls?.cancel();
    };
  }, [sessionKey, disabled, adapter]);

  const dismiss = () => {
    const previous = session.current;
    session.current = null;
    previous?.controls?.cancel();
    setPhase("idle");
    setText("");
  };

  const listen = (button: HTMLButtonElement) => {
    const ownerWindow = button.ownerDocument.defaultView;
    if (session.current || disabled || !ownerWindow) {
      return;
    }
    const current: Session = {};
    session.current = current;
    setText("");
    setPhase("checking");
    const error = (message: string) => {
      if (session.current === current) {
        session.current = null;
        setText(message);
        setPhase("error");
      }
    };
    current.controls = adapter(ownerWindow, {
      phase: (next) => session.current === current && setPhase(next),
      interim: (value) => session.current === current && setText(value),
      complete: (value) => {
        if (session.current !== current) {
          return;
        }
        const prompt = value.trim();
        if (!prompt) {
          error("未识别到有效语音，请重试。");
          return;
        }
        session.current = null;
        setPhase("idle");
        setText("");
        onPrompt(prompt);
      },
      error,
    });
  };

  const listening = phase === "listening";
  const activeMic = listening || phase === "starting" || phase === "stopping";
  const busy = phase !== "idle" && phase !== "error";
  const label = listening
    ? "停止并提交语音"
    : activeMic
    ? labels[phase]
    : "语音输入";

  return (
    <div
      className="t2-voice"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          dismiss();
        }
      }}
    >
      <button
        type="button"
        className="t2-voice__mic"
        aria-label={label}
        aria-pressed={activeMic}
        title={activeMic ? label : "语音输入（仅本地识别）"}
        disabled={disabled || (busy && !listening)}
        onClick={(event) => {
          if (listening) {
            // The capture adapter confirms audio end after the worklet
            // flushes and the live tracks stop, or via the browser's audioend.
            setPhase("stopping");
            session.current?.controls?.stop();
          } else {
            listen(event.currentTarget);
          }
        }}
      >
        {activeMic
          ? stop
          : phase === "error"
          ? microphoneMutedIcon
          : microphoneIcon}
      </button>
      {phase !== "idle" && (
        <div className="t2-voice__bubble">
          <div role="status">
            {phase !== "error" && <strong>{labels[phase]}</strong>}
            {text && <span>{text}</span>}
          </div>
          <button
            type="button"
            aria-label={busy ? "取消语音输入" : "关闭语音提示"}
            onClick={dismiss}
          >
            {busy ? "取消" : "关闭"}
          </button>
        </div>
      )}
    </div>
  );
};
