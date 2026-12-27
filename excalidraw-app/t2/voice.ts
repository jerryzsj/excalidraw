export type VoicePhase =
  | "checking"
  | "requesting"
  | "starting"
  | "listening"
  | "finishing";

export type VoiceEvents = {
  phase: (phase: VoicePhase) => void;
  interim: (text: string) => void;
  complete: (text: string) => void;
  error: (message: string) => void;
};

export type VoiceAdapter = (
  ownerWindow: Window,
  events: VoiceEvents,
) => { stop: () => void; cancel: () => void };

// The DOM declarations include results but not the device-only recognizer.
type Recognition = {
  lang: string;
  processLocally: boolean;
  interimResults: boolean;
  onstart: () => void;
  onaudioend: () => void;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onend: () => void;
  onerror: (event: { error: string }) => void;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type RecognitionConstructor = {
  new (): Recognition;
  available?: (options: {
    langs: string[];
    processLocally: true;
  }) => Promise<string>;
};

const unavailable = "此设备暂不支持中文本地语音识别，请使用文字输入。";

const recognitionError = (code: string) => {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
    case "NotAllowedError":
      return "麦克风权限被拒绝，请允许访问或使用文字输入。";
    case "audio-capture":
      return "麦克风不可用，请检查设备或使用文字输入。";
    case "no-speech":
      return "没有听到语音，请重试。";
    default:
      return "本地语音识别失败，请重试或使用文字输入。";
  }
};

/** Do not use the browser's default, potentially remote, speech service. */
export const localVoice: VoiceAdapter = (ownerWindow, events) => {
  const host = ownerWindow as Window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  const Recognizer = host.SpeechRecognition ?? host.webkitSpeechRecognition;
  let active = true;
  let recognition: Recognition | undefined;
  let transcript = "";

  const fail = (message: string) => {
    if (active) {
      active = false;
      events.error(message);
    }
  };

  const start = async () => {
    if (!Recognizer?.available) {
      return fail(unavailable);
    }
    const lang = "zh-CN";
    const status = await Recognizer.available({
      langs: [lang],
      processLocally: true,
    });
    if (!active) {
      return;
    }
    if (status !== "available") {
      return fail(unavailable);
    }
    const engine = new Recognizer();
    if (!("processLocally" in engine)) {
      return fail(unavailable);
    }
    engine.processLocally = true;
    if (!engine.processLocally) {
      return fail(unavailable);
    }
    engine.lang = lang;
    engine.interimResults = true;
    engine.onstart = () => active && events.phase("listening");
    engine.onaudioend = () => active && events.phase("finishing");
    engine.onresult = ({ results }) => {
      if (!active) {
        return;
      }
      // Each event carries the full list. Appending would duplicate revisions.
      const parts = Array.from(results);
      const text = (part: SpeechRecognitionResult) => part[0]?.transcript ?? "";
      transcript = parts
        .filter((part) => part.isFinal)
        .map(text)
        .join("");
      events.interim(parts.map(text).join(""));
    };
    engine.onerror = ({ error }) => fail(recognitionError(error));
    engine.onend = () => {
      if (active) {
        active = false;
        events.complete(transcript);
      }
    };
    recognition = engine;
    events.phase("requesting");
    engine.start();
  };

  void start().catch((error) => fail(recognitionError(error?.name)));
  return {
    stop: () => recognition?.stop(),
    cancel: () => {
      active = false;
      recognition?.abort();
    },
  };
};
