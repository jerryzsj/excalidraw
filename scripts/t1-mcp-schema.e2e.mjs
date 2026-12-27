// Test-only independent validator. NODE_PATH points at the existing Ajv 8.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";

import { check, openMcp, tool } from "./t1-mcp-test-client.mjs";

const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020");
const AjvDraft7 = createRequire(import.meta.url)("ajv");
const dialect = "https://json-schema.org/draft/2020-12/schema";
const batch = (...operations) => ({
  requestId: "request",
  turnId: "turn",
  baseRevision: "revision",
  operations,
});
const create = (element, ref = "shape") => ({ op: "create", ref, element });
const update = (patch) => ({ op: "update", id: "a", patch });
const del = (id) => ({ op: "delete", id });
const many = (n) => Array.from({ length: n }, (_, i) => del(String(i)));
const path = (n) => Array.from({ length: n }, (_, i) => [i, 0]);
const rect = { type: "rectangle", x: -1e6, y: 1e6, width: 10, height: 20 };
const label = { type: "text", x: 0, y: 0, text: "白板", fontSize: 1 };
const ink = { type: "freedraw", x: 0, y: 0, points: path(2) };
const id256 = "a".repeat(256);
const ref128 = "b".repeat(128);
// An emoji uses two UTF-16 code units but one code point. Conversely, an
// unnormalized e + combining accent is one grapheme but two code points.
const emoji = "😀";
const unicodeCases = (limit) => [
  ["", false],
  ["\u3000", false],
  [emoji, true],
  [emoji.repeat(limit), true],
  [emoji.repeat(limit + 1), false],
  ["e\u0301".repeat(limit / 2), true],
  [`${"e\u0301".repeat(limit / 2)}e`, false],
];
const pointInputs = (points) => [
  ...["line", "arrow", "freedraw"].map((type) =>
    batch(create({ ...ink, type, points })),
  ),
  batch(update({ points })),
];
const valid = [
  ...["rectangle", "ellipse", "diamond"].map((type) =>
    batch(create({ ...rect, type }, ref128)),
  ),
  batch(create({ ...label, text: "a".repeat(50000), fontSize: 512 })),
  ...pointInputs(path(10000)),
  ...pointInputs([
    [0, 0],
    [0, 0],
    [-75000, 75000],
  ]),
  ...pointInputs([
    [0, 0],
    [1, 2],
    [0, 0],
  ]),
  batch(create({ ...rect, type: "line", width: 75000, height: -75000 })),
  batch(create({ ...ink, type: "line" })),
  batch(create({ ...rect, type: "arrow", width: -50, height: 0 })),
  batch(update({ text: "changed", fontSize: 1 }), del(id256)),
  batch(update({ points: path(2) })),
  batch(
    update({
      strokeColor: "#012abc",
      backgroundColor: "transparent",
      strokeWidth: 100,
      fillStyle: "cross-hatch",
      strokeStyle: "dashed",
      roughness: 2,
      opacity: 0,
    }),
  ),
  batch(...many(500)),
];
const invalid = [
  ...[
    [
      [0, 1],
      [0, 0],
      [1, 0],
    ],
    [
      [0, 0, 0],
      [1, 1],
    ],
    [
      [0, 0],
      [0, 0],
    ],
    [[0, 0], [4]],
    [
      [0, 0],
      [1, 0],
      [0, "1"],
    ],
    [[0, 0], [1, 0], [0, 1], null],
    [...path(9999), [0, 1000001]],
  ].flatMap(pointInputs),
  {},
  batch(),
  batch(...many(501)),
  batch(del(" ")),
  batch(del(`${id256}z`)),
  { ...batch(del("a")), requestId: "" },
  { ...batch(del("a")), turnId: "  " },
  { ...batch(del("a")), baseRevision: `${id256}z` },
  { ...batch(del("a")), extra: 1 },
  batch({ ...del("a"), patch: {} }),
  batch(create(rect, " ")),
  batch(create(rect, `${ref128}z`)),
  ...[
    { type: "rectangle", x: 1, y: 2 },
    { ...rect, width: 0 },
    { ...rect, height: -1 },
    { ...rect, x: 1000001 },
    { ...rect, type: "unknown" },
    { ...rect, id: "supplied" },
    { ...label, text: "  " },
    { ...label, text: "a".repeat(50001) },
    { ...label, fontSize: 513 },
    { ...ink, points: path(1) },
    { ...ink, points: path(10001) },
    {
      ...ink,
      points: [
        [1, 0],
        [2, 0],
      ],
    },
    {
      ...ink,
      points: [
        [0, 0],
        [1, 2, 3],
      ],
    },
    { ...ink, type: "line", width: 100, height: 0 },
    { ...rect, type: "line", width: 0, height: 0 },
    { ...rect, type: "arrow", width: -75001, height: 0 },
    {
      ...ink,
      type: "arrow",
      points: [
        [0, 0],
        [0, 75001],
      ],
    },
  ].map((element) => batch(create(element))),
  ...[
    {},
    { version: 4 },
    { text: "" },
    { text: "mixed", width: 10 },
    {
      points: [
        [0, 0],
        ["5", 2],
      ],
    },
    { strokeColor: "not-a-color" },
    { backgroundColor: "#ab" },
    { fillStyle: "dots" },
    { strokeStyle: "unknown" },
    { strokeWidth: 0 },
    { roughness: 3 },
    { opacity: 101 },
  ].map((patch) => batch(update(patch))),
];

for (const version of [
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
]) {
  test(`${version} MCP input schemas and actual forwarding agree`, async (t) => {
    const calls = [];
    const server = createServer(async (req, res) => {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
      }
      calls.push(JSON.parse(body));
      res.end(JSON.stringify({ ok: true }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const { tools, exchange, close } = await openMcp(
      t,
      server.address().port,
      version,
    );
    // This is a variable-length list with a fixed origin, not a fixed tuple.
    // Capture and check every strictTuples diagnostic. Other strict checks throw.
    const warnings = [];
    const ajv = new Ajv2020({
      strict: true,
      strictTuples: "log",
      logger: {
        log: (message) => assert.fail(message),
        warn: (message) => warnings.push(message),
        error: (message) => assert.fail(message),
      },
    });
    for (const { inputSchema } of tools) {
      assert.equal(inputSchema.$schema, dialect);
      // A draft-07 client that ignores unknown keywords must fail at compile
      // time, instead of silently accepting a nonzero first point.
      assert.throws(
        () => new AjvDraft7({ strict: false }).compile(inputSchema),
        /no schema with key or ref .*2020-12/,
      );
    }
    const validators = new Map(
      tools.map(({ name, inputSchema }) => [name, ajv.compile(inputSchema)]),
    );
    assert.equal(warnings.length, 3);
    for (const warning of warnings) {
      assert.match(
        warning,
        /^strict mode: "prefixItems" is 1-tuple, .*\/properties\/points"$/,
      );
    }
    let id = 0;
    const probe = async (name, args, accepted) => {
      const validate = validators.get(name);
      const actual = validate(args);
      assert.equal(
        actual,
        accepted,
        `${name} #${id + 1} ${JSON.stringify(args).slice(
          0,
          160,
        )}: ${ajv.errorsText(validate.errors)}`,
      );
      const reply = await exchange(tool(++id, name, args));
      if (!accepted && version !== "2025-11-25") {
        check(reply, id, -32602);
      } else {
        assert.equal(check(reply, id).isError, !accepted, `${name} #${id}`);
      }
      assert.deepEqual(
        calls.splice(0),
        accepted ? [{ command: name, ...args }] : [],
      );
    };
    await probe("canvas.read", {}, true);
    await probe("canvas.read", { command: "canvas.apply" }, false);
    await probe("canvas.getElements", { ids: ["a", id256] }, true);
    for (const args of [
      {},
      { ids: [] },
      { ids: [" "] },
      { ids: [`${id256}a`] },
      { ids: ["a"], extra: true },
    ]) {
      await probe("canvas.getElements", args, false);
    }
    for (const args of valid) {
      await probe("canvas.apply", args, true);
    }
    for (const args of invalid) {
      await probe("canvas.apply", args, false);
    }
    for (const [value, accepted] of [
      [emoji.repeat(129), true],
      ...unicodeCases(256),
    ]) {
      await probe("canvas.getElements", { ids: [value] }, accepted);
      for (const field of ["requestId", "turnId", "baseRevision"]) {
        await probe(
          "canvas.apply",
          { ...batch(del("a")), [field]: value },
          accepted,
        );
      }
      await probe("canvas.apply", batch(del(value)), accepted);
      await probe(
        "canvas.apply",
        batch({ ...update({ x: 1 }), id: value }),
        accepted,
      );
    }
    for (const [ref, accepted] of unicodeCases(128)) {
      await probe("canvas.apply", batch(create(rect, ref)), accepted);
    }
    for (const [text, accepted] of unicodeCases(50000)) {
      await probe("canvas.apply", batch(create({ ...label, text })), accepted);
      await probe("canvas.apply", batch(update({ text })), accepted);
    }
    // An invalid tools/call envelope remains a protocol error in every version.
    check(await exchange(tool(++id, "canvas.read", [])), id, -32602);
    await close();
    assert.deepEqual(calls, []);
  });
}
