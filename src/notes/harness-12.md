---
title: "综合实战：从零构建自己的 Agent Harness"
date: "2026-12-17"
description: "将 Mini Cordis、模型适配、工具、会话、Context、MCP、审批与取消整合为支持 CLI 和 Web 的本地 Agent。"
series: agent
shortTitle: "构建自己的 Agent Harness"
subtitle: "Building an Agent Harness"
topic: deepseek-harness
lesson: 12
tags: [DeepSeek Harness, Mini Harness, CLI, Web, MCP, Ollama, DeepSeek]
draft: false
---

最后一课将之前的业务模块和插件内核串起来，做成一个能运行的本地 Mini Harness。它用于验证学习理解，不是官方 Harness 的兼容替代品，也不是生产级编程 Agent。

## 总体架构

```text
            CLI / Web Host
                   |
         AgentLoop（请求 scope）
     +-------------+---------------+
     |             |               |
   Model       ToolRuntime      SessionStore
  Adapter     schema / guard    JSONL / replay
  SSE           local / MCP        |
     |             |         Context Builder
 Mock / Ollama / DeepSeek      Memory / Skills

     Context / Service / Fiber / Event / Effect
          └──── 统一的插件内核 ────┘
```

Host 负责输入与显示，app.ts 为整个应用组装服务。AgentLoop 通过依赖使用模型、工具、会话和上下文构建器；实例的启动与热重启由内核管理。

## 一次请求如何执行？

1. 在明确的会话范围进入请求，取得单会话锁，并为当前任务保留独立取消信号。
2. 追加 user 事件，从日志 replay 出模型历史；根据预算构建 system、memory、skills 与已授权工具清单。
3. Adapter 消费模型流，同时把文本增量发送给 Host。模型消息完成后提交，若含工具调用则逐个进入工具 Runtime。
4. 执行前校验和审批；以 call ID 保存结果，重新构建 context 并继续模型请求。
5. 当最终回答结束时提交会话；若中途取消且有待确认调用，则保留未知状态，之后人工核查与恢复。

同一会话串行，不同会话可以独立处理。流式输出是临时展示，不等于事件已持久化。

## 入口与模型选择

原毕业练习支持 Mock、Ollama 和 DeepSeek。Mock 可离线运行固定工具实验；Ollama 可测试本地支持工具的 Qwen 模型；DeepSeek 可配置真实 API。

在对应的本地练习目录（Node.js 22.18+）：

```bash
npm run demo    # 离线 Mock，并启动本地 MCP demo 子进程
npm run cli     # 交互式命令行
npm run web     # 本地 http://127.0.0.1:3000
npm test
```

测试时可先发送 12 + 30 或“现在时间”，再启用 MCP_DEMO=1 测试 echo 和人工审批。CLI 与 Web 不要同时将同一 DATA_DIR 作为写入目录。Web 是单用户本地演示，仅监听回环地址，不要将其公开部署。

例如在自己的 Ollama 环境下，选择 ollama list 中真实存在并支持所需协议的模型标签：

```bash
PROVIDER=ollama MODEL='你的模型标签' \
  BASE_URL=http://127.0.0.1:11434/v1 npm run cli
```

DeepSeek 入口使用本地环境的 DEEPSEEK_API_KEY，绝不把密钥提交到 Git。真实模型的 tool 能力、兼容 SSE、非思考模式及上下文预算需按照目标接口调整。之前的实验没有真实远程模型联调。

## MCP、审批与资源归属

本地 MCP demo 使用 Node 子进程与 stdio JSON-RPC，支持最小工具发现、调用与 text 返回。只启动宿主预先配置且信任的服务，使用 allowlist，必要工具默认请求审批，不能让模型指定任意可执行文件。

MCP 进程由 plugin scope 管理。卸载时关闭 transport，并等待进程终止。取消某个共享连接的请求可能影响其他请求；操作系统用户权限、沙箱与远端幂等仍需独立设计。

## 如何阅读毕业项目？

| 文件或模块 | 作用 |
| --- | --- |
| harness/app.ts | Host 组装、AgentLoop、模型切换、请求 scope |
| adapter.ts / sse.ts | 供应商协议和流式工具分片 |
| tool-runtime.ts / tool-schema.ts | 校验、中间件、审批、执行 |
| tool-mcp.ts / mcp-stdio.ts | MCP 注册、子进程协议 |
| session-store.ts / session-projection.ts / session-storage.ts | 锁、提交、恢复与持久化 |
| ce-context.ts / ce-history.ts | 预算与历史压缩 |
| ce-prompt.ts / ce-memory.ts | Skills、Prompt 与范围记忆 |
| cli.ts / web.ts | 命令行与本地 Web 接口 |
| context.ts / registry.ts / reflect.ts / fiber.ts / events.ts / resources.ts | 第 11 课的插件内核 |

先沿 app.ts 的创建入口看服务如何安装，再追踪一次请求；最后测试热更新、会话恢复和资源清理。不要把文件都读完才尝试运行。

## 验证与下一步

之前的离线验证记录共 182 项测试通过：87 项内核回归、82 项复用业务模块测试与 13 项集成测试。集成测试包括本地 HTTP SSE、审批交互、stdio 子进程、模拟上游 API、取消和同会话冲突。没有验证真实远程模型与第三方 MCP 服务的兼容性。

实践项目有明确边界：单用户、单进程写入、可信本地插件、有限协议子集、协作取消、启发式预算以及未确认工具结果需人工处理；它不提供生产认证、系统沙箱或 exactly-once 语义。

下一步我希望重点验证三件事：

- 重写 AgentLoop 的控制流程，确保工具失败、流中断和步数限制都能被观察。
- 在模型服务 A 与 B 之间切换，检查旧请求清理和已有会话保留。
- 为任务加入独立的 Steering 输入队列，明确新用户指令的生效边界，再与 Session 恢复机制整合；这是下一阶段练习，不是已经实现的功能。

<details><summary>换模型服务后，Session 为什么不必随之清空？</summary><p>模型服务是可替换的 provider，Session 是独立持久化能力。两者只在请求处理时协作，前提是新模型的消息协议可兼容。</p></details>
<details><summary>取消请求后有一个未确认工具调用，可以直接重跑吗？</summary><p>不能。应先确认外部状态，记录相应结果或 unknown，再清晰地恢复流程。</p></details>
<details><summary>这十二课最重要的体会是什么？</summary><p>循环与模块化内核分别解决业务控制和系统组织。一个可靠 Harness 还必须明确协议、状态、权限、资源与故障边界。</p></details>

从最小 Agent Loop 开始，到完整的插件运行环境，再回到实际应用。现在遇到新的 Agent 框架时，我可以沿业务请求链和模块生命周期两条线阅读，而不是只看目录中有多少模块。
