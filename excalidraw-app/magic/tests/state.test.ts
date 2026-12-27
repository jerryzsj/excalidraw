import { describe, expect, it } from "vitest";

import {
  annotationReducer,
  buildTree,
  chatReducer,
  compareVersionLabel,
  findNode,
  initialAnnotationState,
  initialChatState,
  initialMicState,
  isDescendantOf,
  makeUserMessage,
  micReducer,
  parseVersionLabel,
} from "../src/state";

import type { VersionNode } from "../src/types";

describe("chatReducer", () => {
  it("追加与修改消息", () => {
    const msg = makeUserMessage("你好", "chat");
    let s = chatReducer(initialChatState, { type: "APPEND", message: msg });
    expect(s.messages).toHaveLength(1);
    s = chatReducer(s, {
      type: "PATCH",
      id: msg.id,
      patch: { status: "done" },
    });
    expect(s.messages[0].status).toBe("done");
  });

  it("切换意图与草稿", () => {
    let s = chatReducer(initialChatState, {
      type: "SET_INTENT",
      intent: "modify",
    });
    expect(s.intent).toBe("modify");
    s = chatReducer(s, { type: "SET_DRAFT", text: "abc" });
    expect(s.draft).toBe("abc");
  });

  it("makeUserMessage 默认 done 且作者为用户", () => {
    const m = makeUserMessage("x", "modify");
    expect(m.author).toBe("user");
    expect(m.intent).toBe("modify");
    expect(m.status).toBe("done");
  });
});

describe("micReducer", () => {
  it("完整流转 idle→requesting→listening→processing→idle", () => {
    let s = initialMicState;
    s = micReducer(s, { type: "START" });
    expect(s).toBe("requesting");
    s = micReducer(s, { type: "READY" });
    expect(s).toBe("listening");
    s = micReducer(s, { type: "STOP" });
    expect(s).toBe("processing");
    s = micReducer(s, { type: "TRANSCRIBED", text: "t" });
    expect(s).toBe("idle");
  });

  it("权限被拒 / 不支持 / 错误分支", () => {
    expect(micReducer("requesting", { type: "DENIED" })).toBe("denied");
    expect(micReducer("idle", { type: "UNSUPPORTED" })).toBe("unsupported");
    expect(micReducer("requesting", { type: "FAILED", reason: "x" })).toBe(
      "error",
    );
  });

  it("拒绝后可从 denied 重试", () => {
    expect(micReducer("denied", { type: "START" })).toBe("requesting");
  });
});

describe("annotationReducer", () => {
  it("开始→批注中，结束→无", () => {
    let s = initialAnnotationState;
    s = annotationReducer(s, { type: "REQUEST_BEGIN" });
    expect(s.busy).toBe(true);
    s = annotationReducer(s, { type: "BEGIN" });
    expect(s.phase).toBe("annotating");
    expect(s.busy).toBe(false);
    s = annotationReducer(s, { type: "REQUEST_END" });
    expect(s.busy).toBe(true);
    s = annotationReducer(s, { type: "END" });
    expect(s.phase).toBe("none");
  });

  it("失败保留原阶段并记录错误", () => {
    const s = annotationReducer(initialAnnotationState, {
      type: "FAILED",
      reason: "T3 未接入",
    });
    expect(s.phase).toBe("none");
    expect(s.lastError).toBe("T3 未接入");
  });
});

describe("buildTree / 关系", () => {
  const nodes: VersionNode[] = [
    {
      id: "n1",
      parentId: null,
      branchId: "main",
      versionLabel: "v0.1-AI",
      actor: "ai",
      turnIndex: 1,
    },
    {
      id: "n2",
      parentId: "n1",
      branchId: "main",
      versionLabel: "v0.2-AI",
      actor: "ai",
      turnIndex: 2,
    },
    {
      id: "n3",
      parentId: "n2",
      branchId: "main",
      versionLabel: "v0.3-AI",
      actor: "ai",
      turnIndex: 3,
    },
    {
      id: "n4",
      parentId: "n2",
      branchId: "b2",
      versionLabel: "v0.3_2-AI",
      actor: "ai",
      turnIndex: 4,
    },
    {
      id: "n5",
      parentId: "n4",
      branchId: "b2",
      versionLabel: "v0.4_2-AI",
      actor: "ai",
      turnIndex: 5,
    },
  ];

  it("根为无父节点，同层按 turnIndex 排序", () => {
    const tree = buildTree(nodes);
    expect(tree).toHaveLength(1);
    expect(tree[0].id).toBe("n1");
    expect(tree[0].children.map((c) => c.id)).toEqual(["n2"]);
    expect(tree[0].children[0].children.map((c) => c.id)).toEqual(["n3", "n4"]);
  });

  it("祖先与后代判断", () => {
    expect(isDescendantOf(nodes, "n1", "n5")).toBe(true);
    expect(isDescendantOf(nodes, "n3", "n5")).toBe(false);
    expect(findNode(nodes, "n3")?.versionLabel).toBe("v0.3-AI");
  });
});

describe("版本号", () => {
  it("解析主号与分支", () => {
    expect(parseVersionLabel("v0.1")).toEqual({ main: [0, 1], branch: 0 });
    expect(parseVersionLabel("v0.10")).toEqual({ main: [0, 10], branch: 0 });
    expect(parseVersionLabel("v0.3_2")).toEqual({ main: [0, 3], branch: 2 });
    expect(parseVersionLabel("abc")).toBeNull();
  });

  it("0.9 之后是 0.10（非小数）", () => {
    expect(compareVersionLabel("v0.9", "v0.10")).toBeLessThan(0);
    expect(compareVersionLabel("v0.10", "v0.2")).toBeGreaterThan(0);
  });

  it("分支后缀排序", () => {
    expect(compareVersionLabel("v0.3", "v0.3_2")).toBeLessThan(0);
    expect(compareVersionLabel("v0.4_2", "v0.3_2")).toBeGreaterThan(0);
  });
});
