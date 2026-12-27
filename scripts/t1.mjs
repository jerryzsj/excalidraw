#!/usr/bin/env node
// node scripts/t1.mjs [--port 3000] [read|mcp]
// With no command, provide one canvas command as a JSON object on stdin.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { acceptsInput, isObject, tools } from "./t1-mcp-schema.mjs";

const errorResult = (code, message) => ({ ok: false, code, message });
export const sendCommand = async (port, request) => {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/__t1/command`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", "X-T1-Client": "cli" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(10000),
    });
    const result = await reply.json();
    if (typeof result?.ok === "boolean") {
      return result;
    }
  } catch {
    // A failure to read a reply is not evidence that no edit took place.
  }
  return errorResult(
    "RESULT_UNKNOWN",
    "No T1 response. Check the local port and read the scene before retrying.",
  );
};

const batchVersion = "2025-03-26";
const versions = ["2025-11-25", "2025-06-18", batchVersion, "2024-11-05"];
const rpcError = (id, code, message) => ({
  jsonrpc: "2.0",
  ...(id === undefined ? {} : { id }),
  error: { code, message },
});
const optional = (value, valid) => value === undefined || valid(value);
const isString = (value) => typeof value === "string";
const isToken = (value) => isString(value) || Number.isInteger(value);
// November explicitly allows an omitted id. Before negotiation and on older
// revisions use the JSON-RPC 2.0 fallback when there is no usable request id.
const unknownId = (session) =>
  session.version === "2025-11-25" ? undefined : null;
const invalidRequest = (session, id) =>
  rpcError(isToken(id) ? id : unknownId(session), -32600, "Invalid Request");

const metaLabel = /^[a-zA-Z](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/;
const metaName = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?)?$/;
const validMetaKey = (key) => {
  const slash = key.indexOf("/");
  return (
    metaName.test(key.slice(slash + 1)) &&
    (slash < 0 ||
      key
        .slice(0, slash)
        .split(".")
        .every((label) => metaLabel.test(label)))
  );
};
// Notifications have an open metadata dictionary. Only requests can ask for
// progress. Unknown extension values stay opaque and never enter tool inputs.
const validParams = (params, version, notification = false) => {
  if (params === undefined) {
    return true;
  }
  if (!isObject(params)) {
    return false;
  }
  const meta = params._meta;
  if (meta === undefined) {
    return true;
  }
  return (
    isObject(meta) &&
    (notification || optional(meta.progressToken, isToken)) &&
    (!version ||
      version < "2025-06-18" ||
      Object.keys(meta).every(validMetaKey))
  );
};
const validIcon = (icon) =>
  isObject(icon) &&
  isString(icon.src) &&
  optional(icon.mimeType, isString) &&
  optional(
    icon.sizes,
    (sizes) => Array.isArray(sizes) && sizes.every(isString),
  ) &&
  optional(icon.theme, (theme) => theme === "light" || theme === "dark");

// Client capabilities are extensible. Check the fields defined by this
// revision without rejecting extensions or advertising support for them.
const validCapabilities = (caps, version) => {
  if (!isObject(caps)) {
    return false;
  }
  const { experimental, roots, sampling, elicitation, tasks } = caps;
  if (
    !optional(
      experimental,
      (value) => isObject(value) && Object.values(value).every(isObject),
    ) ||
    !optional(roots, isObject) ||
    !optional(roots?.listChanged, (value) => typeof value === "boolean") ||
    !optional(sampling, isObject) ||
    (version >= "2025-06-18" && !optional(elicitation, isObject))
  ) {
    return false;
  }
  return (
    version !== "2025-11-25" ||
    [
      sampling?.tools,
      sampling?.context,
      elicitation?.form,
      elicitation?.url,
      tasks,
      tasks?.list,
      tasks?.cancel,
      tasks?.requests,
      tasks?.requests?.sampling,
      tasks?.requests?.sampling?.createMessage,
      tasks?.requests?.elicitation,
      tasks?.requests?.elicitation?.create,
    ].every((field) => optional(field, isObject))
  );
};

const validClient = (client, version) =>
  isObject(client) &&
  isString(client.name) &&
  isString(client.version) &&
  (version < "2025-06-18" || optional(client.title, isString)) &&
  (version !== "2025-11-25" ||
    (optional(client.description, isString) &&
      optional(client.websiteUrl, isString) &&
      optional(
        client.icons,
        (icons) => Array.isArray(icons) && icons.every(validIcon),
      )));

const handleMessage = async (msg, dispatch, session, batched) => {
  if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return invalidRequest(session, msg?.id);
  }
  const { id, method, params } = msg;
  if (id === undefined) {
    if (
      method === "notifications/initialized" &&
      session.version &&
      validParams(params, session.version, true)
    ) {
      session.ready = true;
    }
    return; // Never send a reply or dispatch a tool for a notification.
  }
  if (!isToken(id)) {
    return invalidRequest(session);
  }
  if (method === "initialize" && (batched || session.version)) {
    return invalidRequest(session, id);
  }
  const version =
    method === "initialize"
      ? versions.includes(params?.protocolVersion)
        ? params.protocolVersion
        : versions[0]
      : session.version;
  if (!validParams(params, version)) {
    return rpcError(id, -32602, "Invalid params");
  }
  if (!session.ready && (method === "tools/list" || method === "tools/call")) {
    return rpcError(
      id,
      -32002,
      "Complete MCP initialization before using tools",
    );
  }
  const reply = { jsonrpc: "2.0", id };
  switch (method) {
    case "initialize": {
      if (
        !isString(params?.protocolVersion) ||
        !params.protocolVersion ||
        !validClient(params.clientInfo, version) ||
        !validCapabilities(params.capabilities, version)
      ) {
        return rpcError(
          id,
          -32602,
          "Invalid protocolVersion, clientInfo or capabilities",
        );
      }
      session.version = version;
      return {
        ...reply,
        result: {
          protocolVersion: session.version,
          capabilities: { tools: {} },
          serverInfo: { name: "t1-canvas", version: "1.0.0" },
        },
      };
    }
    case "ping":
      return { ...reply, result: {} };
    case "tools/list":
      // This server returns its complete tool set and never issues a cursor.
      if (params?.cursor !== undefined) {
        return rpcError(
          id,
          -32602,
          "Invalid cursor: tools/list has a single page",
        );
      }
      return { ...reply, result: { tools } };
    case "tools/call": {
      const { name, arguments: args = {} } = params ?? {};
      if (!tools.some((tool) => tool.name === name) || !isObject(args)) {
        return rpcError(id, -32602, "Invalid tool or arguments");
      }
      const valid = acceptsInput(name, args);
      if (!valid && session.version !== "2025-11-25") {
        return rpcError(
          id,
          -32602,
          "Arguments do not match the tool input schema",
        );
      }
      const result = valid
        ? await dispatch({ ...args, command: name })
        : errorResult(
            "INVALID_ACTION",
            "Arguments do not match the tool input schema",
          );
      return {
        ...reply,
        result: {
          content: [{ type: "text", text: JSON.stringify(result) }],
          isError: !result.ok,
        },
      };
    }
    default:
      return rpcError(id, -32601, "Method not found");
  }
};

// One newline-delimited JSON value. Only the March 2025 revision uses
// batches. Negotiation belongs to this stdio connection, never to the relay.
export const handleLine = async (line, dispatch, session = {}) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return rpcError(unknownId(session), -32700, "Parse error");
  }
  if (!Array.isArray(message)) {
    return handleMessage(message, dispatch, session, false);
  }
  if (!message.length || session.version !== batchVersion) {
    return invalidRequest(session);
  }
  const replies = [];
  // The editor accepts one command at a time. A later read must see the
  // preceding write, and each apply still has its own revision and receipt.
  for (const item of message) {
    const reply = await handleMessage(item, dispatch, session, true);
    if (reply) {
      replies.push(reply);
    }
  }
  return replies.length ? replies : undefined;
};

const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const main = async () => {
  const { values, positionals } = parseArgs({
    options: { port: { type: "string", default: "3000" } },
    allowPositionals: true,
  });
  const [mode] = positionals;
  if (
    !/^\d{1,5}$/.test(values.port) ||
    +values.port < 1 ||
    +values.port > 65535 ||
    positionals.length > 1 ||
    ![undefined, "read", "mcp"].includes(mode)
  ) {
    throw new Error("Usage: node scripts/t1.mjs [--port 3000] [read|mcp]");
  }
  const dispatch = (request) => sendCommand(+values.port, request);
  if (mode === "mcp") {
    const session = {};
    for await (const line of createInterface({ input: process.stdin })) {
      const reply = await handleLine(line, dispatch, session);
      if (reply) {
        print(reply);
      }
    }
    return;
  }
  let request = { command: "canvas.read" };
  if (mode !== "read") {
    let input = "";
    for await (const chunk of process.stdin.setEncoding("utf8")) {
      input += chunk;
    }
    request = JSON.parse(input.trim());
  }
  const result = await dispatch(request);
  print(result);
  process.exitCode = result.ok ? 0 : 1;
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch(() => {
    print(
      errorResult(
        "INVALID_REQUEST",
        "Expected UTF-8 JSON on stdin or node scripts/t1.mjs [--port 3000] [read|mcp]",
      ),
    );
    process.exitCode = 1;
  });
}
