import { randomId } from "@excalidraw/common";

import { message } from "./session";

import type { Message, Snapshot } from "./session";

export type Intent = "question" | "change" | "note";
export type Input = { intent: Intent; text: string; source: "text" | "voice" };

// Future trusted coordinator port. It receives no editor, grant, write command
// or file bytes. Authorization and T1 execution belong to the coordinator.
export type PromptRequest = {
  requestId: string;
  conversationId: string;
  baseNodeId: string;
  sceneId: string;
  revision: string;
  turnId: string;
  annotation: readonly string[];
  input: Input;
  endingAnnotation: boolean;
};
export interface ConversationPort {
  submit(request: PromptRequest): Promise<{ reply: string }>;
}

const names: Partial<Record<Snapshot["elements"][number]["type"], string>> = {
  rectangle: "矩形",
  diamond: "菱形",
  ellipse: "椭圆",
  line: "线段",
  arrow: "箭头",
  text: "文字",
  freedraw: "笔迹",
  image: "图片",
  frame: "分区",
  embeddable: "嵌入对象",
  iframe: "网页",
};

export function localAnswer(text: string, snapshot: Snapshot) {
  const questions = new Set(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  );
  const answers = new Set<string>();
  for (const question of questions) {
    const answer = answerOne(question, snapshot);
    if (answer === null) {
      return null;
    }
    answers.add(answer);
  }
  return answers.size ? Array.from(answers).join("\n") : null;
}

function answerOne(text: string, snapshot: Snapshot) {
  const question = text.trim().replace(/[？?。！!]+$/, "");
  if (
    /^(?:请问)?(?:当前|现在)?(?:画布|白板)(?:上|里|中)?(?:都)?有(?:什么|哪些(?:内容|元素|图形)|多少(?:个)?(?:元素|图形)|几个元素)$/.test(
      question,
    ) ||
    question === "画布概况"
  ) {
    const counts = new Map<string, number>();
    for (const el of snapshot.elements) {
      const label = names[el.type] ?? el.type;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return counts.size
      ? `画布共有 ${snapshot.elements.length} 个元素，${Array.from(
          counts,
          ([name, n]) => `${name} × ${n}`,
        ).join("、")}。`
      : "画布目前是空的。";
  }
  if (/^(?:读取|列出)(?:画布|白板)(?:上|中)?(?:的)?文字$/.test(question)) {
    return (
      snapshot.elements
        .flatMap((el) => (el.type === "text" ? [el.text] : []))
        .join("\n") || "画布上还没有文字。"
    );
  }
  return null;
}

export const isEnd = (text: string) =>
  /^(?:请)?结束(?:本轮)?批注(?:$|[，,。！!\s])/.test(text.trim());

export async function replyToPrompt(
  port: ConversationPort | undefined,
  request: Omit<PromptRequest, "requestId">,
  snapshot: Snapshot,
): Promise<Message> {
  if (port) {
    try {
      const result = await port.submit({ ...request, requestId: randomId() });
      return message("AI", result.reply);
    } catch {
      return message(
        "系统",
        "请求未确认，请检查连接和画布状态。不会自动重试。",
      );
    }
  }
  if (request.input.intent === "question") {
    const answer = localAnswer(request.input.text, snapshot);
    if (answer) {
      return message("本地查询", answer);
    }
  }
  return message(
    "系统",
    request.input.intent === "question"
      ? "AI 对话尚未接入，问题未发送。可在本地询问“画布上有什么？”或“列出画布文字”。"
      : "AI 修改尚未接入。请求仅保留在本次对话中，未发送，画布未被修改。",
  );
}
