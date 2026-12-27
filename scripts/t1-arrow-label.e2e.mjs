// Run with node --test scripts/t1-arrow-label.e2e.mjs outside the Vitest suite.
// T1_TEST_PORT must point to a dedicated, already running --mode t1 server.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { check, openMcp, tool } from "./t1-mcp-test-client.mjs";

const { T1_TEST_PORT: port, T1_CHROME: executablePath } = process.env;
const script = fileURLToPath(new URL("./t1.mjs", import.meta.url));
// Match restore's normalizeFixedPoint(0.5) at both ends. Otherwise reapplying
// the native bindings on undo shifts this 100 px fixture by 0.01 px.
const anchor = 0.5001;
const edgeY = 150 + 100 * anchor;
const unicodeId = "😀".repeat(256);
const box = (id, x) => ({
  id,
  type: "rectangle",
  x,
  y: 150,
  width: 100,
  height: 100,
  boundElements: [{ type: "arrow", id: "edge" }],
});
const fixture = {
  type: "excalidraw",
  version: 2,
  appState: {},
  files: {},
  elements: [
    box("left", 100),
    box("right", 500),
    { ...box(unicodeId, 100), y: 320, boundElements: [] },
    {
      id: "edge",
      type: "arrow",
      x: 210,
      y: edgeY,
      width: 280,
      height: 0,
      points: [
        [0, 0],
        [280, 0],
      ],
      endArrowhead: "arrow",
      startBinding: {
        elementId: "left",
        mode: "orbit",
        fixedPoint: [1, anchor],
      },
      endBinding: {
        elementId: "right",
        mode: "orbit",
        fixedPoint: [0, anchor],
      },
      boundElements: [{ type: "text", id: "label" }],
    },
    {
      id: "label",
      type: "text",
      x: 330,
      y: edgeY - 12.5,
      width: 40,
      height: 25,
      text: "link",
      strokeColor: "#e03131",
      originalText: "link",
      fontSize: 20,
      fontFamily: 1,
      containerId: "edge",
      labelPosition: 0.5,
      textAlign: "center",
      verticalAlign: "middle",
    },
  ],
};

const invoke = (request) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [script, "--port", port],
      { windowsHide: true, timeout: 12000 },
      (err, stdout) => {
        if (err && !stdout) {
          reject(err);
          return;
        }
        try {
          const data = JSON.parse(stdout);
          assert.equal(err?.code ?? 0, data.ok ? 0 : 1);
          resolve(data);
        } catch (error) {
          reject(error);
        }
      },
    );
    child.stdin.end(JSON.stringify(request));
  });

const move = ({ turnId, revision }, dx, requestId) => ({
  requestId,
  turnId,
  baseRevision: revision,
  operations: ["left", "right"].map((id, i) => ({
    op: "update",
    id,
    patch: { x: 100 + i * 400 + dx },
  })),
});

// A single March batch must complete the write (or refusal) before the read.
async function moveAndRead(client, scene, dx, requestId) {
  const readId = `${requestId}-read`;
  const replies = await client.exchange([
    tool(requestId, "canvas.apply", move(scene, dx, requestId)),
    tool(readId, "canvas.read", {}),
  ]);
  assert.ok(Array.isArray(replies) && replies.length === 2);
  const write = check(replies[0], requestId);
  const read = check(replies[1], readId);
  const receipt = JSON.parse(write.content[0].text);
  const after = JSON.parse(read.content[0].text);
  assert.equal(read.isError, false);
  assert.equal(after.ok, true);
  if (scene.mode === "human") {
    assert.equal(write.isError, true);
    assert.equal(receipt.ok, false);
    assert.equal(receipt.code, "WRITE_DENIED");
    assert.equal(after.revision, scene.revision);
    assert.deepEqual(after.elements, scene.elements);
  } else {
    assert.equal(scene.mode, "ai");
    assert.equal(write.isError, false);
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
    assert.notEqual(receipt.revision, scene.revision);
    assert.equal(after.revision, receipt.revision);
    for (const [id, x] of [
      ["left", 100 + dx],
      ["right", 500 + dx],
    ]) {
      assert.equal(after.elements.find((e) => e.id === id)?.x, x);
    }
  }
}

async function readWhen(matches) {
  const deadline = Date.now() + 15000;
  let scene;
  do {
    scene = await invoke({ command: "canvas.read" });
    if (scene.ok && matches(scene)) {
      return scene;
    }
    assert.ok(
      scene.ok || ["NOT_READY", "BUSY"].includes(scene.code),
      JSON.stringify(scene),
    );
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail(`Unexpected canvas state: ${JSON.stringify(scene)}`);
}

async function verify(page, call, dx, checkSave = false) {
  const scene = await readWhen(
    ({ elements }) => elements.find((e) => e.id === "left")?.x === 100 + dx,
  );
  const ids = ["left", "right", "edge", "label", unicodeId];
  const subset = await invoke({ command: "canvas.getElements", ids });
  assert.equal(subset.ok, true, JSON.stringify(subset));
  assert.deepEqual(
    subset.elements,
    ids.map((id) => scene.elements.find((e) => e.id === id)),
  );
  const [, right, edge, label] = subset.elements;
  const mcpScene = await call("canvas.read", {});
  const mcpLabel = await call("canvas.getElements", { ids: ["label"] });
  const unicode = await call("canvas.getElements", { ids: [unicodeId] });
  assert.equal(unicode.elements[0].id, unicodeId);
  assert.deepEqual(unicode.elements, [subset.elements[4]]);
  assert.deepEqual(mcpScene, scene);
  assert.deepEqual(mcpLabel.elements, [label]);
  assert.equal(right.x, 500 + dx);
  assert.equal(edge.startBinding.elementId, "left");
  assert.equal(edge.endBinding.elementId, "right");
  assert.equal(label.containerId, edge.id);
  assert.equal(label.labelPosition, 0.5);
  assert.equal(edge.points.length, 2);
  const [[x1, y1], [x2, y2]] = edge.points;
  const near = (a, b) =>
    assert.ok(Math.abs(a - b) < 0.1, `Expected ${a} ≈ ${b}`);
  near(y1, y2);
  near(edge.x + (x1 + x2) / 2, 350 + dx);
  near(label.x, edge.x + (x1 + x2 - label.width) / 2);
  near(label.y, edge.y + (y1 + y2 - label.height) / 2);

  // This fixture uses red only for the label. Check the rendered pixels
  // independently of the element data, including after a fresh launch.
  const canvas = await page
    .locator("canvas.excalidraw__canvas.static")
    .elementHandle();
  await page.waitForFunction(
    ({ canvas, label, viewport }) => {
      if (!canvas?.clientWidth) {
        return false;
      }
      const scale = (canvas.width / canvas.clientWidth) * viewport.zoom;
      const pixels = canvas
        .getContext("2d")
        .getImageData(
          Math.floor((label.x + viewport.scrollX) * scale),
          Math.floor((label.y + viewport.scrollY) * scale),
          Math.ceil(label.width * scale),
          Math.ceil(label.height * scale),
        ).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          pixels[i] > 150 &&
          pixels[i + 1] < 110 &&
          pixels[i + 2] < 110 &&
          pixels[i + 3] > 100
        ) {
          return true;
        }
      }
      return false;
    },
    { canvas, label, viewport: scene.viewport },
    { timeout: 5000 },
  );
  if (checkSave) {
    const saved = await page.waitForFunction(
      ({ canvas, left }) => {
        const storage = canvas.ownerDocument.defaultView.localStorage;
        const elements = JSON.parse(storage.getItem("excalidraw") || "[]");
        const box = elements.find((el) => el.id === left.id);
        return (
          box?.x === left.x &&
          box.version === left.version &&
          elements.find((el) => el.id === "label")
        );
      },
      { canvas, left: subset.elements[0] },
      { timeout: 5000 },
    );
    const cached = await saved.jsonValue();
    await saved.dispose();
    assert.deepEqual(
      [cached.x, cached.y],
      [label.x, label.y],
      `Saved label at dx=${dx}`,
    );
  }
  await canvas.dispose();
}

test(
  "bound arrow label follows both ends through CLI, MCP, undo, redo and cold start",
  {
    skip: !port,
    timeout: 120000,
  },
  async (t) => {
    assert.ok(/^\d{4,5}$/.test(port) && +port >= 1024 && +port <= 65535);
    const temp = await realpath(tmpdir());
    const profile = await mkdtemp(join(temp, "t1-arrow-"));
    const errors = [];
    const unloadDiagnostics = new Map();
    t.after(() => {
      for (const [source, count] of unloadDiagnostics) {
        t.diagnostic(
          `Chrome blocked native unload registration at ${source} (${count} times)`,
        );
      }
    });
    let context;
    t.after(async () => {
      await context?.close();
      if (process.env.T1_KEEP_PROFILE === "1") {
        return;
      }
      assert.equal(await realpath(profile), profile);
      assert.ok(
        dirname(profile) === temp && basename(profile).startsWith("t1-arrow-"),
      );
      await rm(profile, { recursive: true, force: true, maxRetries: 4 });
    });
    const open = async () => {
      context = await chromium.launchPersistentContext(profile, {
        ...(executablePath ? { executablePath } : { channel: "chrome" }),
        headless: true,
      });
      const page = context.pages()[0] ?? (await context.newPage());
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const { url, lineNumber } = msg.location();
          const source = `${url}:${lineNumber + 1}`;
          // Reproduced on an idle, empty editor before connecting CLI or MCP.
          // Report only these known native registrations separately.
          if (
            msg.text() ===
              "Permissions policy violation: unload is not allowed in this document." &&
            url.startsWith(`http://127.0.0.1:${port}/`) &&
            ["/App.tsx", "/packages/common/src/utils.ts"].some((path) =>
              new URL(url).pathname.endsWith(path),
            )
          ) {
            unloadDiagnostics.set(
              source,
              (unloadDiagnostics.get(source) ?? 0) + 1,
            );
          } else {
            errors.push(`${source} ${msg.text()}`);
          }
        }
      });
      await page.goto(`http://127.0.0.1:${port}/`, {
        waitUntil: "domcontentloaded",
      });
      await page
        .getByRole("group", { name: "T1 local write access" })
        .waitFor();
      return page;
    };
    const page = await open();
    const initial = await readWhen(() => true);
    assert.deepEqual(
      initial.elements,
      [],
      "Refusing to overwrite a nonempty canvas",
    );
    await page.locator("canvas.interactive").evaluate((canvas, scene) => {
      const win = canvas.ownerDocument.defaultView;
      const dataTransfer = new win.DataTransfer();
      dataTransfer.items.add(
        new win.File([JSON.stringify(scene)], "edge.excalidraw", {
          type: "application/vnd.excalidraw+json",
        }),
      );
      canvas.dispatchEvent(
        new win.DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer,
        }),
      );
    }, fixture);
    const june = await openMcp(t, port, "2025-06-18");
    const march = await openMcp(t, port, "2025-03-26");
    let id = 0;
    const call = (name, args) => june.call(++id, name, args);
    await verify(page, call, 0);
    const human = await readWhen((s) => s.mode === "human");
    await moveAndRead(march, human, 40, "denied");
    const control = page.getByRole("group", { name: "T1 local write access" });
    await control.getByRole("button", { name: "AI", exact: true }).click();
    const ai = await readWhen((s) => s.mode === "ai");
    const november = await openMcp(t, port, "2025-11-25");
    const invalid = tool(1, "canvas.apply", move(ai, 40, "bad-meta"));
    invalid.params._meta = { progressToken: false };
    check(await november.exchange(invalid), 1, -32602);
    const tooLong = { ids: [`${unicodeId}x`] };
    const rejected = await november.call(2, "canvas.getElements", tooLong);
    assert.equal(rejected.code, "INVALID_ACTION");
    const cliRejected = await invoke({
      command: "canvas.getElements",
      ...tooLong,
    });
    assert.equal(cliRejected.code, "INVALID_ACTION");
    const currentScene = await november.call(3, "canvas.read", {});
    assert.equal(currentScene.revision, ai.revision);
    assert.deepEqual(currentScene.elements, ai.elements);
    await november.close();
    const cliRequestId = "😀".repeat(129);
    const receipt = await invoke({
      command: "canvas.apply",
      ...move(ai, 80, cliRequestId),
    });
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
    assert.equal(receipt.requestId, cliRequestId);
    await verify(page, call, 80, true);
    // Submit the same coordinates with a fresh id, so June's single-tool
    // write must be accepted without adding an extra undo step.
    const current = await call("canvas.read", {});
    const noChange = await call(
      "canvas.apply",
      move(current, 80, "june-repeat"),
    );
    assert.equal(noChange.ok, true, JSON.stringify(noChange));
    assert.equal(noChange.revision, current.revision);
    assert.deepEqual(noChange.updated, []);
    await moveAndRead(march, current, 180, unicodeId);
    await march.close();
    await verify(page, call, 180, true);
    await control.getByRole("button", { name: "人工" }).click();
    await readWhen((s) => s.mode === "human");
    await page.locator(".excalidraw[tabindex]").first().focus();
    for (const [key, dx] of [
      ["Control+z", 80],
      ["Control+z", 0],
      ["Control+Shift+z", 80],
      ["Control+Shift+z", 180],
    ]) {
      await page.keyboard.press(key);
      await verify(page, call, dx, true);
    }
    await context.close();
    await verify(await open(), call, 180, true);
    await june.close();
    assert.deepEqual(errors, []);
  },
);
