import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { newTextElement } from "@excalidraw/element";

import { Workspace } from "../../t2/Workspace";

import type {
  CanvasAccess,
  CanvasDispatch,
  CanvasRead,
} from "../../canvas-gateway/contracts";
import type { Version } from "../../t2/session";

// Keep the real workspace, tree, chat and session logic. Only replace the
// canvas renderer so the selected snapshot can be inspected directly.
vi.mock("../../t2/Preview", () => ({
  Preview: ({ version }: { version: Version }) => (
    <section aria-label="只读预览">
      {version.snapshot.elements.map((el) => el.type === "text" && el.text)}
    </section>
  ),
}));

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const input = () => screen.getByRole("textbox", { name: "Chat 输入" });
const type = (value: string) =>
  fireEvent.change(input(), { target: { value } });
const select = () => screen.getByRole("combobox", { name: "切换对话分支" });

async function mount({ failInitial = false } = {}) {
  let access: CanvasAccess = { sceneId: "test", turnId: "0", mode: "human" };
  let elements: CanvasRead["elements"] = [];
  const edit = (text: string) => {
    elements = [newTextElement({ x: 0, y: 0, text })];
  };
  const dispatch = vi.fn<CanvasDispatch>(
    async (): Promise<CanvasRead> => ({
      ...access,
      ok: true,
      elements,
      revision: elements[0]?.id ?? "initial",
      fileIds: [],
      viewBackgroundColor: "#ffffff",
      viewport: {
        bounds: [0, 0, 100, 100],
        zoom: 1,
        scrollX: 0,
        scrollY: 0,
        intersectingIds: [],
      },
    }),
  );
  const submit = vi.fn().mockResolvedValue({ reply: "外部回复" });
  function Host() {
    const [grant, setGrant] = useState(access);
    const change = (mode: CanvasAccess["mode"]) => {
      access = { ...access, mode, turnId: String(Number(access.turnId) + 1) };
      setGrant(access);
    };
    return (
      <Workspace
        access={grant}
        ready
        dispatch={dispatch}
        readFiles={() => ({})}
        coordinator={{ submit }}
        onPreviewChange={(preview) => {
          change(preview ? "history" : "human");
          return true;
        }}
        accessControl={
          <button
            onClick={() => change(grant.mode === "human" ? "ai" : "human")}
          >
            测试交接
          </button>
        }
      />
    );
  }
  if (failInitial) {
    dispatch.mockRejectedValueOnce(new Error("读取失败"));
  }
  render(<Host />);
  if (failInitial) {
    await screen.findByText(/初始场景暂未就绪/);
    fireEvent.click(button("关闭提示"));
    expect(screen.queryByText(/初始场景暂未就绪/)).toBeNull();
    expect(input()).toBeDisabled();
    dispatch.mockRejectedValueOnce(new Error("仍未就绪"));
    fireEvent.click(button("重试"));
    await screen.findByRole("button", { name: "关闭提示" });
    fireEvent.click(button("关闭提示"));
    edit("恢复的画布");
    fireEvent.click(button("重试"));
  }
  await waitFor(() => expect(select()).toBeEnabled());
  const handoff = async () => {
    await act(async () => {
      fireEvent.click(screen.getByLabelText("画布写权"));
      fireEvent.click(button("测试交接"));
    });
  };
  const fork = async () => {
    fireEvent.click(button("展开或收起 Chat"));
    fireEvent.click(button(/新对话/));
    await waitFor(() => expect(select()).toHaveDisplayValue("分支 1"));
  };
  const switchTo = async (name: string) => {
    const option = screen.getByRole("option", { name }) as HTMLOptionElement;
    await act(async () => {
      fireEvent.change(select(), { target: { value: option.value } });
    });
    expect(select()).toHaveDisplayValue(name);
  };
  return { edit, handoff, fork, switchTo, submit, dispatch };
}

describe("T2 Workspace 会话隔离与交接", () => {
  it("关闭首次失败和再次失败的提示后仍可重试，成功后继续使用同一会话", async () => {
    const { dispatch } = await mount({ failInitial: true });
    expect(dispatch).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(input()).toBeEnabled();
    expect(button("开始批注")).toBeEnabled();
    type("保留我的问题");
    const fail = () => dispatch.mockRejectedValueOnce(new Error("读取失败"));
    fireEvent.click(button("历史版本"));
    fireEvent.click(button("保存快照"));
    await screen.findByRole("button", { name: "预览 快照 1，主线" });
    fail();
    fireEvent.click(button("保存快照"));
    await screen.findByText("读取失败");
    fireEvent.click(button("关闭提示"));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(button("预览 初始画布，主线"));
    expect(
      await screen.findByRole("region", { name: "只读预览" }),
    ).toHaveTextContent("恢复的画布");
    fireEvent.click(button("返回当前画布"));
    await waitFor(() => expect(input()).toBeEnabled());
    expect(input()).toHaveValue("保留我的问题");
  });

  it.each(["授权", "交还"])(
    "%s读取失败后仍保留变化，不把上轮结果归为人工编辑",
    async (stage) => {
      const { edit, handoff, dispatch } = await mount();
      edit("A");
      fireEvent.click(button("历史版本"));
      fireEvent.click(button("保存快照"));
      await screen.findByRole("button", { name: "预览 快照 1，主线" });
      const fail = () => dispatch.mockRejectedValueOnce(new Error("读取失败"));
      if (stage === "授权") {
        fail();
      }
      await handoff();
      edit("B");
      if (stage === "交还") {
        fail();
      }
      await handoff();
      const hint = await screen.findByRole("status");
      expect(hint).toBeVisible();
      expect(hint).toHaveTextContent("手动保存");
      if (stage === "交还") {
        await handoff();
        await handoff();
      }
      const rows = screen.getAllByRole("listitem");
      expect(rows).toHaveLength(3);
      expect(rows[1]).toHaveTextContent("主线 · 我");
      expect(rows[2]).toHaveTextContent("来源待确认");
      fireEvent.click(button("预览 快照 2，主线"));
      expect(
        await screen.findByRole("region", { name: "只读预览" }),
      ).toHaveTextContent("B");
    },
  );

  it("交还读取延迟时可再次授权，按轮次保留 A、B、C 及正确作者", async () => {
    const { edit, handoff, dispatch } = await mount();
    edit("A");
    await handoff();
    edit("B");
    const read = dispatch.getMockImplementation()!;
    let release!: () => void;
    dispatch.mockImplementationOnce(async (request) => {
      const result = await read(request);
      await new Promise<void>((done) => {
        release = done;
      });
      return result;
    });
    await handoff();
    expect(select()).toBeDisabled();
    await handoff();
    edit("C");
    await act(async () => {
      release();
    });
    await handoff();
    fireEvent.click(button("历史版本"));
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[1]).toHaveTextContent("主线 · 我");
    expect(rows[2]).toHaveTextContent("主线 · AI");
    expect(rows[3]).toHaveTextContent("主线 · AI");
    for (const [i, text] of ["A", "B", "C"].entries()) {
      await act(async () => {
        fireEvent.click(button(`预览 快照 ${i + 1}，主线`));
      });
      expect(
        screen.getByRole("region", { name: "只读预览" }),
      ).toHaveTextContent(text);
    }
  });

  it("同对话的历史查询不带走当前草稿，连续快捷问题发送后逐项本地回答", async () => {
    const { edit, submit } = await mount();
    edit("旧标题");
    fireEvent.click(button("历史版本"));
    fireEvent.click(button("保存快照"));
    await screen.findByRole("button", { name: "预览 快照 1，主线" });
    edit("当前标题");
    type("待发送的问题");
    fireEvent.click(button("预览 快照 1，主线"));
    await screen.findByRole("region", { name: "只读预览" });
    expect(input()).toHaveValue("");
    fireEvent.click(button("展开或收起 Chat"));
    fireEvent.click(button("画布上有什么？"));
    fireEvent.click(button("列出画布文字"));
    expect(input()).toHaveValue("画布上有什么？\n列出画布文字");
    fireEvent.click(button("发送"));
    await waitFor(() =>
      expect(screen.getByRole("log")).toHaveTextContent("旧标题"),
    );
    expect(screen.getByRole("log")).toHaveTextContent("文字 × 1");
    expect(screen.getByRole("log")).not.toHaveTextContent("待发送的问题");
    expect(screen.getByRole("log")).not.toHaveTextContent("当前标题");
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(button("返回当前画布"));
    await waitFor(() => expect(input()).toHaveValue("待发送的问题"));
  });

  it("交还人工时读取失败，手动保存及预览不会重复产生 AI 版本", async () => {
    const { edit, handoff, dispatch } = await mount();
    type("待发送");
    edit("人工编辑");
    await handoff();
    edit("外部工具写入");
    dispatch.mockRejectedValueOnce(new Error("交还失败"));
    await handoff();
    expect(await screen.findByText(/请在历史面板手动保存/)).toBeVisible();
    fireEvent.click(button("关闭提示"));
    fireEvent.click(button("历史版本"));
    fireEvent.click(button("保存快照"));
    await screen.findByRole("button", { name: "预览 快照 2，主线" });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    const count = dispatch.mock.calls.length;
    await act(async () => {
      fireEvent.click(button("预览 快照 2，主线"));
    });
    expect(screen.getByRole("region", { name: "只读预览" })).toHaveTextContent(
      "外部工具写入",
    );
    await act(async () => {
      fireEvent.click(button("返回当前画布"));
    });
    expect(button("历史版本")).toHaveTextContent("3");
    expect(input()).toHaveValue("待发送");
    expect(dispatch.mock.calls.length).toBe(count);
    await handoff();
    edit("新一轮写入");
    await handoff();
    expect(button("历史版本")).toHaveTextContent("4");
  });

  it("保留未保存的人工编辑，空交接不增加 AI 版本，连续 AI 写入不插入人工节点", async () => {
    const { edit, handoff } = await mount();
    edit("人工草图");
    await handoff();
    expect(button("历史版本")).toHaveTextContent("2");
    await handoff();
    expect(button("历史版本")).toHaveTextContent("2");
    for (const text of ["第一版", "第二版"]) {
      await handoff();
      edit(text);
      await handoff();
    }
    fireEvent.click(button("历史版本"));
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[1]).toHaveTextContent("主线 · 我");
    expect(rows[2]).toHaveTextContent("主线 · AI");
    expect(rows[3]).toHaveTextContent("主线 · AI");
    fireEvent.click(button("预览 快照 1，主线"));
    expect(
      await screen.findByRole("region", { name: "只读预览" }),
    ).toHaveTextContent("人工草图");
  });

  it("返回旧对话仍可提问，只查询该对话的快照，禁止写入或发送到外部协调器", async () => {
    const { edit, fork, switchTo, dispatch, submit } = await mount();
    edit("主线标题");
    await fork();
    edit("分支标题");
    await switchTo("主线");
    expect(input()).toBeEnabled();
    expect(screen.getByRole("option", { name: "修改" })).toBeDisabled();
    type("列出画布文字");
    fireEvent.click(button("发送"));
    await waitFor(() =>
      expect(screen.getByRole("log")).toHaveTextContent("主线标题"),
    );
    expect(screen.getByRole("log")).not.toHaveTextContent("分支标题");
    expect(submit).not.toHaveBeenCalled();
    expect(
      dispatch.mock.calls.every(([cmd]) => cmd.command === "canvas.read"),
    ).toBe(true);
  });

  it("内容仍一致时可以继续编辑旧对话，不替换画布", async () => {
    const { edit, fork, switchTo, dispatch } = await mount();
    edit("原始场景");
    await fork();
    await switchTo("主线");
    expect(screen.getByRole("option", { name: "修改" })).toBeEnabled();
    expect(screen.queryByRole("region", { name: "只读预览" })).toBeNull();
    edit("修改后的主线");
    await switchTo("分支 1");
    expect(screen.getByRole("region", { name: "只读预览" })).toHaveTextContent(
      "原始场景",
    );
    expect(
      dispatch.mock.calls.every(([cmd]) => cmd.command === "canvas.read"),
    ).toBe(true);
  });

  it("主线和分支各自保留未发送的文字草稿", async () => {
    const { fork, switchTo, submit } = await mount();
    type("主线草稿");
    await fork();
    expect(input()).toHaveValue("");
    type("分支草稿");
    await switchTo("主线");
    expect(input()).toHaveValue("主线草稿");
    await switchTo("分支 1");
    expect(input()).toHaveValue("分支草稿");
    expect(submit).not.toHaveBeenCalled();
  });
});
