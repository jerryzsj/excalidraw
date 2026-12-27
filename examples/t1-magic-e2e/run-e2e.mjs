// T1 真实浏览器验收：用 Playwright 驱动系统 Chrome，对 Vite 源码宿主上的
// 真实 Excalidraw 画布执行读/增改删/人工撤销/人机互斥与 MCP 命令面。
//
// 运行方式（先在另一个进程启动 Vite dev server）：
//   cd examples/t1-magic-e2e && pnpm exec vite --mode development
//   node run-e2e.mjs
import { chromium } from "playwright";

const BASE = process.env.T1_BASE_URL || "http://127.0.0.1:4199";

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
};

const ids = (page) =>
  page.evaluate(() => window.__excalidrawAPI.getSceneElements().map((e) => e.id));

const applyAdd = (page, id, over = {}) =>
  page.evaluate(
    ({ id, over }) => {
      const b = window.__magicBoard;
      const el = window.__t1.makeElement("rectangle", id, over);
      return b.applyBatch("ai", b.readScene().revision, [
        { op: "add", element: el },
      ]);
    },
    { id, over },
  );

async function main() {
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome" });
  } catch (e) {
    console.log("chrome channel unavailable, trying default chromium", e.message);
    browser = await chromium.launch();
  }

  const page = await browser.newPage();
  page.on("pageerror", (err) => console.log("PAGE ERROR:", err.message));

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () =>
      window.__magicBoard != null &&
      window.__excalidrawAPI != null &&
      window.__excalidrawAPI.getAppState().isLoading === false,
    { timeout: 60000 },
  );

  // 1. read_scene 与画布所见一致
  const read = await page.evaluate(() => {
    const s = window.__magicBoard.readScene();
    return {
      sceneCount: s.elements.length,
      apiCount: window.__excalidrawAPI.getSceneElements().length,
      revision: s.revision,
      activeActor: s.activeActor,
    };
  });
  record(
    "F1 read_scene matches canvas",
    read.sceneCount === read.apiCount && typeof read.revision === "number",
    read,
  );

  // 2. AI 增改删可见
  const addRes = await applyAdd(page, "r1", { x: 0, y: 0, width: 120, height: 80 });
  const afterAdd = await ids(page);
  record(
    "F2 add visible",
    addRes.status === "applied" && afterAdd.includes("r1"),
    { addRes, afterAdd },
  );

  const updRes = await page.evaluate(() => {
    const b = window.__magicBoard;
    return b.applyBatch("ai", b.readScene().revision, [
      { op: "update", id: "r1", patch: { x: 123 } },
    ]);
  });
  const r1x = await page.evaluate(
    () => window.__excalidrawAPI.getSceneElements().find((e) => e.id === "r1")?.x,
  );
  record(
    "F2 update visible",
    updRes.status === "applied" && r1x === 123,
    { updRes, r1x },
  );

  // 3. AI 写后人工撤销/重做（真实 Ctrl+Z）
  await page.evaluate(() => {
    const b = window.__magicBoard;
    const el = window.__t1.makeElement("ellipse", "e1", { x: 10, y: 10 });
    return b.applyBatch("ai", b.readScene().revision, [
      { op: "add", element: el },
    ]);
  });
  const beforeUndo = await ids(page);
  // 聚焦画布后发送真实撤销快捷键
  await page.locator("canvas.interactive").click({ position: { x: 400, y: 300 } });
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(500);
  const afterUndo = await ids(page);
  record(
    "F3 AI write undone by human Ctrl+Z",
    beforeUndo.includes("e1") && !afterUndo.includes("e1"),
    { beforeUndo, afterUndo },
  );

  // 4. 删除可见
  const rmRes = await page.evaluate(() => {
    const b = window.__magicBoard;
    return b.applyBatch("ai", b.readScene().revision, [
      { op: "remove", id: "e1" },
    ]);
  });
  const afterRm = await ids(page);
  record(
    "F2 remove visible",
    rmRes.status === "applied" && !afterRm.includes("e1"),
    { rmRes, afterRm },
  );

  // 5. 人持锁时 AI 写被拒
  const lock = await page.evaluate(() => {
    const b = window.__magicBoard;
    const acq = b.acquireWriteLock("human");
    const res = b.applyBatch("ai", b.readScene().revision, [
      { op: "add", element: window.__t1.makeElement("rectangle", "blocked") },
    ]);
    const rel = b.releaseWriteLock("human");
    return { acq, res, rel };
  });
  const afterBlock = await ids(page);
  record(
    "F4 human lock rejects AI write",
    lock.acq.status === "acquired" &&
      lock.res.status === "write_guard" &&
      !afterBlock.includes("blocked"),
    { lock, afterBlock },
  );

  // 6. 过期修订号 → conflict，无部分写入
  const conflict = await page.evaluate(() => {
    const b = window.__magicBoard;
    const good = b.readScene().revision;
    const res = b.applyBatch("ai", good - 1, [
      { op: "add", element: window.__t1.makeElement("rectangle", "stale") },
    ]);
    return {
      res,
      hasStale: window.__excalidrawAPI
        .getSceneElements()
        .some((e) => e.id === "stale"),
    };
  });
  record(
    "stale revision conflicts with no write",
    conflict.res.status === "conflict" && !conflict.hasStale,
    conflict,
  );

  // 7. MCP 命令面经 JSON-RPC 驱动真实画布
  const mcp = await page.evaluate(() => {
    const s = window.__magicServer;
    const rev = s.handle({ jsonrpc: "2.0", id: 1, method: "board.read_scene" })
      .result.revision;
    const r = s.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "board.apply_batch",
      params: {
        actor: "ai",
        baseRev: rev,
        ops: [
          { op: "add", element: window.__t1.makeElement("ellipse", "m1") },
        ],
      },
    });
    return r.result;
  });
  const afterMcp = await ids(page);
  record(
    "MCP board.apply_batch over JSON-RPC",
    mcp.status === "applied" && afterMcp.includes("m1"),
    { mcp, afterMcp },
  );

  await browser.close();

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\nT1 E2E summary: ${results.length - failed.length}/${results.length} passed`,
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error("E2E FATAL:", err);
  process.exit(2);
});
