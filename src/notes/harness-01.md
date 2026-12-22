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

## 自测

<details><summary>LLM 提出工具调用时，是模型进程直接运行工具吗？</summary><p>通常不是。宿主运行时处理结构化请求、校验并执行，然后把结果反馈给模型。</p></details>
<details><summary>为什么要区分流式显示与会话提交？</summary><p>流尚未结束可能发生错误或取消；显示出来的部分不一定构成完整、可恢复的消息。</p></details>
<details><summary>Agent Loop 和插件生命周期有什么区别？</summary><p>前者是单次任务的控制流，后者是组件如何启动、停止和重新组装。</p></details>
<details><summary>切换模型供应商时，优先改哪里？</summary><p>Adapter 与宿主组装层，而不是把供应商分支散布到主循环。</p></details>
