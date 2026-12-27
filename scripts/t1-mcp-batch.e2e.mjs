// Run with node --test scripts/t1-mcp-batch.e2e.mjs. No editor required.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  check,
  initialize,
  notice,
  openMcp,
  rpc,
  tool,
} from "./t1-mcp-test-client.mjs";

const batchVersion = "2025-03-26";

// The November error schema permits an absent id but never a null one.
// Earlier sessions retain the JSON-RPC fallback for an unreadable id.
function checkUnreadableId(reply, version, code) {
  if (version === "2025-11-25" || version === "unknown") {
    assert.equal(Object.hasOwn(reply, "id"), false);
    check(reply, undefined, code);
  } else {
    assert.equal(Object.hasOwn(reply, "id"), true);
    check(reply, null, code);
  }
}

// Each session sees only a private ephemeral echo endpoint. Verify actual
// tool invocation order as well as the number/order of stdout lines.
async function session(t, version, beforeInitialize, beforeReady) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) {
      data += chunk;
    }
    const command = JSON.parse(data);
    // A parallel dispatcher would let a later getElements overtake a slow read.
    if (command.command === "canvas.read") {
      await delay(35);
    }
    const position = calls.push(command);
    res.end(JSON.stringify({ ok: true, position }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
  });
  const client = await openMcp(
    t,
    server.address().port,
    version,
    beforeInitialize,
    beforeReady,
  );
  client.send(notice);
  assert.deepEqual(await client.call("read", "canvas.read", {}), {
    ok: true,
    position: 1,
  });
  assert.deepEqual(calls, [{ command: "canvas.read" }]);
  calls.length = 0;
  return { ...client, calls };
}

test("only a successful initialize followed by initialized opens the tools", async (t) => {
  const client = await session(
    t,
    batchVersion,
    async ({ send, exchange }) => {
      send(rpc(undefined, "notifications/initialized"));
      check(await exchange(tool("early", "canvas.read", {})), "early", -32002);
      check(
        await exchange(rpc("early-list", "tools/list")),
        "early-list",
        -32002,
      );
      check(await exchange(rpc("ping")), "ping");
      let id = 100;
      for (const invalid of [
        { protocolVersion: 3 },
        { clientInfo: undefined },
        { clientInfo: [] },
        { clientInfo: { name: "bad" } },
        { clientInfo: { name: 3, version: "1" } },
        { clientInfo: { name: "bad", version: null } },
        { capabilities: undefined },
        { capabilities: [] },
        { capabilities: { roots: { listChanged: "yes" } } },
        { capabilities: { sampling: null } },
        { capabilities: { experimental: { extension: false } } },
      ]) {
        const request = initialize(batchVersion, id++);
        Object.assign(request.params, invalid);
        check(await exchange(request), request.id, -32602);
      }
      check(
        await exchange(rpc("still-early", "tools/list")),
        "still-early",
        -32002,
      );
    },
    async ({ send, exchange }) => {
      check(await exchange(initialize("2025-11-25", "again")), "again", -32600);
      check(await exchange(rpc("waiting", "tools/list")), "waiting", -32002);
      send(rpc(undefined, "notifications/initialized", []));
      check(
        await exchange(tool("waiting-call", "canvas.read", {})),
        "waiting-call",
        -32002,
      );
      check(
        (await exchange([tool("waiting-batch", "canvas.read", {})]))[0],
        "waiting-batch",
        -32002,
      );
    },
  );
  check(
    await client.exchange(initialize("2025-11-25", "repeat")),
    "repeat",
    -32600,
  );
  check((await client.exchange([rpc("ok")]))[0], "ok");
  await client.close();
});

test("November validates nested client fields and accepts capability extensions", async (t) => {
  const version = "2025-11-25";
  const client = await session(t, version, async ({ exchange, request }) => {
    const icon = {
      src: "https://example.invalid/icon.png",
      sizes: ["32x32"],
      theme: "light",
    };
    const info = { ...request.params.clientInfo, title: "Test", icons: [icon] };
    let id = 10;
    for (const invalid of [
      { clientInfo: { ...info, title: false } },
      { clientInfo: { ...info, description: [] } },
      { clientInfo: { ...info, websiteUrl: null } },
      { clientInfo: { ...info, icons: [{}] } },
      { clientInfo: { ...info, icons: [{ ...icon, sizes: [1] }] } },
      { clientInfo: { ...info, icons: [{ ...icon, theme: "other" }] } },
      { capabilities: { sampling: { tools: false } } },
      { capabilities: { elicitation: { url: [] } } },
      {
        capabilities: {
          tasks: { requests: { sampling: { createMessage: 3 } } },
        },
      },
    ]) {
      const bad = initialize(version, id++);
      Object.assign(bad.params, invalid);
      check(await exchange(bad), bad.id, -32602);
    }
    request.params.clientInfo = info;
    request.params.capabilities = {
      experimental: { custom: {} },
      roots: { listChanged: true },
      tasks: { requests: { sampling: { createMessage: {} } } },
      sampling: { tools: {} },
      elicitation: { form: {} },
      custom: { value: 42 },
    };
  });
  await client.close();
});

test("March MCP keeps batch order, omits notifications and preserves array shape", async (t) => {
  const { send, exchange, call, close, calls } = await session(t, batchVersion);
  const batch = await exchange([
    notice,
    tool("a", "canvas.read", {}),
    notice,
    rpc(2),
    tool(3, "canvas.getElements", { ids: ["a"] }),
  ]);
  assert.ok(Array.isArray(batch), JSON.stringify(batch));
  assert.equal(batch.length, 3);
  assert.equal(JSON.parse(check(batch[0], "a").content[0].text).position, 1);
  assert.deepEqual(check(batch[1], 2), {});
  assert.equal(JSON.parse(check(batch[2], 3).content[0].text).position, 2);
  send([notice, notice]);
  const single = await exchange([rpc(4, "tools/list")]);
  assert.equal(single.length, 1);
  assert.equal(check(single[0], 4).tools.length, 3);
  assert.deepEqual(await call(5, "canvas.read", {}), { ok: true, position: 3 });
  await close();
  assert.deepEqual(calls, [
    { command: "canvas.read" },
    { command: "canvas.getElements", ids: ["a"] },
    { command: "canvas.read" },
  ]);
});

test("March MCP isolates errors and forbids batched reinitialization", async (t) => {
  const { exchange, close, calls } = await session(t, batchVersion);
  check(await exchange("{"), null, -32700);
  check(await exchange([]), null, -32600);
  const batch = await exchange([
    null,
    42,
    {},
    [],
    rpc(false),
    rpc(null),
    rpc({}),
    notice,
    initialize("2025-11-25", 7),
    tool(8, "canvas.unknown", {}),
    tool(9, "canvas.read", []),
    tool(10, "canvas.read", { command: "canvas.apply" }),
    rpc(11, "unknown"),
    rpc(12),
  ]);
  assert.ok(Array.isArray(batch), JSON.stringify(batch));
  assert.equal(batch.length, 13);
  for (const bad of batch.slice(0, 7)) {
    check(bad, null, -32600);
  }
  check(batch[7], 7, -32600);
  for (const id of [8, 9, 10]) {
    check(batch[id], id, -32602);
  }
  check(batch[11], 11, -32601);
  check(batch[12], 12);
  check((await exchange([rpc(13)]))[0], 13);
  await close();
  assert.deepEqual(calls, []);
});

test("a pre-handshake array cannot negotiate batch support", async (t) => {
  const client = await session(t, batchVersion, async ({ exchange }) => {
    check(await exchange([initialize(batchVersion), rpc(1)]), null, -32600);
  });
  check((await client.exchange([rpc(2)]))[0], 2);
  await client.close();
});

for (const version of ["2025-06-18", "2025-11-25", "2024-11-05", "unknown"]) {
  test(`${version} rejects a request array as one error without dispatch`, async (t) => {
    const { exchange, close, calls } = await session(t, version);
    checkUnreadableId(
      await exchange([rpc(1), tool(2, "canvas.read", {})]),
      version,
      -32600,
    );
    check(await exchange(rpc(3)), 3);
    await close();
    assert.deepEqual(calls, []);
  });
}

for (const version of [
  "2024-11-05",
  batchVersion,
  "2025-06-18",
  "2025-11-25",
]) {
  test(`${version} only lists the single page without a cursor`, async (t) => {
    const { exchange, close, calls } = await session(t, version);
    let id = 1;
    for (const cursor of [0, false, null, {}, [], "", "not-issued"]) {
      check(await exchange(rpc(++id, "tools/list", { cursor })), id, -32602);
    }
    const page = check(await exchange(rpc(++id, "tools/list", {})), id);
    assert.equal(page.tools.length, 3);
    assert.equal(Object.hasOwn(page, "nextCursor"), false);
    await close();
    assert.deepEqual(calls, []);
  });

  test(`${version} only advances initialization with valid metadata`, async (t) => {
    const client = await session(
      t,
      version,
      async ({ exchange, request }) => {
        let id = 1;
        for (const meta of [[], null, { progressToken: false }]) {
          const bad = initialize(version, ++id);
          bad.params._meta = meta;
          check(await exchange(bad), id, -32602);
        }
        request.params._meta = { progressToken: 0, "com.example/trace": [1] };
      },
      async ({ send, exchange, initialized }) => {
        const invalid = [null, [], false];
        if (version >= "2025-06-18") {
          invalid.push({ "bad key": true });
        }
        for (const meta of invalid) {
          send(rpc(undefined, "notifications/initialized", { _meta: meta }));
        }
        check(
          await exchange(rpc("still-waiting", "tools/list")),
          "still-waiting",
          -32002,
        );
        // Notification metadata is an open dictionary, not a request for progress.
        initialized.params = {
          _meta: { "com.example/data": false, progressToken: false },
        };
      },
    );
    assert.equal(
      check(await client.exchange(rpc("now-ready", "tools/list")), "now-ready")
        .tools.length,
      3,
    );
    await client.close();
    assert.deepEqual(client.calls, []);
  });

  test(`${version} validates request metadata separately from tool arguments`, async (t) => {
    const { exchange, calls, close } = await session(t, version);
    const badKeys = [
      "bad key",
      "x//y",
      "1invalid/key",
      "x./name",
      "a/-name",
      "a/name_",
      "a.-b/c",
    ];
    const extensions = Object.fromEntries(badKeys.map((key) => [key, true]));
    const invalid = [
      [],
      null,
      1,
      false,
      ...[null, false, {}, [], 1.25].map((progressToken) => ({
        progressToken,
      })),
    ];
    if (version >= "2025-06-18") {
      invalid.push(...badKeys.map((key) => ({ [key]: 1 })));
    }
    let id = 20;
    for (const _meta of invalid) {
      for (const method of ["ping", "tools/list", "tools/call"]) {
        const params =
          method === "tools/call"
            ? { name: "canvas.read", arguments: {}, _meta }
            : { _meta };
        check(await exchange(rpc(++id, method, params)), id, -32602);
      }
    }
    assert.deepEqual(calls, []);
    const extra = version < "2025-06-18" ? extensions : {};
    const _meta = {
      ...extra,
      "com.example-x1/trace.id_1": [true],
      "io.modelcontextprotocol/context": null,
      "x/": 0,
      "": {},
    };
    for (const progressToken of [0, -1, "", "token"]) {
      const result = check(
        await exchange(
          rpc(++id, "tools/call", {
            name: "canvas.getElements",
            arguments: { ids: ["a"] },
            _meta: { ..._meta, progressToken },
          }),
        ),
        id,
      );
      assert.equal(result.isError, false);
      assert.deepEqual(calls.splice(0), [
        { command: "canvas.getElements", ids: ["a"] },
      ]);
    }
    await close();
  });

  test(`${version} distinguishes malformed messages from known request ids`, async (t) => {
    const { exchange, close, calls } = await session(t, version);
    checkUnreadableId(await exchange("{"), version, -32700);
    for (const msg of [null, {}, [], rpc(null), rpc(false), rpc(1.25)]) {
      checkUnreadableId(await exchange(msg), version, -32600);
    }
    for (const id of ["", 42]) {
      check(await exchange({ jsonrpc: "2.0", id, method: 3 }), id, -32600);
    }
    check(await exchange(rpc(-1, "unknown")), -1, -32601);
    check(await exchange(rpc("alive")), "alive");
    await close();
    assert.deepEqual(calls, []);
  });
}
