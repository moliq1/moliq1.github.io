---
title: "Context Engineering：提示词、历史与记忆"
date: "2026-12-16"
description: "在有限上下文预算内组织可信指令、工具定义、完整任务轮、历史压缩和按范围检索的 Memory。"
series: agent
shortTitle: "提示词、历史与记忆"
subtitle: "Context Engineering"
topic: deepseek-harness
lesson: 6
tags: [Context Engineering, System Prompt, Memory, Skills, Token Budget]
draft: false
---

Session 是完整历史，发给模型的 Context 却不一定是完整历史。一旦对话变长、工具返回大文件，把一切原样塞进去既浪费资源又可能超出上下文窗口。

## 预算首先是一条约束

输入预算 = 模型上下文窗口 − 输出预留 − 安全余量。

如果窗口 8192，预留输出 1024 和安全余量 512，输入预算就是 6656。预算应计算系统提示词、messages 与工具 schema，而不是只计算用户输入。真实部署使用目标 tokenizer、chat template 或服务提供的计数能力；课程用 UTF-8 字节启发式估计，不能保证精确 token 数。

## 怎样组装请求？

```text
可信 system prompt + 选中的已审核 skills
授权的工具清单
相关 memory（不可信参考）
连续的最近完整任务轮 + 必要的较早历史摘要
当前任务完整链路（user / assistant calls / tool results）
```

当前问题和调用链必须保留；工具正文可以按预算截断，但不能破坏调用 ID 和必要参数。当必要内容都放不下时，应报告预算不足，而不是悄悄删掉当前请求。

较早历史可以压缩成确定性摘要，但原事件日志不变。压缩的是模型视图，并不是修改 Session 的事实来源。

## Prompt、Skills 和 Memory 的区别

| 内容 | 主要用途 |
| --- | --- |
| System Prompt | 应用总体行为与约束，由可信宿主组织 |
| Skills | 可信注册的任务指导，仅按需要选择 |
| Memory | 相关历史知识，按用户或会话 scope 检索 |
| History | 这次会话中发生过的消息与工具结果 |

记忆与工具输出可能包含错误、恶意文本，不能把它们自动提升为系统指令。标记为不可信资料有助于模型理解，却不是安全保证。授权范围和工具执行门禁必须由代码落实。

## 预算构建伪代码

```js
const required = buildRequired(currentTurn, system, allowedTools)
if (estimate(required) > inputLimit) throw new Error('BudgetError')
const memory = selectRelevantMemory(scope, memoryBudget)
const history = selectRecentWholeTurns(oldTurns, remainingBudget)
const request = combine(required, memory, history)
assert(estimate(request) <= inputLimit)
```

真实的 builder 每加入一项都要重计数，必要时压缩部分旧轮次。该示意只说明优先级，而非生产 tokenizer。

## 原练习的结构

prompt.ts 管理 Prompt Section 与可信 Skills；history.ts 校验按完整 user turn 分组，并安全截断工具正文；memory.ts 按 scope 和标签筛选；context.ts 预算组装；agent.ts 在每次模型请求前重新构建上下文。

练习目录中 npm run demo、npm run integration、npm test 分别展示长历史、两轮模拟工具调用与验证；旧记录为 24 项测试通过。Memory 是进程内索引，并非向量数据库。摘要不写回历史；不是生产级防注入机制。

## 实践与自测

实践：准备五轮旧历史和一段很长的工具输出，逐步降低窗口预算。验证当前问题和完整工具链没有消失，旧历史被优先裁剪，原始日志长度不变；尝试让模型调用未公布的工具，确认执行层拒绝它。

<details><summary>Context 中没有旧消息，意味着 Session 已删除它吗？</summary><p>不意味着。模型收到的是选取和压缩后的视图，原日志应完整保留。</p></details>
<details><summary>Skills 里写“允许执行某命令”是否自动授予权限？</summary><p>不能。真正的工具权限来自受信任的宿主授权和执行门禁。</p></details>
<details><summary>如果当前轮的必要内容超预算，最稳妥的处理是什么？</summary><p>明确报告预算不足，调整任务策略或预算，而不是截掉必需调用关系。</p></details>
