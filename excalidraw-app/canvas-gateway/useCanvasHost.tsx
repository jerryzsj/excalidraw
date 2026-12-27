import { randomId } from "@excalidraw/common";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { ExcalidrawProps } from "@excalidraw/excalidraw/types";

import { createCanvasGateway } from "./gateway";
import { validId } from "./contracts";

import type { CanvasAccess, CanvasResult } from "./contracts";

type Connect = (
  container: HTMLElement,
  dispatch: (request: unknown) => Promise<CanvasResult>,
) => () => void;

/** Only the trusted host (T3) gets setAccess. Each grant invalidates old plans. */
export const useCanvasHost = (enabled: boolean, connect?: Connect) => {
  const [access, setActive] = useState<CanvasAccess>(() => ({
    mode: "human",
    turnId: "local-human",
    sceneId: "local",
  }));
  const active = useRef<CanvasAccess | null>(null);
  const container = useRef<HTMLElement | null>(null);
  const editor = useRef<ReturnType<typeof createCanvasGateway> | null>(null);
  const disconnect = useRef<(() => void) | null>(null);
  const pending = useRef(false);
  const [ready, setReady] = useState(false);

  // Do not grant access before React commits the input lock to Excalidraw.
  useLayoutEffect(() => {
    active.current = enabled && ready ? access : null;
  }, [enabled, ready, access]);

  const dispatch = useCallback(
    async (request: unknown): Promise<CanvasResult> =>
      editor.current
        ? editor.current.dispatch(request)
        : { ok: false, code: "NOT_READY", message: "Editor is not mounted" },
    [],
  );

  const onMount: NonNullable<ExcalidrawProps["onMount"]> = useCallback(
    (event) => {
      container.current = event.container;
    },
    [],
  );

  const onInitialize: NonNullable<ExcalidrawProps["onInitialize"]> =
    useCallback(
      (api) => {
        const node = container.current;
        if (!node) {
          return;
        }
        editor.current = createCanvasGateway(api, node, () =>
          pending.current ? null : active.current,
        );
        disconnect.current = connect?.(node, dispatch) ?? null;
        setReady(true);
      },
      [connect, dispatch],
    );

  const onUnmount = useCallback(() => {
    active.current = null;
    pending.current = false;
    disconnect.current?.();
    disconnect.current = null;
    editor.current?.dispose();
    editor.current = null;
    container.current = null;
    setReady(false);
  }, []);

  const onPendingUserInputChange = useCallback((busy: boolean) => {
    pending.current = busy;
  }, []);

  const setAccess = useCallback((next: CanvasAccess) => {
    if (
      !active.current ||
      !editor.current ||
      pending.current ||
      !editor.current.canHandoff() ||
      !validId(next.sceneId) ||
      !validId(next.turnId) ||
      !["human", "ai", "history"].includes(next.mode)
    ) {
      return false;
    }
    active.current = null;
    editor.current.invalidate();
    setActive({ mode: next.mode, turnId: next.turnId, sceneId: next.sceneId });
    return true;
  }, []);

  const editorProps: ExcalidrawProps = enabled
    ? {
        onMount,
        onInitialize,
        onUnmount,
        onPendingUserInputChange,
        interaction:
          access.mode === "human" ? true : { enabled: { navigation: true } },
        aiEnabled: false,
      }
    : {};
  return { editorProps, dispatch, access, setAccess, ready };
};

/** Local acceptance control, replaced by T3's turn coordinator in the product. */
export const LocalCanvasAccess = ({
  host,
}: {
  host: ReturnType<typeof useCanvasHost>;
}) => {
  const [busy, setBusy] = useState(false);
  return (
    <div
      role="group"
      aria-label="T1 local write access"
      style={{
        position: "absolute",
        bottom: 16,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 5,
        display: "flex",
        alignItems: "center",
        gap: 4,
        padding: 5,
        borderRadius: 10,
        font: "13px system-ui",
        background: "#fff",
        color: "#343a40",
        boxShadow: "0 2px 12px #0002",
      }}
    >
      <span style={{ padding: "0 6px" }}>T1 本地写权</span>
      {(["human", "ai", "history"] as const).map((mode) => {
        const selected = host.access.mode === mode;
        return (
          <button
            key={mode}
            type="button"
            disabled={!host.ready || selected}
            aria-pressed={selected}
            style={{
              padding: "5px 10px",
              cursor: selected ? "default" : "pointer",
              border: 0,
              borderRadius: 6,
              background: selected ? "#364fc7" : "#f1f3f5",
              color: selected ? "white" : "#343a40",
            }}
            onClick={() =>
              setBusy(
                !host.setAccess({ ...host.access, turnId: randomId(), mode }),
              )
            }
          >
            {{ human: "人工", ai: "AI", history: "只读" }[mode]}
          </button>
        );
      })}
      {busy && <span role="status">请结束当前操作后重试</span>}
    </div>
  );
};
