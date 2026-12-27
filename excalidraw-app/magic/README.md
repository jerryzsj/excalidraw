# 魔法白板 · T2 产品界面（MagicApp 宿主）

本目录是 DSH 侧 **T2（产品界面）** 的隔离实现，位于 `excalidraw-app/magic/`，不触碰 `excalidraw-app/index.tsx`、`App.tsx`、`vite.config.mts`、`packages/*`（含 T1 的 `packages/excalidraw/magic/`）。

## 已实现（可操作）

- **F1 Chat**：输入/显示消息；区分「纯对话」与「修改请求」两种意图。
- **F2 语音**：语音转 prompt + 麦克风状态机；真实路径为浏览器原生 `SpeechRecognition`（见下）。
- **F3 批注**：「开始/结束批注」按钮随状态切换 + 「结束本轮」；右键历史版本可携带来源节点开始批注。
- **F4 历史**：历史树预览（点击只读回看）+ 右键菜单「开始批注 / 创建分支」。
- **画布联动**：`MagicHost` 在同一个真实 `Excalidraw` 实例上叠加 UI，通过 `onCanvasApi` 把命令式 API 暴露给 T1（CLI/MCP），实现"同一画布"读侧桥接；状态栏显示实时画布元素数。

## 真实 / 演示 / 未接入边界（诚实标注）

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 画布读侧 scene | 真实 | `MagicHost` 包装真实 Excalidraw 命令式 API（`getSceneElementsIncludingDeleted` 等）。 |
| 画布写入口 T1 | **未接入** | T2 类型层面不含写方法；AI 修改经 T5→T1 唯一入口，当前 T1 未接。 |
| 语音转写 | 真实路径（需浏览器） | `src/voice.ts` 使用 `SpeechRecognition`；无该 API 时如实返回 unavailable。 |
| T3 回合/批注 | 本地演示 | `createDemoAdapters` 仅让按钮可操作；真实互斥写权/版本节点未接入。 |
| T4 历史树 | 本地演示 | 演示树为固定示例数据；真实工作区/历史未接入。 |
| T5 AI 调度 | 本地演示 | 演示回显；真实 AI 未接入，不写画布。 |

界面顶部有醒目的「演示模式」横幅，状态栏逐项标注「未接入」。

## 语音：音频来源 / 识别路径 / 网络边界

- **音频来源**：麦克风实时输入。**不读取任何本地音频文件或私人凭据。**
- **识别路径**：浏览器 `SpeechRecognition`（`webkitSpeechRecognition` 回退）→ 浏览器/系统内置识别后端。
- **网络边界**：识别后端**通常由浏览器厂商/服务商云端处理，需要网络，非离线**。接入 UI 时已通过麦克风按钮下方提示"可能经浏览器/服务商处理，需网络"。
- **验证方式**：需真实浏览器（Chrome/Edge）+ 麦克风授权 + 网络；合成短句可经系统 TTS 播放后验证。当前 DSH 无头环境无法实测真实 STT，如实列为「未测/待浏览器验收」，未把本地演示当通过。

## 运行（隔离开发，独立端口/页面）

```bash
# 开发：独立端口 5174
pnpm --dir excalidraw-app exec vite --config magic/vite.config.mts

# 构建（产物到 excalidraw-app/magic/dist，隔离）
pnpm --dir excalidraw-app exec vite build --config magic/vite.config.mts
```

`?mode=unavailable` 可用全未接入适配器（语音仍为真实浏览器路径）。

## 测试

> 重要：DSH 沙箱把 `NODE_ENV` 设为 `production`，会导致 React 解析到 production 构建、`@testing-library` 的 `act()` 报错。**必须在进程级设 `NODE_ENV=test` 运行（不修改全局配置）。**

```powershell
$env:NODE_ENV = "test"
pnpm exec vitest run excalidraw-app/magic
```

## 统一入口（同画布桥接 + 外部 CLI/MCP 传输）

- `MagicHost` 通过 `onCanvasApi(api)` + 可选 `enableMagicBoard` 把 T1 的 `MagicBoard`/`MagicBoardServer` 接到**同一真实画布**：`canvasWrite` 状态变为可用；`开始/结束批注` 真实驱动 `acquireWriteLock("human")`/`releaseWriteLock("human")`（人机互斥写权）。
- 统一模式：`?mode=unified`（`excalidraw-app/magic/main.tsx`），暴露 `window.__magicBoard/__magicServer/__excalidrawAPI/__t2` 供浏览器 e2e（脚本命名为 `*.run-e2e.mjs`，避免被 Vitest 误收集）。
- 当前为 **T1 未冻结的并行快照**；待 T1 冻结后对同一最终指纹做正式入口 + 独立 CLI/MCP + T2 流程的完整回归。

## 外部 CLI/MCP 传输（正式接线，默认关闭）

- `MagicHost` 新增 `transport?: MagicTransportConfig`（`{ url, token, pollMs?, fetchTimeoutMs? }`），内部 `connectMagicBoardTransport` 接外部传输；**缺省不接线（边界安全）**，卸载 stop 清理，状态徽标（`data-testid="transport-status"`：未配置/连接中/已连接/断开被拒）。
- 探活：`probeMagicBoardTransport` 经 `/jsonrpc` 做只读 `board.get_state` 往返，驱动徽标；断连/被拒/超时可见为「断开/被拒」。
- 入口配置（`main.tsx` 读 URL 参数，非全局设置、不落盘凭据）：`?transportUrl=http://127.0.0.1:4200&token=<临时令牌>`（缺省无传输）。
- 独立三件套（隔离端口/临时令牌，见 `t1-server/README.md`）：
  1. 传输服务器：`T1_TRANSPORT_PORT=4202 T1_BOARD_TOKEN=... T1_ALLOWED_ORIGINS=http://127.0.0.1:5177 node t1-server/t1-transport-server.mjs`
  2. T2 宿主：`pnpm --dir excalidraw-app exec vite --config magic/vite.config.mts --host 127.0.0.1 --port 5177 --strictPort`
  3. 外部客户端：`node t1-server/t1-cli.mjs read-scene`（`T1_TRANSPORT_URL`/`T1_BOARD_TOKEN`）
- **真实 vs fixture**：外部 CLI/MCP 写路径（HTTP 传输 → 浏览器轮询 → MagicBoard → 画布）为真实；Chat AI（T5）为演示回显、语音为模拟 SpeechRecognition 事件、T3/T4 历史数据为演示示例，均未接真实服务。

## 文件结构

```
magic/
  main.tsx                独立开发入口
  index.html / vite.config.mts / styles.css
  src/
    types.ts              领域类型
    contracts.ts          T1/T3/T4/T5 显式契约
    state.ts              纯状态机（chat/mic/annotation/history）
    sceneBridge.ts        真实画布读侧桥（可测试）
    voice.ts              真实浏览器语音转写
    adapters.ts           未接入 + 本地演示适配器
    runtime.tsx           组装 hook（useMagic）
    components.tsx        展示组件
    MagicShell.tsx / MagicHost.tsx
  tests/                  state / adapters / components / sceneBridge / voice / MagicHost
```

## 许可

未改动上游 MIT 许可；本目录为增量实现。
