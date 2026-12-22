---
title: "Event Bus 与 Waterfall：扩展执行流程"
date: "2026-12-17"
description: "实现 emit、parallel、serial、bail 和 waterfall，区分通知、短路决策与洋葱式中间件。"
series: agent
shortTitle: "事件总线与瀑布流"
subtitle: "Event Bus & Waterfall"
topic: deepseek-harness
lesson: 9
tags: [Cordis, Event Bus, Waterfall, Guard, Trace]
draft: false
---

如果日志、界面和权限检查都直接写在 Tool Runtime 中，每加一个功能就要修改核心模块。Event Bus 提供解耦的扩展方式，但事件不全是同一种语义。

## 五种事件分发模式

本课教学实现明确规定如下行为：

| API | 语义 | 适合的场景 |
| --- | --- | --- |
| emit | 同步触发，不等待 Promise，不关心返回值 | 广播状态通知 |
| parallel | 并发等待并聚合错误 | 多个独立观察任务 |
| serial | 逐个 await，按规定返回值短路 | 顺序检查 |
| bail | 同步短路，拒绝 thenable | 即时决策 |
| waterfall | next 连接中间件与默认实现 | 执行前后拦截、包装 |

serial 与 bail 的继续条件在教学实现中是 undefined、null 或 false；其他返回值作为短路结果。这是当前练习的契约，不能套用到所有事件框架。

## 通知与决策

普通事件表示发生了什么。模型输出增量时，UI 和日志可以各自监听。

```js
ctx.on('tool-finished', recordDuration)
ctx.on('tool-finished', updatePanel)
ctx.emit('tool-finished', result)
```

但需要在工具真正执行前请求用户批准，就不能等完成事件。必须在执行路径设置能明确控制继续或拒绝的入口。

## Waterfall 的洋葱模型

```text
Trace before
  Guard before
    默认 execute
  Guard after
Trace after
```

```js
async function guard(request, next) {
  if (needsApproval(request) && !(await askUser(request))) {
    return { allow: false }
  }
  return await next()
}
```

返回或等待 next 的结果才能保持链路语义。单次 next 防护避免同一默认执行被重复调用；不能把 next 留到脱离本次调用的后台任务里。拒绝结果必须由调用点识别，否则事件本身不构成真正权限检查。

## 监听器也有生命周期

ctx.on 应给当前 Fiber 登记清理句柄。卸载插件将取消未来的注册；一次 dispatch 却使用监听快照，已捕获的监听器仍可能执行。手动 off 或卸载不意味着已运行的异步监听器被取消。

对于错误，emit 的同步异常与 detached Promise rejection 需要区分；parallel 等待所有监听器并聚合错误。日志观察者不要把敏感调用参数全部写出来。

## 原练习的文件

events.ts 定义监听、dispatch 与 middleware；context.ts 将 API 转发给共享 EventBus；fiber.ts / reflect.ts 发出生命周期观测；tool-runtime.ts 提供独立的 pre、execute、post waterfall 演示。

运行 npm run demo、npm run demo:di 和 npm test。之前的代码保留第八课 25 个回归测试，新增 23 个事件测试，共 48 项。它不包含跨进程事件持久化或完整事务。

## 自测与实践

<details><summary>emit 返回后，异步监听器一定完成了吗？</summary><p>不一定。教学 emit 不等待监听器返回的 Promise。</p></details>
<details><summary>工具权限 Guard 只订阅 tool-finished 是否有效？</summary><p>不能阻止已经执行的动作。应当在执行前决策，并由执行器实际遵守。</p></details>
<details><summary>注销监听器是否取消正在 dispatch 的回调？</summary><p>不保证。快照中的或已开始的异步工作仍可能运行，取消要单独处理。</p></details>

练习：安装 trace、guard 两个插件；先拒绝后允许，检查实际执行次数。卸载 guard 观察后续事件链变化。在真实系统中，强制授权应独立存在，不能因可选观察插件被卸载而绕过。
