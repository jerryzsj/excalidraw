import { execFile } from "node:child_process";
import { createServer } from "node:http";

import { openMcp } from "../../../scripts/t1-mcp-test-client.mjs";
import { handleLine } from "../../../scripts/t1.mjs";
import { connectCanvas } from "../../canvas-gateway/transport/client";
import { createCanvasRelay } from "../../canvas-gateway/transport/plugin";

import type { AddressInfo } from "node:net";

const runClient = (port: number, input: string) =>
  new Promise<string>((resolve, reject) => {
    const client = execFile(
      process.execPath,
      ["scripts/t1.mjs", "--port", String(port)],
      { windowsHide: true, timeout: 4000 },
      (error, stdout) => {
        if (error && !stdout) {
          reject(error);
        } else {
          resolve(stdout);
        }
      },
    );
    client.stdin!.end(input);
  });

const sendCommand = async (port: number, input: unknown) =>
  JSON.parse(await runClient(port, JSON.stringify(input)));

const endpoint = async (timeout = 2500) => {
  const relay = createCanvasRelay(timeout);
  const server = createServer((req, res) => {
    void relay(req, res, () => res.end("untouched"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const url = `${origin}/__t1`;
  const headers = { "sec-fetch-site": "same-origin", origin };
  const subscribe = async () => {
    const events = await fetch(`${url}/events`, { headers });
    expect(events.ok).toBe(true);
    const reader = events.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain(
      ": connected",
    );
    return async () => {
      const data = decoder.decode((await reader.read()).value);
      return JSON.parse(data.slice("data: ".length));
    };
  };
  const acknowledge = (id: string, response: unknown) =>
    fetch(`${url}/result`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ id, response }),
    });
  return { port, url, subscribe, acknowledge };
};

const read = { command: "canvas.read" };
const success = { ok: true, elements: [{ id: "A", text: "白板" }] };

describe("T1 loopback relay", () => {
  it("forwards the CLI JSON once to the only editor and correlates its reply", async () => {
    const { port, subscribe, acknowledge } = await endpoint();
    const receive = await subscribe();
    const response = sendCommand(port, read);
    const delivery = await receive();
    expect(delivery.request).toEqual(read);
    expect(await sendCommand(port, read)).toMatchObject({ code: "BUSY" });
    expect((await acknowledge("wrong", success)).status).toBe(409);
    expect((await acknowledge(delivery.id, success)).ok).toBe(true);
    expect(await response).toEqual(success);
    expect((await acknowledge(delivery.id, success)).status).toBe(409);
  });

  it("denies absent or ambiguous targets, foreign origins and write authority commands", async () => {
    const { port, url, subscribe } = await endpoint();
    expect(await sendCommand(port, read)).toMatchObject({ code: "NOT_READY" });
    expect(
      (
        await fetch(`${url}/events`, {
          headers: { origin: "https://foreign.invalid" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${url}/command`, {
          method: "POST",
          body: JSON.stringify(read),
          headers: {
            "Content-Type": "application/json",
            "X-T1-Client": "cli",
            origin: "https://foreign.invalid",
          },
        })
      ).status,
    ).toBe(403);
    await subscribe();
    expect(
      await sendCommand(port, { command: "canvas.takeOwnership" }),
    ).toMatchObject({ code: "INVALID_REQUEST" });
    await subscribe();
    expect(await sendCommand(port, { command: "canvas.apply" })).toMatchObject({
      code: "MULTIPLE_EDITORS",
    });
  });

  it("reports a lost acknowledgement and allows a fresh read after a late result", async () => {
    const { port, subscribe, acknowledge } = await endpoint(75);
    const receive = await subscribe();
    const response = sendCommand(port, { command: "canvas.apply" });
    const { id } = await receive();
    expect(await response).toMatchObject({ ok: false, code: "RESULT_UNKNOWN" });
    expect((await acknowledge(id, success)).status).toBe(409);
    const reread = sendCommand(port, read);
    const next = await receive();
    expect(next.request).toEqual(read);
    expect(next.id).not.toBe(id);
    expect((await acknowledge(next.id, success)).ok).toBe(true);
    expect(await reread).toEqual(success);
  });

  it("routes a real stdio MCP call through the exact same endpoint", async () => {
    const { port, subscribe, acknowledge } = await endpoint();
    const receive = await subscribe();
    const client = await openMcp({ after: onTestFinished }, port, "2025-06-18");
    const result = client.call(1, "canvas.read", {});
    const delivery = await receive();
    expect(delivery.request).toEqual(read);
    await acknowledge(delivery.id, success);
    expect(await result).toEqual(success);
    await client.close();
  });
});

it("uses the mounted document's transport and never dispatches expired deliveries", async () => {
  const source = { close: vi.fn(), onmessage: vi.fn() };
  const owner = {
    get top() {
      return this;
    },
    EventSource: vi.fn(() => source),
    fetch: vi.fn().mockResolvedValue({}),
    location: { hostname: "127.0.0.1" },
  };
  const container = {
    ownerDocument: { defaultView: owner },
  } as unknown as HTMLElement;
  const dispatch = vi.fn().mockResolvedValue(success);
  const stop = connectCanvas(container, dispatch);
  const delivery = (deadline: number) =>
    source.onmessage({
      data: JSON.stringify({ id: "1", deadline, request: read }),
    });
  await delivery(0);
  expect(dispatch).not.toHaveBeenCalled();
  await delivery(Date.now() + 1000);
  expect(dispatch).toHaveBeenCalledWith(read);
  expect(owner.fetch).toHaveBeenCalledWith(
    "/__t1/result",
    expect.objectContaining({
      body: JSON.stringify({ id: "1", response: success }),
    }),
  );
  stop();
  await delivery(Date.now() + 1000);
  expect(source.close).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("MCP exposes exactly three commands, forwards refusal and rejects overrides", async () => {
  const dispatch = vi
    .fn()
    .mockResolvedValue({ ok: false, code: "WRITE_DENIED" });
  const session = {};
  let id = 0;
  const rpc = (method: string, params = {}) =>
    handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      dispatch,
      session,
    );
  expect(await rpc("tools/list")).toMatchObject({ error: { code: -32002 } });
  expect(
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t1-test", version: "1" },
    }),
  ).toMatchObject({
    result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
  });
  expect(
    await handleLine(
      '{"jsonrpc":"2.0","method":"notifications/initialized"}',
      dispatch,
      session,
    ),
  ).toBeUndefined();
  expect(await rpc("tools/list")).toMatchObject({
    result: {
      tools: [
        { name: "canvas.read" },
        { name: "canvas.getElements" },
        { name: "canvas.apply" },
      ],
    },
  });
  expect(
    await rpc("tools/call", {
      name: "canvas.read",
      arguments: { command: "canvas.apply" },
    }),
  ).toMatchObject({ error: { code: -32602 } });
  const args = {
    requestId: "r",
    turnId: "t",
    baseRevision: "a",
    operations: [{ op: "delete", id: "A" }],
  };
  expect(
    await rpc("tools/call", { name: "canvas.apply", arguments: args }),
  ).toMatchObject({ result: { isError: true } });
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith({ ...args, command: "canvas.apply" });
});
