import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// Do not transform this path into a browser asset URL in Vitest.
const script = join(dirname(fileURLToPath(import.meta.url)), "t1.mjs");
export const rpc = (id, method = "ping", params) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
});
export const initialize = (protocolVersion, id = 0) =>
  rpc(id, "initialize", {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: "t1-regression", version: "1" },
  });
export const notice = rpc(undefined, "notifications/progress", {
  progressToken: "p",
  progress: 1,
});
export const tool = (id, name, args) =>
  rpc(id, "tools/call", { name, arguments: args });

export function check(reply, id, errorCode) {
  assert.ok(reply && !Array.isArray(reply), JSON.stringify(reply));
  assert.equal(reply.jsonrpc, "2.0");
  assert.equal(reply.id, id);
  if (errorCode !== undefined) {
    assert.equal(reply.error?.code, errorCode, JSON.stringify(reply));
    assert.ok(!("result" in reply));
  } else {
    assert.ok(!("error" in reply));
    assert.ok("result" in reply);
  }
  return reply.result;
}

// Drive a real stdio child, one handshake step at a time. No server imports.
export async function openMcp(
  t,
  port,
  version,
  beforeInitialize = undefined,
  beforeReady = undefined,
) {
  const child = spawn(
    process.execPath,
    [script, "--port", String(port), "mcp"],
    {
      windowsHide: true,
      timeout: 120000,
    },
  );
  const closed = once(child, "close");
  t.after(() => {
    if (!child.stdin.writableEnded) {
      child.stdin.end();
    }
  });
  const output = createInterface({ input: child.stdout });
  const lines = output[Symbol.asyncIterator]();
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text) => {
    stderr += text;
  });
  const send = (msg) => {
    child.stdin.write(
      `${typeof msg === "string" ? msg : JSON.stringify(msg)}\n`,
    );
  };
  const receive = async () => {
    const line = await lines.next();
    assert.ok(!line.done, `Unexpected MCP EOF: ${stderr}`);
    return JSON.parse(line.value);
  };
  const exchange = (msg) => {
    send(msg);
    return receive();
  };
  const call = async (id, name, args) => {
    const result = check(await exchange(tool(id, name, args)), id);
    const data = JSON.parse(result.content[0].text);
    assert.equal(result.isError, !data.ok);
    return data;
  };
  const close = async () => {
    child.stdin.end();
    const extra = await lines.next();
    const [status, signal] = await closed;
    assert.equal(stderr, "");
    assert.equal(signal, null);
    assert.equal(status, 0);
    assert.ok(extra.done, `Unexpected extra output: ${extra.value}`);
  };
  const request = initialize(version);
  await beforeInitialize?.({ send, receive, exchange, request });
  const hello = check(await exchange(request), 0);
  assert.equal(
    hello.protocolVersion,
    version === "unknown" ? "2025-11-25" : version,
  );
  assert.deepEqual(hello.capabilities, { tools: {} });
  assert.equal(hello.serverInfo.name, "t1-canvas");
  const initialized = rpc(undefined, "notifications/initialized");
  await beforeReady?.({ send, receive, exchange, initialized });
  send(initialized);
  const { tools } = check(await exchange(rpc("list", "tools/list")), "list");
  assert.deepEqual(tools.map(({ name }) => name).sort(), [
    "canvas.apply",
    "canvas.getElements",
    "canvas.read",
  ]);
  return { send, receive, exchange, call, close, tools };
}
