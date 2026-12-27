export { MagicBoard, hasInProgressHumanGesture } from "./MagicBoard";
export { validateOps, DEFAULT_MAGIC_LIMITS } from "./validate";
export type { MagicLimits } from "./validate";
export {
  MagicBoardServer,
  createMagicBoardServer,
  MAGIC_MCP_TOOLS,
} from "./mcp";
export type { JsonRpcRequest, JsonRpcResponse } from "./mcp";
export {
  connectMagicBoardTransport,
} from "./transport";
export type { MagicTransportOptions } from "./transport";
export type {
  Actor,
  AddOp,
  UpdateOp,
  RemoveOp,
  MagicOp,
  ApplyResult,
  ReadSceneResult,
  LockResult,
  MagicBoardApi,
} from "./types";
