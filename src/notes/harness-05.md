---
title: "Session 与 Event Sourcing"
date: "2026-12-15"
description: "理解 JSONL 事件日志、重放投影、Checkpoint、分支和工具结果不确定时的安全恢复。"
series: agent
shortTitle: "会话与事件溯源"
subtitle: "Sessions & Event Sourcing"
topic: deepseek-harness
lesson: 5
tags: [Session, Event Sourcing, JSONL, Checkpoint, Branch]
draft: false
---

如果 Agent 程序关闭再启动，它应该记得之前做过什么。直接覆盖一个 messages.json 很方便，但很难定位中间状态、分支位置以及工具在崩溃前是否已经执行。

## 事件是事实，投影是视图

在 Event Sourcing 的思路下，保存的是顺序事件，messages 是从事件计算出来的结果。

```json
{"seq":1,"type":"user","content":"计算 12+30"}
{"seq":2,"type":"assistant","toolCalls":[{"id":"c1","name":"add","arguments":"{\"a\":12,\"b\":30}"}]}
{"seq":3,"type":"tool-result","callId":"c1","content":"42"}
{"seq":4,"type":"assistant","content":"结果是 42"}
```

这是简化的 JSONL 结构；实际练习还有 header、版本和时间等元数据。每行追加一个事件，从头 replay 得到当前消息、待执行调用和状态。replay 不实际执行工具。

## 提交边界与并发

原练习中每个会话一个文件、一个 Promise 队列锁。先校验事件，再写入磁盘并 fsync，成功后才更新内存并返回。锁覆盖完整 run，而不只覆盖 append，因为两次提问的工具与模型事件不能随意交错。

这个实验假定单进程单写者，不能让两个 CLI 同时写同一目录。生产数据库事务、跨进程锁、尾部损坏恢复都需要额外工作。

## 崩溃后，从哪里继续？

| 重放状态 | 处理方式 |
| --- | --- |
| idle | 可以开始新 turn |
| model | 用户消息或全部工具结果已保存，可恢复模型阶段 |
| tools | 存在未记录结果的 tool call，需要确认外部执行状态 |

假如网络超时或程序崩溃时，工具可能已完成但结果还未写入日志。不能简单重放。先人工确认结果，追加匹配的结果；无法确认时记录 outcome unknown，再恢复模型阶段。模型仍可能再次提出调用，需要独立的幂等与审批策略。

## Checkpoint 与 Branch

Checkpoint 记录一个完成 turn 的日志位置，它不是文件系统快照。

```text
main:   e1 -> e2 -> e3 -> e4 [checkpoint] -> e5 -> e6
                              |
branch: e1 -> e2 -> e3 -> e4 -> b5 -> b6
```

分支复制已完成前缀到新的会话，记录父 ID 与位置，再分别写入。原会话不会被修改；外部文件与服务也不会自动回滚。

## 原练习如何验证

types.ts 定义事件；projection.ts 做纯 replay；storage.ts 负责日志写入和读取；store.ts 负责会话锁、run 与恢复；cli.ts 演示跨进程调用。

```bash
ID=$(node cli.ts new)
node cli.ts ask "$ID" '现在几点？'
CP=$(node cli.ts checkpoint "$ID" 'baseline')
node cli.ts ask "$ID" '主线方案'
CHILD=$(node cli.ts fork "$ID" "$CP")
node cli.ts show "$CHILD"
```

旧课程记录为 20 项测试通过，包括独立 CLI 进程重启。日志损坏时教学实现拒绝打开，不自动丢弃尾部；失败后先备份核查。

## 自测

<details><summary>重放 Session 日志会再次执行工具吗？</summary><p>不应执行。日志重放的职责是还原状态和消息，未知外部执行需单独处理。</p></details>
<details><summary>Checkpoint 是否能恢复外部工作目录？</summary><p>不是。该练习只记录会话逻辑位置，不保存外部文件系统。</p></details>
<details><summary>为什么 per-session 锁要覆盖整轮任务？</summary><p>避免两次任务交错写入，导致调用结果与消息顺序不一致。</p></details>

实践：运行同一会话的多条 CLI 命令，比较分支前后日志；构造有 tool call 但没有结果的文件，确认恢复过程不会自动重执行副作用工具。
