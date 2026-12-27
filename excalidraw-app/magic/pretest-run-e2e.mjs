// T2 统一画布预验（快照，非最终验收）：独立外部 CLI/MCP 经 HTTP 传输服务器
// 写入真实画布，验证 T1 写入/人工撤销/写权交接 + T2 Chat/语音/批注/历史/右键。
//
// 前置（另起进程）：
//   1) node t1-server/t1-transport-server.mjs  （T1_TRANSPORT_PORT=4202 T1_BOARD_TOKEN=t2-pretest-local T1_ALLOWED_ORIGINS=http://127.0.0.1:5177）
//   2) pnpm --dir excalidraw-app exec vite --config magic/vite.config.mts --host 127.0.0.1 --port 5177 --strictPort
// 运行：node excalidraw-app/magic/pretest-run-e2e.mjs
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.T2_PRE_HOST || "http://127.0.0.1:5177";
const TRANSPORT = process.env.T2_PRE_TRANSPORT || "http://127.0.0.1:4202";
const TOKEN = process.env.T2_PRE_TOKEN || "t2-pretest-local";

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + JSON.stringify(detail)}`);
};

// 外部进程侧构造最小合法元素（同 t1-server/t1-client-test.mjs 的 el()）
const el = (type, id, over = {}) => ({
  id,
  type,
  x: 0,
  y: 0,
  width: 100,
  height: 80,
  angle: 0,
  strokeColor: "#1e1e1e",
  backgroundColor: "transparent",
  fillStyle: "hachure",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  seed: 1234,
  roundness: null,
  version: 1,
  versionNonce: Math.floor(Math.random() * 1e6),
  index: null,
  isDeleted: false,
  groupIds: [],
  frameId: null,
  boundElements: null,
  updated: Date.now(),
  created: Date.now(),
  link: null,
  locked: false,
  ...(type === "ellipse" ? { arc: null } : {}),
  ...over,
});

// 独立外部 CLI 进程（经 HTTP 传输服务器，非浏览器内 bridge）
function cli(args) {
  const r = spawnSync(
    process.execPath,
    [path.join(__dirname, "../../t1-server/t1-cli.mjs"), ...args],
    {
      env: { ...process.env, T1_TRANSPORT_URL: TRANSPORT, T1_BOARD_TOKEN: TOKEN },
      encoding: "utf8",
      timeout: 30000,
    },
  );
  if (r.status !== 0) {
    throw new Error(`cli ${args[0]} failed: ${r.stderr}`);
  }
  return JSON.parse(r.stdout.trim());
}

const readIds = (page) =>
  page.evaluate(() => window.__excalidrawAPI.getSceneElements().map((e) => e.id));

async function main() {
  const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
  const page = await browser.newPage();
  page.on("pageerror", (err) => console.log("PAGE ERROR:", err.message));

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

  await page.goto(
    `${HOST}/?mode=unified&transportUrl=${encodeURIComponent(TRANSPORT)}&token=${TOKEN}`,
    { waitUntil: "domcontentloaded" },
  );
  await page.waitForFunction(
    () => window.__magicBoard != null && window.__excalidrawAPI != null,
    { timeout: 60000 },
  );
  // 等外部 CLI/MCP 传输连接（StrictMode 双挂载下传输服务器需数秒释放旧绑定）
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="transport-status"]')
        ?.getAttribute("data-status") === "connected",
    { timeout: 20000 },
  );
  const transportStatus = await page
    .getByTestId("transport-status")
    .getAttribute("data-status");
  record(
    "外部 CLI/MCP 状态可见为已连接",
    transportStatus === "connected",
    { transportStatus },
  );

  // 1. 外部 CLI read-scene（空画布）
  const read = cli(["read-scene"]);
  const apiCount = await page.evaluate(() => window.__excalidrawAPI.getSceneElements().length);
  record(
    "外部 CLI read-scene 与画布一致",
    Array.isArray(read.elements) && read.elements.length === apiCount && typeof read.revision === "number",
    { readLen: read.elements?.length, revision: read.revision, apiCount },
  );

  // 2. 外部 CLI add
  const add = cli([
    "apply-batch",
    "--actor", "ai",
    "--base-rev", String(read.revision),
    "--ops", JSON.stringify([{ op: "add", element: el("rectangle", "r1") }]),
  ]);
  const afterAdd = await readIds(page);
  record("外部 CLI add 画布可见", add.status === "applied" && afterAdd.includes("r1"), { add, afterAdd });

  // 3. 外部 CLI update
  const rev2 = cli(["read-scene"]).revision;
  const upd = cli([
    "apply-batch",
    "--actor", "ai",
    "--base-rev", String(rev2),
    "--ops", JSON.stringify([{ op: "update", id: "r1", patch: { x: 123 } }]),
  ]);
  const r1x = await page.evaluate(() =>
    window.__excalidrawAPI.getSceneElements().find((e) => e.id === "r1")?.x,
  );
  record("外部 CLI update 可见", upd.status === "applied" && r1x === 123, { upd, r1x });

  // 4. 外部 CLI add + 人工 Ctrl+Z 撤销
  const rev3 = cli(["read-scene"]).revision;
  cli([
    "apply-batch",
    "--actor", "ai",
    "--base-rev", String(rev3),
    "--ops", JSON.stringify([{ op: "add", element: el("ellipse", "e1", { x: 10, y: 10 }) }]),
  ]);
  const beforeUndo = await readIds(page);
  await page.locator("canvas.interactive").click({ position: { x: 400, y: 300 } });
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(500);
  const afterUndo = await readIds(page);
  record(
    "外部 CLI 写后人工 Ctrl+Z 撤销",
    beforeUndo.includes("e1") && !afterUndo.includes("e1"),
    { beforeUndo, afterUndo },
  );

  // 5. 写权交接：外部 CLI acquire-lock human → AI 写被拒 → release
  const acq = cli(["acquire-lock", "--actor", "human"]);
  const revLock = cli(["read-scene"]).revision;
  const blocked = cli([
    "apply-batch",
    "--actor", "ai",
    "--base-rev", String(revLock),
    "--ops", JSON.stringify([{ op: "add", element: el("rectangle", "blocked") }]),
  ]);
  record("外部 CLI 人持锁 → AI 写被拒", acq.status === "acquired" && blocked.status === "write_guard", { acq, blocked });
  cli(["release-lock", "--actor", "human"]);

  // 6. T2 scene-count 与画布一致
  const sceneText = await page.getByTestId("scene-count").textContent();
  const apiNow = await page.evaluate(() => window.__excalidrawAPI.getSceneElements().length);
  record("T2 scene-count 一致", sceneText.includes(String(apiNow)), { sceneText, apiNow });

  // 7. T2 纯对话不改画布
  const beforeChat = await page.evaluate(() => window.__excalidrawAPI.getSceneElements().length);
  await page.getByTestId("chat-input").fill("你好");
  await page.getByTestId("chat-send").click();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="chat-message"]').length >= 2,
  );
  const afterChat = await page.evaluate(() => window.__excalidrawAPI.getSceneElements().length);
  record("T2 纯对话显示回复且不改画布", afterChat === beforeChat, { beforeChat, afterChat });

  // 8. T2 语音（模拟）→ 转写 → 同一 Chat
  await page.getByTestId("mic-button").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="mic-button"]')?.getAttribute("data-mic-state") ===
      "listening",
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
    document.querySelector('[data-testid="chat-input"]')?.value.includes("合成短句"),
  );
  record("T2 语音(模拟)→转写→同一 Chat", true, {});

  // 9. T2 开始/结束批注切换
  await page.getByTestId("annotation-toggle").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="annotation-toggle"]')?.textContent === "结束批注",
  );
  record("T2 开始/结束批注切换", true, {});
  await page.getByTestId("annotation-toggle").click();

  // 10. T2 历史预览 + 右键两入口
  const nodeCount = await page.getByTestId("history-node").count();
  record("T2 历史树渲染", nodeCount > 0, { nodeCount });
  await page.getByTestId("history-node").first().click({ button: "right" });
  const hasMenu =
    (await page.getByTestId("menu-annotate").count()) > 0 &&
    (await page.getByTestId("menu-branch").count()) > 0;
  record("T2 右键两入口", hasMenu, { hasMenu });
  await page.getByTestId("context-backdrop").click();

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(
    `\nT2 pre-verification summary: ${results.length - failed.length}/${results.length} passed`,
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error("PRETEST FATAL:", err);
  process.exit(2);
});
