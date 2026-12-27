// T2 界面外壳：把 Chat / 语音 / 批注 / 历史拼装为覆盖在画布之上的宿主 UI。
// 不 import Excalidraw，可在 jsdom 中测试。

import { useMagic } from "./runtime";
import {
  AnnotationBar,
  ChatPanel,
  HistoryPanel,
  MicButton,
  Notices,
  StatusBar,
} from "./components";

import type { T2Adapters } from "./contracts";

export function MagicShell({ adapters }: { adapters: T2Adapters }) {
  const runtime = useMagic(adapters);

  return (
    <div className="magic-shell" data-testid="magic-shell">
      <div className="magic-shell__top">
        <StatusBar runtime={runtime} />
        <AnnotationBar runtime={runtime} />
      </div>
      <div className="magic-shell__side">
        <ChatPanel runtime={runtime} />
        <MicButton runtime={runtime} />
      </div>
      <div className="magic-shell__history">
        <HistoryPanel runtime={runtime} />
      </div>
      <Notices runtime={runtime} />
    </div>
  );
}
