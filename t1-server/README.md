# T1 传输入口（正式）

T1 唯一 AI 画布写入口的**正式外部传输**：标准 MCP stdio + 可启动 CLI，经本地 HTTP
传输服务器转发到真实 Excalidraw 画布上的 `MagicBoard`（复用唯一写入口、写权与版本保护）。

## 组件

| 文件 | 角色 |
|---|---|
| `t1-transport-server.mjs` | Node HTTP 传输服务器（JSON-RPC over HTTP），仅监听 127.0.0.1 |
| `t1-mcp-server.mjs` | 标准 MCP stdio server（换行分隔 JSON-RPC） |
| `t1-cli.mjs` | 单条命令 CLI |
| `t1-http-client.mjs` | 被 MCP/CLI 复用的 HTTP 客户端 |

浏览器侧接线 `connectMagicBoardTransport` 位于 `packages/excalidraw/magic/transport.ts`
（从 `@excalidraw/excalidraw` 导出），宿主（含 T2 统一画布）显式调用后即可接入。

## 启动（默认关闭，需显式启动三部分）

```bash
# 1) 宿主：Vite 源码宿主（参考实现，见 examples/t1-magic-e2e），端口 4199
cd examples/t1-magic-e2e && pnpm exec vite --mode development

# 2) 传输服务器：仅 127.0.0.1:4200，令牌默认 t1-local
node t1-server/t1-transport-server.mjs

# 3) 外部客户端：MCP stdio 或 CLI
node t1-server/t1-mcp-server.mjs              # MCP（stdin/stdout）
node t1-server/t1-cli.mjs read-scene          # CLI
```

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `T1_TRANSPORT_PORT` | `4200` | 传输服务器监听端口（仅 127.0.0.1） |
| `T1_BOARD_TOKEN` | `t1-local` | 画布令牌，区分不同画布；临时值，不持久化、不提交 |
| `T1_ALLOWED_ORIGINS` | `http://127.0.0.1:4199,http://localhost:4199` | 允许的浏览器 Origin（逗号分隔） |
| `T1_TRANSPORT_URL` | `http://127.0.0.1:4200` | MCP/CLI 连接传输服务器的地址 |

## 安全边界

- 默认不启动：`t1-transport-server.mjs` 需显式运行，不随宿主/测试自动拉起。
- 仅监听 `127.0.0.1`，不暴露局域网。
- 浏览器端点 `/poll`、`/respond` 校验 `Origin`，拒绝跨站页面劫持。
- 所有端点校验 `x-board-token`，防止连到错误画布；令牌为进程内临时值，不持久化。
- `/jsonrpc`（外部客户端）拒绝带未授权 `Origin` 的浏览器跨站请求；Node 客户端（无 Origin）正常。

## 限制

- 一个传输服务器当前服务一个画布（单板）；多画布/多板路由属 T3/T4 范围。
- `board.undo`/`board.redo` 是验证工具，依赖宿主接入原生撤销（参考宿主在 dev 模式经
  `window.h.app.actionManager` 接线）；生产由人工 Ctrl+Z/Ctrl+Shift+Z 完成，写入的可撤销性由
  `captureUpdate: IMMEDIATELY` 保证。
- Playwright 仅用于端到端验证（`examples/t1-magic-e2e/run-e2e.mjs`），不在正式传输路径中。
