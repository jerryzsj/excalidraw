// T1 可启动 CLI：对真实画布执行单条命令并输出 JSON。
// 经 HTTP 传输服务器调用画布，不依赖 Playwright。
//
// 用法：
//   node t1-cli.mjs read-scene
//   node t1-cli.mjs get-state
//   node t1-cli.mjs apply-batch --actor ai --base-rev 5381 --ops '[{"op":"add","element":{...}}]'
//   node t1-cli.mjs acquire-lock --actor human
//   node t1-cli.mjs release-lock --actor human
//   node t1-cli.mjs undo
import { createHttpClient } from "./t1-http-client.mjs";

const BASE = process.env.T1_TRANSPORT_URL || "http://127.0.0.1:4200";
const TOKEN = process.env.T1_BOARD_TOKEN || "t1-local";
const call = createHttpClient(BASE, TOKEN);

const [, , cmd, ...rest] = process.argv;
const args = {};
for (let i = 0; i < rest.length; i += 2) {
  const key = rest[i];
  if (!key || !key.startsWith("--")) {
    continue;
  }
  let val = rest[i + 1];
  if (val !== undefined && (val.startsWith("[") || val.startsWith("{"))) {
    try {
      val = JSON.parse(val);
    } catch {
      /* keep raw */
    }
  }
  args[key.slice(2)] = val;
}

let result;
switch (cmd) {
  case "read-scene":
    result = await call("board.read_scene", {});
    break;
  case "get-state":
    result = await call("board.get_state", {});
    break;
  case "apply-batch":
    result = await call("board.apply_batch", {
      actor: args.actor,
      baseRev: Number(args["base-rev"] ?? args.baseRev),
      ops: args.ops,
    });
    break;
  case "acquire-lock":
    result = await call("board.acquire_write_lock", { actor: args.actor });
    break;
  case "release-lock":
    result = await call("board.release_write_lock", { actor: args.actor });
    break;
  case "undo":
    result = await call("board.undo", {});
    break;
  case "redo":
    result = await call("board.redo", {});
    break;
  default:
    console.error("unknown command:", cmd);
    process.exit(2);
}

console.log(JSON.stringify(result));
