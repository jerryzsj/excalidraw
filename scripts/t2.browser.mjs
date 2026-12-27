// node scripts/t2.browser.mjs — real browser + actual T1 relay, synthetic local scene only.
import assert from "node:assert/strict";
import { log } from "node:console";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright";

import { sendCommand } from "./t1.mjs";
import { startT2 } from "./t2.mjs";

const out = resolve("node_modules/.t2-browser");
mkdirSync(out, { recursive: true });
process.env.TEMP = process.env.TMP = process.env.TMPDIR = out;
const port = 5273;
const origin = `http://127.0.0.1:${port}`;
// Use an actual offline Windows TTS voice. Only synthetic samples go into
// Chromium's virtual microphone, never the user's audio device.
const testSpeech = process.argv.includes("--speech");
const wave = resolve(out, "synthetic.wav");
if (testSpeech) {
  const { stdout: pcm } = await promisify(execFile)(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
      $ErrorActionPreference="Stop"
      Add-Type -AssemblyName System.Speech
      $format=[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
      $tts=[System.Speech.Synthesis.SpeechSynthesizer]::new()
      $stream=[IO.MemoryStream]::new()
      $tts.SelectVoice("Microsoft Huihui Desktop")
      $tts.SetOutputToAudioStream($stream,$format)
      $tts.Speak("画布上有什么")
      $tts.SetOutputToNull()
      $stream.WriteTo([Console]::OpenStandardOutput())
      $tts.Dispose()
      $stream.Dispose()
    `,
    ],
    { windowsHide: true, encoding: "buffer", timeout: 10000 },
  );
  assert(pcm.length > 16000 && pcm.length < 90000);
  const data = Buffer.concat([Buffer.alloc(24000), pcm, Buffer.alloc(96000)]);
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(wave, Buffer.concat([header, data]));
}
const server = await startT2(port);
let browser;
let page;
const errors = [];
const capture = (name) =>
  page.screenshot({ path: resolve(out, `${name}.png`) });
try {
  browser = await chromium.launch({
    executablePath: [
      chromium.executablePath(),
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find((path) => existsSync(path)),
    headless: true,
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--use-fake-device-for-media-stream",
      ...(testSpeech ? [`--use-file-for-fake-audio-capture=${wave}`] : []),
    ],
  });
  page = await browser.newPage({
    viewport: { width: 1366, height: 850 },
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const external = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin && url.protocol !== "data:") {
      external.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });
  page.on("pageerror", (err) => {
    errors.push(err.message);
    log("pageerror", err.message.slice(0, 250));
  });
  page.on("console", (m) => {
    if (m.type() === "error") {
      errors.push(m.text().slice(0, 240));
      if (errors.length < 6) {
        log("console error", errors.at(-1));
      }
    }
  });
  let diagnostics;
  page.on("websocket", (ws) =>
    ws.on("framereceived", ({ payload }) => {
      if (
        typeof payload !== "string" ||
        !payload.includes("vite-plugin-checker")
      ) {
        return;
      }
      const event = JSON.parse(payload);
      const items = Array.isArray(event.data?.data)
        ? event.data.data.map((d) => d.data)
        : [event.data?.data];
      for (const item of items) {
        if (item?.checkerId === "typescript") {
          diagnostics = item.diagnostics;
        }
      }
    }),
  );
  page.on("response", (r) => {
    if (r.status() >= 400) {
      log("http", r.status(), r.url().slice(0, 165));
    }
  });
  page.setDefaultTimeout(7500);
  const button = (name) => page.getByRole("button", { name, exact: true });
  let mediaProbe;
  // Only pause delivery of the real worklet result. Do not modify the
  // audio samples, the track, or the application's stop/cleanup handlers.
  const holdWorklet = (index) =>
    mediaProbe.evaluate(({ sessions }, id) => {
      const current = sessions[id];
      const { port } = current;
      const deliver = port.onmessage;
      port.onmessage = (event) => {
        current.resume = () => deliver.call(port, event);
      };
    }, index);
  const checkMedia = async (index, ended, step) => {
    // Keep references after React has unmounted the component. No calls to
    // stop/close in the test; inspect the native objects owned by the app.
    const expected = {
      sessions: index + 1,
      tracks: [ended ? "ended" : "live"],
      active: !ended,
      context: ended ? "closed" : "running",
    };
    let state;
    for (let i = 0; i < 40; ++i) {
      state = await mediaProbe.evaluate(({ sessions }, id) => {
        const { stream, tracks, context } = sessions[id];
        return {
          sessions: sessions.length,
          tracks: tracks.map((track) => track.readyState),
          active: stream.active,
          context: context.state,
        };
      }, index);
      if (
        state.context === expected.context &&
        state.active === expected.active
      ) {
        break;
      }
      await sleep(50);
    }
    assert.deepEqual(state, expected);
    log("PASS media", step, JSON.stringify(state));
  };
  let speechPosts = 0;
  const read = () => sendCommand(port, { command: "canvas.read" });
  const waitScene = async (test) => {
    let scene;
    for (let i = 0; i < 55; i++) {
      scene = await read();
      if (scene.ok && test(scene)) {
        return scene;
      }
      await sleep(90);
    }
    throw new Error(
      `Unexpected scene ${JSON.stringify([
        scene.code,
        scene.mode,
        scene.elements?.map((e) => e.type),
      ])}`,
    );
  };
  await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator(".t2-annotate:enabled").waitFor({ timeout: 45000 });
  await waitScene((s) => s.mode === "human" && !s.elements.length);
  assert.equal(await page.locator("canvas.interactive").count(), 1);
  await capture("entry");
  log("PASS unified T1 read + one mounted Excalidraw canvas");
  const canvas = await page.locator("canvas.interactive").elementHandle();
  const draw = async (x, y, w, h) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + w, y + h, { steps: 10 });
    await page.mouse.up();
  };
  const send = async (text) => {
    const input = page.getByLabel("Chat 输入");
    await input.fill(text);
    await input.press("Enter");
    await page.getByText(text, { exact: true }).last().waitFor();
  };
  const apply = async (scene, requestId) =>
    sendCommand(port, {
      command: "canvas.apply",
      turnId: scene.turnId,
      requestId,
      baseRevision: scene.revision,
      operations: [
        {
          op: "create",
          ref: "box",
          element: {
            type: "ellipse",
            x: 710,
            y: 210,
            width: 160,
            height: 100,
            strokeColor: "#1971c2",
          },
        },
      ],
    });
  await page.keyboard.press("r");
  await draw(400, 260, 195, 125);
  const original = await waitScene(
    (s) => s.elements.length === 1 && s.elements[0].type === "rectangle",
  );
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["scripts/t1.mjs", "--port", String(port), "read"],
    { windowsHide: true },
  );
  assert.deepEqual(JSON.parse(stdout).elements, original.elements);
  const png = await page.screenshot({
    clip: { x: 395, y: 255, width: 220, height: 155 },
  });
  await page.context().grantPermissions([], { origin });
  await button("语音输入").click();
  const mic = page.locator(".t2-voice [role=status]");
  await page
    .locator(".t2-voice .t2-voice__bubble")
    .getByText(/请使用文字|权限被拒绝|麦克风不可用|识别失败/)
    .waitFor();
  log(
    "PASS real browser voice unavailable / permission guard:",
    await mic.innerText(),
  );
  await button("关闭语音提示").click();
  if (testSpeech) {
    const endpoint = `${origin}/__t2/speech`;
    const postSample = async (body, headers = {}) => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "application/octet-stream",
          "X-T2-Speech": "local",
          ...headers,
        },
        body,
      });
      await response.text();
      return response.status;
    };
    assert.equal(await postSample("ab", { Origin: "null" }), 403);
    assert.equal(await postSample("ab", { "X-T2-Speech": "" }), 415);
    assert.equal(await postSample(Buffer.alloc(960002)), 413);
    assert.equal(await postSample(""), 400);
    assert.equal(await postSample("a"), 400);
    log(
      "PASS speech rejects foreign origin, missing opt-in, oversized, empty and malformed PCM",
    );
    assert.equal(await page.getByRole("log").count(), 0);
    await page.context().grantPermissions(["microphone"], { origin });
    mediaProbe = await button("语音输入").evaluateHandle((el) => {
      const prototype = el.ownerDocument.defaultView.AudioContext.prototype;
      const original = prototype.createMediaStreamSource;
      const sessions = [];
      prototype.createMediaStreamSource = function (stream) {
        const source = original.call(this, stream);
        const session = {
          stream,
          tracks: stream.getAudioTracks(),
          context: this,
        };
        const connect = source.connect;
        source.connect = function (node, ...args) {
          session.port = node.port;
          return connect.call(this, node, ...args);
        };
        sessions.push(session);
        return source;
      };
      return {
        sessions,
        restore: () => {
          prototype.createMediaStreamSource = original;
        },
      };
    });
    const posts = [];
    const checkCollapsedControls = async () => {
      assert.equal(await page.getByRole("log").count(), 0);
      await mic.getByText(/麦克风录音中/).waitFor();
      const stop = button("停止并提交语音");
      assert.equal(await stop.getAttribute("aria-pressed"), "true");
      await stop.click({ trial: true });
      await button("取消语音输入").click({ trial: true });
    };
    page.on("request", (req) => {
      if (req.url() === `${origin}/__t2/speech` && req.method() === "POST") {
        posts.push(req.postDataBuffer()?.length);
        speechPosts++;
      }
    });
    await button("语音输入").click();
    await button("停止并提交语音").waitFor();
    await checkMedia(0, false, "before stop");
    await checkCollapsedControls();
    await capture("listening");
    const result = page.waitForResponse(
      (r) =>
        r.url() === `${origin}/__t2/speech` && r.request().method() === "POST",
      { timeout: 48000 },
    );
    await holdWorklet(0);
    await sleep(1500);
    await button("展开或收起 Chat").click();
    await button("收起对话").click();
    await checkCollapsedControls();
    await sleep(1800);
    await button("停止并提交语音").click();
    await page.waitForFunction(
      ({ sessions }) => !!sessions[0].resume,
      mediaProbe,
      { timeout: 1500 },
    );
    await checkMedia(0, false, "worklet delivery pending");
    const stopping = button("正在停止，麦克风仍在使用");
    assert.equal(await stopping.getAttribute("aria-pressed"), "true");
    assert.equal(await stopping.isDisabled(), true);
    await mic.getByText(/麦克风仍在使用/).waitFor();
    await button("取消语音输入").click({ trial: true });
    assert.equal(posts.length, 0);
    await capture("stopping");
    await mediaProbe.evaluate(({ sessions }) => sessions[0].resume());
    await checkMedia(0, true, "normal stop");
    assert.equal(
      await button("语音输入").getAttribute("aria-pressed"),
      "false",
    );
    log(
      "PASS visible collapsed recording, stop kept active through pending worklet delivery",
    );
    const response = await result;
    assert.equal(response.status(), 200);
    const { text } = await response.json();
    log(
      "Speech:",
      browser.version(),
      "loopback PCM bytes",
      posts,
      "transcript",
      JSON.stringify(text),
    );
    assert.equal(text, "画布上有什么");
    assert.equal(posts.length, 1);
    assert.ok(posts[0] >= 3200 && posts[0] <= 960000);
    await page
      .getByRole("log")
      .getByText("我 · 语音", { exact: true })
      .waitFor();
    assert.equal(
      await page.getByRole("log").getByText(text, { exact: true }).count(),
      1,
    );
    await page.getByText(/矩形 × 1/).waitFor();
    assert.equal((await read()).revision, original.revision);
    await capture("voice-prompt");
    log(
      "PASS offline synthetic voice via Chromium media stream, real Windows recognizer, same Chat prompt and T1 read",
    );
    await button("语音输入").click();
    await button("停止并提交语音").waitFor();
    await checkMedia(1, false, "before collapse");
    await button("收起对话").click();
    await checkMedia(1, false, "collapsed");
    await checkCollapsedControls();
    await button("展开或收起 Chat").click();
    await checkMedia(1, false, "reopened");
    await button("收起对话").click();
    await checkCollapsedControls();
    await button("取消语音输入").click();
    await checkMedia(1, true, "cancel");
    await button("语音输入").waitFor();
    assert.equal(await mic.count(), 0);
    await button("展开或收起 Chat").click();
    assert.equal(posts.length, 1);
    assert.equal(await page.getByRole("log").getByText("我 · 语音").count(), 1);
    log("PASS cancel while listening without another audio upload or prompt");
  }
  const lookup = await sendCommand(port, {
    command: "canvas.getElements",
    ids: [original.elements[0].id],
  });
  assert.deepEqual(lookup.elements, original.elements);
  assert.equal((await apply(original, "human-rejected")).code, "WRITE_DENIED");
  await send("画布上有什么？");
  await page
    .getByText(/矩形 × 1/)
    .last()
    .waitFor();
  await send("这个方案合理吗？");
  await page.getByText(/问题未发送/).waitFor();
  await page.getByLabel("输入意图").selectOption("change");
  await send("添加椭圆");
  await page.getByText(/AI 修改尚未接入/).waitFor();
  assert.equal((await read()).revision, original.revision);
  await capture("chat");
  log(
    "PASS manual rectangle visible via CLI and local answer, no edits on questions or unavailable change, WRITE_DENIED for human",
  );
  await button("收起对话").click();
  const toggleHistory = () => button("历史版本").click();
  await toggleHistory();
  await button("保存快照").click();
  await button("预览 快照 1，主线").waitFor();
  await button("开始批注").click();
  await button("结束批注").waitFor();
  await page.mouse.click(860, 520);
  await page.keyboard.press("p");
  await draw(510, 410, 90, 55);
  const drawn = await waitScene((s) =>
    s.elements.some((e) => e.type === "freedraw"),
  );
  await send("请留意这个斜线");
  await page.getByText("文本批注", { exact: true }).waitFor();
  await send("结束批注");
  await button("开始批注").waitFor();
  await page.getByText(/批注已结束，已保留/).waitFor();
  assert.equal((await read()).revision, drawn.revision);
  await button("开始批注").click();
  await button("结束批注").click();
  await button("开始批注").waitFor();
  await page.getByLabel("输入意图").selectOption("note");
  await send("从 Chat 开始新一轮批注");
  await button("结束批注").waitFor();
  await send("结束批注");
  await button("开始批注").waitFor();
  assert.equal((await read()).revision, drawn.revision);
  log(
    "PASS button and Chat start, native freedraw + chat note, chat end and button end",
  );
  await toggleHistory();
  const old = button("预览 快照 1，主线");
  await old.click();
  await page.locator(".t2-preview canvas").waitFor();
  const readonly = await waitScene((s) => s.mode === "history");
  assert.equal((await apply(readonly, "history-rejected")).code, "READ_ONLY");
  await page.keyboard.press("Delete");
  await draw(740, 220, 30, 50);
  assert.deepEqual((await read()).elements, drawn.elements);
  await old.click({ button: "right" });
  assert.equal(await page.getByRole("menuitem").count(), 2);
  await capture("history");
  await page.getByRole("menuitem", { name: "开始批注" }).click();
  await button("结束批注").waitFor();
  await send("旧稿只加文字");
  await button("结束批注").click();
  await page.locator(".t2-preview").getByText("旧稿只加文字").waitFor();
  await button("返回当前画布").click();
  await waitScene((s) => s.mode === "human");
  await toggleHistory();
  await old.click({ button: "right" });
  await page.getByRole("menuitem", { name: "创建分支" }).click();
  await page.getByText(/本地分支保留了原快照/).waitFor();
  await button("返回当前画布").click();
  assert.deepEqual((await read()).elements, drawn.elements);
  assert.equal(await canvas.evaluate((el) => el.isConnected), true);
  log(
    "PASS historical preview, READ_ONLY, both node actions, original scene and same canvas retained",
  );
  const chatInput = page.getByLabel("Chat 输入");
  const branches = page.getByLabel("切换对话分支");
  await chatInput.fill("主线尚未发送");
  await branches.selectOption({ label: "分支 2" });
  await waitScene((s) => s.mode === "history");
  assert.equal(await chatInput.inputValue(), "");
  await send("画布上有什么？");
  await page
    .getByRole("log")
    .getByText(/分支 2 .*画布共有 1 个元素，矩形 × 1/)
    .waitFor();
  assert.equal(await page.getByLabel("输入意图").isDisabled(), true);
  await chatInput.fill("旧对话的独立草稿");
  await capture("old-thread");
  await button("返回当前画布").click();
  await waitScene((s) => s.mode === "human");
  assert.equal(await chatInput.inputValue(), "主线尚未发送");
  await branches.selectOption({ label: "分支 2" });
  await button("返回当前画布").waitFor();
  assert.equal(await chatInput.inputValue(), "旧对话的独立草稿");
  await button("返回当前画布").click();
  await waitScene((s) => s.mode === "human");
  assert.deepEqual((await read()).elements, drawn.elements);
  log(
    "PASS detached thread queries only its snapshot and each draft survives switching",
  );
  const count = async () =>
    Number(await page.locator(".t2-history-toggle small").innerText());
  const previous = await count();
  await page.mouse.click(845, 330);
  await page.keyboard.press("v");
  await draw(400, 300, 33, 15);
  // Deselect before the handoff. A later deselection has its own native undo entry.
  await page.mouse.click(925, 495);
  const shifted = await waitScene(
    (s) => s.elements[0].x !== drawn.elements[0].x,
  );
  await page.getByLabel("画布写权").click();
  await button("AI").click();
  const ai = await waitScene((s) => s.mode === "ai");
  assert.deepEqual(ai.elements, shifted.elements);
  await page
    .locator(".t2-history-toggle")
    .getByText(String(previous + 1), { exact: true })
    .waitFor();
  await draw(820, 200, 40, 42);
  assert.deepEqual((await read()).elements, ai.elements);
  const receipt = await apply(ai, "real-apply");
  assert.equal(receipt.ok, true, JSON.stringify(receipt));
  await page.getByLabel("画布写权").click();
  await button("人工").click();
  const applied = await waitScene(
    (s) =>
      s.mode === "human" &&
      s.elements.some((e) => e.id === receipt.created.box),
  );
  assert.equal(applied.elements.length, drawn.elements.length + 1);
  await toggleHistory();
  await page
    .getByText("主线 · 我 · 交接前的人工编辑", { exact: true })
    .waitFor();
  await page.getByText("主线 · AI · 本地工具写入", { exact: true }).waitFor();
  assert.equal(await count(), previous + 2);
  await capture("handoff");
  await toggleHistory();
  log("PASS distinct local snapshots for user edit and subsequent CLI write");
  await send("画布上有什么？");
  await page.getByText(/椭圆 × 1/).waitFor();
  await button("收起对话").click();
  await page.mouse.click(920, 490);
  await page.keyboard.press("Control+z");
  await waitScene(
    (s) =>
      s.elements.length === drawn.elements.length &&
      !s.elements.some((e) => e.id === receipt.created.box),
  );
  await page.keyboard.press("Control+Shift+z");
  await waitScene((s) => s.elements.some((e) => e.id === receipt.created.box));
  assert.equal(await canvas.evaluate((el) => el.isConnected), true);
  log(
    "PASS AI grant from real host, manual lock, canvas.apply, UI observes ellipse, native undo/redo",
    receipt.created.box,
  );
  await button("展开或收起 Chat").click();
  const oldChat = await page.locator(".t2-chat").elementHandle();
  if (testSpeech) {
    await button("语音输入").click();
    await button("停止并提交语音").waitFor();
    await checkMedia(2, false, "before switching conversation");
  }
  await button("＋ 新对话").click();
  await page.getByText(/已创建本地分支/).waitFor();
  assert.equal(await oldChat.evaluate((el) => el.isConnected), false);
  if (testSpeech) {
    await checkMedia(2, true, "Chat unmounted");
    await page.setViewportSize({ width: 390, height: 800 });
    await button("收起对话").click();
    for (const id of [3, 4]) {
      await button("语音输入").click();
      await button("停止并提交语音").waitFor();
      await mic.getByText(/麦克风录音中/).waitFor();
      await holdWorklet(id);
      await sleep(380);
      if (id === 3) {
        await capture("mobile-listening");
      }
      await button("停止并提交语音").click();
      await mic.getByText(/麦克风仍在使用/).waitFor();
      await checkMedia(id, false, "narrow collapsed stopping");
      if (id === 3) {
        await button("取消语音输入").click();
        await checkMedia(id, true, "cancel during stop");
      } else {
        await mic.getByText(/停止录音超时/).waitFor();
        await checkMedia(id, true, "worklet timeout");
        await button("关闭语音提示").click();
      }
      await mediaProbe.evaluate(
        ({ sessions }, index) => sessions[index].resume(),
        id,
      );
    }
    await button("展开或收起 Chat").click();
    assert.equal(await page.getByRole("log").getByText("我 · 语音").count(), 0);
    assert.equal(speechPosts, 1);
    log(
      "PASS narrow collapsed cancellation and timeout ignore late worklet delivery",
    );
    await mediaProbe.evaluate((probe) => probe.restore());
    await mediaProbe.dispose();
  }
  assert.equal(
    await page.getByLabel("切换对话分支").locator("option").count(),
    4,
  );
  assert.equal(
    await page.getByRole("log").getByText("旧稿只加文字").count(),
    0,
  );
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator(".mobile-toolbar").waitFor();
  await button("语音输入").click({ trial: true });
  await page.getByLabel("Chat 输入").fill("画布上有什么？");
  await button("发送").click();
  await page.getByText(/椭圆 × 1/).waitFor();
  await capture("mobile");
  await toggleHistory();
  await page.getByRole("group", { name: "版本树" }).waitFor();
  assert.equal(
    await canvas.evaluate((el) => {
      const doc = el.ownerDocument;
      return doc.body.scrollWidth <= doc.defaultView.innerWidth;
    }),
    true,
  );
  log("PASS new conversation, separate local branch and narrow screen history");
  await toggleHistory();
  await page.setViewportSize({ width: 1366, height: 850 });
  await page.locator(".mobile-toolbar").waitFor({ state: "hidden" });
  if (testSpeech) {
    await chatInput.fill("保留手写草稿");
    await button("语音输入").click();
    await button("停止并提交语音").waitFor();
    await sleep(3300);
  }
  // A synthetic text item delays the PNG drop. The actual editor tracks
  // pending input and T1 decides when it can answer canvas.read.
  const drop = await canvas.evaluateHandle(
    (element, { bytes, delay }) => {
      const win = element.ownerDocument.defaultView;
      const transfer = new win.DataTransfer();
      transfer.items.add(
        new win.File([new Uint8Array(bytes)], "fixture.png", {
          type: "image/png",
        }),
      );
      let release;
      if (delay) {
        const pending = {
          kind: "string",
          type: "text/plain",
          getAsString(callback) {
            release = () => callback("");
          },
        };
        Object.defineProperty(transfer, "items", {
          value: [...transfer.items, pending],
        });
      }
      element.dispatchEvent(
        new win.DragEvent("drop", {
          dataTransfer: transfer,
          clientX: 920,
          clientY: 450,
          bubbles: true,
          cancelable: true,
        }),
      );
      return { release };
    },
    { bytes: Array.from(png), delay: testSpeech },
  );
  if (testSpeech) {
    try {
      assert.equal((await read()).code, "NOT_READY");
      const response = page.waitForResponse(
        (r) =>
          r.url() === `${origin}/__t2/speech` &&
          r.request().method() === "POST",
        { timeout: 48000 },
      );
      await button("停止并提交语音").click();
      assert.equal((await (await response).json()).text, "画布上有什么");
      await page.getByText("语音未提交", { exact: true }).waitFor();
      assert.equal(await chatInput.inputValue(), "保留手写草稿");
      await capture("voice-recovery");
      await button("插入草稿").click();
      assert.equal(await chatInput.inputValue(), "保留手写草稿\n画布上有什么");
      assert.equal(speechPosts, 2);
      assert.equal(
        await page.getByRole("log").getByText("我 · 语音").count(),
        0,
      );
      log(
        "PASS real transcription survives T1 NOT_READY during a delayed synthetic file drop, explicit insertion only",
      );
    } finally {
      await drop.evaluate(({ release }) => release());
    }
  }
  await drop.dispose();
  const imageScene = await waitScene((s) => s.fileIds.length === 1);
  await waitScene((s) =>
    s.elements.some((e) => e.type === "image" && e.status === "saved"),
  );
  await toggleHistory();
  await button("保存快照").click();
  await page.locator(".t2-history-preview[aria-current=true]").click();
  await page.locator(".t2-preview canvas").waitFor();
  await page.locator(".t2-preview").getByText("4 个元素").waitFor();
  await capture("files");
  await button("返回当前画布").click();
  await waitScene((s) => s.mode === "human");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("canvas.interactive").waitFor();
  await waitScene(
    (s) =>
      s.fileIds[0] === imageScene.fileIds[0] &&
      s.elements.length === imageScene.elements.length,
  );
  await page.locator(".t2-annotate:enabled").waitFor();
  assert.equal(await page.locator(".t2-history-toggle small").innerText(), "1");
  log(
    "PASS native image drop, snapshot preview with files and reload of original canvas, local sessions reset",
  );
  for (let i = 0; diagnostics === undefined && i < 200; i++) {
    await sleep(100);
  }
  assert.deepEqual(diagnostics, []);
  const overlay = page.locator("vite-plugin-checker-error-overlay");
  assert.equal(await overlay.count(), 1);
  assert.equal(await overlay.locator("main").count(), 0);
  assert.equal(await page.locator("vite-error-overlay").count(), 0);
  log("PASS real Vite checker finished, 0 TypeScript diagnostics, no badge");
  assert.deepEqual(external, []);
  assert.deepEqual(errors.slice(0, 5), []);
  log("PASS no off-origin page requests or browser errors");
} catch (e) {
  if (page) {
    await capture("failure").catch(() => {});
  }
  throw e;
} finally {
  await browser?.close();
  await server.close();
}
