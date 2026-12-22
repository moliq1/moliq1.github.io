---
title: "Cordis 入门：从插件组装到动态生命周期"
date: "2026-12-17"
description: "用公司部门的类比快速理解 Context、Plugin、Service、DI、Fiber、Effect，以及它与 Pi Agent 扩展方式的区别。"
series: agent
topic: deepseek-harness
lesson: 0
shortTitle: "Cordis 入门"
subtitle: "A Practical Introduction to Cordis"
tags: [Cordis, DeepSeek Harness, Pi Agent, DI, 生命周期]
draft: false
---

我已经知道 Agent Loop、工具调用和模型适配器各自负责什么。进一步学习 Harness 时，我最想弄清楚的是：**为什么需要 Cordis？它在已有 Agent 模块之外解决了什么问题？**

这是一个快速建立直觉的笔记；代码是概念示意或个人教学实现的接口，并非完整框架的兼容实现。更深入的手写过程见 [本专题](/deepseek-harness/) 的第 7–11 课。

## 一家公司是怎样组装起来的？

假设开发一款编程助手，需要模型组、工具组、会话组以及主循环。最直接的方式是让主循环持有每个组的对象：

```js
const loop = new AgentLoop(model, tools, sessions, systemPrompt)
```

这已经是依赖注入。问题在于，当工具组暂时下线、模型更换、多个部门需要一同停止时，谁来管理这些关系？

<div data-lab="services"></div>

Cordis 给应用提供一个组织模块的框架，可以把它想成管理部门和员工的内部办公系统。

| 概念 | 类比 | 实际含义 |
| --- | --- | --- |
| Runtime | 部门方案 | 插件定义对应的运行管理记录 |
| Plugin | 部门 | 可以安装、卸载的功能模块 |
| Service | 部门提供的能力 | 其他模块可以依赖的接口 |
| Context | 办公平台 | 当前插件获取能力、注册资源和订阅事件的入口 |
| Inject | 开工条件 | 声明启动所需的服务 |
| Fiber | 部门的本次安装记录 | 单个插件实例及其运行状态 |
| Effect | 交接清单 | 创建资源时登记相应的清理操作 |

Plugin 不等于 Service。工具管理插件对外提供工具注册表，时钟插件只向它注册 get_time，不必再提供一个独立的时钟服务。

## 怎样做到主循环不关心模型供应商？

概念上，应用入口安装模型运行时、工具、会话、提示词和主循环插件。

```js
ctx.plugin(LLM)
ctx.plugin(Tools)
ctx.plugin(Session)
ctx.plugin(SystemPrompt)
ctx.plugin(AgentLoop)
```

主循环声明需要什么，而不是负责创建所有对象：

```js
static inject = ['llm', 'tools', 'sessions', 'systemPrompt']
```

当服务满足条件时才启动。调用 ctx.llm 时拿到的是服务接口，模型运行时负责选择已经登记的适配器。切换 Mock 与 DeepSeek 的配置应尽量发生在应用组装层。

排查错误时，区分两种状态：主循环尚未启动，通常要检查依赖；主循环已启动但模型请求失败，则检查适配器、模型配置及网络请求。具体服务名称和声明方式以所用框架版本为准。

## Fiber：从安装到卸载

在学习实现中，用六种状态描述插件的一次安装：

| 状态 | 含义 |
| --- | --- |
| PENDING | 等待依赖 |
| LOADING | 正在初始化 |
| ACTIVE | 可以工作 |
| UNLOADING | 正在清理 |
| DISPOSED | 本次安装已永久移除 |
| FAILED | 初始化失败 |

一个 Fiber 处理的是插件的生命周期，不是一轮用户对话。一个运行中的主循环可以为许多轮请求服务。

试着移除时钟和工具服务，观察差异：

<div data-lab="lifecycle"></div>

只撤销 get_time，工具运行时仍然存在，主循环可以继续调用其他工具。撤销整个 tools 服务则不同：依赖它的主循环需要停下来，依赖主循环的界面可能也需要等待。恢复 provider 后，可以重新满足依赖，但中途中断的业务请求仍要由应用决定如何处理。

## Effect：让资源随插件一起释放

定时器、监听器和连接都需要明确的所有者。否则重装插件时，旧定时器仍继续运行。

```js
ctx.effect(() => {
  const timer = setInterval(refreshStatus, 1000)
  return () => clearInterval(timer)
})
```

创建与释放写在一起，清理操作由当前插件管理。异步获取资源时还要考虑正在加载就卸载、迟到的资源如何释放、清理失败如何记录。框架无法自动撤销未登记的外部副作用。

## Event 和 Waterfall 是什么关系？

普通事件适合通知多个观察者，例如工具调用结束后更新界面、写日志。Waterfall 则适合组织执行前后的中间件链。

```js
async function guard(request, next) {
  if (needsApproval(request) && !(await askUser(request))) {
    return { allow: false }
  }
  return next()
}
```

这里的接口用来解释控制流，不代表任意事件都能阻止工具。必须由实际运行时遵守拒绝决定。真正的权限边界和沙箱仍需独立落实。

## 与 Pi Agent 的区别

| 关注点 | Pi Agent 扩展 | Cordis 式组装 |
| --- | --- | --- |
| 典型入口 | 现有 Agent 的扩展 API、事件 | 插件与服务依赖 |
| 加一个时钟工具 | 注册工具，监听事件 | 安装插件，依赖工具注册服务 |
| 更换模型 | 通过框架提供的模型配置或扩展能力 | 替换适配器或服务提供者 |
| 生命周期 | 关注扩展、会话和请求的钩子 | 还关注模块依赖的启动、停止与恢复 |

不是说 Pi 不能支持插件生命周期或 DI，而是阅读代码的切入点不同。前者先看已有 Agent 的扩展机制；后者先看怎样把模块组装成 Agent。独立 Context 或作用域可以组织多个助手，但是服务可见性不等于操作系统安全隔离。

## 一句话记住 Cordis

Agent Loop 解决怎样完成一次任务，Cordis 式内核解决组成 Agent 的模块怎样获得依赖、一起运行、动态替换和释放资源。两者是不同层次。

<details><summary>只安装了模型、工具、会话，主循环为什么还可能启动不了？</summary><p>如果它声明了必需的 systemPrompt 等服务，依赖尚未齐备，仍可能等待。</p></details>

<details><summary>同一个插件安装两次，Fiber 有几份？</summary><p>两次独立挂载对应两个实例，但服务名冲突等问题仍需管理。</p></details>

<details><summary>卸载后日志打印越来越多，应该先查什么？</summary><p>定时器和监听器是否登记清理；卸载是否实际等待清理完成。</p></details>

<details><summary>一轮对话结束要不要销毁主循环 Fiber？</summary><p>通常不用。任务结束与插件停止不是同一个生命周期。</p></details>

接下来可以从 [第 1 课：整体架构](/notes/harness-01/) 开始，或者直接读 [第 7 课：Context 与 Plugin](/notes/harness-07/)。
