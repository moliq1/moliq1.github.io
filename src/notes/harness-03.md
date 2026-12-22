---
title: "LLM Adapter 与 Streaming"
date: "2026-12-15"
description: "从字节流到 SSE 事件，再到标准化模型增量，处理文本、分片 tool call 和取消。"
series: agent
shortTitle: "模型适配与流式输出"
subtitle: "Model Adapters & Streaming"
topic: deepseek-harness
lesson: 3
tags: [SSE, Streaming, Adapter, AsyncIterator, Ollama]
draft: false
---

当把 Mock 模型换成 Ollama 或 DeepSeek API，我不希望主循环开始区分各家 API。LLM Adapter 的任务是把供应商协议限制在模块边界内。

## 三层数据转换

```text
HTTP Response.body（字节块）
      -> UTF-8 解码 + SSE 事件解析
      -> Provider delta
      -> 内部 StreamChunk（文本、调用、结束）
      -> Agent Loop / Host
```

网络数据的分片没有语义边界。一个中文字符可能被拆成两段，一个 SSE 事件也可能跨多个 chunk。不能直接对任意 Uint8Array 做 JSON.parse。

## 正确理解 SSE

SSE 使用空行分隔事件，一条事件可包含多行 data。OpenAI 兼容的流式 Chat Completions 通常把 JSON delta 放在 data 字段，并使用 [DONE] 标记结束。

先使用流式 TextDecoder 处理字符边界，缓冲不完整的行；等到完整事件才解析 JSON。异常、连接提前关闭和 DONE 都需要明确处理。

```js
const decoder = new TextDecoder()
let buffer = ''
for await (const bytes of body) {
  buffer += decoder.decode(bytes, { stream: true })
  // 在这里消费缓冲中完整的 SSE 行和事件
}
buffer += decoder.decode()
// 结束时检查剩余事件和协议终止状态
```

这是解析器的概念片段，不是完整实现。真正的 sse.ts 负责跨分片、多个 data 行、CRLF 与 reader 清理。

## Streaming 与 AsyncIterator

把模型的 stream 设计成异步可迭代对象，调用方按统一方式读取：

```ts
for await (const chunk of adapter.stream(request)) {
  if (chunk.type === 'text') showDelta(chunk.text)
  // 工具调用增量、结束与错误交给相应处理器
}
```

核心是生产者可以异步产生数据，消费者不需要等整个结果。不同模型的字段转换在 adapter 内部完成。接口片段只示意其思想，字段以具体练习为准。

## Tool call 也会被分片

工具名称、调用 ID 和 arguments 可能分别出现在不同 delta。先按工具索引聚合片段，累积参数字符串，完整结束后再校验并执行。尤其不能在收到半截 JSON 时触发真实工具。

多轮消息还要转回供应商支持的 assistant tool_calls 与 role: tool 格式。供应商的兼容差异应在 Adapter 层统一。

## 阅读路线和实验

- types.ts 定义内部契约；sse.ts 负责协议边界。
- adapter.ts 完成请求转换、多个调用的聚合；fixture.ts 提供离线字节夹具。
- agent.ts 将完整调用接回第二课的循环；main.ts 是实际模型入口。

在原练习目录运行 npm run demo 与 npm test。之前的练习记录有 17 项测试通过，覆盖分片、工具聚合、注入 mock fetch 的两轮闭环等。真实 Ollama 与 DeepSeek 联调不在当时验证范围。

如果在本地测试 Ollama，可先使用 ollama list 确认支持工具的模型标签；实验用 OpenAI 兼容 /v1 接口，而不是原生 NDJSON。真实 API 密钥只在本地环境配置，不进 Git。

## 自测与边界

<details><summary>fetch 的一次 reader.read() 就是一条 SSE 事件吗？</summary><p>不是。字节块由网络决定，必须用缓冲解析事件边界。</p></details>
<details><summary>可以边收到 arguments 边执行工具吗？</summary><p>不可以。先收齐、解析、验证并授权，再执行。</p></details>
<details><summary>AbortSignal 能保证任意工具函数立刻停止吗？</summary><p>不能。它能通知支持取消的 fetch 与合作任务，但不强制停止任意 JavaScript。</p></details>

练习：把同一 SSE 字节夹具切成 1 字节、随机大小、完整内容三种输入，断言输出事件一致。教学适配器只覆盖单 choice、文本与函数工具的协议子集，不直接当生产 SDK 使用。
