---
title: "DeepSeek Harness 整体架构与请求生命周期"
date: "2026-12-14"
description: "区分 LLM、Agent Loop 与 Harness，沿一次请求追踪模型、工具、会话、流式输出和插件生命周期。"
series: agent
shortTitle: "整体架构与请求生命周期"
subtitle: "Architecture & Request Lifecycle"
topic: deepseek-harness
lesson: 1
tags: [DeepSeek Harness, Agent, 架构, 请求生命周期]
draft: false
---

这组学习笔记的目标不是背诵框架接口，而是通过逐步手写一个小型 Harness，理解一个真正的 Agent 应用如何工作。示例是独立的学习实现，不是官方源码复刻，也不承诺接口兼容。

## LLM、Agent Loop 与 Harness

LLM 是推理组件；它根据上下文生成消息，也可以提出工具调用。Agent Loop 是控制流程：管理一次任务中的模型请求、工具执行与结果反馈。Harness 是宿主和运行基础设施：提供模型适配、工具、安全检查、会话持久化、上下文、事件与插件管理。

| 模块 | 主要责任 |
| --- | --- |
| Host（CLI / Web） | 接收用户输入、输出流式事件、提供审批入口 |
| Agent Loop | 调度模型与工具、控制终止 |
| LLM Adapter | 把供应商接口转换成内部模型接口 |
| Tool Runtime | 校验、授权、执行工具并返回结果 |
| Session | 保存消息与状态，恢复与分支 |
| Context Builder | 在预算内组装系统提示词、历史和工具定义 |
| Plugin Runtime | 组装服务、跟踪依赖和资源生命周期 |

## 一次请求，两个模型步骤

第一个断点放在 main.ts 创建应用的位置。Spine 把模型、工具、会话和提示词服务接起来，此时还没有用户请求。第二个断点放在 Agent Loop 取出会话消息的位置。比较两次进入循环时的消息，第二次多了一条 assistant 工具调用和一条带相同 ID 的工具结果。

给这些事件加上同一个 turn ID，再用 call ID 区分工具。Tracer 可以用它们把一次请求串起来。让 Guard 拒绝一次调用，跟踪结果就会显示，拒绝也需要给模型一个明确的反馈。网页上的文字增量只负责显示，是否完成要看本轮最终状态。

<figure class="hx"><figcaption>一次请求，两个模型步骤</figcaption><div class="hx-map"><div><span>Web 用户<small>现在几点？</small></span><span>Session<small>记录用户消息</small></span></div><div><span>Agent Loop<small>构建请求，检查步数</small></span></div><div><span>模型<small>生成调用或文本</small></span><span>工具运行时<small>执行 get_time</small></span></div><div><span>Session<small>结果进入下一步</small></span><span>SSE<small>文本增量回到网页</small></span></div></div><section data-scenarios="[[&quot;允许查询&quot;, [&quot;Web｜收到“现在几点？”；Session 追加 user。&quot;, &quot;请求 1｜模型看到 get_time 的说明。&quot;, &quot;工具调用｜assistant 记录 call_1，参数为 {}。&quot;, &quot;Guard 放行｜工具返回 12:00:00，结果关联 call_1。&quot;, &quot;请求 2｜历史中已包含工具结果，不再重复查询。&quot;, &quot;SSE｜依次显示“现在是”“12:00:00”，提交最终回答。&quot;]], [&quot;拒绝查询&quot;, [&quot;Web｜Session 追加用户问题。&quot;, &quot;请求 1｜模型请求 get_time，ID 为 call_1。&quot;, &quot;Guard 拒绝｜没有读取时钟，写入对应的拒绝结果。&quot;, &quot;请求 2｜模型得到拒绝信息，无法报告实时时间。&quot;, &quot;SSE｜返回“未获授权，无法查询时间”。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">允许查询</button><button type="button">拒绝查询</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 跟踪一次工具调用

下面按这次调用链重建一个独立的 Mock 示例。把代码保存为 `trace.mjs`，执行 `node trace.mjs`。把断点放在 `trace` 内，比较同一个 turn 的两次模型请求，以及 Guard 拒绝前后的结果。

```js
async function ask(turnId, allow) {
  const trace = (event, data) => console.log(turnId, event, data)
  const history = [{ role: 'user', content: '现在几点？' }]
  const guard = call => allow && call.name === 'get_time'
  const get_time = () => '12:00:00'
  const mock = messages => messages.at(-1).role === 'tool'
    ? { role: 'assistant', content: messages.at(-1).content }
    : { role: 'assistant', call: { id: 'call_1', name: 'get_time' } }

  for (let step = 1; step <= 2; step++) {
    trace('model.request', { step, messages: history.length })
    const reply = mock(history)
    history.push(reply)
    if (!reply.call) {
      for (const char of reply.content) trace('delta', char)
      return history
    }
    trace('tool.call', reply.call)
    const content = guard(reply.call) ? get_time() : '未获授权'
    const result = { role: 'tool', toolCallId: reply.call.id, content }
    history.push(result)
    trace('tool.result', result)
  }
  throw new Error('step limit reached')
}
await ask('turn_1', true)
await ask('turn_2', false)
```

这个例子用日志代替网页输出。真正的 Web 入口会把文本增量编码成 SSE 事件，浏览器依次读取。工具的返回值留在会话里，下一步请求从中得到答案。

## 一次请求的完整链路

例如用户问“现在几点？”，模型自身可能不知道真实时间。Harness 要让模型获得一个真实工具结果。

```text
用户输入
  -> Host -> Session -> Context Builder
  -> Agent Loop -> LLM Adapter -> 模型
  <- 文本增量 / tool call
  -> Tool Runtime -> get_time
  <- tool result (关联原 call ID)
  -> Session -> Context Builder -> 模型
  <- 最终文本增量 -> Host
```

注意两个反馈回路：工具结果必须回到模型，流式文本则可以立即显示给用户。不能因为浏览器已经看到一部分字，就认定这个 turn 成功提交。

## 生命周期有两条线

应用启动时创建根 Context、安装核心服务和入口。模型、会话、提示词、工具服务满足主循环的依赖后，它才开始处理请求。

用户提问是业务生命周期；Plugin/Fiber 的加载、重载、卸载则是基础设施生命周期。一个已启动的 AgentLoop 可以处理多次对话。替换模型服务可能触发依赖者重启，这不是简单地开启下一个 turn。

## 从一小段代码开始

以下是学习阶段的伪代码，刻意忽略网络、权限和持久化：

```js
async function run(messages, model, tools) {
  for (let step = 0; step < 8; step++) {
    const response = await model.complete(messages)
    messages.push(response)
    if (!response.toolCalls?.length) return response
    for (const call of response.toolCalls) {
      const result = await tools.execute(call)
      messages.push({ role: 'tool', toolCallId: call.id, result })
    }
  }
  throw new Error('step limit reached')
}
```

它揭示 Agent Loop 的基本骨架，但真实实现还必须处理取消、并发、参数校验、错误与提交边界。后续各课会逐项完善，而不是一开始就造一个完整系统。

## 实践：给请求加观测点

在本地练习中使用 Mock 模型，分别记录 host 输入、model 请求、tool call、tool result、最终结束等事件。为一次请求指定 turn ID，为每个工具指定 call ID，用它们串起日志。

尝试给工具执行前增加 Guard：先拒绝一次，再允许一次。观察模型接收到的工具结果有什么不同。最后通过断点追踪一轮调用：先确认业务循环，再寻找 Context 提供者，避免一开始陷入框架内部细节。
