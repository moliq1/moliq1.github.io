---
title: "从 Agent Loop 到 Mini Harness"
date: "2026-12-15"
description: "从单轮模型调用逐步演进到具备流式消息、工具反馈和会话的最小 Agent。"
series: agent
shortTitle: "从 Agent Loop 到 Mini Harness"
subtitle: "Building a Minimal Agent Loop"
topic: deepseek-harness
lesson: 2
tags: [Agent Loop, Mock, Streaming, 工具调用]
draft: false
---

这一课先不做网络请求，也不引入 Cordis。目标是把一个能够执行工具的最小 Agent 拆出来，弄清楚控制权何时从模型回到程序。

## 五步演进

| 版本 | 实验目标 | 先暂时忽略什么 |
| --- | --- | --- |
| V1 | 一次模型调用 | 历史与工具 |
| V2 | 多轮消息历史 | 流式处理与外部工具 |
| V3 | 消费流式 chunk、识别调用意图 | 真正执行工具 |
| V4 | 聚焦工具反馈触发下一轮的循环 | 完整消息历史 |
| V5 | 集成模型、工具、会话、流式循环 | SSE、自动生命周期和生产权限 |

先观察各个独立实验，再将它们组合。V3、V4 是聚焦示例，不要求每一级都已经具备前后所有功能。

## Agent Loop 的基本状态

一轮开始于 user 消息，模型产生 assistant 消息。如果含有工具调用，执行后添加匹配的 tool 消息，再把更新后的历史交回模型。没有待执行调用时返回最终结果。

```text
USER -> MODEL -> ASSISTANT
                 |
              toolCalls?
           yes /     \ no
        EXECUTE       STOP
           |
       TOOL_RESULT
           |
      返回 MODEL
```

同一批工具结果必须保留对应调用的 ID。不能简单拼成一段用户提示词，否则后续模型协议可能无法识别结果归属。

## 从 if 到可控的循环

以下是简化示意：

```js
for (let step = 0; step < maxSteps; step++) {
  const answer = await consume(model.stream(session.messages))
  session.append(answer)
  if (answer.toolCalls.length === 0) return answer.text

  for (const call of answer.toolCalls) {
    const result = await tools.execute(call)
    session.append({ role: 'tool', toolCallId: call.id, content: result })
  }
}
throw new Error('达到工具循环上限')
```

模型适配器负责产生标准化增量；consume 将其聚合为一个完整的 assistant 消息；会话保存提交后的消息；工具注册表根据名称分发。本课 V5 使用构造函数注入这些对象。

## Mock 有什么价值？

为了测试循环，可以让 Mock 模型在看到用户问题时输出 get_time 调用，在看到 tool 结果时返回最终文本。它不是真正的 LLM，但这个确定场景很适合验证消息顺序、工具调用次数和退出条件。

```text
user: "现在几点？"
assistant: tool call #call-1 get_time
tool: call-1 -> "12:34 UTC"
assistant: "现在是 12:34 UTC"
```

最直接的断言是：模型调用两次，工具执行一次，会话保留四条消息。测试不要只检查最终一句答案，否则可能漏掉调用链中的错误。

## 原练习的阅读路线

按顺序运行练习目录里的 v1.ts、v2.ts、v3.ts、v4.ts，最后运行 v5/main.ts 与 v5/test.ts。推荐 Node.js 22.18+，这些练习无需 API Key 或第三方运行时依赖。

V5 的 agent.ts 是调度核心，llm.ts、tools.ts、session.ts 分别提供独立模块，types.ts 定义模块间契约。手动更换 Mock，观察主循环是否仍能工作。

## 自测与延伸

<details><summary>工具已经返回了答案，为什么仍要再请求模型？</summary><p>工具结果只是中间观测；模型可能需综合结果、继续调用工具或生成最终回答。</p></details>
<details><summary>一轮中模型输出多个 tool call，怎样关联每个结果？</summary><p>保留调用的唯一 ID，结果逐一对应。不能只按工具名称对应。</p></details>
<details><summary>为什么需要 maxSteps？</summary><p>模型可能不断提出工具调用；程序必须拥有有限的终止条件。</p></details>

实践：增加一个故意失败的工具，令循环产生结构化错误而非伪造成功。再让 Mock 永远要求工具，检查上限是否生效。下一课把离线模型替换为真正的流式适配层。
