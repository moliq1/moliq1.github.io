---
title: "Effect、资源作用域与取消"
date: "2026-12-17"
description: "将定时器、异步连接、后台任务绑定到一次激活，通过 AbortSignal、LIFO 和 join 处理清理竞态。"
series: agent
shortTitle: "资源作用域与取消"
subtitle: "Resource Scopes & Cancellation"
topic: deepseek-harness
lesson: 11
tags: [Cordis, Effect, ResourceScope, AbortSignal, Cancellation]
draft: false
---

一个插件加载成功后，定时器、模型连接、事件监听器和长期任务都可能继续运行。只改变状态为 DISPOSED 并不能保证资源真的释放。第十一课为每次激活增加独立 ResourceScope，把生命周期延伸到异步资源。

## 创建与清理一起登记

最简单的 effect 是同步创建资源，并返回撤销函数。

```js
ctx.effect(() => {
  const timer = setInterval(tick, 1000)
  return () => clearInterval(timer)
})
```

资源严格来说属于一次激活而非插件定义。热重启时旧 scope 取消并释放，新激活再创建新 scope。逆序清理适合处理后获取的资源依赖先获取资源的情形。

## 异步获取：迟到的资源

连接还在 await 时用户卸载插件。如果直接 race 一个超时 Promise 并丢弃后续结果，连接可能晚一点才建立，没有人知道如何关闭它。

```ts
const handle = ctx.effect(async signal => {
  signal.throwIfAborted()
  const resource = await acquire(signal)
  return () => resource.close()
}, 'connection')

await handle.ready
await handle()
```

这里 acquire 是教学示意。在教学接口中，ready 等待获取完成；handle() 释放，重复调用共享 Promise。即使获取过程尚未完成，也会等待并接收迟到 cleanup。加载阶段登记的 effect 必须完成，失败触发回滚。

## 后台任务与初始化不同

长期任务不应该阻塞插件激活，因此使用 spawn 来管理持续任务。例如监听消息、定时刷新或跟踪 Agent 请求。它返回包含 done、dispose、signal 的句柄。

卸载时先 abort 通知任务，随后 join 等待任务真正退出。signal 是协作式取消：任务必须观察它，任意 JS 循环和外部服务不会凭空停止。

```text
失效 -> abort
     -> 依赖者及子插件停止
     -> 等待资源获取与后台任务结束
     -> 逆序释放本地资源
     -> 聚合清理错误
```

不要在自己的清理函数里 await 自己的 dispose，或者在 setup 中等待自己的 ready/global flush。这些操作可能互相等待。

## Timeout 不等于 Kill

教学 wrapper 在截止时间发出取消信号，并等待任务结束。非合作任务可能迟迟不返回，因此不能承诺硬截止。真实生产需要进程隔离、资源限制、请求排空与外部任务状态等更强机制。

已经开始的异步回调即使所属插件重启，也可能错误访问新服务。因此应该捕获本轮 signal，在 await 后检查取消，把长期任务明确纳入 scope，而不是随手启动 detached Promise。

## 原练习的阅读路线

resources.ts 定义资源列表、ResourceScope、effect 句柄、spawn、deadline 和 withTimeout；fiber.ts 每次激活创建 scope；context.ts 暴露 ctx.signal/effect/spawn；reflect.ts 管激活屏障、回滚和依赖者优先清理。

resources-demo.ts 演示迟到资源与长期任务；resources-test.ts 使用可控 Promise 构建竞态。旧练习记录 87 项测试通过（原有 61 项，加 26 项资源测试），尚未真实模型联调。

## 自测与实践

<details><summary>为什么不能只用 Promise.race 管理异步资源获取？</summary><p>等待超时并不代表获取已经停止，迟到资源若被忽略就没有清理入口。</p></details>
<details><summary>为什么长期循环适合 spawn 而不是初始化 effect？</summary><p>长期任务可能没有自然结束点；它不该阻塞 ACTIVE，应由 scope 管理取消和 join。</p></details>
<details><summary>清理多个资源，其中一个抛错，后面的还需要清理吗？</summary><p>需要，继续释放剩余资源，最后聚合报告错误。不能保证失败的外部资源实际释放。</p></details>

实践：用可控制 Promise 延迟获取模拟连接，在它完成前卸载插件，再让它返回清理函数。断言 cleanup 恰好执行一次。随后安装一个协作式循环，验证 abort 后真正退出才结束卸载。
