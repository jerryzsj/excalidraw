# T1 画布命令与验收记录

## 启动

在仓库根目录使用已有 Node 和已安装的 workspace 依赖。只启动一个 T1 编辑器页面。T1 模式保留原生缓存，验收可使用独立端口隔离原有浏览器数据。端口可以更换，页面和 CLI 必须一致。

```powershell
Push-Location excalidraw-app
$env:VITE_APP_ENABLE_ESLINT = 'false'
node ..\node_modules\vite\bin\vite.js --mode t1 --host 127.0.0.1 --port 41863 --strictPort
```

打开 [本地编辑器](http://127.0.0.1:41863/)。在另一个位于根目录的终端执行下列命令。第一条读场景，第二条启动 MCP stdio 服务，供 MCP 客户端使用。

```powershell
node scripts/t1.mjs --port 41863 read
node scripts/t1.mjs --port 41863 mcp
```

MCP 的进程使用 `node`，参数依次为 `scripts/t1.mjs`、`--port`、`41863`、`mcp`，工作目录为本仓库根目录。支持 JSON-RPC 的 initialize、ping、tools/list、tools/call。工具名与下表完全相同，arguments 省略 command 字段。返回的 content[0].text 是 JSON 字符串，业务拒绝同时标记 isError。

## MCP stdio 给 T2 的调用约定

保持一个子进程和两条管道，UTF-8 每行一个 JSON 值。每个进程单独协商版本。以下每一步均等待上一步有响应的请求返回。示例中的通知没有 id，不会得到响应。

1. 单独发送 `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t2","version":"1"}}}`。校验成功响应里的 id、protocolVersion 和 capabilities.tools。客户端不支持协商结果时关闭连接。
2. 发送 `{"jsonrpc":"2.0","method":"notifications/initialized"}`，再发送 `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`。应只收到 id 2 的工具清单。过早调用或列举工具返回 T1 自定义错误 `-32002`。重复初始化返回 `-32600`。允许 ping。
3. 发送 `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"canvas.read","arguments":{}}}`，解析 `result.content[0].text`。调用画布时检查 JSON-RPC 的 error、工具的 isError 和画布的 ok。读完后按下文的 turnId、baseRevision 和 requestId 约定写入。结束时关闭 stdin。

T1 支持 2024-11-05、2025-03-26、2025-06-18、2025-11-25 的上述工具子集。未知版本建议使用本实现最新的 2025-11-25，客户端须确认是否接受。按 [MCP 三月版批次](https://modelcontextprotocol.io/specification/2025-03-26/basic#batching)、[初始化规则](https://modelcontextprotocol.io/specification/2025-03-26/basic/lifecycle)、[六月版变更](https://modelcontextprotocol.io/specification/2025-06-18/changelog) 与 [JSON-RPC 批处理](https://www.jsonrpc.org/specification#batch)，仅在已协商三月版后接收非空请求数组。initialize 禁止放入批次。逐项按序执行，按 id 配对，单条有效请求也返回数组，通知不占位，纯通知批次无输出。空数组及其他版本的数组返回单个 `-32600`。单项出错不回滚其他项。一个 canvas.apply 才对应一次独立的画布提交，多个 apply 不共享修订或事务。

校验 clientInfo、capabilities 的必需字段和对应版本定义的嵌套类型，容许扩展能力，不启用它们。无效工具名、错误的调用结构返回 `-32602`。参数对象不满足工具静态规则时，前三个版本返回 `-32602`，[十一月版](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) 以 isError 返回 INVALID_ACTION。以上均不转发。编辑器的业务拒绝始终通过工具结果返回。

### Schema 方言及限度

三个 inputSchema 在四个版本中均显式声明 `https://json-schema.org/draft/2020-12/schema`。按 [MCP 方言约定](https://modelcontextprotocol.io/specification/2025-11-25/basic#schema-dialect)，校验器必须理解该方言，否则应报告不支持。客户端不要剥掉 $schema 或忽略未知关键字。使用 Ajv 8 的 `ajv/dist/2020`。首点用 prefixItems 固定为 [0,0]，后续每一点由 items 校验二维坐标和范围，contains 排除整条路径均为原点。长度允许 2–10000。见 [JSON Schema 数组](https://json-schema.org/understanding-json-schema/reference/array)。

实测 Ajv 8.17.1 默认的 2020-12 校验器会对三个 points 规则各提示一次 `strict mode: "prefixItems" is 1-tuple, but minItems or maxItems/items are not specified or different`。这是 [strictTuples](https://ajv.js.org/strict-mode.html) 检查变长列表时产生的提示。在 strict 全开且不另设 strictTuples 时会拒绝编译。测试设置 `strict: true, strictTuples: "log"`，收集并核对三条提示和路径，其他严格检查仍报错。逐项检查客户端验证结果、真实子进程答复及中转收到的内容，含首点、第二至第四点和第 10000 点。旧快照未标方言时，Ajv 6.12.6 及 Ajv 8 宽松 Draft 7 会放过非零首点。现在两个 Draft 7 校验器均在编译阶段明确拒绝未知方言。T1 不提供 Draft 7 模式。

Schema 描述可静态校验的参数形状和范围。按 [JSON Schema 字符串语义](https://json-schema.org/draft/2020-12/json-schema-core#section-4.2.1) 和 [maxLength](https://json-schema.org/draft/2020-12/json-schema-validation#section-6.3.1)，工具声明、stdio 预检和画布统一按 Unicode 码点计数。ID、requestId、turnId、baseRevision 限 256，ref 限 128，文字限 50000。😀 算 1，分解的 `e\u0301` 算 2，输入保持原样。传输字节上限另计。跨动作唯一性、目标类型、绑定、最终跨度、写权和修订仍由画布检查。T1 运行时无需 Ajv，独立验证测试复用工作区已有依赖。

### MCP 参数与错误响应

- `tools/list` 一页返回全部三个工具，不发 nextCursor。省略 cursor 才能列举。显式传入数字、空串、未签发的字符串等均返回 -32602。非字符串不符合类型，字符串还要来自有效分页上下文。四版[分页规范](https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/pagination)均建议对无效游标返回此错误。
- `initialize`、`ping`、`tools/list`、`tools/call` 的 `params._meta` 可省略，存在时须为对象。按四版[官方 JSON Schema](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/main/schema)，请求 progressToken 可为字符串或整数，包括空串、0 和负数。错误元数据返回 -32602，不转发。合法扩展值保持不透明。元数据位于 arguments 之外，不进入画布。T1 不发送可选的进度通知。
- `notifications/initialized` 的元数据是开放字典。格式错误时不响应、不改变阶段。自[六月版](https://modelcontextprotocol.io/specification/2025-06-18/basic#meta)起按规范检查键名与可选前缀，允许规范保留的命名空间。[十一月版](https://modelcontextprotocol.io/specification/2025-11-25/basic#meta)推荐反向域名，T1 不将此建议作为强制条件。前两版不追加后续版本的键名限制。
- 可识别的请求 ID 在错误响应中原样返回，包括 0 和空字符串。协商为[十一月版](https://modelcontextprotocol.io/specification/2025-11-25/basic#error-responses)后，如果无法取得有效 ID，则省略 id。[该版 Schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/schema/2025-11-25/schema.json#L1529-L1548) 允许缺省，拒绝 null。前三版的错误 Schema 同时要求 id 存在且为字符串或整数，无法表达未知 ID。此时和协商前按 [JSON-RPC 2.0 §5](https://www.jsonrpc.org/specification#response_object) 回退到 `id: null`。这类错误响应不能通过旧版 MCP 错误 Schema。

## 普通 CLI

在页面底部点「AI」交权，然后执行以下 PowerShell 示例。普通 CLI 从标准输入接收一个 UTF-8 JSON 对象，成功退出码为 0，拒绝时为 1。改动前重新读场景。点回「人工」后使用 Ctrl+Z 和 Ctrl+Shift+Z 验收。

```powershell
$scene = node scripts/t1.mjs --port 41863 read | ConvertFrom-Json
$batch = @{
  command = 'canvas.apply'
  requestId = [guid]::NewGuid().ToString()
  turnId = $scene.turnId
  baseRevision = $scene.revision
  operations = @(
    @{ op='create'; ref='box'; element=@{type='rectangle'; x=120; y=180; width=180; height=96} }
  )
}
$batch | ConvertTo-Json -Depth 12 -Compress | node scripts/t1.mjs --port 41863
```

## 稳定接口与分工

T2 和 T5 从同一编辑器宿主获取 `canvasHost.dispatch`，类型为 [CanvasDispatch](./contracts.ts)。无需再创建编辑器或自建一条写入路径。CLI、MCP 和进程内调用共用 [gateway.ts](./gateway.ts)。在 T1 模式中，宿主关闭上游 AI 入口、远程协作、跨标签同步及运行中 URL 换场景，保留原生人工编辑、渲染、历史和 LocalData。普通启动不挂载 T1 通道。

| command | 请求参数 | 成功结果 |
|---|---|---|
| `canvas.read` | 无 | 未删除元素的独立副本、原生 ID、sceneId、turnId、mode、revision、viewport、viewBackgroundColor 和 fileIds |
| `canvas.getElements` | `ids: string[]` | 按请求顺序去重的同结构结果。缺失或已删除 ID 导致整次查询失败 |
| `canvas.apply` | `requestId, turnId, baseRevision, operations` | `{ok:true,requestId,revision,created,updated,deleted}`。created 将 ref 映射为原生 ID，后两项含受绑定关系影响的 ID |

`viewport.bounds` 是场景坐标，`intersectingIds` 表示包围盒与视口相交。屏外元素仍在 elements 中，遮挡和裁剪由渲染器决定。fileIds 为元素引用，图片字节由宿主和 T4 管理。写入直接使用场景坐标。

```ts
import type { CanvasDispatch, CanvasOperation, CanvasRead } from "./canvas-gateway/contracts";

async function applyCanvasBatch(
  dispatch: CanvasDispatch, requestId: string,
  plan: (scene: CanvasRead) => Promise<CanvasOperation[]>,
) {
  const scene = await dispatch({ command: "canvas.read" });
  if (!scene.ok || !("elements" in scene) || scene.mode !== "ai") {
    throw new Error(scene.ok ? "AI turn required" : scene.code);
  }
  // 提交时保留生成动作所依据的场景修订。
  const operations = await plan(scene);
  return dispatch({
    command: "canvas.apply", requestId, operations,
    turnId: scene.turnId, baseRevision: scene.revision,
  });
}
```

每批 1–500 个动作。create 用唯一的 ref 和 element，update 用 id 和 patch，delete 用 id。一个已有 ID 每批最多直接操作一次。支持 rectangle、ellipse、diamond、text、line、arrow、freedraw 的创建和相应属性修改。形状需正宽高。文字需 text，可带 fontSize。路径使用从 [0,0] 开始的相对 points，2–10000 点。线和箭头创建也可传 width、height。样式白名单见 [contracts.ts](./contracts.ts)，默认蓝色。拒绝改内部版本字段、锁定对象、受约束箭头的直接移位、绑定文字独立移位和直接删除 frame 或 magicframe。删除容器会处理绑定文字并修复箭头关联。T6/T7 的文件、HTML 资源和截图生成由相应模块管理。

T2 调用 `canvas.apply` 时还需注意以下边界，命令和回执字段保持不变。

- 线与箭头的最终点集在 x、y 各轴的最大值减最小值均须 ≤ 75,000 px。创建、改点和移动绑定图形造成的间接超限都会使整批返回 `INVALID_ACTION`。该上限不适用于绝对坐标、普通图形或自由笔迹。
- 已有图形移出框时更新 `frameId`，绑定文字跟随容器。与原框部分重叠时保留原归属，完全离开后仅在完整落入唯一目标框时入框，否则脱离。箭头另按原生端点规则处理。没有拖放指针，涉及组成员换框或多个候选框时返回 `UNSUPPORTED`，进入锁定框返回 `LOCKED`。未新增显式指定框或组重排接口。
- 对已有便签的文字 ID 修改 `fontSize` 会更新字号上限 `baseFontSize`。长文字由原生排版自动缩小，读回的显示字号可能低于上限。
- 对箭头绑定文字，`canvas.read` 和 `canvas.getElements` 的 x、y 反映当前渲染位置。旧文件的原始文字坐标可能滞后，读取不会回写文件。

无效批次在修改真实场景前拒绝。实际变更通过一次 `updateScene` 和 `CaptureUpdateAction.IMMEDIATELY` 进入原生历史，等待包含目标 ID 的 durable 增量及 onChange，并核对元素版本和删除状态。确认后才应用绑定文字容器的高度缓存变更。无变化不提交。成功表示编辑器已确认，不保证同步落盘。首次返回后，同一授权内缓存最近 128 个成功请求的回执，原样重放返回原回执，同 ID 改参数报 DUPLICATE_REQUEST。重载和交权会使旧修订失效。

- 权限不足、只读、过期分别返回 WRITE_DENIED、READ_ONLY、STALE_SCENE。BUSY 或 NOT_READY 时等待当前操作或初始化结束。历史预览可读。
- 参数、目标、锁定及不支持的操作分别返回 INVALID_ACTION、ELEMENT_NOT_FOUND、LOCKED、UNSUPPORTED。失败形态为 `{ok:false,code,message}`。
- 编辑器 4 秒确认超时返回 NOT_CONFIRMED。中转超时 8 秒，CLI 10 秒。传输中断或结果不明时可能收到 RESULT_UNKNOWN。超时不能证明操作未执行或已回滚。等待通道可用后重新 canvas.read，对照 revision、目标 ID、属性和预期变化，必要时再次核实。切勿自动重发写入。
- 开发通道仅绑定 127.0.0.1，信任本机进程。页面通过同源 SSE 接收命令。0 页、多页、跨源、抢占中转都会被拒绝。请求上限 1 MiB，页面响应上限 32 MiB。未提供公网、多租户认证或生产部署。

[useCanvasHost](./useCanvasHost.tsx) 的 setAccess({sceneId,turnId,mode}) 仅供受信宿主和未来 T3 调用。mode 为 human、ai、history。每次授权提供新 turnId，场景或分支改变时更新 sceneId。返回 false 表示当前不能切换，保留原状态。返回 true 后等 React 提交交互锁，重新读取授权上下文。不要从模型输入中获取写权。T1 不要求 AI 续改前存在人工节点。T3 尚未接入，页面按钮只提供本地交接和只读验证，不实现版本树、分支、发号和批注流程。原生撤销仅覆盖当前编辑历史。T1 未执行 T2 产品工作流、T4 版本恢复、T5 模型调度或 T6/T7 资源联调。

## 2026-12-27 21:47–21:54 MCP 兼容边界复验（UTC+8）

修前于 21:47:31 取样，最终代码于 21:53:56 开始复验、21:54:57 复核。表内为 SHA-256 前 16 位。未修改 T2、原生编辑器、画布网关的 写权或历史实现。T2 须对新指纹复验。

| 运行文件 | 修前 | 冻结 |
|---|---|---|
| `scripts/t1.mjs` | `7F19BFCCA20A8C8F` | `0A692C13D3DFCF8D` |
| `scripts/t1-mcp-schema.mjs` | `838AD2E398E67D40` | `877C9041000278F6` |
| `excalidraw-app/canvas-gateway/contracts.ts` | `03715C589CBFF5D6` | `8EB439F8C5CDF818` |
| `excalidraw-app/canvas-gateway/operations.ts` | `CBD4C7916723B635` | `50F72A0B66FCE0C7` |

- 独立客户端等待实际 stdio 子进程协商与发现，再用 Ajv 8.17.1 逐版编译原样返回的三个工具 Schema，比较校验结果、工具响应和内存中转的实际收件。另按四版官方 Schema 的相关字段核验元数据、游标和错误 id。未做完整 MCP 认证。官方定义首次读取成功，随后在线重复拉取三次连接超时，均退出 1。使用首次取得的定义子集在内存复跑，修前修后探针均退出 0。进程退出成功本身不能证明协议正确。
- 修前四版的公开 Schema 均接受 129 个 emoji 的 ID，stdio 在转发前拒绝。ref 的 65 个 emoji、文字的 25001 个 emoji 同样复现。修后精确上限能转发，超一拒绝，保留全角空白、组合字符及已有边界检查。新增 Unicode 正反例每版 69 次。原生操作层另测字符串原样保留和读写上限。
- 数字游标原先返回全部工具，`_meta: []` 仍能初始化，错误的通知元数据仍开放工具，错误的请求进度参数仍转发。修后无效游标与请求元数据返回 -32602，错误通知无输出且阶段不变。十一月版未知 ID 修前输出 null，修后省略。方法字段无效但 id 为 0 时由 null 修为 0。旧版未知 ID 取舍见上文。
- 新用例跑旧实现时，外部协议 7 通过、22 失败，原生 Unicode 定向 2 失败，均退出 1。修正实现后这两组分别 29/29、2/2。第一轮组合检查有一处测试模板字符串 ESLint 警告，退出 1，修正后完整复跑。
- 最终外部协议 29/29，3.98 秒。独立 Chrome 1/1，6.30 秒。Vitest 11 个文件，521 通过、33 上游跳过，27.93 秒，含 T1 的 59 项。全项目 tsc 18.67 秒，11 个 T1 文件 ESLint 14.66 秒、Prettier 0.85 秒，入口语法检查 0.26 秒。全部退出 0。上游恢复异常用例输出 FORBIDDEN。
- 本轮 Chrome 使用新建配置，保留原有绑定、写权、历史、像素和本地冷启动断言。额外验证 CLI 129 码点请求 ID、三月版 256 码点请求 ID、实际场景的 256 码点元素 ID、257 码点拒绝、十一月版错误元数据写入未改变场景和修订。Chrome 的原生 unload 策略诊断仍为共用监听函数 5 次、宿主 2 次，未见其他控制台 error 或 pageerror。未复测独立文件另存、第三方客户端及 T3。

以下命令从项目根目录运行。Vite 按下方独立启动示例运行，严格端口改成 43287，禁止自动打开页面，使用新建临时缓存目录。测试端口已释放。

```powershell
$env:NODE_PATH=(Resolve-Path 'node_modules/.pnpm/ajv@8.17.1/node_modules').Path; node --test scripts/t1-mcp-batch.e2e.mjs scripts/t1-mcp-schema.e2e.mjs
$env:T1_KEEP_PROFILE='1'; $env:T1_TEST_PORT='43287'; $env:T1_CHROME='C:\Program Files\Google\Chrome\Application\chrome.exe'; node --test scripts/t1-arrow-label.e2e.mjs
node node_modules/vitest/vitest.mjs run excalidraw-app/tests/t1/operations.test.ts excalidraw-app/tests/t1/gateway.test.tsx packages/excalidraw/tests/data/restore.test.ts packages/excalidraw/tests/element/frame.test.tsx packages/element/src/__tests__/stickyNote.test.ts packages/excalidraw/tests/element/textElement.test.ts packages/excalidraw/tests/element/binding.test.tsx packages/excalidraw/tests/arrowBinding.test.tsx packages/excalidraw/wysiwyg/textWysiwyg.test.tsx packages/excalidraw/tests/history.test.tsx excalidraw-app/tests/t1/transport.test.ts --minWorkers=1 --maxWorkers=3
node node_modules/typescript/bin/tsc --noEmit --pretty false
$env:NODE_PATH=(Resolve-Path 'node_modules/.pnpm/node_modules').Path; node node_modules/eslint/bin/eslint.js --max-warnings=0 scripts/t1.mjs scripts/t1-mcp-schema.mjs scripts/t1-mcp-batch.e2e.mjs scripts/t1-mcp-schema.e2e.mjs scripts/t1-mcp-test-client.mjs scripts/t1-arrow-label.e2e.mjs excalidraw-app/canvas-gateway/contracts.ts excalidraw-app/canvas-gateway/operations.ts excalidraw-app/tests/t1/operations.test.ts excalidraw-app/tests/t1/gateway.test.tsx excalidraw-app/tests/t1/transport.test.ts
node node_modules/prettier/bin-prettier.js --check scripts/t1.mjs scripts/t1-mcp-schema.mjs scripts/t1-mcp-batch.e2e.mjs scripts/t1-mcp-schema.e2e.mjs scripts/t1-mcp-test-client.mjs scripts/t1-arrow-label.e2e.mjs excalidraw-app/canvas-gateway/contracts.ts excalidraw-app/canvas-gateway/operations.ts excalidraw-app/tests/t1/operations.test.ts excalidraw-app/tests/t1/gateway.test.tsx excalidraw-app/tests/t1/transport.test.ts
```

## 2026-12-27 21:31–21:43 MCP 协议回归（UTC+8）

| 快照 | 观察 |
|---|---|
| 21:31:00 | `scripts/t1.mjs` SHA-256 为 `289A4F35EECC79D8A24BD0FD5A4BF83882299C2303E3D3953249410E199E1E21`。自写客户端等待三月版协商并发现工具。混合批次和纯通知批次各收到一次 id 为 null 的 -32600，进程仍退出 0。新增批次测试首次 4 过、3 失败，退出 1。 |
| 仅修复批次后 | 初始批次组 7 过，后加的握手和 Schema 用例仍失败。单独探针实测未握手的调用和列举均成功，四种无效初始化均被接受。缺矩形宽高、空 patch、501 项和合法矩形均通过旧 Schema。探针进程退出 0。 |
| 21:36 | T2 报告中间态 isObject 重复声明，退出 1。拆分后仅从 schema 模块导入，两个文件均通过 node --check。 |
| 21:39 | 10 项协议测试通过但有六条变长元组提示。单独测试复现 Draft 7 宽松模式漏检首点。 |
| 21:40–21:42 | 第一次真实浏览器通过。原生联测遇到 Vitest 转换脚本 URL 失败，ESLint 检出四条模板字符串警告，各退出 1。修正路径解析和字符串后传输 6 项及完整组合复跑通过。增加控制台检查后浏览器退出 1，空白画布独立复现原生 unload 诊断，见下文。 |
| 21:42:59–21:43:15 | 冻结前后核对指定文件。入口 `7F19BFCCA20A8C8FCCBF82CA10356E6D17E62F3AE19359FBB1053B4BD3B01644`，新增 schema 模块 `838AD2E398E67D40AFF5C1DD8DF01DEC2F7219BCCC5FF1366BBEACA0C3BE2C49`。协议、真实浏览器、类型和静态检查通过。未改 T2 或画布实现。 |

修后同一探针中，预先调用/列举均得到 -32002，无效握手均得到 -32602，初始化成功但未通知时也拒绝，完成后仅一次正常读取到达回显端。前三种不合法参数均拒绝，合法矩形通过。混合批次只返回有 id 的结果和逐项错误，纯通知无响应，后续 ping 正常。单独探针进程退出 0。

在项目根目录用现有依赖执行。浏览器使用下节相同的独立 Vite 启动方式，严格端口改为 43247，单独的临时缓存。每次新建 Chrome 配置并保留。测试脚本依赖共享客户端，工作区需同时保留本轮新增的脚本。

```powershell
$env:NODE_PATH=(Resolve-Path 'node_modules/.pnpm/ajv@8.17.1/node_modules').Path; node --test scripts/t1-mcp-batch.e2e.mjs scripts/t1-mcp-schema.e2e.mjs
$env:T1_KEEP_PROFILE='1'; $env:T1_TEST_PORT='43247'; $env:T1_CHROME='C:\Program Files\Google\Chrome\Application\chrome.exe'; node --test scripts/t1-arrow-label.e2e.mjs
node node_modules/vitest/vitest.mjs run excalidraw-app/tests/t1/operations.test.ts excalidraw-app/tests/t1/gateway.test.tsx packages/excalidraw/tests/data/restore.test.ts packages/excalidraw/tests/element/frame.test.tsx packages/element/src/__tests__/stickyNote.test.ts packages/excalidraw/tests/element/textElement.test.ts packages/excalidraw/tests/element/binding.test.tsx packages/excalidraw/tests/arrowBinding.test.tsx packages/excalidraw/wysiwyg/textWysiwyg.test.tsx packages/excalidraw/tests/history.test.tsx excalidraw-app/tests/t1/transport.test.ts --minWorkers=1 --maxWorkers=3
node node_modules/typescript/bin/tsc --noEmit --pretty false
$env:NODE_PATH=(Resolve-Path 'node_modules/.pnpm/node_modules').Path; node node_modules/eslint/bin/eslint.js --max-warnings=0 scripts/t1.mjs scripts/t1-mcp-schema.mjs scripts/t1-mcp-test-client.mjs scripts/t1-mcp-batch.e2e.mjs scripts/t1-mcp-schema.e2e.mjs scripts/t1-arrow-label.e2e.mjs excalidraw-app/tests/t1/transport.test.ts
node node_modules/prettier/bin-prettier.js --check scripts/t1.mjs scripts/t1-mcp-schema.mjs scripts/t1-mcp-test-client.mjs scripts/t1-mcp-batch.e2e.mjs scripts/t1-mcp-schema.e2e.mjs scripts/t1-arrow-label.e2e.mjs excalidraw-app/tests/t1/transport.test.ts
```

- 外部协议 13/13，1.84 秒。独立客户端逐步等待协商、发现与调用，检查 stderr、EOF 和退出码。协议及 Schema 组的后端是本机回显服务。其他客户端、SDK 和 MCP HTTP 不在本轮范围内。
- 独立 Chrome 1/1，6.39 秒。使用真实编辑器、真实中转、CLI 和两个 stdio 子进程。人工持权时三月版批内写入被拒，随后读回场景不变。交权后 CLI 写入、六月版相同位置写入无额外历史、三月版批内写入再读取，核对修订、绑定和像素。切回人工按键撤销两次再重做两次，核对原生缓存、关闭重启与 CLI/MCP 读回。本轮未再执行独立文件另存与重开。
- Chrome 159 空白编辑器在尚未连接 CLI/MCP 时已报告 `Permissions policy violation: unload is not allowed in this document.`。冻结运行单列这条原生注册提示，共用监听函数 5 次、宿主 App.tsx 2 次。未出现其他控制台 error 或 pageerror。未改共享的原生注册逻辑。测试等到缓存确认后再关页，未覆盖写后立刻强退。
- Vitest 11 文件，519 通过、33 上游跳过，32.54 秒。含 T1 57 项与原生历史、恢复、绑定、便签等。上游恢复异常用例仍输出 FORBIDDEN。传输超时用测试中转模拟丢失确认与迟到回执，验证可重新读取，不证明已经回滚。
- 全项目 tsc 13.49 秒，七个文件 ESLint 2.81 秒、Prettier 0.83 秒。以上最终命令均退出 0。保留 T2 并行现场，等待统一版本验收，未验证 T3 集成。

## 2026-12-27 箭头标签与真实浏览器定向回归

本次取自并行工作区，T2 稳定后仍需统一版本验收。时间为 UTC+8。以下指纹为 14 个指定源码、测试和配置文件的 SHA-256 清单摘要前缀，未覆盖整个工作区。独立浏览器脚本另记指纹。测试仅使用合成数据。

| 时间 | 指纹 | 实测 |
|---|---|---|
| 21:09:15 起 | `a88a4222c493` | 端口 43179，新 Chrome 配置。CLI 与 MCP 均读到空场景。导入 9 个对象，CLI 添加三条路径，MCP 移动两个端点、改便签字号与路径。期间共享的 `excalidraw-app/App.tsx` 指纹从 `69e9d8a29dae` 变为 `2da42c37ecb0`，具体变更时刻未采样。 |
| 21:12:14–21:13:35 | `e2ffb07ce3a4` | 先重启读取重做后的画布，再直接跨框写入，不经撤销重做，完整关闭 Chrome、同配置冷启动。12 个 ID、绑定和框保留，标签读回偏差仍为 −660 px。另存文件后在新配置先读空场景再打开，复现同一偏差。 |
| 21:16:01–21:17:55 | `0d12dfd2a856` | 旧文件读回校正。反向 CLI 移动、MCP 移回并修改两个标签、两次撤销及两次重做，每步核对画面、全量读取和单 ID 查询。另做一次不经历史回放的双向移动，核对直接保存、重启和独立文件重开。 |
| 21:18:21–21:19:56 | `0d12dfd2a856` | 独立端到端脚本增加原生缓存断言。修正合成基线后连续两次通过，最终脚本指纹 `25fc51b9d21b`。 |

### 故障证据与修复边界

- 画面中的 `JoinAB` 中点为 x=1000，`LinkText` 宽 16.6796875。向右移动后标签左边应为 991.66015625，CLI、MCP 和文件原始值均为 331.66015625。向左移动也复现反向偏差。原生重新计算历史时会重排文字，单测只看重做后的画面会漏报。
- [原生绑定更新](../../packages/element/src/binding.ts) 会重排文字但保留旧标签坐标，渲染时按路径定位。[T1 读取](./gateway.ts) 现在用全场元素表和 `getTextElementWithAccuratePosition` 生成独立副本，仅请求标签也能定位。[T1 写入](./operations.ts) 在临时场景中为几何发生变化的箭头同步最终标签位置，纳入同一回执与历史。未更改公共请求字段、原生文件格式或原生历史实现。
- 重开旧文件后，原始文件和缓存仍含旧 x，四种读法均返回 991.66015625，文件指纹和画面未变。新提交的标签坐标也落入缓存和文件。前后两份文件忽略版本号、版本随机数与修改时间后，元素内容仅 `LinkText.x` 相差 660。旧文件 SHA-256 前缀 `8a9c76111d40`，新文件 `fecdc00b9c10`。
- 改字为 `next`、字号 24 时读回 (977.318359375, 286.209)，与箭头中点及文字尺寸推算一致。转回原例后为 (991.66015625, 288.509)。新文件重开和本地冷启动均与关闭前 12 个元素逐字段一致，画布同一区域 PNG 摘要均为 `3a92d0c742d7`。两端绑定、两个容器引用及 5 个右框成员保留，便签基准和显示字号均为 36，高度 41.4。路径跨度依次为 75,000、75,000、74,999。75,001、1,000,000、负向 75,000.1 和间接拉伸超限均拒绝，修订与元素未变。
- 早期合成文件的文字尺寸和端点为手填近似值，首次撤销发生原生测量调整。首次重开未绑定路径的 `boundElements` 从 null 归一化为 []。最终端到端测试曾在撤销回手填基线时因 y=187.5 与 187.51 不等失败。原生 `normalizeFixedPoint` 将 0.5 调整到 0.5001，100 px 高的容器相差 0.01 px。改用归一化锚点生成夹具，保留缓存坐标严格相等断言。未改变原生处理，也不声称手填旧文件的原始浮点数据始终与画面完全相等。

### 运行与限制

复用本地 Node 24.22.1、Playwright 1.58.2 和无头 Chrome 159.0.8154.113。独立启动的 Vite 使用 `mode: "t1"`、`server.open: false`、临时缓存目录与严格端口。以下为从项目根目录执行的等效启动命令，首个终端等待回车后关闭服务。

```powershell
Push-Location excalidraw-app
$env:VITE_APP_ENABLE_ESLINT = 'false'
node -e "const {createServer}=await import('vite'); const {mkdtempSync}=await import('node:fs'); const {tmpdir}=await import('node:os'); const {join}=await import('node:path'); const s=await createServer({mode:'t1',cacheDir:mkdtempSync(join(tmpdir(),'t1-vite-')),server:{host:'127.0.0.1',port:43179,strictPort:true,open:false}}); await s.listen(); s.printUrls(); process.stdin.once('data',async()=>{await s.close();process.exit(0)})"
Pop-Location
```

另开终端运行[独立浏览器回归](../../scripts/t1-arrow-label.e2e.mjs)。使用专用端口，无需手动打开页面。未设测试端口时会跳过。脚本每次建立全新浏览器配置，检查红色标签像素、几何位置、CLI 与 MCP、历史、缓存与冷启动。另存并重开独立文件为本轮另做的交互验收。

```powershell
$env:T1_TEST_PORT = '43179'
$env:T1_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node --test scripts/t1-arrow-label.e2e.mjs
node node_modules/vitest/vitest.mjs run `
  excalidraw-app/tests/t1/operations.test.ts `
  excalidraw-app/tests/t1/gateway.test.tsx `
  packages/excalidraw/tests/data/restore.test.ts `
  packages/excalidraw/tests/element/frame.test.tsx `
  packages/element/src/__tests__/stickyNote.test.ts `
  packages/excalidraw/tests/element/textElement.test.ts `
  packages/excalidraw/tests/element/binding.test.tsx `
  packages/excalidraw/tests/arrowBinding.test.tsx `
  packages/excalidraw/wysiwyg/textWysiwyg.test.tsx `
  packages/excalidraw/tests/history.test.tsx `
  excalidraw-app/tests/t1/transport.test.ts --minWorkers=1 --maxWorkers=3
node node_modules/typescript/bin/tsc --noEmit --pretty false
$env:NODE_PATH = (Resolve-Path 'node_modules/.pnpm/node_modules').Path
node node_modules/eslint/bin/eslint.js --max-warnings=0 excalidraw-app/canvas-gateway/operations.ts excalidraw-app/canvas-gateway/gateway.ts excalidraw-app/tests/t1/operations.test.ts excalidraw-app/tests/t1/gateway.test.tsx scripts/t1-arrow-label.e2e.mjs
node node_modules/prettier/bin-prettier.js --check excalidraw-app/canvas-gateway/operations.ts excalidraw-app/canvas-gateway/gateway.ts excalidraw-app/tests/t1/operations.test.ts excalidraw-app/tests/t1/gateway.test.tsx scripts/t1-arrow-label.e2e.mjs
```

- 真实浏览器最终两次各 1 项通过，6.40 秒、7.15 秒。11 个 Vitest 文件共 519 通过、33 项上游跳过、0 失败，30.56 秒。T1 的 35 项操作、16 项挂载编辑器、6 项传输测试全部通过。全项目类型检查 15.61 秒，5 个文件 ESLint 17.57 秒、Prettier 0.64 秒。各命令分别计时。
- 另做的 12 对象场景使用 `node scripts/t1.mjs --port 43179 read`、向同一 CLI 的标准输入传 JSON，以及 `node scripts/t1.mjs --port 43179 mcp`，协议 2025-06-18。每次关闭浏览器后核对已断开和 CLI 的 NOT_READY。文件测试在独立 Chrome 进程使用 `--disable-blink-features=FileSystemAccessLocal` 选择原生下载路径，Ctrl+Shift+S 导出，再在空配置 Ctrl+O 选择同一文件。未测 Windows 系统另存为对话框。
- Chrome 初始空场景已报告 `Permissions policy violation: unload is not allowed in this document.`，对应原生编辑器及宿主注册 unload 事件。没有未捕获页面异常，未出现红色类型诊断。保存测试均等待实际缓存可读，未覆盖立即强退、崩溃或断电。未进行 T2/T3 统一联调。

## 2026-12-27 本地数据完整性回归

中断时已保留线和箭头的失败用例，T1 尚未限制最终点集跨度。恢复工作后先在未修复代码上重跑，再逐项增加回归。以下数值来自本地 Vitest 和挂载 Excalidraw 编辑器的 jsdom 测试。

| 场景 | 修复前实测 | 修复后核对 |
|---|---|---|
| 线、箭头保存重开 | JSON 序列化后调用原生 `restoreElements`，74,999 和 75,000 保留，75,001 和 1,000,000 均改为 100 × 100 并标记删除。两类对象各失败 1 项，复跑耗时 3.43 秒。 | 复用原生 `MAX_LINEAR_PX`，未改变恢复规则。合法边界保留 ID、点、位置和尺寸，跨正负坐标、负高度、小数超限、改点和间接拉长均有覆盖。被拒批次不改变场景、修订或撤销深度。 |
| 跨框 | 把矩形从 x=40 移到 x=540 后，原框的 `shouldApplyFrameClip` 仍为真。另测两个端点同时换框，第一版修复遗漏了连线的新归属。 | 先移动图形再按端点处理箭头，原框裁剪判断变为假。核对容器、文字、连线、层序、撤销和重做，并覆盖部分重叠、离框、普通框与魔法框、锁定与歧义场景。 |
| 拒批缓存 | 同批先让文字撑高矩形，再以超限线触发拒绝，场景和历史未变，缓存却从 45 变为 160。 | 临时 Scene 单独记录高度与清除动作，宿主确认提交后才更新原生缓存。拒绝时保留 45，成功时缓存等于实际高度。另测原先没有缓存以及锁定箭头导致的间接拒绝。 |
| 便签字号 | 短标签从 20 改到 36，重排后 `fontSize`、`baseFontSize` 仍为 20。 | 复用原生 `getBaseFontSizeUpdate`，短标签两值均为 36，高度随之增加。核对重复操作、撤销重做、长文拟合、修改上限、缩短和原生恢复。 |

后三项在修复前定向运行均失败，耗时 12.34 秒，修复后同一筛选条件 3 项均通过，耗时 12.24 秒。双端连线额外用例先失败，修正处理顺序后通过并纳入下列最终回归。

```powershell
node node_modules/vitest/vitest.mjs run excalidraw-app/tests/t1/operations.test.ts -t "round-trips accepted"
node node_modules/vitest/vitest.mjs run excalidraw-app/tests/t1/gateway.test.tsx -t "across frames|original height cache|sticky note"
node node_modules/vitest/vitest.mjs run `
  excalidraw-app/tests/t1/operations.test.ts `
  excalidraw-app/tests/t1/gateway.test.tsx `
  packages/excalidraw/tests/data/restore.test.ts `
  packages/excalidraw/tests/element/frame.test.tsx `
  packages/element/src/__tests__/stickyNote.test.ts `
  packages/excalidraw/tests/element/textElement.test.ts `
  packages/excalidraw/tests/element/binding.test.tsx `
  packages/excalidraw/tests/arrowBinding.test.tsx `
  packages/excalidraw/wysiwyg/textWysiwyg.test.tsx `
  packages/excalidraw/tests/history.test.tsx `
  --minWorkers=1 --maxWorkers=3
node node_modules/typescript/bin/tsc --noEmit --pretty false
$files = @(
  'excalidraw-app/canvas-gateway/operations.ts'
  'excalidraw-app/canvas-gateway/gateway.ts'
  'excalidraw-app/tests/t1/operations.test.ts'
  'excalidraw-app/tests/t1/gateway.test.tsx'
  'packages/excalidraw/data/restore.ts'
  'packages/element/src/containerCache.ts'
  'packages/element/src/Scene.ts'
  'packages/element/src/textElement.ts'
)
$env:NODE_PATH = (Resolve-Path 'node_modules/.pnpm/node_modules').Path
node node_modules/eslint/bin/eslint.js --max-warnings=0 @files
node node_modules/prettier/bin-prettier.js --check @files
```

最终运行 10 个文件共 543 项，510 通过、33 项上游跳过、0 失败，耗时 37.24 秒。其中 T1 操作层 34 项和挂载编辑器 14 项全部通过。全项目类型检查 17.63 秒、8 个代码和测试文件 ESLint 22.09 秒、Prettier 0.95 秒，退出码均为 0。检查并行运行，耗时分别计量。ESLint 只在检查进程内设置依赖解析路径。上游恢复异常用例产生预期错误输出，原生绑定与文字测试还有 React 的 act / flushSync 警告。

这轮使用 JSON 往返和与编辑器相同的原生恢复参数 `repairBindings: true`、`deleteInvisibleElements: true`，未读写用户画板文件，未另做浏览器落盘重启、像素检查或 T2/T3 联调。修复保护新提交，不恢复以前已经标记删除的对象。下方是此前的独立验收记录。

## 2026-12-27 本机验收

所有时间为本机时间。直接运行已安装的工具，没有执行安装、Git 操作或 T0 分支检查。

- 全项目 `node node_modules/typescript/bin/tsc --noEmit --pretty false` 复核通过，14.93 秒。并行测试文件变化后再次执行通过，11.37 秒。
- 以下命令墙钟 25.37 秒，Vitest 24.87 秒。13 个测试文件，249 通过，0 失败，1 跳过。T1 的 42 个用例全部执行，包含操作 21、编辑器 10、传输 6、原生异步输入 5。唯一跳过为上游 [嵌套分组 Escape 历史用例](../../packages/excalidraw/tests/history.test.tsx#L3140) 的 it.skip。上游套件仍有 Sass、剪贴板 act、无效 Mermaid、受限工具及图片缓存的测试输出。

```powershell
node node_modules/vitest/vitest.mjs run excalidraw-app/tests/t1 packages/excalidraw/tests/t1PendingInput.test.tsx packages/excalidraw/tests/history.test.tsx packages/excalidraw/tests/interactivity.test.tsx packages/excalidraw/actions/actionDeleteSelected.test.tsx packages/excalidraw/tests/viewMode.test.tsx packages/excalidraw/tests/App.test.tsx packages/excalidraw/tests/clipboard.test.tsx packages/excalidraw/tests/image.test.tsx packages/excalidraw/tests/fileDrop.test.tsx packages/excalidraw/clipboard.test.ts --maxWorkers=4 --minWorkers=1
```

- T1 专属文件以及接入的编辑器内核文件用现有 ESLint 检查通过，26.24 秒。仅检查子进程设置 `$env:NODE_PATH=(Resolve-Path 'node_modules/.pnpm/node_modules').Path` 来解析仓库现有插件。Vite 的 .mts 文件显式用 `--parser @typescript-eslint/parser` 通过，2 秒。以上文件 Prettier 检查通过，1.52 秒。共享 App.tsx 另查时，T2 新增的 AppFooter 包装曾有一条 Prettier 折行警告，未代改并行代码。
- 开发服务器首启 689 毫秒。验收会话用 `$env:VITE_APP_ENABLE_ESLINT='false'` 关闭 Vite 内的重复 ESLint 扫描，保留实时 TypeScript 检查并独立跑 ESLint。真实浏览器在 20:45–20:51 间分段执行，含排查与重载，约 6 分钟。

### 浏览器与真实通道证据

1. 在全新端口手绘矩形，读到 `kIVnZuhRaBuiQiQwUeP_x`，位置约 (287,236)，尺寸约 162×95。人工持权时 CLI 移动被拒，修订不变。
2. 切换 AI 后 CLI 新增椭圆和文字，视图出现两个蓝色对象。人工 Ctrl+Z 和 R 加拖动没有写入。平移只改变 scrollX、scrollY 至 (25,15)，原元素坐标及修订不变。
3. 真实 MCP stdio 握手 2025-06-18，列出三个工具。canvas.apply 将同一矩形改为蓝色、移至 x=124 并修改文字。canvas.getElements 读回同一 ID。CLI 删除椭圆 `UuGTanxkCPf18EK3cewRU` 后只剩矩形和文字。
4. 切回人工，Ctrl+Z 依次恢复椭圆、恢复原位置颜色及文字、撤销批量新增。再撤销时原生选区和人工绘制历史仍在。Ctrl+Shift+Z 逐步恢复至删除后的画面。切到只读，删除请求返回 READ_ONLY。
5. 两次保持原生文字输入焦点不提交，分别用 CLI 和 MCP 请求覆盖同一文字。均返回 WRITE_DENIED。第二次输入为 `manual edit B`，前后修订同为 `RSJ8m3zgr0IBLWQKueqch-1`，焦点、光标和内容保留，页面没有出现红标。
6. 结束人工输入，交权后用 MCP 在一批内创建菱形、箭头、自由笔迹，改文字，删矩形。原样重发同一 requestId 返回相同三份 ID 和修订 `RSJ8m3zgr0IBLWQKueqch-3`。改用新 ID 和旧修订返回 STALE_SCENE。人工一次撤销恢复矩形和 `manual edit B`，一次重做恢复四个元素。主动刷新后 CLI 读回同一组 ID，画面一致。这里只验证本地原生重载。

### 左下角诊断

展开红色计数时看到 4 项 TypeScript 错误，均来自 t2/Workspace.tsx。第 6 行报 TS2305、TS1261，第 9、12 行报 TS1149。Windows 下 ./Chat 与 ./chat 解析碰撞，且模块未导出预期的 Chat。全项目 tsc 同时复现。Vite 记录还包括之前 t2/HistoryTree.tsx 第 140、142 行 TS7022 和 t2/main.tsx 第 3 行暂时找不到 Workspace。T2 文件由并行会话维护，T1 未覆盖。后续全项目 tsc 返回 0，浏览器红标消失，文字编辑时再次拒写也没有新增计数。

20:53 的收尾复查另出现过 5 项红标。展开确认来自 tests/t2/composer.test.tsx，随后 tsc 在第 98、119、176、177、226 行复现 TS2551，测试类型不含 toHaveBeenCalledOnce。并行会话更新后，Vite 记录从 Found 5 errors 变为 Found 0 errors，独立全项目 tsc 再次成功。页面诊断会反映整个工作区的文件变动。

浏览器日志另有一条早期 Firebase 配置未提供的解析警告。上游模块在导入时就解析配置。T1 本地模式已明确提供空 JSON 配置，避免本地无协作后端时解析 undefined。新一轮加载和混合批次操作后复查，20:50 起没有新增浏览器 error 或 warn。结构化拒绝通过命令结果返回，不写入 TypeScript 诊断。

开发期间修复过测试匹配器类型、指针测试错误链式调用和类型导出依赖环。传输层测试使用真实 CLI 和 MCP 子进程配合测试中转，另有上述真实浏览器验收。异步文件与图片用例使用可控测试数据，未在 Windows PWA 中实测 launchQueue 或原生文件选择器交权。
