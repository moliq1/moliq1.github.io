---
title: "Tool Calling 与 Tool Runtime"
date: "2026-12-15"
description: "设计工具注册表、参数校验、审批、中间件、超时与 MCP 适配，并将调用结果反馈给模型。"
series: agent
shortTitle: "工具调用与执行"
subtitle: "Tool Calling & Execution"
topic: deepseek-harness
lesson: 4
tags: [Tool Runtime, MCP, JSON Schema, Approval, Middleware]
draft: false
---

模型给出的工具调用是一条请求，不是执行权限。Tool Runtime 的关键价值，是将“模型想做什么”与“程序允许它做什么”分开。

## 工具的契约

注册表保存工具名、描述、参数 Schema 及执行函数。向模型公布的是可用工具的定义，真正执行由宿主负责。

```js
const add = {
  name: 'add',
  description: '计算两个数字之和',
  inputSchema: {
    type: 'object',
    properties: { a: { type: 'number' }, b: { type: 'number' } },
    required: ['a', 'b'],
    additionalProperties: false
  },
  execute: ({ a, b }) => a + b
}
```

收到 call ID、工具名和 arguments 后，先找注册项，再解析 JSON 与校验。未知工具、参数不合法或需要审批却没有审批器，应该失败或拒绝，而非继续执行。

## 运行流水线

```text
lookup -> parse -> validate
  -> pre -> approval -> execute -> post
  -> ToolResult（保留 ID / 成功或错误）
```

pre 做运行前检查、trace；approval 提供用户决定；execute 执行工具；post 记录结果。洋葱中间件可以包裹下一层的执行，拒绝时不调用 next。

```js
async function trace(request, next) {
  const start = performance.now()
  try { return await next() }
  finally { recordDuration(request.id, performance.now() - start) }
}
```

中间件必须是可信应用代码，next 不应被重复调用。参数 Schema 校验不等于授权，例如路径合法仍可能不在允许访问的范围。

## 批量执行和超时

串行是默认策略，只有已明确声明可独立并行且免审批的工具才允许受控并行。结果仍按照输入顺序返回并保留各自 ID。

教学版用 AbortSignal 与 Promise 超时控制等待。但超时不表示远端没有执行；Promise.race 不能撤销外部副作用，也不能强制终止同步阻塞。生产场景需要独立资源限制、任务状态和幂等策略。

## MCP 是工具来源之一

MCP Client 连接可信服务后发现工具，将选中的工具注册到同一 Runtime。为防名字冲突，可以添加命名空间前缀；默认只暴露显式 allowlist，失效或卸载时注销。模型不应该能自行选择执行任意服务器命令。

本课 mcp.ts 使用已连接 client 的抽象和离线 Mock Port，支持基本文本工具演示；不等同于完整 MCP SDK、连接管理或安全沙箱。

## 原练习的阅读路线

types.ts → schema.ts → middleware.ts → runtime.ts → tools.ts → mcp.ts → agent.ts。运行 npm run demo 与 npm test，旧练习记录为 25 项测试通过；真实 MCP 服务未联调。Schema 只支持经过限制的教学子集，生产应用应选成熟校验器。

实践：依次提交不存在的工具、缺少参数的 add、拒绝审批的调用、合法的 add，验证前三者不会运行真实执行函数。再用 mock MCP 注册 echo 工具，卸载后确认 Runtime 不再暴露它。

## 自测

<details><summary>工具 Schema 中路径是字符串，就能允许写任意路径吗？</summary><p>不能，类型校验不能替代路径范围、身份和执行权限的检查。</p></details>
<details><summary>工具超时后是否可以安全自动重试？</summary><p>不能简单认为安全。可能存在未知执行结果，先确认副作用或依赖幂等机制。</p></details>
<details><summary>为什么 MCP 和本地工具最好共用 Runtime？</summary><p>这样统一执行参数校验、审批、结果关联和审计，而不是为不同来源绕过控制。</p></details>
