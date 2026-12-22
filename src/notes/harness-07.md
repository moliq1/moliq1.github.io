---
title: "手写 Mini Cordis：Context 与 Plugin"
date: "2026-12-16"
description: "理解根与子 Context、插件定义身份、Runtime 和 Fiber 实例，从一套最小插件系统开始。"
series: agent
shortTitle: "手写 Mini Cordis"
subtitle: "Context & Plugins"
topic: deepseek-harness
lesson: 7
tags: [Cordis, Context, Plugin, Runtime, Fiber, Proxy]
draft: false
---

前六课构建了 Agent 的业务模块。从这一课开始，我把注意力转向组织这些模块的基础设施。不先做复杂 DI，而先解决一个问题：插件如何安装，并且可以独立卸载？

## 五个概念的关系

- Context：插件运行时访问共享框架能力的入口。
- Plugin：一份功能定义，可使用函数、对象或 class 表示。
- Registry：记住插件定义的身份，并管理已创建实例。
- Runtime：同一插件定义对应的运行管理记录。
- Fiber：一次具体的安装，持有独立的状态与资源。

```text
Root Context
  └── Registry
        └── Runtime (Hello plugin definition)
              ├── Fiber A -> child Context A
              └── Fiber B -> child Context B
```

同一个函数对象被安装两次，可以对应同一 Runtime 但有两个 Fiber。即使两个函数代码完全相同，如果它们是不同的函数对象，也不一定是同一插件定义。

## 为什么要有子 Context？

插件需要访问共享框架能力，同时知道自己属于谁。以原型继承组织 Context 可以共享方法而保留本地身份；Proxy 可以为特定属性提供动态查找。

```js
const root = { shared: { count: 0 } }
const child = Object.create(root)
child.name = 'worker'
child.shared.count += 1
console.log(root.shared.count) // 1
```

继承不等于深拷贝。共享对象的修改对其他引用可见，子对象自己的属性仍然独立。Proxy 的 receiver 也很重要：getter 通过正确的接收者读取本地信息。第七课的 Proxy 只是为了练习这些语义，尚未实现完整服务查找。

## 一个最小安装接口

以下片段沿用个人教学项目的接口：

```ts
const app = new Context()
const fiber = app.plugin({
  name: 'hello',
  apply(ctx) {
    console.log(ctx.pluginName, ctx.fiber.uid)
    ctx.effect(() => () => console.log('cleanup'))
  }
})
await fiber.ready
await fiber.dispose()
await app.dispose()
```

plugin 立即返回 Fiber，setup 在 microtask 中运行。ready 等待该实例初始化，并不默认等待任意后代。effect 登记在当前 Fiber；父插件卸载时先处理子插件，再清理本地资源。

## 对比普通对象管理

手动 new 一个模块也能提供能力，但如果不同模块需要统一安装机制、拥有独立实例、跟踪父子关系和释放资源，则 registry + fiber 将这些工作集中起来。下一课会继续添加服务容器与依赖条件。

## 文件与实践

experiments.ts 用小实验观察 Object.create、Proxy 和 receiver；context.ts 负责根与子 Context；registry.ts 管身份与实例；fiber.ts 管 setup、ready 和卸载；demo.ts / test.ts 验证行为。

原练习里运行 npm run experiments、npm run demo、npm test，记录有 21 项测试通过。尝试把同一插件安装两次、只移除其中一个，再调用根 dispose 检查两个实例和子插件清理。还要验证清理函数重复调用时不会重复产生副作用。

## 自测

<details><summary>同一份插件定义能对应多个 Fiber 吗？</summary><p>能，Fiber 代表一次实际安装；Runtime 可以归集同身份的安装实例。</p></details>
<details><summary>子 Context 是否复制了所有父对象？</summary><p>不是。原型共享属性与引用，不提供隔离边界。</p></details>
<details><summary>为什么需要等待 ready？</summary><p>初始化可能是异步的，拿到实例并不表示已完成 setup。</p></details>

此阶段不含自动 DI、事件总线、配置热更新或强制取消。插件是可信程序代码，Context 不是安全沙箱。
