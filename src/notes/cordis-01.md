---
title: "Cordis 的设计思想与系统组装"
date: "2026-12-17"
description: "切换 DeepSeek 和离线模型时，为什么不用改 Agent 主循环？从一行 ctx.llm 调用看懂依赖注入。"
topic: agent
series: "Cordis 入门"
lesson: 1
tags: [Cordis, DeepSeek Harness, NamiDSH, Pi, 依赖注入]
draft: false
---

写第一个 Agent 时，我会先把模型、工具、会话传给主循环。问一句“现在几点？”，能调到时钟工具，再把答案说出来，就算跑通了。

后来我想给这个程序加一个离线演示模式。没有 API Key 时用模拟模型，有 Key 时用 DeepSeek。**切换模型的判断，应该写在主循环的哪一行？**

读完 NamiDSH，我的答案是，主循环里一行也不用加。先看看它能从哪里拿到模型。

## 把 Agent 想成一家软件公司

假设你负责给客户交付功能。你需要模型组分析问题，工具组查询时间，会话组保存记录。第一次合作时，你可能会直接记下三个同事的联系方式。人员一换，就得挨个更新。

换一种做法。公司有一个内部办公平台，你只要找到“模型服务”，就能提交请求。今天谁值班、背后接的是哪家模型，由模型组安排。你仍然要知道请求和结果长什么样，但可以不关心它怎样连接供应商。

<div data-lab="services"></div>

把这个比喻翻译回代码，有五个词需要分清。

| 概念 | 在公司里 | 在程序里 |
| --- | --- | --- |
| Runtime | 管理系统 | 安装插件、跟踪依赖、安排启停 |
| Plugin | 部门 | 一段可以挂载和卸载的功能 |
| Service | 部门提供的能力 | 其他插件可以调用的接口 |
| Context | 员工的办公平台 | 当前插件访问服务、订阅事件的入口 |
| Inject | 开工条件 | 声明这个插件需要哪些服务 |

## 插件装进去，服务露出来

一个部门可以提供好几种能力，也可以只给别的部门补充资源。插件和服务同样可以分开理解。

以查时间为例，工具管理插件负责维护工具清单，并给其他插件提供 `ctx.tools`。时钟插件启动之后，往清单里登记一个叫 `get_time` 的工具。它不需要再占一个叫 `ctx.clock` 的服务名。

这时撤掉时钟插件，清单里会少一项。文件读取工具仍然可以使用。可如果撤掉整个工具管理服务，连登记清单的地方都没了。这个区别会贯穿第二课。

## 从手动传参到声明依赖

小程序里，手动组装很直接。下面两段都是示意代码，重点看谁负责准备依赖。

```js
const llm = useMock ? new MockModel() : new DeepSeekModel()
const tools = new Tools()
const sessions = new Sessions()
const loop = new AgentLoop(llm, tools, sessions)
```

这里已经用到了依赖注入。主循环接收外面准备好的对象。程序再大一些，如果多个入口都要重复处理初始化顺序、等待和卸载，这些工作就很适合交给框架。

```js
ctx.plugin(LLM)
ctx.plugin(Tools)
ctx.plugin(Session)
ctx.plugin(AgentLoop)
```

四行看起来只是换了写法。真正的变化藏在 AgentLoop 自己的声明里。

```js
static inject = ['llm', 'tools', 'sessions', 'systemPrompt']
```

把它读成一句话就够了。“等模型、工具、会话和系统提示词服务都准备好，再启动我。” 上面的简化示例少装了一个系统提示词插件。照这个声明运行，主循环就会等在那里。**已经登记，不等于已经启动。**

### ctx.llm 到底指向谁？

在 NamiDSH 里，`ctx.llm` 指向模型运行时。DeepSeek 和离线模拟模型各自提供一个适配器，登记到运行时。主循环调用 `ctx.llm.stream(options)`，模型运行时按配置找到适配器。

现在可以回答开头的问题了。选择安装哪个适配器的判断放在应用入口。假如你在排查“模型没有响应”，先分清以下两种现象。

- 主循环还在等 `llm`。先看模型运行时有没有启动、服务在这个作用域里是否可见。
- 主循环已经启动，调用模型却失败了。再检查适配器是否登记、指定的供应商是否存在、配置是否有效。

## 和 Pi Agent 放在一起看

同一个需求，换两个出发点试试。我们要在 Agent 里加一个查时间的工具。

在 Pi 的扩展里，可以通过 `pi.registerTool()` 把工具交给现有 Agent。接下来重点看模型何时调用它、工具返回什么，以及哪些事件可以监听。

在 NamiDSH 里，可以把时钟做成独立插件。它声明需要 `tools`，启动时登记工具，卸载时撤销登记。再往下看，会发现负责维护工具清单的模块和主循环自己也都是插件。

两边都能加工具，也都能响应事件。读 Pi 扩展示例时，我先找**现有 Agent 给了我哪些扩展入口**。读 Cordis 时，我先找**这些模块怎样组合成一个能运行的 Agent**。

## 读源码时，沿着一个服务走

1. 从 [应用入口](https://github.com/aa1143/NamiDSH/blob/main/apps/web/src/main.ts) 找到核心套件、模型适配器和网页入口分别在哪里安装。
2. 打开 [核心套件](https://github.com/aa1143/NamiDSH/blob/main/packages/agent-spine/src/index.ts)，找出主循环依赖的四项服务。
3. 对照 [模型运行时](https://github.com/aa1143/NamiDSH/blob/main/packages/llm/src/index.ts) 里的 `registerAdapter` 和 `stream`。前者回答“谁来做”，后者回答“怎样用”。

再回头看这五个词，Runtime 负责组织，Plugin 是安装单位，Service 是可调用的能力，Context 提供访问入口，Inject 列出依赖。只要能在一段代码里找出这五个角色，就已经能读懂它的组装方式。

## 三道自测题

<details><summary>手动把模型传给构造函数，也算依赖注入吗？</summary><p>算。对象由外部准备并传入，就已经是依赖注入。Cordis 还可以跟踪服务何时出现、消失和恢复。</p></details>

<details><summary>想接入一个新的模型供应商，优先修改哪里？</summary><p>先写符合现有接口的适配器，再在应用入口安装并配置它。只要接口能表达新模型的能力，主循环可以保持原样。</p></details>

<details><summary>装好模型、工具、会话，为什么主循环还没启动？</summary><p>回到声明逐项检查。示例还需要 systemPrompt。只要有一个必需服务不可用，主循环就不能启动。</p></details>
