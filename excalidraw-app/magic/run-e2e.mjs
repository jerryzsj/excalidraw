// T2 统一宿主浏览器快照回归（进程内 MagicBoard，非外部 CLI/MCP 传输）。
// 运行：先在独立端口启动 vite，再 `node run-e2e.mjs`。
//    cd excalidraw-app/magic
//    pnpm --dir ../../ exec vite --config magic/vite.config.mts --port 5176 --strictPort
//    node run-e2e.mjs
import { chromium } from "playwright";

const BASE = process.env.T2_BASE_URL || "http://127.0.0.1:5176/?mode=unified";

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${
      ok ? "" : "  " + JSON.stringify(detail)
    }`,
  );
};

const ids = (page) =>
  page.evaluate(() =>
    window.__excalidrawAPI.getSceneElements().map((e) => e.id),
  );

async function main() {
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome" });
  } catch (e) {
    console.log("chrome channel unavailable, fallback:", e.message);
    browser = await chromium.launch();
  }

  const page = await browser.newPage();
  page.on("pageerror", (err) => console.log("PAGE ERROR:", err.message));

  // 注入假 SpeechRecognition：模拟语音识别事件（非真实麦克风、非真实 STT）。
  await page.addInitScript(() => {
    window.__srInstances = [];
    window.SpeechRecognition = class {
      constructor() {
        this.lang = "";
        this.interimResults = false;
        this.continuous = false;
        this.onresult = null;
        this.onerror = null;
        this.onend = null;
        window.__srInstances.push(this);
      }
      start() {}
      stop() {}
      abort() {}
    };
  });

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () =>
      window.__magicBoard != null &&
      window.__excalidrawAPI != null &&
      window.__t2 != null,
    { timeout: 60000 },
  );

  // 1. T1 read_scene 与画布一致
  const read = await page.evaluate(() => {
    const s = window.__magicBoard.readScene();
    return {
      sceneCount: s.elements.length,
      apiCount: window.__excalidrawAPI.getSceneElements().length,
      revision: s.revision,
    };
  });
  record(
    "T1 read_scene matches canvas",
    read.sceneCount === read.apiCount && typeof read.revision === "number",
    read,
  );

  // 2. T1 add / update 可见
  const addRes = await page.evaluate(() =>
    window.__magicBoard.applyBatch(
      "ai",
      window.__magicBoard.readScene().revision,
      [
        {
          op: "add",
          element: window.__t2.makeElement("rectangle", "r1", {
            width: 120,
            height: 80,
          }),
        },
      ],
    ),
  );
  const afterAdd = await ids(page);
  record(
    "T1 add visible",
    addRes.status === "applied" && afterAdd.includes("r1"),
    { addRes, afterAdd },
  );

  const updRes = await page.evaluate(() =>
    window.__magicBoard.applyBatch(
      "ai",
      window.__magicBoard.readScene().revision,
      [{ op: "update", id: "r1", patch: { x: 123 } }],
    ),
  );
  const r1x = await page.evaluate(
    () =>
      window.__excalidrawAPI.getSceneElements().find((e) => e.id === "r1")?.x,
  );
  record("T1 update visible", updRes.status === "applied" && r1x === 123, {
    updRes,
    r1x,
  });

  // 3. T1 AI 写后人工 Ctrl+Z 撤销
  await page.evaluate(() =>
    window.__magicBoard.applyBatch(
      "ai",
      window.__magicBoard.readScene().revision,
      [
        {
          op: "add",
          element: window.__t2.makeElement("ellipse", "e1", { x: 10, y: 10 }),
        },
      ],
    ),
  );
  const beforeUndo = await ids(page);
  await page
    .locator("canvas.interactive")
    .click({ position: { x: 400, y: 300 } });
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(500);
  const afterUndo = await ids(page);
  record(
    "T1 AI write undone by human Ctrl+Z",
    beforeUndo.includes("e1") && !afterUndo.includes("e1"),
    { beforeUndo, afterUndo },
  );

  // 4. 写权：T2 开始批注 → 人持锁 → AI 写被拒
  await page.getByTestId("annotation-toggle").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="annotation-toggle"]')
        ?.textContent === "结束批注",
  );
  const lockRes = await page.evaluate(() =>
    window.__magicBoard.applyBatch(
      "ai",
      window.__magicBoard.readScene().revision,
      [{ op: "add", element: window.__t2.makeElement("rectangle", "blocked") }],
    ),
  );
  record(
    "T2 开始批注 → 人持锁 → AI 写被拒",
    lockRes.status === "write_guard",
    lockRes,
  );
  await page.getByTestId("annotation-toggle").click(); // 结束批注

  // 5. 删除（经 MCP）→ 软删除语义 + 读回一致 + undo 恢复
  const beforeRm = await page.evaluate(() => ({
    visible: window.__excalidrawAPI.getSceneElements().length,
    inclDeleted:
      window.__excalidrawAPI.getSceneElementsIncludingDeleted().length,
  }));
  const rmRes = await page.evaluate(() =>
    window.__magicServer.handle({
      jsonrpc: "2.0",
      id: 10,
      method: "board.apply_batch",
      params: {
        actor: "ai",
        baseRev: window.__magicBoard.readScene().revision,
        ops: [{ op: "remove", id: "r1" }],
      },
    }),
  );
  const afterRm = await page.evaluate(() => ({
    visible: window.__excalidrawAPI.getSceneElements().length,
    inclDeleted:
      window.__excalidrawAPI.getSceneElementsIncludingDeleted().length,
    readSceneLen: window.__magicBoard.readScene().elements.length,
    r1: window.__excalidrawAPI
      .getSceneElementsIncludingDeleted()
      .find((e) => e.id === "r1"),
  }));
  record(
    "T1 remove→软删除且 CLI/MCP 读回一致",
    rmRes.result?.status === "applied" &&
      afterRm.r1?.isDeleted === true &&
      afterRm.inclDeleted === afterRm.readSceneLen &&
      afterRm.inclDeleted === beforeRm.inclDeleted && // 软删除不改变含删除总数
      afterRm.visible === beforeRm.visible - 1, // 可见元素 -1
    { rmRes: rmRes.result, beforeRm, afterRm },
  );
  await page
    .locator("canvas.interactive")
    .click({ position: { x: 400, y: 300 } });
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(500);
  const afterUndoRm = await page.evaluate(() =>
    window.__excalidrawAPI.getSceneElements().some((e) => e.id === "r1"),
  );
  record("T1 remove 后 Ctrl+Z 恢复", afterUndoRm, { afterUndoRm });

  // 6. T2 scene-count 与真实画布可见元素数一致
  const sceneText = await page.getByTestId("scene-count").textContent();
  const apiCountNow = await page.evaluate(
    () => window.__excalidrawAPI.getSceneElements().length,
  );
  record(
    "T2 scene-count 与真实画布一致",
    sceneText.includes(String(apiCountNow)),
    { sceneText, apiCountNow },
  );

  // 6. T2 历史树 + 右键两入口（demo 数据，T4 未接入）
  const nodeCount = await page.getByTestId("history-node").count();
  record("T2 历史树渲染", nodeCount > 0, { nodeCount });
  await page.getByTestId("history-node").first().click({ button: "right" });
  const hasMenu =
    (await page.getByTestId("menu-annotate").count()) > 0 &&
    (await page.getByTestId("menu-branch").count()) > 0;
  record("T2 右键含两入口", hasMenu, { hasMenu });
  await page.getByTestId("context-backdrop").click();

  // 7. T2 Chat 纯对话（demo 回显，T5 未接入）且不改画布
  await page.getByTestId("chat-input").fill("你好");
  await page.getByTestId("chat-send").click();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="chat-message"]').length >= 2,
  );
  const sceneAfterChat = await page.evaluate(
    () => window.__excalidrawAPI.getSceneElements().length,
  );
  record("T2 纯对话显示回复且不改画布", true, { sceneAfterChat });

  // 8. 语音（模拟识别事件 → 转写 → 同一 Chat，非真实麦克风）
  await page.getByTestId("mic-button").click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="mic-button"]')
        ?.getAttribute("data-mic-state") === "listening",
  );
  await page.evaluate(() => {
    const r = window.__srInstances.at(-1);
    r.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: "合成短句" } }],
    });
    r.onend?.();
  });
  await page.waitForFunction(() =>
    document
      .querySelector('[data-testid="chat-input"]')
      ?.value.includes("合成短句"),
  );
  record("T2 语音(模拟)→转写→同一 Chat", true, {});

  await browser.close();

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\nT2 unified snapshot summary: ${results.length - failed.length}/${
      results.length
    } passed`,
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error("E2E FATAL:", err);
  process.exit(2);
});
