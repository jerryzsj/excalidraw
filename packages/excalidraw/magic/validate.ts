import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { MagicOp } from "./types";

/**
 * T1 操作校验 —— 纯函数，任何非法输入都必须返回错误且不产生副作用。
 * 校验失败时 `MagicBoard.applyBatch` 不会触碰场景、账本或历史。
 */

export type MagicLimits = {
  /** 单批最多操作数。 */
  maxOps: number;
  /** 场景元素总数上限(含软删除)。 */
  maxElements: number;
};

export const DEFAULT_MAGIC_LIMITS: MagicLimits = {
  maxOps: 100,
  maxElements: 10_000,
};

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/** 元素上出现时必须为有限数的数值字段。 */
const FINITE_FIELDS = [
  "x",
  "y",
  "width",
  "height",
  "angle",
  "opacity",
  "strokeWidth",
  "seed",
  "version",
  "versionNonce",
  "fontSize",
  "lineHeight",
] as const;

export function validateOps(
  ops: readonly MagicOp[],
  existingIds: ReadonlySet<string>,
  limits: MagicLimits = DEFAULT_MAGIC_LIMITS,
): { errors: string[] } {
  const errors: string[] = [];
  const addedIds = new Set<string>();

  if (ops.length === 0) {
    errors.push("batch is empty");
  }
  if (ops.length > limits.maxOps) {
    errors.push(`too many ops: ${ops.length} > ${limits.maxOps}`);
  }

  ops.forEach((op, i) => {
    const where = `op[${i}]`;
    if (op.op === "add") {
      const el = op.element as Partial<ExcalidrawElement> | null | undefined;
      if (!el || typeof el.id !== "string" || el.id.length === 0) {
        errors.push(`${where}: add element missing id`);
        return;
      }
      if (existingIds.has(el.id) || addedIds.has(el.id)) {
        errors.push(`${where}: duplicate id "${el.id}"`);
      }
      addedIds.add(el.id);
      for (const field of FINITE_FIELDS) {
        const v = (el as Record<string, unknown>)[field];
        if (v !== undefined && v !== null && !isFiniteNumber(v)) {
          errors.push(`${where}: non-finite ${field}`);
        }
      }
      return;
    }

    if (op.op === "update") {
      if (typeof op.id !== "string" || op.id.length === 0) {
        errors.push(`${where}: update missing id`);
        return;
      }
      if (!existingIds.has(op.id) && !addedIds.has(op.id)) {
        errors.push(`${where}: update unknown id "${op.id}"`);
      }
      for (const [k, v] of Object.entries(op.patch)) {
        if (typeof v === "number" && !Number.isFinite(v)) {
          errors.push(`${where}: non-finite patch.${k}`);
        }
      }
      return;
    }

    // op.op === "remove"
    if (typeof op.id !== "string" || op.id.length === 0) {
      errors.push(`${where}: remove missing id`);
      return;
    }
    if (!existingIds.has(op.id) && !addedIds.has(op.id)) {
      errors.push(`${where}: remove unknown id "${op.id}"`);
    }
  });

  return { errors };
}
