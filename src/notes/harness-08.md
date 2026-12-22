---
title: "Service 与依赖注入：插件如何协同"
date: "2026-12-17"
description: "在 Mini Cordis 中增加服务容器、Inject 声明、服务快照与依赖传播，实现模型热插拔。"
series: agent
shortTitle: "服务与依赖注入"
subtitle: "Services & Dependency Injection"
topic: deepseek-harness
lesson: 8
tags: [Cordis, Service, DI, Inject, 服务注册表]
draft: false
---

第七课只知道插件怎样安装与卸载。现在的问题是：AgentLoop 依赖模型与工具服务，它们尚未注册时怎么办？后续被替换时又该怎么办？

## Service 与 Plugin 是两个概念

Plugin 是安装单元，Service 是它提供给其他模块的能力。一个插件可以提供多项服务，另一个插件也可以只消费这些服务、登记工具。

服务容器使用名称索引注册记录，每条记录包含 service 对象、提供者 Fiber 与 revision。在本课的教学实现中，同名服务只允许一个登记项，对外只公开 ACTIVE 且未退休的提供者。

## DI 不只是自动传参

```text
LLM Provider ── llm ─┐
                     ├── AgentLoop
ToolRuntime ─ tools ─┘
```

构造函数注入已经是一种 DI。这里更进一步，把依赖关系交给运行时：缺少任意依赖时消费者保持 PENDING；依赖出现后启动；依赖消失时先停止消费者，再释放提供者资源。

## 插件的启动不依赖安装顺序

本课真实练习中的演示接口：

```ts
const app = new Context()
const consumer = app.plugin(AgentLoop)
await app.flush()
console.log(consumer.state) // pending

app.plugin(ToolRuntime)
const provider = app.plugin(model, { name: 'A' })
await app.flush()
console.log(app.agentLoop.run('hello'))

await provider.dispose()
app.plugin(model, { name: 'B' })
await app.flush()
console.log(app.agentLoop.run('hello'))
```

前提是导入对应教学模块。等待 flush 是在宿主层观察当前可执行的协调工作结束，并不保证所有插件 ACTIVE：永远缺失的依赖仍然等待。不要在 setup 内部等待自己的 flush/ready/dispose，否则可能死锁。

## 服务快照为什么必要？

假设模型 A 连接正在被使用，B 准备接替。消费者在卸载时可能需要用旧服务完成清理，所以运行时需要保留本轮注入的对象引用，阻止新的调用获取退休服务，依赖者清理后再关闭旧提供者。

快照记录的是本次激活使用的服务引用，不是对象深拷贝，也无法撤销已被应用代码泄漏出去的引用。ctx.get 是动态查询，不能代替明确的生命周期依赖声明。

## 实现路线

reflect.ts 包含 ServiceContainer、服务表和协调；fiber.ts 保存依赖和快照；service.ts 演示自动提供服务的基类；services.ts 定义 Mock LLM、Tools、AgentLoop。

这一阶段使用全局串行协调器，便于理解。缺失依赖会保持 pending，循环依赖没有复杂诊断；慢 setup 可能拖住全局。第十课将改成每 Fiber 独立的调度机制。

## 实践与自测

原练习 npm run demo 演示先装消费者、后装提供者，以及模型 A 换到 B，历史记录 25 项测试通过。

<details><summary>提供者与消费者一起卸载时，应该先关闭谁？</summary><p>先使提供者不再接受新依赖，清理仍依赖旧引用的消费者，再释放提供者本地资源。</p></details>
<details><summary>ctx.get 能查到某项服务，是否自动建立生命周期依赖？</summary><p>本课实现不建立。若希望依赖变化触发消费者重新启动，应明确声明注入。</p></details>
<details><summary>为什么不能在 setup 里等待全局 flush？</summary><p>协调器可能正在等这个 setup 完成，双方等待形成死锁。</p></details>

练习：颠倒两个 provider 的安装顺序，消费者仍应等到全部服务就绪。重复卸载同一个 provider，验证清理幂等。注意这种服务管理不自动取消已开始的业务请求。
