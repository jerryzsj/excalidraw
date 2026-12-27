import { describe, it, expect } from "vitest";

import { validateOps, hasInProgressHumanGesture } from "../../magic";

import type { MagicOp } from "../../magic";

const el = (over: Record<string, unknown> = {}) =>
  ({
    id: "a",
    type: "rectangle",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    angle: 0,
    opacity: 100,
    strokeWidth: 2,
    seed: 1,
    version: 1,
    versionNonce: 0,
    ...over,
  }) as any;

describe("validateOps", () => {
  it("accepts a valid add/update/remove batch", () => {
    const { errors } = validateOps(
      [
        { op: "add", element: el({ id: "new" }) },
        { op: "update", id: "existing", patch: { x: 5 } },
        { op: "remove", id: "gone" },
      ] as MagicOp[],
      new Set(["existing", "gone"]),
    );
    expect(errors).toEqual([]);
  });

  it("rejects an empty batch", () => {
    expect(validateOps([], new Set()).errors).toEqual(["batch is empty"]);
  });

  it("rejects too many ops", () => {
    const ops = Array.from({ length: 101 }, (_, i) => ({
      op: "add",
      element: el({ id: `e${i}` }),
    })) as MagicOp[];
    expect(validateOps(ops, new Set()).errors[0]).toContain("too many ops");
  });

  it("accepts exactly maxOps and rejects one more", () => {
    const mk = (i: number) => ({ op: "add", element: el({ id: `e${i}` }) });
    const at100 = Array.from({ length: 100 }, (_, i) => mk(i)) as MagicOp[];
    expect(
      validateOps(at100, new Set()).errors.some((e) => e.includes("too many")),
    ).toBe(false);

    const at101 = Array.from({ length: 101 }, (_, i) => mk(i)) as MagicOp[];
    expect(
      validateOps(at101, new Set()).errors.some((e) => e.includes("too many")),
    ).toBe(true);
  });

  it("rejects non-finite coordinates on add", () => {
    const { errors } = validateOps(
      [{ op: "add", element: el({ id: "bad", x: Number.NaN }) }] as MagicOp[],
      new Set(),
    );
    expect(errors.some((e) => e.includes("non-finite x"))).toBe(true);
  });

  it("rejects duplicate id across add and existing", () => {
    const { errors } = validateOps(
      [{ op: "add", element: el({ id: "dup" }) }] as MagicOp[],
      new Set(["dup"]),
    );
    expect(errors.some((e) => e.includes("duplicate id"))).toBe(true);
  });

  it("rejects unknown update/remove ids", () => {
    const { errors } = validateOps(
      [
        { op: "update", id: "missing", patch: { x: 1 } },
        { op: "remove", id: "missing2" },
      ] as MagicOp[],
      new Set(),
    );
    expect(errors.some((e) => e.includes("update unknown id"))).toBe(true);
    expect(errors.some((e) => e.includes("remove unknown id"))).toBe(true);
  });

  it("rejects non-finite patch values", () => {
    const { errors } = validateOps(
      [{ op: "update", id: "a", patch: { x: Number.POSITIVE_INFINITY } }] as MagicOp[],
      new Set(["a"]),
    );
    expect(errors.some((e) => e.includes("non-finite patch.x"))).toBe(true);
  });
});

describe("hasInProgressHumanGesture", () => {
  const base = {
    editingTextElement: null,
    newElement: null,
    resizingElement: null,
    selectedElementsAreBeingDragged: false,
    multiElement: null,
    selectionElement: null,
  } as any;

  it("is false when no gesture is in progress", () => {
    expect(hasInProgressHumanGesture(base)).toBe(false);
  });

  it.each([
    ["editingTextElement", { editingTextElement: { id: "t" } }],
    ["newElement", { newElement: { id: "n" } }],
    ["resizingElement", { resizingElement: { id: "r" } }],
    ["selectedElementsAreBeingDragged", { selectedElementsAreBeingDragged: true }],
    ["multiElement", { multiElement: { id: "m" } }],
    ["selectionElement", { selectionElement: { id: "s" } }],
  ] as const)("is true when %s is active", (_name, patch) => {
    expect(hasInProgressHumanGesture({ ...base, ...patch })).toBe(true);
  });
});
