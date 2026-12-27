import { describe, expect, it } from "vitest";

import {
  createDemoAdapters,
  defaultDemoNodes,
  unavailableAdapters,
  unavailableAi,
  unavailableTurn,
} from "../src/adapters";
import { capabilityList, type SceneReader } from "../src/contracts";
import { makeUserMessage } from "../src/state";

const stubScene: SceneReader = {
  read: () => ({ elements: [], appState: null, files: null, elementCount: 0 }),
  subscribe: () => () => {},
};

describe("不可用适配器", () => {
  it("所有外部能力状态均为 unavailable，且 mode=real", () => {
    const a = unavailableAdapters(stubScene);
    expect(a.mode).toBe("real");
    for (const c of capabilityList(a)) {
      expect(c.status).toBe("unavailable");
    }
  });

  it("turn / ai 方法返回失败且带可见错误", async () => {
    const r1 = await unavailableTurn.beginAnnotation();
    expect(r1.ok).toBe(false);
    expect(r1.error).toContain("T3 未接入");

    const r2 = await unavailableAi.submitMessage(makeUserMessage("hi", "chat"));
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain("T5 未接入");
  });
});

describe("本地演示适配器（仅演示，非生产能力）", () => {
  it("批注开始/结束与结束本轮可本地驱动", async () => {
    const d = createDemoAdapters();
    expect(d.turnState.annotationPhase).toBe("none");
    await d.adapters.turn.beginAnnotation();
    expect(d.turnState.annotationPhase).toBe("annotating");
    expect(d.turnState.writeOwner).toBe("human");
    await d.adapters.turn.endAnnotation();
    expect(d.turnState.annotationPhase).toBe("none");
    await d.adapters.turn.endTurn();
    expect(d.turnState.phase).toBe("HumanCommitted");
  });

  it("beginAnnotation 尊重 fromNodeId 并反映到状态", async () => {
    const d = createDemoAdapters();
    await d.adapters.turn.beginAnnotation("n2");
    expect(d.turnState.annotationPhase).toBe("annotating");
    expect(d.turnState.annotationFromNodeId).toBe("n2");
    await d.adapters.turn.endAnnotation();
    expect(d.turnState.annotationFromNodeId).toBeNull();
  });

  it("store.load 返回默认树", async () => {
    const d = createDemoAdapters();
    const res = await d.adapters.store.load();
    expect(res.ok).toBe(true);
    expect(res.value?.nodes).toHaveLength(defaultDemoNodes.length);
    expect(res.value?.branches.map((b) => b.id).sort()).toEqual(["b2", "main"]);
  });

  it("forkBranch 增加节点且父节点正确", async () => {
    const d = createDemoAdapters();
    const before = d.nodes.length;
    const res = await d.adapters.turn.forkBranch("n3");
    expect(res.ok).toBe(true);
    expect(d.nodes.length).toBe(before + 1);
    expect(d.nodes[before].parentId).toBe("n3");
  });

  it("演示适配器状态仍为 unavailable（不冒充已接入）", () => {
    const d = createDemoAdapters();
    expect(d.adapters.mode).toBe("demo");
    const caps = capabilityList(d.adapters);
    for (const c of caps) {
      expect(c.status).toBe("unavailable");
    }
  });

  it("演示 AI 回显，不写画布", async () => {
    const d = createDemoAdapters();
    d.snapshot.elementCount = 5;
    const chunks: string[] = [];
    const res = await d.adapters.ai.submitMessage(
      makeUserMessage("画个框", "modify"),
      {
        onChunk: (c) => chunks.push(c),
      },
    );
    expect(res.ok).toBe(true);
    expect(res.value).toContain("画个框");
    expect(chunks.length).toBeGreaterThan(0);
    expect(d.snapshot.elementCount).toBe(5); // 演示 AI 不写画布
  });

  it("演示语音转写；unsupported 时 start 失败", async () => {
    const d = createDemoAdapters();
    expect((await d.adapters.voice.start()).ok).toBe(true);
    expect((await d.adapters.voice.stop()).value).toBe("（演示转写）");

    const d2 = createDemoAdapters({ voiceUnsupported: true });
    const s2 = await d2.adapters.voice.start();
    expect(s2.ok).toBe(false);
    expect(s2.code).toBe("unsupported");
  });
});
