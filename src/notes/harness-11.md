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

[MoliDSH 第 11 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-11) · [下载源码 ZIP](/examples/harness-11.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-11/README.md)

阅读顺序：[`resources.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-11/resources.ts) · [`fiber.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-11/fiber.ts) · [`resources-test.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-11/resources-test.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-11`，或在仓库中进入 `lessons/lesson-11`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

第七课到第十课，我们已经学习了 Cordis 的 Context、Plugin、Service、Event Bus 和 Fiber。

今天要学习的是贯穿这些模块的一项基础机制：**Effect。**

为什么 Cordis 可以做到卸载一个插件时，自动注销它提供的服务、事件监听器、工具和子插件？

如果一个插件打开了数据库连接，随后初始化失败，谁来负责关闭连接？

如果 MCP Client 还在连接服务器，插件就已经被卸载，如何避免连接建立成功后无人回收？

如果 Agent 正在生成内容，此时 LLM 插件被重新加载，如何通知旧的生成任务停止？

这些问题实际上属于同一个领域：**Resource Lifecycle Management（资源生命周期管理）。**

这也是第十二课构建完整 Agent Harness 前，最后一个需要掌握的框架核心机制。

## 1. 本课知识地图

<figure class="hx"><figcaption>资源属于一次激活</figcaption><div class="hx-map"><div><span>Fiber<small>激活周期</small></span></div><div><span>Effect<small>获取资源</small></span></div><div><span>ResourceScope<small>登记释放函数</small></span></div><div><span>停止<small>取消任务并释放资源</small></span></div></div></figure>

本课的重点 TypeScript / JavaScript 知识包括闭包、WeakMap、Thenable、Promise 状态、try/catch/finally、AbortController 和异步任务之间的竞态。

### 2. 参考代码阅读路线

本课关注参考架构中的四个文件。

| 文件                                                                                                              | 重点                                     |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `fiber.ts`     | effect、\_disposables、\_reload、\_unload |
| `utils.ts`     | DisposableList、isObject、isNullable     |
| `reflect.ts` | 服务注册和依赖者清理                             |
| `events.ts`   | 监听器自动注销、异步异常处理                         |

本课会严格区分参考实现已有实现与我们新增的教学功能。尤其是 AbortSignal、超时、严格串行 LIFO 清理和激活周期取消机制，并不是当前参考实现 Fiber 已经完整实现的功能。

## 第一部分：为什么需要 Effect？

### 3. 从普通 Agent 插件的问题出发

假设你编写了一个 Agent 监控插件：

```typescript
function metricsPlugin(ctx: Context) {

  const timer = setInterval(() => {
    console.log('collect metrics')
  }, 1000)

  ctx.on('agent/request', listener)

  ctx.provide('metrics', metricsService)
}
```

如果直接卸载插件，会出现什么？

定时器可能还在运行，监听器可能继续响应事件，服务对象也可能仍被其他模块引用。

JavaScript 的垃圾回收机制并不会自动替你完成所有这些工作。

例如，仍然活动的定时器会持有 callback，callback 又可能通过闭包持有其他对象。

- Node.js Timer · 仍在运行
- Callback Closure · Plugin State
- 即使插件被移出 Registry，仍然可能被引用

因此，我们需要明确管理资源的获取与释放。

| 资源获取               | 对应释放              |
| ------------------ | ----------------- |
| `setInterval()`    | `clearInterval()` |
| `ctx.on()`         | 注销监听器             |
| `ctx.provide()`    | 注销服务              |
| `tools.register()` | 注销工具              |
| `server.listen()`  | `server.close()`  |
| `connectMcp()`     | 关闭 MCP 连接         |
| `fs.open()`        | 关闭文件句柄            |
| `fetch()`          | 协作取消、消费或关闭响应流     |
| `ctx.plugin()`     | 卸载子插件             |

Effect 的设计，就是将这些操作统一成一种可管理的资源协议。

### 4. Effect 的本质：获取资源，同时定义如何释放

最简单的 Effect：

```typescript
ctx.effect(() => {

  const timer = setInterval(() => {
    console.log('tick')
  }, 1000)

  return () => {

    clearInterval(timer)
  }
})
```

注意这里有两个不同的函数。

```typescript
() => {
  // setup：获取资源

  return () => {
    // cleanup：释放资源
  }
}
```

外层函数在注册 Effect 时执行。

内层函数在 Effect 被撤销时执行。

- Setup · 获取资源：setInterval()
- Fiber Resource Registry · 保存 cleanup 闭包
- Dispose · 执行 cleanup：clearInterval()

所以，Cordis Effect 不只是泛泛地表示副作用。

它强调的是：**一个副作用应该能够被追踪，并在所属生命周期结束时执行对应的撤销操作。**

这个思想与 RAII、Resource Scope、Python Context Manager、Java try-with-resources 有一定的相似之处，但 Cordis 的资源作用域通常对应动态插件的激活周期，而不是一个普通函数的词法作用域。

## 第二部分：本课完整实战源码

### 5. 在第十课基础上升级 Mini Cordis

本课在第十课的 per-Fiber 状态机基础上进行扩展，保留了前面的 Context、Registry、Service Container、Event Bus 和 ToolRuntime。

项目结构：

```plaintext
harness-11/
├── resources.ts          # 本课核心：资源生命周期
├── resources-demo.ts     # 资源回收综合实验
├── resources-test.ts     # 26 项新增测试
├── fiber.ts              # 每次激活创建 ResourceScope
├── context.ts            # effect、signal、spawn
├── reflect.ts            # 初始化屏障与错误回滚
├── events.ts             # 监听器注销与资源归属
│
├── registry.ts
├── service.ts
├── services.ts
├── tool-runtime.ts
├── lifecycle-test.ts     # 第十课测试
├── events-test.ts        # 第九课测试
├── test.ts               # 第八课测试
├── type-experiments.ts
├── demo-output.txt       # 实际运行记录
├── test-output.txt       # 实际测试记录
└── README.md
```

解压后：

```bash
# Node.js >= 22.18
npm run demo

# 运行全部 87 项自动化测试
npm test

# 运行之前的课程 Demo
npm run demo:lifecycle
npm run demo:events
npm run demo:di

# TypeScript 类型检查
npm install
npm run check
```

实际验证环境为 Node.js 22.16.0（使用 `--experimental-strip-types`）和 TypeScript 5.8.3。

不需要 GPU、Ollama、API Key 或第三方运行时依赖。

## 第三部分：精读 DisposableList

### 6. Fiber 的资源账本

在参考实现的 `fiber.ts` 中，有一个非常重要的字段：

```typescript
_disposables = new DisposableList<Disposable>()
```

其中：

```typescript
export type Disposable<T = any> = () => T
```

Disposable 本质上就是一个可调用的资源释放函数。

例如：

```typescript
const dispose = () => {
  clearInterval(timer)
}
```

一个 Fiber 在运行过程中，可能不断登记新的 Disposable。

<figure class="hx"><figcaption>激活期间持有的资源</figcaption><div class="hx-map"><div><span>Fiber #7</span></div><div><span>连接</span><span>监听器</span><span>定时器</span></div><div><span>停止时<small>撤销注册并关闭连接</small></span></div></div></figure>

卸载时，框架根据账本调用这些释放函数，而不需要理解每项资源的业务细节。

这个设计让 Fiber 可以统一管理各种完全不同的资源。

### 7. DisposableList 参考代码

打开参考实现的 `utils.ts`。

```typescript
export class DisposableList<T extends object> {

  private sn = 0

  private map = new Map<number, T>()

  private weak = new WeakMap<T, number>()

  get length() {
    return this.map.size
  }

  push(value: T) {

    const sn = ++this.sn

    this.map.set(sn, value)

    this.weak.set(value, sn)

    return () => this.map.delete(sn)
  }

  delete(value: T) {

    const sn = this.weak.get(value)

    return sn
      ? this.map.delete(sn)
      : false
  }

  clear() {

    const values = [...this.map.values()]

    this.map.clear()

    return values.reverse()
  }

  [Symbol.iterator]() {

    return this.map.values()
  }
}
```

虽然只有几十行，但是包含了几个很值得学习的 JavaScript 设计。

### 7.1 为什么同时使用 Map 和 WeakMap？

```typescript
private map = new Map<number, T>()

private weak = new WeakMap<T, number>()
```

它们分别承担不同的查找职责。

<figure class="hx"><figcaption>资源身份与顺序</figcaption><div class="hx-map"><div><span>Map<small>编号关联清理函数</small></span><span>栈<small>记录获取顺序</small></span></div><div><span>释放时<small>按身份移除，避免重复清理</small></span></div></div></figure>

Map 支持按照插入顺序遍历。

WeakMap 可以通过对象身份查找对应编号，而且不会仅因为对象被用作 WeakMap 的键，就阻止它被垃圾回收。

| 特性      | Map  | WeakMap   |
| ------- | ---- | --------- |
| 支持遍历    | 是    | 否         |
| 支持 size | 是    | 否         |
| 常规键类型   | 任意值  | 对象等可弱引用的键 |
| 强引用对象键  | 是    | 否         |
| 适合用途    | 资源列表 | 对象关联元数据   |

注意：使用 WeakMap 并不意味着整个 DisposableList 不会发生资源泄漏。

只要 `map` 仍然保存 cleanup 对象，它仍然会持有强引用。

另外，原版允许同一个对象多次 push，但 WeakMap 只记录最近一次编号；通过 push 返回的删除函数，才能准确删除对应的单次注册记录。

### 8. Closure：为什么 push() 返回删除函数？

观察：

```typescript
push(value: T) {

  const sn = ++this.sn

  this.map.set(sn, value)

  return () => this.map.delete(sn)
}
```

这里返回的函数捕获了本次注册对应的 `sn`。

即使 `push()` 已经执行结束，返回的函数仍然可以访问这个变量。

这就是 Closure（闭包）。

```typescript

function register(name: string) {

  console.log('register:', name)

  return () => {

    console.log('unregister:', name)
  }
}

const offA = register('A')

const offB = register('B')

offA()

offB()

```

输出：

```plaintext
register: A
register: B
unregister: A
unregister: B
```

两个注销函数分别捕获不同的注册信息。

这也是为什么 Cordis 大量采用：

```typescript
const off = ctx.on(...)

const unregister = ctx.provide(...)

const dispose = ctx.effect(...)
```

资源本身和如何注销它，被封装在一个函数中。

### 9. LIFO：为什么后注册的资源先释放？

LIFO 是 Last In, First Out，即后进先出。

参考代码：

```typescript
clear() {

  const values = [...this.map.values()]

  this.map.clear()

  return values.reverse()
}
```

为什么需要 reverse？

假设我们先打开数据库连接，然后在连接上创建订阅。

```typescript
const connection = await connect()

const subscription =
  await connection.subscribe()
```

资源关系是：

```plaintext
Subscription 依赖 Connection
```

合理的清理顺序应该是：

```typescript
await subscription.unsubscribe()

await connection.close()
```

而不是反过来。

### 9.1 交互式资源栈

<figure class="hx"><figcaption>LIFO 与资源释放</figcaption><div class="hx-map"><div><span>ResourceScope<small>activation</small></span></div><div><span>AbortController<small>发出取消</small></span></div><div><span>DisposableList<small>LIFO + join</small></span></div></div><section data-scenarios="[[&quot;迟到资源&quot;, [&quot;步骤 1｜effect 获取连接，仍在 await&quot;, &quot;步骤 2｜scope abort，释放入口关闭&quot;, &quot;步骤 3｜等待获取 Promise 完成&quot;, &quot;步骤 4｜迟到 cleanup 登记后执行一次&quot;]], [&quot;清理失败&quot;, [&quot;步骤 1｜资源 A、B、C 顺序登记&quot;, &quot;步骤 2｜清理 C 成功&quot;, &quot;步骤 3｜清理 B 抛错，记录&quot;, &quot;步骤 4｜清理 A 仍执行&quot;, &quot;步骤 5｜聚合错误；已释放资源不再执行&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">迟到资源</button><button type="button">清理失败</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

不过，这里有一个非常关键的区别：**逆序调用 cleanup，并不等于逆序等待 cleanup 完成。**

后面会专门讨论。

## 第四部分：精读真实 Fiber.effect()

### 10. effect() 的整体执行过程

真实 `fiber.ts` 中的方法签名：

```typescript
effect(
  execute: () => any,
  label = 'anonymous'
): Disposable & PromiseLike<Disposable>
```

它不仅返回一个普通的函数，还返回一个 Thenable 对象。

这是本课最值得研究的 TypeScript 知识之一。

首先，将整个函数拆解为六个步骤。

1. 检查 Fiber 是否允许注册 · 防止已卸载实例继续创建资源
2. 创建局部资源状态 · cleanup、task、disposed
3. 创建 dispose 函数 · 封装资源释放逻辑
4. 提前写入 DisposableList · 先记账，再获取资源
5. 执行 execute() · 处理同步、异步和异常结果
6. 返回 Thenable Disposable · 既可以调用，也可以 await

接下来逐段分析。

### 11. 幂等清理：Idempotency

参考架构：

```typescript
let cleanup: Disposable | undefined

let task: Promise<void> | undefined

let disposed = false

const dispose: any = () => {

  if (disposed) return

  disposed = true

  remove()

  return task

    ? task.then(() => cleanup?.())

    : cleanup?.()
}
```

最重要的是：

```typescript
if (disposed) return

disposed = true
```

假设：

```typescript
const dispose = ctx.effect(() => {

  const connection = connect()

  return () => connection.close()
})
```

随后：

```typescript
dispose()

dispose()

dispose()
```

实际的 `connection.close()` 不应该执行三次。

这就是幂等清理。

#### 11.1 为什么先设置 disposed，再执行 cleanup？

假设错误地这样实现：

```typescript
async function dispose() {

  if (disposed) return

  await cleanup()

  disposed = true
}
```

如果两个调用几乎同时发生：

```typescript
await Promise.all([
  dispose(),
  dispose()
])
```

两个调用都可能在第一个 cleanup 完成前读取到：

```typescript
disposed === false
```

从而重复执行 cleanup。

这正是第十课学习过的异步竞态。

#### 11.2 幂等不代表重复调用者都能等待清理完成

原版的 `disposed` 可以避免重复执行 cleanup。

但如果第一次清理还未完成，第二次调用直接 return，那么第二个调用者可能误以为资源已经释放。

因此，本课教学实现进一步保存共享的 Promise：

```typescript
let disposal: Promise<void> | undefined

function dispose() {

  if (disposal) return disposal

  // 创建并保存清理任务

  return disposal
}
```

这样同时调用 dispose 的多个模块，可以等待同一个清理任务。

<figure class="hx"><figcaption>并发调用共享一次清理</figcaption><div class="hx-map"><div><span>dispose A</span><span>dispose B</span><span>dispose C</span></div><div><span>同一个 Promise</span></div><div><span>cleanup<small>只执行一次</small></span></div></div></figure>

这是本课相对于原版实现的一项教学增强。

### 12. 为什么要先登记资源，再执行 setup？

参考代码：

```typescript
const remove =
  this._disposables.push(dispose)

let result: any

try {

  result = execute()

} catch (error) {

  remove()

  throw error
}
```

注意顺序：

```typescript
push(dispose)

execute()
```

不是：

```typescript
execute()

push(dispose)
```

为什么？

因为一个 Effect 的 setup 中，可能又注册另一个 Effect。

```typescript
ctx.effect(() => {

  console.log('outer setup')

  ctx.effect(() => {

    console.log('inner setup')

    return () => {
      console.log('inner cleanup')
    }
  })

  return () => {
    console.log('outer cleanup')
  }
})
```

如果先登记外层资源，再执行 setup：

```plaintext
注册 Outer
注册 Inner
```

卸载时可以按照：

```plaintext
Inner cleanup
Outer cleanup
```

如果等 setup 执行完成后才登记 Outer，顺序就可能颠倒。

本课特意增加了自动化测试，验证嵌套 Effect 的注册和释放顺序。

## 第五部分：同步 Effect 与异步 Effect

### 13. 同步资源注册

参考实现：

```typescript
if (typeof result === 'function') {

  cleanup = result
}
```

例如注册工具：

```typescript
ctx.effect(() => {

  return ctx.tools.register({

    name: 'get_time',

    description: '获取当前时间',

    parameters: {
      type: 'object',
      properties: {}
    },

    execute: () =>
      new Date().toISOString()
  })
})
```

这里 `ctx.tools.register()` 返回一个注销工具的函数。

所以：

```typescript
ctx.effect(() =>
  ctx.tools.register(tool)
)
```

是下面这种写法的简写：

```typescript
ctx.effect(() => {

  const unregister =
    ctx.tools.register(tool)

  return unregister
})
```

第四课 Tool Runtime 与第十一课 Effect，现在就真正连接起来了。

### 14. 异步资源注册

参考实现：

```typescript
else if (

  isObject(result) &&

  'then' in result

) {

  task = Promise.resolve(result).then(

    (value: any) => {

      cleanup = value
    },

    (reason) => {

      disposed = true

      remove()

      this.ctx.logger.error(reason)
    }
  )
}
```

此时 `execute()` 返回的不是 cleanup 函数，而是一个最终会得到 cleanup 的 Promise。

例如：

```typescript
ctx.effect(async () => {

  const client = await connectMcp()

  return async () => {

    await client.close()
  }
})
```

最关键的问题来了：

如果 `connectMcp()` 还没有完成，插件已经卸载了，应该怎么办？

### 14.1 Late Resource Acquisition：迟到资源

资源获取成功，并不代表插件仍然需要这个资源。

正确的实现必须在异步资源获取完成之后，仍然知道应该如何释放它。

原版通过：

```typescript
return task

  ? task.then(() => cleanup?.())

  : cleanup?.()
```

解决这一问题。

如果异步获取尚未完成，dispose 会等待 task。

当 task 完成并保存 cleanup 后，再执行 cleanup。

### 15. 交互式异步 Effect 实验

<figure class="hx"><figcaption>资源晚于卸载完成</figcaption><section data-scenarios="[[&quot;初始化中卸载&quot;,[&quot;加载｜开始异步获取&quot;,&quot;停止｜作用域关闭&quot;,&quot;获取成功｜立即释放迟到的资源&quot;,&quot;结果｜清理一次&quot;]],[&quot;正常加载&quot;,[&quot;获取成功｜登记清理器&quot;,&quot;停止｜执行清理器&quot;,&quot;重复停止｜无需再次释放&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">初始化中卸载</button><button type="button">正常加载</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这是本课最重要的异步竞态之一。

## 第六部分：Thenable Disposable

### 16. 一个函数为什么可以同时被调用和 await？

真实 `fiber.ts` 的返回类型：

```typescript
Disposable & PromiseLike<Disposable>
```

这里的 `&` 是 TypeScript Intersection Type（交叉类型）。

它表示一个值同时满足两种类型要求。

先看一个更简单的例子：

```typescript
type Callable = () => void

type Named = {
  label: string
}

type NamedFunction = Callable & Named
```

这样的对象既可以调用：

```typescript
fn()
```

也可以读取属性：

```typescript
fn.label
```

这是因为 JavaScript 中函数本身也是对象，可以拥有自己的属性。

```javascript

function dispose() {
  console.log('cleanup')
}

dispose.label = 'database'

console.log(dispose.label)

dispose()

```

输出：

```plaintext
database
cleanup
```

### 17. 什么是 Thenable？

Thenable 指拥有符合 Promise 解析规则的 `then()` 方法的对象。

它不一定是原生 Promise 实例。

```javascript

const task = {

  then(resolve) {

    resolve(42)
  }
}

console.log(task instanceof Promise)

console.log(await task)

```

输出：

```plaintext
false
42
```

`await` 可以处理普通值、Promise，以及其他 Thenable。

当它遇到 Thenable 时，会通过其 `then()` 方法解析最终结果。

### 17.1 参考实现的真实 Thenable 实现

```typescript
dispose.then = (
  onFulfilled: any,
  onRejected: any
) => {

  return Promise.resolve(task)

    .then(() => () => dispose())

    .then(onFulfilled, onRejected)
}

return dispose
```

最值得研究的是：

```typescript
.then(() => () => dispose())
```

为什么不是：

```typescript
.then(() => dispose)
```

因为 dispose 自己已经是一个 Thenable。

如果将它自身作为 Promise 解析结果返回，Promise 可能继续尝试解析它，形成递归的 Thenable assimilation，导致等待无法正常结束。

因此需要返回一个普通的包装函数：

```typescript
() => dispose()
```

这个包装函数本身没有 `then` 属性。

### 18. 两种完全不同的 await 写法

这是本课必须掌握的重点。

假设：

```typescript
const handle = ctx.effect(async () => {

  const client = await connect()

  return () => client.close()
})
```

下面两种写法的语义不同。

**等待资源获取**\
`await handle`

等待异步 setup 完成。

返回一个普通清理函数。

资源继续存在

**等待资源释放**\
`await handle()`

调用 dispose，等待 cleanup 完成。

如果仍在获取，也会等待。

资源被释放

本课教学实现还额外提供：

```typescript
await handle.ready
```

使等待资源初始化的意图更加明确。

### 18.1 交互式 Thenable 实验

<figure class="hx"><figcaption>同一个句柄的两种用法</figcaption><section data-scenarios="[[&quot;等待&quot;,[&quot;await handle｜等待初始化完成&quot;,&quot;状态｜资源已打开&quot;]],[&quot;释放&quot;,[&quot;调用 handle()｜请求清理&quot;,&quot;完成｜关闭资源&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">等待</button><button type="button">释放</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这也是 Cordis API 看起来简洁，但内部实现需要处理较复杂 Promise 语义的原因。

## 第七部分：LIFO 与并发清理

### 19. 精读真实 _unload()

参考实现的卸载逻辑：

```typescript
private async _unload() {

  await Promise.all(

    this._disposables.clear()
      .map(async dispose => {

        try {

          await Promise.resolve()

          await dispose()

        } catch (reason) {

          this.ctx.logger.error(reason)
        }
      })
  )

  this.store = undefined

  // 继续生命周期状态切换
}
```

这里采用的是：

```typescript
Promise.all(...)
```

并且在每个清理任务内部独立处理异常。

因此某个 cleanup 抛出异常，不会让其他清理任务停止。

但是它并不是严格串行 LIFO。

### 19.1 调用顺序与完成顺序的区别

假设存在两个资源。

```typescript
async function closeSubscription() {

  await sleep(1000)

  console.log('subscription closed')
}

async function closeConnection() {

  await sleep(100)

  console.log('connection closed')
}
```

使用：

```typescript
await Promise.all([

  closeSubscription(),

  closeConnection()
])
```

虽然先调用了 closeSubscription，但是 closeConnection 可能先完成。

如果关闭订阅需要使用数据库连接，这就可能出现问题。

### 19.2 交互式清理耗时与顺序

<figure class="hx"><figcaption>关闭订阅与连接</figcaption><section data-scenarios="[[&quot;并发&quot;,[&quot;启动｜同时关闭订阅和连接&quot;,&quot;风险｜连接可能先关闭&quot;]],[&quot;逆序等待&quot;,[&quot;先执行｜等待订阅关闭&quot;,&quot;然后｜关闭底层连接&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">并发</button><button type="button">逆序等待</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

参考实现采用逆序安排、并发等待的清理方式。

本课教学框架采用严格逆序逐项 await，以便清楚展示资源之间的依赖顺序。

两种策略都有适用场景。

### 20. Promise.allSettled 与 AggregateError

第九课 Event Bus 的 `parallel()` 已经使用过这个机制。

真实 `events.ts`：

```typescript
async parallel(...args: any[]) {

  const results = await Promise.allSettled(

    this.dispatch('parallel', args)

      .map(async cb => cb(...args))
  )

  const errors = results.filter(

    (
      r
    ): r is PromiseRejectedResult =>

      r.status === 'rejected'
  )

  if (errors.length) {

    throw new AggregateError(
      errors.map(e => e.reason)
    )
  }
}
```

我们可以将这种思路用于资源清理。

#### 20.1 三种清理策略

| 策略                      | 等待方式 | 错误处理      | 完成顺序 |
| ----------------------- | ---- | --------- | ---- |
| Promise.all             | 并发   | 一个失败即可拒绝  | 不保证  |
| Promise.allSettled      | 并发   | 等待全部，收集结果 | 不保证  |
| for + await + try/catch | 串行   | 逐项收集异常    | 保证   |

本课选择第三种。

```typescript
const errors: unknown[] = []

for (const dispose of disposables.reverse()) {

  try {

    await dispose()

  } catch (error) {

    errors.push(error)
  }
}

if (errors.length) {

  throw new AggregateError(
    errors,
    'cleanup failed'
  )
}
```

这样，即使某个资源释放失败，也会继续尝试其他资源。

最终可以同时获得多个错误，而不是只看到第一个异常。

## 第八部分：初始化失败与资源回滚

### 21. 为什么初始化失败后还需要卸载？

假设某个插件的初始化过程：

```typescript
async function apply(ctx: Context) {

  ctx.provide('cache', cache)

  ctx.on('agent/request', listener)

  ctx.effect(() => {

    const timer = setInterval(tick, 1000)

    return () => clearInterval(timer)
  })

  await connectDatabase()

  throw new Error('Initialization failed')
}
```

此时插件尚未进入 ACTIVE。

但它已经完成了部分资源注册。

如果框架仅将状态设置为 FAILED，就会留下这些资源。

因此，初始化失败必须触发 rollback。

<figure class="hx"><figcaption>初始化失败时的回滚</figcaption><div class="hx-map"><div><span>加载<small>登记缓存服务和监听器</small></span></div><div><span>新资源初始化失败</span></div><div><span>回滚<small>撤销监听器、移除服务</small></span></div><div><span>失败状态<small>不再暴露半初始化资源</small></span></div></div></figure>

这就是第十课的状态机与第十一课的资源管理机制之间的关系。

**FAILED 不应该意味着放弃清理，而应该是完成失败处理之后的稳定状态。**

### 22. try/finally 仍然非常重要

即使使用 Cordis，也不能保证所有资源都自动回收。

观察下面的错误写法：

```typescript
ctx.effect(async () => {

  const connection = await connect()

  const subscription =
    await connection.subscribe()

  return async () => {

    await subscription.unsubscribe()

    await connection.close()
  }
})
```

如果 connect 已经成功，但是 subscribe 抛出异常呢？

Effect 尚未返回 cleanup。

框架并不知道 connection 需要关闭。

这时可以使用局部错误处理：

```typescript
ctx.effect(async () => {

  const connection = await connect()

  try {

    const subscription =
      await connection.subscribe()

    return async () => {

      try {

        await subscription.unsubscribe()

      } finally {

        await connection.close()
      }
    }

  } catch (error) {

    await connection.close()

    throw error
  }
})
```

或者将每个资源独立登记，使其分别拥有 cleanup。

需要记住：

**框架只能自动回收它已经知道如何释放的资源。**

如果一个资源已经成功获取，但尚未登记释放函数，错误处理仍然需要由获取该资源的代码负责。

### 22.1 交互式失败回滚实验

<figure class="hx"><figcaption>失败位置决定清理范围</figcaption><section data-scenarios="[[&quot;连接失败&quot;,[&quot;数据库｜已打开&quot;,&quot;MCP｜连接失败&quot;,&quot;回滚｜只关闭已获取的数据库连接&quot;]],[&quot;监听失败&quot;,[&quot;数据库｜已打开&quot;,&quot;MCP｜已连接&quot;,&quot;监听｜失败&quot;,&quot;回滚｜先断开 MCP，再关闭数据库&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">连接失败</button><button type="button">监听失败</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 第九部分：AbortController 与 AbortSignal

### 23. 为什么 dispose 不等于取消？

这是理解异步资源管理最重要的概念之一。

例如：

```typescript
const off = ctx.on(
  'agent/request',
  async () => {

    await fetch(url)

    console.log('request completed')
  }
)
```

随后：

```typescript
off()
```

注销事件监听器能够阻止未来的新事件调用该监听器。

但是，已经启动的 fetch 并不会因此自动停止。

注销监听器和取消监听器已经启动的异步任务，是两种不同的操作。

我们需要额外的取消机制。

### 24. AbortController 的基本使用

```typescript
const controller = new AbortController()

const signal = controller.signal
```

将 signal 传给支持取消的操作：

```typescript
const task = fetch(
  'https://example.com',
  {
    signal
  }
)
```

在需要取消时：

```typescript
controller.abort()
```

AbortController 和 AbortSignal 的关系：

1. 持有 AbortController 的一方调用 `controller.abort()`。
2. 订阅者通过 `signal.aborted` 和 `signal.reason` 读取取消状态与原因。
3. fetch、模型流和 MCP 任务分别响应信号。

这些任务必须主动支持或检查 signal，才能响应取消。

重要特性：

AbortSignal 是一次性的。一个 signal 被 abort 后，不会重新恢复为未取消状态。

所以，每一个新的 Fiber 激活周期，都应该创建新的 AbortController。

### 25. 协作取消 Cooperative Cancellation

AbortController 不是强制杀死任务的机制。

例如：

```typescript
async function work(signal: AbortSignal) {

  await expensiveOperation()

  return 42
}
```

虽然传入了 signal，但是函数根本没有使用它。

调用：

```typescript
controller.abort()
```

不会自动中止 expensiveOperation。

正确的任务应该主动检查取消状态：

```typescript
async function work(signal: AbortSignal) {

  signal.throwIfAborted()

  await stepOne(signal)

  signal.throwIfAborted()

  await stepTwo(signal)

  signal.throwIfAborted()
}
```

这就是协作取消。

任务和框架之间需要建立约定：

- 框架负责发出取消信号。
- 任务负责响应取消信号。
- 资源管理器负责等待任务结束及释放资源。

### 26. AbortSignal 的常见 API

| API                                     | 用途       |
| --------------------------------------- | -------- |
| `signal.aborted`                        | 判断是否已经取消 |
| `signal.reason`                         | 获取取消原因   |
| `signal.throwIfAborted()`               | 已取消时抛出异常 |
| `signal.addEventListener('abort', ...)` | 订阅取消通知   |
| `AbortSignal.timeout(ms)`               | 创建截止时间信号 |
| `AbortSignal.any(signals)`              | 组合多个取消来源 |

#### 26.1 编写可取消的 sleep()

下面是一段可直接运行的 TypeScript 示例。

```typescript

import {
  setTimeout as sleep
} from 'node:timers/promises'

const controller =
  new AbortController()

async function work(
  signal: AbortSignal
) {

  try {

    console.log('task started')

    await sleep(
      5000,
      undefined,
      { signal }
    )

    console.log('task completed')

  } finally {

    console.log('task finalized')
  }
}

const task =
  work(controller.signal)

controller.abort()

try {

  await task

} catch (error) {

  console.log(
    (error as Error).name
  )
}

```

输出通常为：

```plaintext
task started
task finalized
AbortError
```

这里的 Node.js 定时器支持 AbortSignal，因此能够主动结束等待。

对于不支持 AbortSignal 的 SDK，需要查看它是否提供独立的取消、连接关闭或请求终止接口。

### 27. 每次 Fiber 激活都需要新的 Signal

第十课已经学习过，一个 Fiber 可以经历多个激活周期。

```plaintext
Fiber #7
  ├── Activation A
  ├── Activation B
  └── Activation C
```

如果这些激活周期共享同一个 AbortController，就会产生问题。

Activation A 被取消之后，Activation B 获得的 signal 也是已经取消的。

因此本课增加：

```typescript
class Fiber {

  scope: ResourceScope

  beginScope() {

    this.scope = new ResourceScope()
  }

  get signal() {

    return this.scope.signal
  }
}
```

当 Fiber 进入新的 LOADING 时，创建新的 ResourceScope。

当依赖变化、配置更新或卸载请求到来时，取消旧的 scope。

### 27.1 交互式激活周期取消实验

<figure class="hx"><figcaption>每次激活独立取消</figcaption><section data-scenarios="[[&quot;重启&quot;,[&quot;周期 A｜signal A 有效&quot;,&quot;停止｜signal A 已取消&quot;,&quot;周期 B｜创建新的 signal B&quot;,&quot;旧任务｜仍观察到 signal A 已取消&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">重启</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这里需要特别注意：在本课教学实现中，Context 对象仍然会被同一个 Fiber 复用。

因此编写异步代码时，应该在任务开始时捕获本轮 signal：

```typescript
const signal = ctx.signal

await longTask(signal)

signal.throwIfAborted()
```

而不是等待结束以后，才第一次读取 `ctx.signal`，因为那时可能已经属于新的激活周期。

## 第十部分：Timeout 与取消的关系

### 28. Promise.race 的常见误解

很多人会这样实现超时：

```typescript
await Promise.race([

  expensiveOperation(),

  new Promise((_, reject) => {

    setTimeout(() => {

      reject(new Error('timeout'))

    }, 1000)
  })
])
```

这个写法只能保证等待者可能在约一秒后得到超时错误。

它不保证 expensiveOperation 停止。

如果 expensiveOperation 是建立数据库连接，就有可能出现以下情况。

```plaintext
0s：开始连接数据库

1s：Promise.race 返回 Timeout Error

5s：数据库连接成功

但是已经没有调用者负责接收并关闭连接
```

最终可能产生迟到资源泄漏。

### 29. 超时实验：等待超时不等于任务停止

<figure class="hx"><figcaption>资源作用域与协作取消</figcaption><div class="hx-map"><div><span>Fiber<small>一次激活</small></span></div><div><span>ResourceScope<small>登记与追踪</small></span></div><div><span>effect<small>等待获取</small></span><span>spawn<small>长期任务</small></span><span>signal<small>通知取消</small></span></div><div><span>收尾<small>等待在途工作，逆序清理</small></span></div></div><section data-scenarios="[[&quot;迟到的连接&quot;, [&quot;获取｜登记 effect，等待连接。&quot;, &quot;卸载｜signal.aborted 变为 true。&quot;, &quot;迟到｜连接仍然打开，计数变成 1。&quot;, &quot;释放｜执行迟到的清理函数。&quot;, &quot;结束｜连接 0，监听器 0。&quot;]], [&quot;后台任务&quot;, [&quot;spawn｜启动长期 worker。&quot;, &quot;ready｜插件进入 active。&quot;, &quot;dispose｜通知 worker 取消。&quot;, &quot;finally｜后台任务收尾，插件进入 disposed。&quot;]], [&quot;逆序清理&quot;, [&quot;登记｜先连接，再订阅。&quot;, &quot;释放｜unsubscribe begin&quot;, &quot;等待｜unsubscribe end&quot;, &quot;最后｜close connection，汇总清理异常。&quot;]], [&quot;超时&quot;, [&quot;启动｜将 signal 交给任务。&quot;, &quot;到期｜发出取消请求。&quot;, &quot;协作任务｜收到 AbortError 后退出。&quot;, &quot;忽略信号的任务｜调用方停止等待也不能保证任务已经停止。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">迟到的连接</button><button type="button">后台任务</button><button type="button">逆序清理</button><button type="button">超时</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这是生产级 Agent 中特别值得注意的地方。

模型调用、MCP 请求、外部工具和文件处理可能都需要超时控制。

但是仅设置 timeout，不能证明底层操作已经停止，更不能保证所有外部副作用都被撤销。

### 30. 本课实现的 withTimeout()

对应 `resources.ts`。

```typescript
export function deadline(

  ms: number,

  parent?: AbortSignal

) {

  const controller =
    new AbortController()

  const signal = parent

    ? AbortSignal.any([
        parent,
        controller.signal
      ])

    : controller.signal

  const timer = setTimeout(() => {

    controller.abort(
      new DOMException(
        'deadline exceeded',
        'TimeoutError'
      )
    )

  }, ms)

  return {

    signal,

    close: () => clearTimeout(timer)
  }
}
```

然后：

```typescript
export async function withTimeout<T>(

  ms: number,

  work: (
    signal: AbortSignal
  ) => T | PromiseLike<T>,

  parent?: AbortSignal

): Promise<T> {

  const d = deadline(ms, parent)

  try {

    d.signal.throwIfAborted()

    const value = await work(d.signal)

    d.signal.throwIfAborted()

    return value

  } finally {

    d.close()
  }
}
```

这里有三个重点。

第一，通过 `AbortSignal.any()` 组合父生命周期的取消信号与截止时间信号。

第二，使用 finally 清除定时器，避免任务已经完成，超时定时器还留在运行环境中。

第三，等待实际任务结束，而不是直接使用 Promise.race 丢弃迟到结果。

这是一种偏保守的协作超时策略，不是强制硬超时。

另外，`withTimeout()` 适用于普通操作。如果任务返回的是需要管理所有权的连接、文件句柄等资源，就应该通过 Effect 记录迟到的 cleanup，不能简单丢弃超时后成功获取的资源。

## 第十一部分：从参考代码理解统一资源管理

### 31. ctx.provide() 为什么也是 Effect？

真实 `reflect.ts`：

```typescript
provide(
  ctx: Context,
  name: string,
  value?: any
) {

  return ctx.fiber.effect(() => {

    // 注册服务

    const impl = {
      name,
      value,
      fiber: ctx.fiber
    }

    this.store[name] = impl

    ctx.fiber.store![name] = impl

    // 省略服务冲突检查和上线通知

    return async () => {

      delete this.store[name]

      const fibers = this.notify([name])

      await Promise.allSettled(

        fibers.map(
          fiber => fiber.await()
        )
      )

      if (ctx.fiber.store) {

        delete ctx.fiber.store[name]
      }
    }
  })
}
```

这里包含两个不同层次的资源管理。

服务登记项本身需要注销。

依赖旧服务的消费者，也需要完成生命周期清理。

例如消费者在卸载时可能需要保存最后一次运行状态。

因此，原版会先删除全局登记、通知依赖者，再等待相关 Fiber 的状态切换。

但是物理连接的关闭顺序仍取决于其他 cleanup 的具体设计。原版并发执行 cleanup，并不保证所有底层资源一定晚于消费者关闭。

### 32. ctx.on() 为什么也是 Effect？

真实 `events.ts`：

```typescript
return ctx.fiber.effect(() => {

  hooks[
    prepend ? 'unshift' : 'push'
  ]({

    ctx,

    callback: listener,

    prepend
  })

  return () => {

    const index = hooks.findIndex(

      hook => hook.callback === listener
    )

    if (index >= 0) {

      hooks.splice(index, 1)
    }
  }
})
```

监听器注册的撤销函数，同样由 Fiber 保存。

而 Registry 中挂载子插件的操作，也通过父 Fiber 的 Effect 来记录。

- ctx.on() · 事件监听
- ctx.provide() · 服务登记
- ctx.plugin() · 子插件挂载
- ctx.effect() · 自定义资源
- Fiber.effect() · 统一的资源登记协议
- DisposableList · 一个激活周期的资源清单
- Fiber._unload() · 统一执行资源回收

这是 Cordis 框架一个非常优雅的统一抽象。

不是每个模块分别设计一套完全不同的卸载机制，而是将框架的各种注册操作统一纳入 Fiber 的资源生命周期。

## 第十二部分：手写完整 ResourceScope

### 33. 本课架构设计

第十课已经实现了：

```typescript
Fiber
Epoch
Inertia
Snapshot
```

今天增加：

```typescript
DisposableList
ResourceScope
Disposable
AbortController
Managed Task
Deadline
```

- Context API · ctx.effect() · ctx.signal · ctx.spawn()
- Fiber · Epoch / Inertia
- ResourceScope 管理本次激活的资源。
- DisposableList · 记录本轮激活所拥有的资源
- Pending Acquisitions · 等待异步资源初始化
- AbortController · 取消旧激活周期
- Shared Disposal Promise · 清理幂等与并发等待
- Error Collection · 保存获取与释放异常

这里的 ResourceScope 是本课新增的教学抽象，并不是参考实现中的同名类。

下面按照实际下载源码的结构逐步研究。

### 34. 第一步：定义资源类型

`resources.ts`：

```typescript
export type EffectSetup = (

  signal: AbortSignal

) =>

  | Cleanup

  | void

  | null

  | PromiseLike<
      Cleanup | void | null
    >
```

其中：

```typescript
export type Cleanup =

  () => void | Promise<void>
```

表示一个 Effect 可以同步返回 cleanup，也可以异步返回 cleanup。

Thenable Disposable：

```typescript
export type Disposable =

  (() => Promise<void>)

  & PromiseLike<
      () => Promise<void>
    >

  & {

      readonly ready: Promise<void>

      readonly label: string
    }
```

这个类型有四项能力。

| 用法             | 含义            |
| -------------- | ------------- |
| `handle()`     | 请求释放资源        |
| `await handle` | 等待资源获取，取得清理函数 |
| `handle.ready` | 显式等待资源获取      |
| `handle.label` | 用于诊断和资源标识     |

### 35. 第二步：实现 DisposableList

本课选择按每次注册分配独立编号。

```typescript
export class DisposableList<T> {

  private id = 0

  private entries =
    new Map<number, T>()

  get size() {

    return this.entries.size
  }

  push(value: T) {

    const id = ++this.id

    this.entries.set(id, value)

    return () => {

      this.entries.delete(id)
    }
  }

  reverseSnapshot(): T[] {

    return [
      ...this.entries.values()
    ].reverse()
  }
}
```

与原版不同，本课没有使用 WeakMap。

因为我们主要需要按单次注册身份注销资源，并不需要额外提供按照任意对象反向查找的 API。

另外，教学实现不会在开始清理时立即丢弃所有登记项，而是等待单项清理完成后再移除。

这样，如果某个资源已经被手动请求释放，但是异步 cleanup 尚未结束，整个 scope 卸载时仍然能够等待它。

### 36. 第三步：建立 ResourceScope

```typescript
export class ResourceScope {

  private controller =
    new AbortController()

  readonly signal =
    this.controller.signal

  private list =

    new DisposableList<
      () => Promise<void>
    >()

  private pending =
    new Set<Promise<void>>()

  private acquisitionErrors:
    unknown[] = []

  private cleanupErrors:
    unknown[] = []

  private closing = false

  private releaseTask?:
    Promise<void>
}
```

这些字段的职责：

| 字段                | 作用             |
| ----------------- | -------------- |
| controller        | 取消整个资源作用域      |
| signal            | 向资源获取和任务传递取消状态 |
| list              | 所有尚未完全释放的资源    |
| pending           | 尚未完成的异步资源获取    |
| acquisitionErrors | 资源获取异常         |
| cleanupErrors     | 资源释放异常         |
| closing           | 禁止继续注册新资源      |
| releaseTask       | 共享的作用域释放任务     |

### 37. 第四步：实现共享 Disposal Promise

这是本课源码中最核心的逻辑之一。

以下为 `resources.ts` 的重点摘录，完整实现还包括错误记录、异步结果校验和资源表删除。

```typescript
let disposal: Promise<void> | undefined

const off = (): Promise<void> => {

  if (disposal) return disposal

  let resolve!: () => void

  let reject!: (
    reason: unknown
  ) => void

  disposal = new Promise<void>(

    (res, rej) => {

      resolve = res

      reject = rej
    }
  )

  const run = () => {

    try {

      Promise.resolve(
        cleanup?.()
      ).then(resolve, reject)

    } catch (error) {

      reject(error)
    }
  }

  if (settled) {

    run()

  } else {

    void ready.then(run, run)
  }

  return disposal
}
```

最重要的顺序是：

```typescript
disposal = new Promise(...)
```

然后才执行：

```typescript
run()
```

如果 cleanup 内部同步触发其他回调，导致 dispose 再次被调用，此时共享 Promise 已经建立。

第二次调用不会再次创建清理任务。

不过，cleanup 内部也不能 `await` 自己的 dispose，因为这会形成自己等待自己的死锁。

### 38. 第五步：实现 Thenable Handle

本课实际代码使用 `Object.assign()` 给函数增加属性。

核心逻辑：

```typescript
const handle = Object.assign(

  off,

  {

    ready,

    label,

    then: (onFulfilled, onRejected) =>

      ready

        .then(() => () => off())

        .then(
          onFulfilled,
          onRejected
        )
  }
)
```

完整源码中为 then 增加了严格的泛型签名。

需要再次注意：

```typescript
.then(() => () => off())
```

返回的是普通包装函数，而不是 Thenable handle 自身。

这就是前面学习的 Thenable Disposable 在实际代码中的应用。

### 39. 第六步：实现异步资源初始化屏障

这里是本课与参考实现的一项重要区别。

假设：

```typescript
app.plugin(ctx => {

  ctx.provide('database', db)

  ctx.effect(async () => {

    await connectDatabase()

    return () => closeDatabase()
  })
})
```

插件本身的 apply 是同步函数。

但里面注册了一个异步 Effect。

如果框架只等待 apply 返回，那么可能在数据库连接尚未完成时，就将 Provider 设置为 ACTIVE。

为此，本课加入：

```typescript
async waitReady(): Promise<void> {

  while (this.pending.size) {

    await Promise.allSettled([
      ...this.pending
    ])
  }

  if (this.acquisitionErrors.length) {

    throw this.acquisitionErrors[0]
  }
}
```

然后在 `reflect.ts` 的 start() 中：

```typescript
const cleanup =
  await f.setup!(config)

if (typeof cleanup === 'function') {

  f.track(cleanup)
}

await f.scope.waitReady()

if (f.epoch !== epoch) {

  await this.stop(f)

  return
}

f.transition('active')
```

这意味着：

只要属于初始化阶段的异步 Effect 还没有完成，Fiber 就继续处于 LOADING。

<figure class="hx"><figcaption>何时可以发布服务</figcaption><div class="hx-map"><div><span>apply<small>同步完成注册</small></span></div><div><span>waitReady<small>等待异步资源</small></span></div><div><span>就绪<small>进入 ACTIVE</small></span><span>失败<small>回滚</small></span></div></div></figure>

参考实现的异步 Effect rejection 会记录日志，并不会因为调用者没有显式等待它，就自动将整个插件初始化视为失败。

本课采用更加严格的初始化屏障策略，适合学习服务就绪与失败回滚之间的关系。

## 第十三部分：长期任务与 Managed Task

### 40. 为什么不能把所有异步工作都交给 Effect 初始化屏障？

假设：

```typescript
ctx.effect(async signal => {

  while (!signal.aborted) {

    await collectMetrics(signal)
  }
})
```

如果这是一个持续运行的任务，它可能直到插件卸载才结束。

而刚才实现的 waitReady() 会一直等待这个 Effect 完成。

结果是：

```plaintext
Fiber 永远停在 LOADING
```

因此必须区分两类异步工作。

| 类型                   | 示例              | 是否阻塞 ACTIVE |
| -------------------- | --------------- | ----------- |
| Resource Acquisition | 连接数据库、启动 Server | 通常是         |
| Long-running Task    | 持续监控、心跳、后台消费    | 通常不是        |

为此，本课额外提供：

```typescript
ctx.spawn()
```

这个 API 是教学扩展，不是当前参考实现源码的原生 API。

### 41. ctx.spawn() 的使用方法

```typescript
import {
  setTimeout as sleep
} from 'node:timers/promises'

app.plugin(ctx => {

  ctx.spawn(async signal => {

    try {

      while (!signal.aborted) {

        console.log('heartbeat')

        await sleep(
          1000,
          undefined,
          { signal }
        )
      }

    } finally {

      console.log('worker stopped')
    }

  }, 'heartbeat')
})
```

`spawn()` 会启动一个受生命周期管理的异步任务。

但不会要求任务结束之后，Fiber 才进入 ACTIVE。

卸载时，框架将执行：

```plaintext
发出 abort 信号
        ↓
任务响应取消
        ↓
执行 finally
        ↓
等待任务真正结束
        ↓
完成资源回收
```

这是一种具有 Structured Concurrency（结构化并发）思想的简化实现。

任务不再完全脱离它所属的插件生命周期。

### 41.1 Effect 与 Spawn 对照

<figure class="hx"><figcaption>区分初始化与后台任务</figcaption><div class="hx-map"><div><span>Effect<small>等待获取成功后激活</small></span><span>Spawn<small>启动任务后可激活</small></span></div><div><span>停止时<small>发出信号，处理清理与退出</small></span></div></div></figure>

等待取消时再 join 任务。

这项区分对于 Agent Harness 特别重要。

例如，MCP Client 连接服务器属于初始化；MCP Client 持续接收通知属于长期任务。

不能把两者的生命周期混为一谈。

### 42. 从零实现 Managed Task

本课 `resources.ts` 中的核心代码：

```typescript
spawn(

  work: (
    signal: AbortSignal
  ) => void | PromiseLike<void>,

  label = 'task'

) {

  const controller =
    new AbortController()

  const signal = AbortSignal.any([

    this.signal,

    controller.signal
  ])

  let done!: Promise<void>

  const dispose = this.effect(() => {

    done = Promise.resolve().then(() => {

      signal.throwIfAborted()

      return work(signal)
    })

    // 完整源码会记录未处理的任务异常

    return async () => {

      controller.abort()

      await Promise.allSettled([done])
    }

  }, label)

  return {

    done,

    dispose,

    signal
  }
}
```

这里通过两个信号的组合，实现两种取消来源。

```typescript
AbortSignal.any([
  scope.signal,
  taskController.signal
])
```

- Fiber Abort 取消整个激活周期，Task Abort 只取消一个任务。
- AbortSignal.any() · 任意取消来源触发，组合信号即被取消
- Managed Task

如果手动调用某个 Task 的 dispose，不会因此取消整个 Fiber。

但如果 Fiber 本身被卸载，属于该激活周期的任务都会收到取消信号。

## 第十四部分：与第十课状态机整合

### 43. Fiber 什么时候应该发出 AbortSignal？

本课在第十课的 `kick()` 方法中加入取消检查。

```typescript
kick(): void {

  if (this.state === 'disposed') {

    return
  }

  if (

    this.closing ||

    (

      this.runtime &&

      ['loading', 'active']
        .includes(this.state) &&

      this.epoch !== this.appliedEpoch
    )

  ) {

    this.scope.abort()
  }

  this.dirty = true

  if (this.inertia) return

  // 第十课的协调逻辑
}
```

为什么不能等到 `_unload()` 真正开始，才发出取消信号？

因为 Fiber 可能还处于 LOADING，正在等待一个需要几十秒才能完成的请求。

如果只在卸载阶段才取消，框架会先等待初始化结束，然后才能进入卸载。

这会失去提前取消的价值。

本课因此在检测到期望状态已经失效时，就发出取消请求。

### 44. 完整的资源生命周期

- PENDING → LOADING · 创建新的 ResourceScope 和 AbortController
- 执行插件初始化 · 获取资源并登记 cleanup
- waitReady() · 等待异步获取任务
- ACTIVE · 公开服务，允许受管理的任务持续执行
- Epoch 失效 / dispose · 发出取消信号，禁止新资源注册
- UNLOADING · 等待子插件和依赖消费者完成清理
- release() · 按逆序释放本轮资源，聚合清理错误
- 稳定状态 · PENDING、FAILED 或 DISPOSED；如需重启则创建新 Scope

这里结合了前面所有课程的内容。

第八课的服务快照保证消费者在清理时仍然可以获取旧服务引用。

第九课的 Event Bus 负责注销旧监听器并报告生命周期变化。

第十课的 Inertia 保证同一 Fiber 不会并发开启两个激活周期。

第十一课的 ResourceScope 保证旧周期登记的资源得到统一清理。

## 第十五部分：资源泄漏专项研究

### 45. 最值得关注的六类资源泄漏

| 泄漏类型            | 常见原因             | 解决方式                       |
| --------------- | ---------------- | -------------------------- |
| Listener Leak   | 插件卸载后未 off       | Effect 自动注销                |
| Timer Leak      | 忘记 clearInterval | 登记 cleanup                 |
| Connection Leak | 异步连接迟到或初始化异常     | 等待获取结果、失败回滚                |
| Task Leak       | 启动 Promise 后不追踪  | AbortSignal + Managed Task |
| Registry Leak   | 旧工具、服务仍被引用       | 按注册身份注销                    |
| Memory Leak     | 闭包、事件、诊断数据长期持有   | 清理引用、有界缓存和日志               |

### 46. 交互式插件重启泄漏实验

<figure class="hx"><figcaption>重启时的资源数量</figcaption><section data-scenarios="[[&quot;自动清理&quot;,[&quot;首次｜2 个监听器，1 个定时器&quot;,&quot;卸载｜全部移除&quot;,&quot;重启 10 次｜仍为 2 个监听器，1 个定时器&quot;]],[&quot;遗漏清理&quot;,[&quot;首次｜2 个监听器，1 个定时器&quot;,&quot;重启 1 次｜4 个监听器，2 个定时器&quot;,&quot;重启 10 次｜22 个监听器，11 个定时器&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">自动清理</button><button type="button">遗漏清理</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

选择“遗漏清理”，逐步查看十次重启后的资源数量。

你会看到监听器从 2 个增长到 22 个，定时器从 1 个增长到 11 个。

这类问题在支持热插拔的 Agent 系统中尤其重要，因为同一个插件可能在一个进程内被反复加载和卸载。

## 第十六部分：实际运行综合实验

### 47. 本课 Demo 的四个场景

本课提供的 `resources-demo.ts` 涵盖迟到连接、任务取消、严格 LIFO 和超时。

#### 场景一：卸载后 MCP 连接才建立成功

本课实际演示使用模拟 MCP 连接。

```typescript
const f = app.plugin({

  name: 'mock-mcp',

  apply(ctx) {

    ctx.effect(async signal => {

      console.log(
        'begin acquiring connection'
      )

      entered.resolve()

      await gate.promise

      opened++

      console.log(

        'late connection opened, aborted:',

        signal.aborted
      )

      return () => {

        opened--

        console.log(
          'late connection closed'
        )
      }
    })
  }
})
```

在连接尚未完成时：

```typescript
const d = f.dispose()

gate.resolve()

await d
```

实际输出：

```plaintext
mock-mcp: pending -> loading
begin acquiring connection

provider visible: undefined
cancel requested: true

late connection opened, aborted: true

mock-mcp: loading -> unloading
late connection closed
mock-mcp: unloading -> disposed

connections: 0 listeners: 0
```

说明这个测试中的模拟连接虽然不响应取消信号，框架仍然能够等待它完成，并正确回收迟到资源。

#### 场景二：长期 Worker 不阻塞 ACTIVE

```plaintext
worker: pending -> loading

worker running

worker: loading -> active

worker ready: active

worker: active -> unloading

worker finally

worker: unloading -> disposed
```

Worker 在 Fiber 已经 ACTIVE 后仍继续运行。

卸载时通过 AbortSignal 取消，并等待 finally 执行。

#### 场景三：严格 LIFO 与清理失败隔离

实际输出：

```plaintext
unsubscribe begin

unsubscribe end

close connection

cleanup error count: 1
```

即使 unsubscribe 最后抛出了异常，框架仍然继续关闭连接。

并且能够通过 AggregateError 获知清理异常。

#### 场景四：协作超时

```plaintext
timeout: AbortError
```

这里的 Node.js 定时器在收到取消信号后，以 AbortError 拒绝等待，其 cause 可以携带原始 TimeoutError。

说明超时取消确实影响了支持 AbortSignal 的操作，而不是只让外层 Promise 提前返回。

## 第十七部分：自动化测试

### 48. 本课实际测试结果

87 项测试覆盖前 10 课的回归用例、异步资源、失败回滚、协作取消与信号传播。

实际测试摘要：

```plaintext
tests 87
pass 87
fail 0
cancelled 0
skipped 0
```

本课新增的资源 Demo，以及第八、九、十课保留的三个 Demo，也全部完成了实际运行验证。

### 49. 最值得研究的三个测试

#### 测试一：异步清理幂等性

实际测试核心：

```typescript
const scope = new ResourceScope()

const gate = deferred()

let count = 0

const handle = scope.effect(() =>

  async () => {

    count++

    await gate.promise
  }
)

const a = handle()

const b = handle()

assert.equal(a, b)

assert.equal(count, 1)

gate.resolve()

await Promise.all([

  a,

  b,

  scope.release()
])

assert.equal(count, 1)

assert.equal(scope.size, 0)
```

它不仅验证 cleanup 只执行一次，还验证两个调用者等待的是同一个 Promise。

#### 测试二：获取尚未完成时提前卸载

```typescript
const scope = new ResourceScope()

const gate = deferred()

let open = 0

const handle = scope.effect(

  async () => {

    await gate.promise

    open++

    return () => {

      open--
    }
  }
)

const off = handle()

gate.resolve()

await off

assert.equal(open, 0)

assert.equal(scope.size, 0)
```

这是验证 Late Resource Acquisition 最直接的测试。

#### 测试三：超时不能强制停止不合作任务

本课使用 Deferred Promise 模拟一个不响应取消的任务。

```typescript
const task = withTimeout(

  0,

  signal => {

    signal.addEventListener(
      'abort',
      () => expired.resolve(),
      { once: true }
    )

    return gate.promise
  }
)

await expired.promise
```

此时虽然截止时间已经到达，任务仍然没有结束。

只有执行：

```typescript
gate.resolve('late')
```

之后，withTimeout 才能够完成超时判断。

这个测试很重要，因为它验证的是机制的真实边界，而不是假定 AbortController 可以强制停止所有 Promise。

## 第十八部分：原版与教学实现对照

### 50. 本课究竟增强了什么？

| 参考架构         | 第十一课教学实现            |
| -------------------- | ------------------- |
| `DisposableList`     | 按注册编号管理资源           |
| `Fiber.effect()`     | 独立 ResourceScope    |
| 同步 Effect            | 支持                  |
| 异步 Effect            | 支持                  |
| Thenable Disposable  | 支持，增加 `.ready`      |
| disposed 布尔状态        | 共享 Disposal Promise |
| 逆序安排并发清理             | 严格逆序逐项等待            |
| 异步 Effect 异常记录日志     | 初始化屏障与失败回滚          |
| 初始化失败回滚              | 支持，保留多个异常           |
| 服务与事件自动注销            | 保留                  |
| 激活周期 AbortController | 本课新增                |
| Managed Task         | 本课新增 `ctx.spawn()`  |
| 超时与父取消信号组合           | 本课新增                |
| 依赖热插拔                | 保留第十课实现             |

这里需要明确，我们不是在逐行复制 Cordis。

我们是在学习它的核心架构思想之后，用更容易测试的方式构建自己的 Agent Harness 框架。

## 第十九部分：Cordis 对 Agent Harness 的真正价值

### 51. 将前十一课串联起来

假设一个 Agent Harness 拥有以下模块。

<figure class="hx"><figcaption>从业务到资源</figcaption><div class="hx-map"><div><span>AgentLoop<small>模型、会话与工具</small></span></div><div><span>Context<small>插件、依赖、事件</small></span></div><div><span>Fiber<small>激活与重载</small></span></div><div><span>ResourceScope<small>获取、取消、释放</small></span></div></div></figure>

从这里就可以重新理解你最初学习 DeepSeek Harness 的目标。

普通 Agent Loop 主要解决：

```plaintext
用户输入
    ↓
模型推理
    ↓
工具调用
    ↓
继续推理
    ↓
最终输出
```

而 Cordis 关注的是如何组织和管理实现上述过程的复杂软件系统。

包括：

模块如何安装，模块如何获得依赖，其他模块如何参与执行流程，配置变化如何传播，任务如何取消，资源如何回收。

**Agent Loop 是业务执行机制，Cordis 是支撑整个 Agent Harness 的动态应用运行框架。**

这也是比较 Cordis 架构与其他 Agent 框架时的重要维度。

## 本课小结

每个激活周期有自己的资源和取消信号。初始化失败要回滚，迟到的资源也要释放。并发清理可以共享 Promise，后台任务则需要主动响应信号。未登记的资源仍可能泄漏。
