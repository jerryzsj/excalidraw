/** The transport has no access to the editor API or the write authority. */
export const connectCanvas = (
  container: HTMLElement,
  dispatch: (request: unknown) => Promise<unknown>,
): (() => void) => {
  const owner = container.ownerDocument.defaultView;
  if (
    !owner ||
    owner.location.hostname !== "127.0.0.1" ||
    owner.top !== owner
  ) {
    return () => {};
  }
  const events = new owner.EventSource("/__t1/events");
  let connected = true;
  events.onmessage = async ({ data }) => {
    const { id, deadline, request } = JSON.parse(data);
    if (!connected || Date.now() >= deadline) {
      return;
    }
    let response;
    try {
      response = await dispatch(request);
    } catch {
      response = {
        ok: false,
        code: "RESULT_UNKNOWN",
        message: "Canvas command failed. Read the scene before retrying.",
      };
    }
    if (connected) {
      // No retries. The relay reports an unknown outcome on missing replies.
      await owner
        .fetch("/__t1/result", {
          method: "POST",
          credentials: "omit",
          mode: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, response }),
        })
        .catch(() => {});
    }
  };
  return () => {
    connected = false;
    events.close();
  };
};
