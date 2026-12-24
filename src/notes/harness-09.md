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

[MoliDSH 第 09 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-09) · [下载源码 ZIP](/examples/harness-09.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-09/README.md)

阅读顺序：[`events.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-09/events.ts) · [`tool-runtime.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-09/tool-runtime.ts) · [`events-test.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-09/events-test.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-09`，或在仓库中进入 `lessons/lesson-09`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

第七课，我们学习了插件如何安装、运行与卸载。

第八课，我们学习了插件如何通过 Service 和依赖注入获得其他模块提供的能力。

第九课，我们要解决插件之间的另一种协作问题：

**如何在不修改 Agent 核心代码的情况下，动态增加日志、权限审批、模型重试、工具执行监控和会话持久化等功能？**

例如，参考实现中有这样一行代码：

```typescript
const decision = await this.ctx.waterfall(
  'tools/pre-execute',
  exec,
  async () => ({ allow: true })
)
```

为什么仅仅通过注册一个事件监听器，就可以改变 ToolRuntime 的执行行为？

这正是 Cordis Event Bus 最值得学习的地方：它不仅用于广播消息，还能够为其他插件提供参与和改变执行流程的扩展点。

## 1. 本课知识地图

<figure class="hx"><figcaption>事件连接发布者与订阅者</figcaption><div class="hx-map"><div><span>AgentLoop</span><span>ToolRuntime</span><span>模型服务</span></div><div><span>Event Bus<small>按事件名称分发</small></span></div><div><span>Web UI</span><span>日志</span><span>审批插件</span></div></div></figure>

这一课的重点不仅是理解五种事件 API 的使用方式，还要理解它们背后的 JavaScript 知识：

| 知识点                                   | 在 Cordis 中的应用 |
| ------------------------------------- | ------------- |
| Observer Pattern                      | 观察状态变化        |
| Publish/Subscribe                     | 发布者与订阅者解耦     |
| Closure                               | 保存监听器与注销函数    |
| `this` / `bind()` / `Reflect.apply()` | 设置事件调用上下文     |
| Promise                               | 异步事件处理        |
| `Promise.allSettled()`                | 并发执行与错误收集     |
| Short Circuit                         | 提前终止处理流程      |
| Middleware                            | 洋葱式执行管线       |
| Module Augmentation                   | 跨模块扩展事件类型     |
| `Parameters<T>` / `ReturnType<T>`     | 类型安全的事件调用     |

## 第一部分：事件驱动的基本思想

### 2. Service 与 Event 的区别

假设 AgentLoop 完成了一次模型请求。

它需要通知：

- Logger 记录运行日志。
- Web UI 更新界面。
- Metrics 模块记录执行耗时。
- Persistence 模块保存执行历史。

最直接的方式是：

```typescript
class AgentLoop {

  async run(input: string) {

    const result = await this.llm.generate(input)

    this.logger.log(result)

    this.webUI.update(result)

    this.metrics.record(result)

    await this.persistence.save(result)

    return result
  }
}
```

但是这样会让 AgentLoop 逐渐依赖越来越多的模块。

每增加一个功能，就必须修改 AgentLoop。

使用 Event Bus 后：

```typescript
class AgentLoop {

  async run(input: string) {

    const result = await this.llm.generate(input)

    this.ctx.emit('agent/finished', result)

    return result
  }
}
```

其他插件自行决定是否订阅这个事件：

```typescript
ctx.on('agent/finished', result => {
  console.log(result)
})
```

<figure class="hx"><figcaption>依赖关系的变化</figcaption><div class="hx-map"><div><span>直接调用<small>AgentLoop 持有日志、界面和存储对象</small></span></div><div><span>事件驱动<small>AgentLoop 发布事件，由订阅者处理</small></span></div></div></figure>

AgentLoop 只知道事件协议，不需要知道具体订阅者。

两种通信机制适用于不同场景。

| 维度   | Service     | Event            |
| ---- | ----------- | ---------------- |
| 核心思想 | 我需要使用某项能力   | 某件事发生了，或需要其他模块参与 |
| 通信关系 | 通常有明确的服务提供者 | 可以有零个、一个或多个监听者   |
| 依赖声明 | 通常通过 inject | 单纯监听事件不需要 inject |
| 返回结果 | 由服务方法决定     | 由事件触发模式决定        |
| 典型场景 | 调用模型、执行工具   | 日志、监控、审批、中间件     |

可以记住两句话：

**Service 解决能力依赖问题。Event Bus 解决模块协作与行为扩展问题。**

两者都由 Fiber 管理生命周期，这才构成了 Cordis 的完整插件体系。

### 3. Observer Pattern 与 Publish/Subscribe

#### 3.1 Observer Pattern：观察者模式

一个 Subject（被观察对象）保存多个 Observer。

当 Subject 发生变化时，它主动通知 Observer。

```typescript
type Observer = (value: number) => void

class Counter {

  private value = 0

  private observers = new Set<Observer>()

  subscribe(observer: Observer) {

    this.observers.add(observer)

    return () => {
      this.observers.delete(observer)
    }
  }

  increment() {

    this.value++

    for (const observer of this.observers) {
      observer(this.value)
    }
  }
}

const counter = new Counter()

const off = counter.subscribe(value => {
  console.log('counter:', value)
})

counter.increment()
counter.increment()

off()

counter.increment()
```

输出：

```plaintext
counter: 1
counter: 2
```

这已经具有事件监听与注销的基本机制。

#### 3.2 Publish/Subscribe：发布订阅模式

发布订阅模式进一步引入一个中间层。

<figure class="hx"><figcaption>按事件名路由</figcaption><div class="hx-map"><div><span>发布者<small>发送文本增量或工具结果</small></span></div><div><span>Event Bus</span></div><div><span>文本增量<small>UI、日志</small></span><span>工具结果<small>指标、审计</small></span></div></div></figure>

发布者和订阅者只需要约定事件名称与参数协议。

Cordis 的 Event Bus 结合了这两类模式，而且增加了有序执行、结果收集和 Middleware 等机制。

它是一个进程内的事件系统，不是 Kafka、Redis Pub/Sub 等跨进程消息队列，也不自动提供消息持久化和可靠投递。

## 第二部分：本课完整实战源码

### 4. 在第八课基础上实现 Event Bus

本课在第八课 Mini Cordis 的源码上进行扩展，保留原有的 Service Container、依赖注入和热插拔功能。

项目结构：

```plaintext
harness-09/
├── events.ts             # 本课核心：Event Bus
├── context.ts            # 新增五种事件 API
├── fiber.ts              # Effect 与状态通知
├── registry.ts           # 插件生命周期通知
├── reflect.ts            # 服务变化通知
├── tool-runtime.ts       # 三阶段工具执行管线
├── events-demo.ts        # Guard、Trace、Audit 实验
├── events-test.ts        # 23 项新增测试
├── type-experiments.ts   # 编译期类型测试
│
├── service.ts            # 第八课保留
├── services.ts           # 第八课保留
├── types.ts
├── index.ts
├── demo.ts               # 第八课 DI 演示
├── test.ts               # 25 项原有回归测试
├── package.json
├── tsconfig.json
└── README.md
```

运行方式：

```bash
# 运行 Event Bus 综合演示
npm run demo

# 运行上一课依赖注入演示
npm run demo:di

# 运行全部 48 项测试
npm test

# 安装开发依赖，执行类型检查
npm install
npm run check
```

推荐 Node.js 22.18 或以上版本。

## 第三部分：精读参考架构

### 5. 本课源码阅读路线

| 源码                                                                                                                   | 本课关注点          |
| -------------------------------------------------------------------------------------------------------------------- | -------------- |
| `events.ts`        | 五种事件模式         |
| `context.ts`      | Context API 转发 |
| `fiber.ts`          | 监听器归属及自动清理     |
| `tools/src/index.ts` | 三阶段 waterfall  |
| `llm/src/index.ts`     | 模型请求扩展点        |
| `docs/05-events.md`            | 作者的架构讲解        |

值得注意的是，参考实现的 `events.ts` 实现非常精简，却包含了五种不同的事件执行语义。

学完它，你不仅能够理解 Cordis，还能理解很多框架中的 Hooks、Middleware 和 Extension Mechanism。

这里分析的是参考实现仓库的迷你 Cordis 实现，并不意味着已经独立验证了完整 DeepSeek Harness 的所有内部行为。

### 6. EventEmitter：最简单的事件总线

先不考虑 Cordis，我们从零实现一个最小版本。

```typescript

type Listener = (...args: any[]) => void

class EventEmitter {

  private listeners =
    new Map<string, Listener[]>()

  on(
    name: string,
    listener: Listener
  ) {

    const list =
      this.listeners.get(name) ?? []

    list.push(listener)

    this.listeners.set(name, list)

    return () => {

      const index = list.indexOf(listener)

      if (index >= 0) {
        list.splice(index, 1)
      }
    }
  }

  emit(
    name: string,
    ...args: any[]
  ) {

    const list =
      this.listeners.get(name) ?? []

    for (const listener of [...list]) {

      listener(...args)
    }
  }
}

const bus = new EventEmitter()

const off = bus.on('hello', name => {

  console.log('Hello,', name)
})

bus.emit('hello', 'MoliDSH')

off()

bus.emit('hello', 'Cordis')

```

输出：

```plaintext
Hello, MoliDSH
```

这就是事件总线的最小实现。

不过，这个实现还没有处理插件资源归属、异步监听器、监听器错误、短路和中间件等问题。

接下来逐步扩展。

### 7. 监听器注册：ctx.on()

参考实现的真实事件登记结构：

```typescript
export interface Hook extends EventOptions {

  ctx: Context

  callback: (...args: any[]) => any
}
```

以及：

```typescript
_hooks: Record<string, Hook[]> =
  Object.create(null)
```

可以理解为：

<figure class="hx"><figcaption>按事件建立索引</figcaption><div class="hx-map"><div><span>EventsService</span></div><div><span>agent 文本<small>UI、日志</small></span><span>工具执行前<small>Guard、审批</small></span></div></div></figure>

这里保存的不仅是 callback，还有注册它的 Context。

通过 Context，框架能够知道监听器属于哪个 Fiber。

#### 7.1 真实 on() 实现

```typescript
on(
  ctx: Context,
  name: string,
  listener: (...args: any[]) => any,
  options?: boolean | EventOptions
) {

  if (typeof options !== 'object') {

    options = {
      prepend: options
    }
  }

  const { prepend } = options

  ctx.fiber.assertActive()

  const hooks =
    this._hooks[name] ||= []

  return ctx.fiber.effect(() => {

    hooks[prepend ? 'unshift' : 'push']({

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
}
```

这里有三个特别重要的设计。

第一，监听器可以按照顺序注册，也可以通过 `prepend` 插入队首。

第二，注册会返回对应的注销函数。

第三，注册监听器本身就是一个 Effect。

#### 7.2 prepend 的作用

假设：

```typescript
ctx.on('greet', listenerA)

ctx.on('greet', listenerB)

ctx.on('greet', listenerC, {
  prepend: true
})
```

最终顺序为：

```plaintext
C → A → B
```

对于普通广播，顺序可能不太重要。

但是对于 `bail`、`serial`、`waterfall`，监听器顺序直接影响业务行为。

<figure class="hx"><figcaption>监听器注销</figcaption><section data-scenarios="[[&quot;移除 A&quot;,[&quot;注册｜A、B 顺序加入&quot;,&quot;off A｜只保留 B&quot;,&quot;触发｜仅运行 B&quot;]],[&quot;重复注销&quot;,[&quot;off A｜移除 A&quot;,&quot;再次调用｜不误删 B&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">移除 A</button><button type="button">重复注销</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 第四部分：dispatch 与 thisArg

### 8. 五种事件模式的共同入口

虽然 Cordis 提供了五种触发方式，但它们都会先调用同一个方法：

```typescript
dispatch()
```

参考实现的真实实现：

```typescript
dispatch(
  type: DispatchMode,
  args: any[]
) {

  const thisArg =

    typeof args[0] === 'object' ||

    typeof args[0] === 'function'

      ? args.shift()

      : null

  const name: string =
    args.shift()

  if (!name.startsWith('internal/')) {

    this.emit(
      'internal/dispatch',
      type,
      name,
      args,
      thisArg
    )
  }

  return (this._hooks[name] || [])
    .map(hook =>
      hook.callback.bind(thisArg)
    )
}
```

这段代码做了四件事：

1. 解析 thisArg · 判断第一个参数是否是事件调用上下文
2. 解析事件名称 · 使用 shift() 取出事件名
3. 广播 internal/dispatch · 允许遥测或调试插件观察业务事件
4. 获取监听器快照 · 复制当前监听器列表，并绑定 thisArg

最后，不同的事件模式决定怎样调用这些监听函数，以及怎样处理返回值。

### 9. 深入理解 JavaScript this

这是本课比较重要的 JavaScript 基础知识。

观察：

```javascript

const obj = {
  name: 'AgentLoop',

  hello() {
    return this.name
  }
}

console.log(obj.hello())

const fn = obj.hello

console.log(fn.call({
  name: 'ToolRuntime'
}))

const bound = fn.bind({
  name: 'Logger'
})

console.log(bound())

```

输出：

```plaintext
AgentLoop
ToolRuntime
Logger
```

普通函数中的 `this` 通常取决于函数的调用方式。

| API                          | 作用                  |
| ---------------------------- | ------------------- |
| `fn.call(obj, a, b)`         | 指定 this，立即执行函数      |
| `fn.apply(obj, [a,b])`       | 指定 this，通过数组传入参数    |
| `fn.bind(obj)`               | 创建绑定 this 的新函数，暂不执行 |
| `Reflect.apply(fn,obj,args)` | 反射式调用函数             |

而箭头函数不同。

```typescript
const fn = () => {
  console.log(this)
}
```

箭头函数使用词法作用域中的 `this`，不能通过 `call()` 或 `bind()` 改变它。

### 9.1 Cordis 的 thisArg

Cordis 支持两种事件触发方式。

普通方式：

```typescript
ctx.emit(
  'greet',
  'hello'
)
```

带调用上下文：

```typescript
ctx.emit(
  { name: 'AgentLoop' },

  'greet',

  'hello'
)
```

监听者：

```typescript
ctx.on('greet', function (message) {

  console.log(this.name)

  console.log(message)
})
```

在第二种调用方式中，监听函数的 `this` 就是：

```typescript
{ name: 'AgentLoop' }
```

注意，`thisArg` 并不作为普通业务参数传入。

它被 `dispatch()` 提取后用于绑定监听函数。

### 9.2 交互式 thisArg 实验

<figure class="hx"><figcaption>监听器的 this</figcaption><section data-scenarios="[[&quot;普通函数&quot;,[&quot;发布者｜AgentLoop&quot;,&quot;分发｜使用指定 thisArg&quot;,&quot;结果｜this 指向发布者&quot;]],[&quot;箭头函数&quot;,[&quot;创建｜捕获外层 this&quot;,&quot;分发｜传入 thisArg&quot;,&quot;结果｜仍使用词法作用域中的 this&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">普通函数</button><button type="button">箭头函数</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

另外需要区分三个不同的对象。

| 对象         | 含义               |
| ---------- | ---------------- |
| `hook.ctx` | 注册监听器的插件 Context |
| `thisArg`  | 事件触发时指定的调用上下文    |
| `args`     | 事件携带的业务参数        |

这三者在 Cordis 中承担完全不同的职责。

## 第五部分：五种事件模式

### 10. 五种模式的整体对比

这是本课需要掌握的核心内容。

| 模式          | 执行顺序   | 等待 Promise | 短路  | 返回值             |
| ----------- | ------ | ---------- | --- | --------------- |
| `emit`      | 同步逐个调用 | 否          | 否\* | void            |
| `parallel`  | 并发     | 是          | 否   | Promise of void |
| `serial`    | 异步串行   | 是          | 是   | 首个有效结果          |
| `bail`      | 同步串行   | 否          | 是   | 首个有效结果          |
| `waterfall` | 洋葱式    | 由实现决定      | 是   | 执行管线结果          |

\*普通 `emit` 不会根据监听器返回值短路，但同步异常可以中断后续调用。

最容易混淆的是 `serial` 与 `bail`，以及 `serial` 与 `waterfall`。

下面逐个研究。

### 11. emit：同步广播

参考架构：

```typescript
emit(...args: any[]) {

  for (
    const cb
    of this.dispatch('emit', args)
  ) {

    cb(...args)
  }
}
```

就是一个普通循环。

假设有三个监听器。

同步监听函数按照注册顺序调用，不关心它们的返回值。

#### 11.1 如果监听器是 async 函数呢？

先判断下面的输出顺序。

```typescript

import { Context } from './index.ts'
import './tool-runtime.ts'

const app = new Context()

app.on('job', async () => {

  console.log('A start')

  await Promise.resolve()

  console.log('A end')
})

app.on('job', () => {

  console.log('B')
})

console.log('before')

app.emit('job', 'demo')

console.log('after')

await app.dispose()

```

输出：

```plaintext
before
A start
B
after
A end
```

`emit()` 调用 async 函数时，async 函数会立即执行到第一个需要等待的 `await`，然后返回 Promise。

但是 `emit()` 不会等待这个 Promise。

所以：

**同步广播不代表监听器中的异步工作也已经完成。**

这对于第五课学习的 Session 持久化非常重要。

如果你希望：

```typescript
session.append(event)
```

之后必须等待持久化完成，那么仅仅执行：

```typescript
ctx.emit('session/event', event)
```

是不够的。

需要明确建立等待磁盘写入成功的机制。

#### 11.2 emit 的典型使用场景

参考实现在 AgentLoop 中大量使用：

```typescript
ctx.emit(
  'agent/text-delta',
  session,
  chunk.text
)
```

Web UI、日志模块可以收到流式文本。

AgentLoop 不需要知道谁在监听，也不必等待这些监听器中的所有异步操作。

这是一种适合通知类事件的设计。

### 12. parallel：并发等待所有监听器

参考架构：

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

这里涉及两个重要知识点。

#### 12.1 Promise.all 与 Promise.allSettled

```typescript
await Promise.all([
  taskA(),
  taskB(),
  taskC()
])
```

如果某个 Promise 失败，`Promise.all()` 返回的 Promise 会拒绝，而其他已启动的任务通常仍继续运行。

使用：

```typescript
await Promise.allSettled([
  taskA(),
  taskB(),
  taskC()
])
```

则会等待所有任务进入 fulfilled 或 rejected 状态，再返回每个任务的结果。

例如：

```typescript
const results = await Promise.allSettled([

  Promise.resolve('A'),

  Promise.reject(new Error('B failed')),

  Promise.resolve('C')
])

console.log(results)
```

结果结构：

```plaintext
[
  { status: 'fulfilled', value: 'A' },
  { status: 'rejected', reason: Error(...) },
  { status: 'fulfilled', value: 'C' }
]
```

Cordis 选择 `allSettled()`，是为了让所有监听器都有机会完成，并收集全部失败原因。

#### 12.2 为什么要使用 AggregateError？

假设三个监听器中有两个失败。

如果仅抛出第一个错误，就可能丢失另一个错误的信息。

```typescript
throw new AggregateError(
  [errorA, errorB],
  'parallel listeners failed'
)
```

调用方可以查看：

```typescript
try {

  await ctx.parallel('job', 'demo')

} catch (error) {

  if (error instanceof AggregateError) {

    console.log(error.errors)
  }
}
```

注意，`parallel` 并不意味着多个 JavaScript 函数一定在不同 CPU 线程上运行。

它主要允许多个异步任务的等待过程重叠。

### 12.3 交互式并发时间计算

<figure class="hx"><figcaption>独立任务耗时（理想情况）</figcaption><section data-scenarios="[[&quot;并发&quot;,[&quot;同时启动｜500、1000、1500 ms&quot;,&quot;总耗时｜1500 ms&quot;]],[&quot;依次等待&quot;,[&quot;A｜500 ms&quot;,&quot;B｜累计 1500 ms&quot;,&quot;C｜累计 3000 ms&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">并发</button><button type="button">依次等待</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 13. serial 与 bail：寻找第一个有效结果

这两种模式的共同特点是 Short Circuit（短路）。

但是 Cordis 对短路的定义，与你可能想象的不一样。

#### 13.1 isBailed() 参考代码

```typescript
export function isBailed(value: any) {

  return (

    value !== null &&

    value !== false &&

    value !== undefined
  )
}
```

它不是：

```typescript
return Boolean(value)
```

区别非常重要。

| 返回值         | Boolean(value) | isBailed(value) |
| ----------- | -------------- | --------------- |
| `undefined` | false          | false           |
| `null`      | false          | false           |
| `false`     | false          | false           |
| `0`         | false          | true            |
| `''`        | false          | true            |
| `NaN`       | false          | true            |
| `true`      | true           | true            |
| `'result'`  | true           | true            |
| `[]`        | true           | true            |
| `{}`        | true           | true            |

这意味着即使监听器返回数字 `0` 或空字符串，Cordis 也认为它已经提供了一个结果。

#### 13.2 交互式短路判断实验

<figure class="hx"><figcaption>哪些值会短路</figcaption><section data-scenarios="[[&quot;返回 0&quot;,[&quot;A｜0 是有效结果&quot;,&quot;结束｜跳过 B、C&quot;]],[&quot;返回 false&quot;,[&quot;A｜false 表示继续&quot;,&quot;B｜返回明确结果&quot;]],[&quot;返回对象&quot;,[&quot;A｜返回含 allow 为 false 的对象&quot;,&quot;结束｜由调用方处理拒绝&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">返回 0</button><button type="button">返回 false</button><button type="button">返回对象</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

特别注意，在权限审批场景中，如果使用 `bail`，不能直接把 `false` 当作“已经明确拒绝”。

因为 Cordis 将 `false` 解释为继续处理。

应该返回一个明确的对象，例如：

```typescript
{
  allow: false,
  reason: 'Permission denied'
}
```

该对象会被 `isBailed()` 识别为有效结果。

### 14. bail：同步短路

参考实现的真实实现：

```typescript
bail(...args: any[]) {

  for (
    const cb
    of this.dispatch('bail', args)
  ) {

    const result = cb(...args)

    if (isBailed(result)) {

      return result
    }
  }
}
```

一个典型应用是：寻找能够处理某种文件类型的解析器。

```typescript
ctx.on('resolve', input => {

  if (input.endsWith('.json')) {

    return 'JSON parser'
  }
})

ctx.on('resolve', input => {

  if (input.endsWith('.ts')) {

    return 'TypeScript parser'
  }
})
```

执行：

```typescript
ctx.bail('resolve', 'main.ts')
```

第一个监听器返回 `undefined`。

第二个监听器返回 `'TypeScript parser'`。

于是整个事件执行结束。

#### 14.1 bail 的异步陷阱

假设：

```typescript
ctx.on('resolve', async input => {

  return undefined
})
```

虽然 async 函数最终会得到 `undefined`，但直接调用它时，返回的是一个 Promise 对象。

原版 `bail()` 不会等待 Promise。

因此，这个 Promise 本身就可能触发短路。

本课教学实现对此增加了运行时检查：

```typescript
if (isThenable(result)) {

  throw new TypeError(
    'bail requires synchronous listeners; use serial'
  )
}
```

如果监听器需要异步执行，就应该使用 `serial()`。

不过抛出这个错误并不能撤销 async 函数已经开始执行的操作。

### 15. serial：异步短路

参考代码：

```typescript
async serial(...args: any[]) {

  for (
    const cb
    of this.dispatch('serial', args)
  ) {

    const result = await cb(...args)

    if (isBailed(result)) {

      return result
    }
  }
}
```

它与 `bail()` 的核心区别只有一个 `await`。

这个 `await` 却改变了整个执行模型。

<figure class="hx"><figcaption>短路判断时机</figcaption><div class="hx-map"><div><span>bail<small>立即检查返回值</small></span><span>serial<small>等待 Promise 后再判断</small></span></div></div></figure>

只有前一个监听器没有提供有效结果时，才会执行下一个。

典型应用包括异步资源查找、多数据源依次查询、选择第一个可用的处理器。

## 第六部分：五种模式的交互式对照

### 16. Event Bus 执行模拟器

假设存在三个监听器 A、B、C。

A 返回 `undefined`，B 返回 `'B result'`，C 返回 `'C result'`。

对于 waterfall，则假设 A、B、C 均调用 `next()`，每层都添加一对执行记录。

<figure class="hx"><figcaption>五种分发模式</figcaption><section data-scenarios="[[&quot;emit&quot;,[&quot;调用｜A → B → C&quot;,&quot;返回｜void，不等待异步结果&quot;]],[&quot;parallel&quot;,[&quot;启动｜A、B、C&quot;,&quot;完成｜等待异步任务&quot;]],[&quot;serial&quot;,[&quot;等待 A｜undefined，继续&quot;,&quot;等待 B｜B result，停止&quot;]],[&quot;bail&quot;,[&quot;调用 A｜undefined，继续&quot;,&quot;调用 B｜B result，立即停止&quot;]],[&quot;waterfall&quot;,[&quot;进入｜A → B → C&quot;,&quot;终点｜执行核心逻辑&quot;,&quot;返回｜C → B → A&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">emit</button><button type="button">parallel</button><button type="button">serial</button><button type="button">bail</button><button type="button">waterfall</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

建议重点比较 `serial` 和 `waterfall`。

serial 中的监听器只能决定自己是否提供了结果。

waterfall 中的监听器则可以控制下一层何时执行，以及怎样处理下一层返回的结果。

## 第七部分：waterfall 与 Middleware 洋葱模型

### 17. 为什么 waterfall 是最值得学习的事件模式？

因为它是 Cordis 从普通事件总线走向可扩展执行框架的关键。

第四课我们已经手写过 Tool Runtime 的 Middleware。

今天来看 Cordis 是怎样把 Middleware 进一步抽象为一种通用事件机制的。

参考架构：

```typescript
waterfall(...args: any[]) {

  const cbs =
    this.dispatch('waterfall', args)

  const inner =
    args.pop()

  const next = (): any => {

    const cb =
      cbs.shift() ?? inner

    return cb(...args)
  }

  args.push(next)

  return next()
}
```

只有十几行。

但它实际上实现了一个类似 Koa Middleware 的控制流程。

### 17.1 先看最简单的 Middleware

```typescript
function middleware(next: () => string) {

  console.log('before')

  const result = next()

  console.log('after')

  return result
}
```

执行：

```typescript
middleware(() => {

  console.log('core')

  return 'OK'
})
```

输出：

```plaintext
before
core
after
```

这里的 `next` 并不是普通业务数据，而是一个函数，代表剩余的执行过程。

如果有多个这样的 Middleware，就可以形成嵌套。

### 17.2 洋葱模型

进入顺序 A → B → C → Core，返回顺序 Core → C → B → A。

每个 Middleware 都有机会在核心业务执行之前和之后处理信息。

因此它可以完成：

- 请求日志。
- 权限拦截。
- 参数检查。
- 执行耗时统计。
- 错误处理。
- 结果改写。

### 17.3 为什么退出顺序是反过来的？

先看等价的嵌套代码：

```typescript
function A(next: () => string) {

  console.log('A in')

  const result = next()

  console.log('A out')

  return result
}

function B(next: () => string) {

  console.log('B in')

  const result = next()

  console.log('B out')

  return result
}

function core() {

  console.log('core')

  return 'OK'
}

A(() => B(core))
```

输出：

```plaintext
A in
B in
core
B out
A out
```

因为 A 必须等待 B 返回，才能执行自己的后半部分。

异步函数中则可以通过 `await next()` 保持同样的嵌套关系。

### 18. 从零手写 compose()

这是本课最值得亲手实现的一段代码。

```typescript

type Middleware = (
  next: () => string
) => string

function compose(
  middlewares: Middleware[],
  core: () => string
) {

  function dispatch(index: number): string {

    if (index === middlewares.length) {

      return core()
    }

    const middleware =
      middlewares[index]

    const next = () =>
      dispatch(index + 1)

    return middleware(next)
  }

  return dispatch(0)
}

const result = compose([

  next => {

    console.log('A in')

    const result = next()

    console.log('A out')

    return '[' + result + ']'
  },

  next => {

    console.log('B in')

    const result = next()

    console.log('B out')

    return result.toUpperCase()
  }

], () => {

  console.log('core')

  return 'hello'
})

console.log(result)

```

输出：

```plaintext
A in
B in
core
B out
A out
[HELLO]
```

这里体现了两个重要的 JavaScript 知识。

**递归：** `dispatch(index + 1)` 负责执行下一层。

**闭包：** 每个 `next()` 都保存了当前的 index 和后续执行逻辑。

这也是为什么不需要显式维护一棵复杂的 Middleware 调用树。

### 19. waterfall 交互式执行实验

<figure class="hx"><figcaption>事件模式：短路与洋葱</figcaption><div class="hx-map"><div><span>EventBus<small>监听快照</small></span></div><div><span>策略<small>emit / parallel / serial / bail</small></span></div><div><span>waterfall<small>next 包裹默认执行</small></span></div></div><section data-scenarios="[[&quot;serial&quot;, [&quot;步骤 1｜await listener A -&gt; undefined，继续&quot;, &quot;步骤 2｜await B -&gt; false，继续&quot;, &quot;步骤 3｜await C -&gt; 0，短路&quot;, &quot;步骤 4｜D 不执行；0 不表示继续&quot;]], [&quot;waterfall&quot;, [&quot;步骤 1｜trace before&quot;, &quot;步骤 2｜guard before：允许&quot;, &quot;步骤 3｜default execute&quot;, &quot;步骤 4｜guard after&quot;, &quot;步骤 5｜trace after&quot;]], [&quot;parallel&quot;, [&quot;步骤 1｜启动 A、B、C&quot;, &quot;步骤 2｜B reject，A/C 仍完成&quot;, &quot;步骤 3｜allSettled 聚合错误&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">serial</button><button type="button">waterfall</button><button type="button">parallel</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 20. Middleware 的四种典型写法

#### 放行：直接执行后续逻辑

```typescript
ctx.on('tools/execute', (exec, next) => {

  return next()
})
```

#### 拦截：不执行 next()

```typescript
ctx.on('tools/pre-execute', (exec, next) => {

  if (exec.name === 'restricted_tool') {

    return {
      allow: false,

      reason: 'Permission denied'
    }
  }

  return next()
})
```

#### 包装：在前后增加功能

```typescript
ctx.on('tools/execute', async (exec, next) => {

  const start = performance.now()

  try {

    return await next()

  } finally {

    console.log(

      exec.name,

      performance.now() - start
    )
  }
})
```

#### 改写：处理下一层的返回值

```typescript
ctx.on('tools/post-execute',
  async (exec, result, next) => {

    const output = await next()

    return {

      ...output,

      content: output.content.trim()
    }
  }
)
```

你会发现，核心 ToolRuntime 完全不需要知道这些扩展逻辑的存在。

这体现了 Open-Closed Principle（开闭原则）：核心模块提供稳定的扩展点，新功能尽量通过扩展实现，而不是不断修改核心代码。

### 21. waterfall 中最容易出现的三个错误

#### 错误一：忘记 return next()

```typescript
ctx.on('format', (input, next) => {

  next()
})
```

虽然执行了下一层，但当前监听器没有返回结果。

这样可能使整个 waterfall 返回 `undefined`。

应该写成：

```typescript
return next()
```

#### 错误二：异步处理中忘记 await

```typescript
async function middleware(next: () => Promise<string>) {

  console.log('before')

  next()

  console.log('after')
}
```

`after` 可能在下一层真正完成之前就输出。

正确写法：

```typescript
async function middleware(next: () => Promise<string>) {

  console.log('before')

  const result = await next()

  console.log('after')

  return result
}
```

#### 错误三：多次执行 next()

```typescript
ctx.on('tools/execute', async (exec, next) => {

  await next()

  return next()
})
```

这在工具调用场景中尤其危险，因为可能导致实际工具重复执行。

例如重复修改文件、重复发送请求或重复产生外部副作用。

参考实现的简化实现使用共享的 `cbs.shift()`，没有显式禁止多次调用 next。

本课教学实现使用每层独立的 next，并增加单次调用保护：

```typescript
let called = false

const next = () => {

  if (called) {

    throw new Error(
      'next() called more than once'
    )
  }

  called = true

  return invoke(index + 1)
}
```

这个设计与原版并不完全相同，是为避免意外重复执行而做的教学改进。

如果需要模型重试或工具重试，应当设计明确的重试机制，而不是简单反复调用同一个 `next()`。特别是有外部副作用的工具，还需要考虑第五课学习的幂等性问题。

## 第八部分：真实 Agent 中的三阶段 waterfall

### 22. 精读 ToolRuntime.execute()

打开参考实现的 `packages/tools/src/index.ts`。

这是本课最重要的业务层源码。

<figure class="hx"><figcaption>运行时的扩展点</figcaption><div class="hx-map"><div><span>AgentLoop<small>请求工具</small></span></div><div><span>pre-execute<small>权限检查</small></span></div><div><span>execute<small>中间件包裹实际调用</small></span></div><div><span>post-execute<small>结果与审计</small></span></div></div></figure>

#### 22.1 第一阶段：tools/pre-execute

参考代码：

```typescript
const decision = await this.ctx.waterfall(

  'tools/pre-execute',

  exec,

  async () => ({
    allow: true
  })
)
```

默认情况下允许执行。

其他插件可以注册 Middleware 改变决策。

例如：

```typescript
app.plugin({

  name: 'guard',

  apply(ctx) {

    ctx.on(
      'tools/pre-execute',

      (exec, next) => {

        if (exec.name === 'get_time') {

          return {

            allow: false,

            reason: '演示拦截'
          }
        }

        return next()
      }
    )
  }
})
```

不需要修改 ToolRuntime。

#### 22.2 第二阶段：tools/execute

真实代码的核心逻辑：

```typescript
result = await this.ctx.waterfall(

  'tools/execute',

  exec,

  async () => {

    const tool =
      this.tools.get(exec.name)

    if (!tool) {

      return {

        content: `没有这个工具：${exec.name}`,

        isError: true
      }
    }

    try {

      return {

        content: await tool.execute(
          exec.args,
          exec
        )
      }

    } catch (error: any) {

      return {

        content: `工具出错：${error.message}`,

        isError: true
      }
    }
  }
)
```

这个扩展点允许其他插件包装实际工具执行。

例如增加监控、资源限制或安全检查。

需要注意，默认实现中的 `try/catch` 主要捕获工具本身的执行异常，不保证捕获所有外层 Middleware 的异常。

#### 22.3 第三阶段：tools/post-execute

```typescript
result = await this.ctx.waterfall(

  'tools/post-execute',

  exec,

  result,

  async () => result
)
```

适合处理执行结果。

例如第六课学习的工具结果截断、格式转换和敏感信息脱敏，可以根据具体架构接入这里或独立的 Context Builder。

#### 22.4 最后广播执行结果

```typescript
this.ctx.emit(

  'tools/result',

  exec,

  result
)

return result
```

注意这里使用的是 `emit()`，而不是 `waterfall()`。

因为这一步主要用于通知其他观察者，监听器的普通返回值不会替换最终 ToolResult。

### 23. 实际运行 ToolRuntime 插件扩展实验

本课下载项目中的 `events-demo.ts` 已经实现了三个扩展插件。

| 插件         | 注册内容                        |
| ---------- | --------------------------- |
| `guard`    | 在 pre-execute 阶段拒绝 get_time |
| `trace`    | 在 execute 阶段记录执行前后状态        |
| `audit` 逻辑 | 在 post-execute 阶段增加结果标记     |

运行：

```bash
npm run demo
```

实际获得的主要输出：

```plaintext
--- guard installed ---

result get_time {
  content: '[audit] DENIED: demo policy',
  isError: true
}

guard: active -> unloading
guard: unloading -> disposed

--- guard removed ---

before get_time
after get_time

result get_time {
  content: '[audit] 12:00:00 (mock)'
}
```

重点观察：Guard 拦截工具时，实际工具没有执行，但 post-execute 和 tools/result 仍然可以处理拒绝结果。

当卸载 Guard 插件以后：

```typescript
await guard.dispose()
```

Guard 的监听器自动移除。

同一个 ToolRuntime 随即恢复默认执行行为。

#### 23.1 交互式插件扩展实验

<figure class="hx"><figcaption>Guard 和 Trace 的中间件顺序</figcaption><div class="hx-map"><div><span>pre-execute<small>Guard 判断</small></span></div><div><span>拒绝<small>直接构造错误</small></span><span>允许<small>Trace 包裹 execute</small></span></div><div><span>post-execute<small>统一添加审计前缀</small></span></div><div><span>tools/result<small>通知订阅者</small></span></div></div><section data-scenarios="[[&quot;安装 Guard&quot;, [&quot;pre｜get_time 被 demo policy 拒绝。&quot;, &quot;execute｜跳过工具与 Trace。&quot;, &quot;post｜附加 [audit]。&quot;, &quot;result｜[audit] DENIED: demo policy&quot;]], [&quot;移除 Guard&quot;, [&quot;pre｜默认允许。&quot;, &quot;Trace｜before get_time&quot;, &quot;工具｜返回 12:00:00 (mock)。&quot;, &quot;Trace｜after get_time&quot;, &quot;post｜添加前缀。&quot;, &quot;result｜[audit] 12:00:00 (mock)&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">安装 Guard</button><button type="button">移除 Guard</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这正是 Cordis 插件架构的魅力所在：核心功能提供稳定的事件扩展点，其他模块可以独立参与这些执行流程。

不过，生产级安全控制不应该完全依赖任意可卸载的 Middleware。如果 Guard 消失就自动允许敏感操作，可能形成安全缺口。真正的工具授权需要不可绕过的运行时检查。

## 第九部分：插件卸载与监听器自动清理

### 24. 为什么普通 EventEmitter 还不够？

假设我们使用一个全局事件总线：

```typescript
bus.on('agent/request', listener)
```

当插件卸载时，如果忘记：

```typescript
bus.off('agent/request', listener)
```

监听函数仍然可能存在。

多次安装、卸载插件之后，可能发生：

```plaintext
第一次安装：1 个监听器

卸载但忘记注销：1 个监听器

第二次安装：2 个监听器

第三次安装：3 个监听器
```

最终同一事件被处理多次，甚至造成内存泄漏。

Cordis 解决这个问题的方法，就是将监听器注册到 Fiber 的资源清单中。

1. 插件通过 `ctx.on()` 注册监听器。
2. Context 把所属实例传给事件服务。
3. Fiber 通过 effect 保存注销函数。
4. 插件卸载时执行清理，监听器随之移除。

### 24.1 真实 Context.on()

```typescript
on(
  name: string,

  listener: (...args: any[]) => any,

  options?: boolean | EventOptions
) {

  return this.events.on(

    this,

    name,

    listener,

    options
  )
}
```

这里最重要的是传入的第一个参数：

```typescript
this
```

它不是根 Context，而是调用 `ctx.on()` 的子 Context。

这和第七课学习的原型链、Proxy receiver 完全联系起来了。

### 24.2 真实 Fiber.effect()

原版 Fiber 会将 Effect 对应的 dispose 函数登记到 `_disposables`。

插件进入卸载流程时，会执行这些清理函数。

所以：

```typescript
ctx.on('greet', listener)
```

与：

```typescript
ctx.provide('llm', service)
```

以及：

```typescript
ctx.plugin(childPlugin)
```

虽然是三种不同的框架功能，但它们在资源归属层面遵循同一种思想。

**每一次注册，都应有与之对应的注销操作；每一项资源，都应属于某个 Fiber。**

### 25. 依赖热插拔时的监听器生命周期

现在把第八课与第九课真正串联起来。

```typescript
const consumer = {

  inject: ['cache'],

  apply(ctx: Context) {

    ctx.on('greet', () => {

      console.log(ctx.cache)
    })
  }
}
```

假设 cache 服务发生替换。

<figure class="hx"><figcaption>重载后的监听器</figcaption><section data-scenarios="[[&quot;替换缓存&quot;,[&quot;激活 A｜注册监听器 A&quot;,&quot;卸载｜注销旧监听器&quot;,&quot;激活 B｜注册 B&quot;,&quot;触发｜只有 B 收到通知&quot;]],[&quot;忘记清理&quot;,[&quot;激活 A｜注册 A&quot;,&quot;激活 B｜A 仍在&quot;,&quot;触发｜出现重复处理&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">替换缓存</button><button type="button">忘记清理</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这里需要区分注销监听器和取消正在执行的任务。

`off()` 可以防止未来的事件分发再次选择该监听器，但不能自动取消已经运行中的 Promise。

已经被当前 dispatch 快照捕获的监听器，也可能继续执行。

如果需要取消正在执行的网络请求、模型生成或工具操作，还需要 AbortSignal 等协作取消机制。这是第十一课的重点内容。

## 第十部分：internal/\* 与可观测性

### 26. 框架如何观察自己？

参考实现的 `dispatch()` 中有这样一段代码：

```typescript
if (!name.startsWith('internal/')) {

  this.emit(

    'internal/dispatch',

    type,

    name,

    args,

    thisArg
  )
}
```

这意味着每次触发普通业务事件时，框架还会额外产生一个内部事件。

例如：

```typescript
ctx.emit('agent/text-delta', session, text)
```

会产生相应的：

```plaintext
internal/dispatch
  mode: emit
  name: agent/text-delta
  args: [session, text]
```

因此可以编写一个统一的事件追踪插件。

```typescript
app.plugin({

  name: 'event-tracer',

  apply(ctx) {

    ctx.on(

      'internal/dispatch',

      (mode, name) => {

        console.log(

          `[${mode}] ${name}`
        )
      }
    )
  }
})
```

不需要修改 AgentLoop、LLM Adapter 或 ToolRuntime。

### 26.1 为什么跳过 internal/\*？

如果没有：

```typescript
!name.startsWith('internal/')
```

那么触发 `internal/dispatch` 自身也会继续产生 `internal/dispatch`。

```plaintext
业务事件
  ↓
internal/dispatch
  ↓
internal/dispatch
  ↓
internal/dispatch
  ↓
...
```

最终可能导致无限递归和调用栈溢出。

所以框架内部事件必须避免这种自观察递归。

### 26.2 参考实现的四种内部事件

| 事件                  | 作用            |
| ------------------- | ------------- |
| `internal/dispatch` | 观察业务事件的分发     |
| `internal/plugin`   | 观察插件挂载与卸载     |
| `internal/status`   | 观察 Fiber 状态变化 |
| `internal/service`  | 观察服务变化        |

本课在第八课教学框架中增加了相应的内部事件报告。

例如：

```typescript
app.on('internal/status', (fiber, old) => {

  console.log(

    fiber.name,

    old,

    '->',

    fiber.state
  )
})
```

实际演示日志：

```plaintext
EventToolRuntime: pending -> loading
EventToolRuntime: loading -> active

time: pending -> loading
time: loading -> active

guard: pending -> loading
guard: loading -> active
```

这就是构建 Harness 调试面板的一种基础机制。

但要注意，事件中可能包含用户输入、工具参数、模型输出甚至凭据。生产环境的 tracing 不应该直接记录所有原始参数，应考虑脱敏和日志访问权限。

## 第十一部分：从零实现完整 Event Bus

### 27. 在第八课基础上新增哪些模块？

<figure class="hx"><figcaption>服务、事件和实例的分工</figcaption><div class="hx-map"><div><span>Context<small>统一暴露事件接口</small></span></div><div><span>ServiceContainer<small>依赖协调</small></span><span>EventBus<small>事件分发</small></span></div><div><span>Fiber<small>管理服务、监听器和其他资源</small></span></div></div></figure>

下面按照下载源码中的实际实现逐步讲解。为方便阅读，部分代码片段省略了泛型声明或诊断逻辑，完整版本在项目中。

### 28. 实现 Hook Registry

对应 `events.ts`。

```typescript
type Hook = {

  ctx: Context

  callback: (...args: any[]) => any
}
```

事件登记表：

```typescript
export class EventBus {

  private hooks =
    new Map<string, Hook[]>()

  // ...
}
```

与参考实现一样，我们保存事件监听器及所属 Context。

本课使用 Map，而不是无原型对象。

### 29. 实现 on() 和 off()

教学源码的核心：

```typescript
const hook = {
  ctx,
  callback
}

const list =
  this.hooks.get(name) ?? []

const off = () => {

  const index = list.indexOf(hook)

  if (index >= 0) {

    list.splice(index, 1)
  }

  if (

    !list.length &&

    this.hooks.get(name) === list

  ) {

    this.hooks.delete(name)
  }
}
```

再将注册行为交给 Effect：

```typescript
ctx.effect(() => {

  this.hooks.set(name, list)

  if (prepend) {

    list.unshift(hook)

  } else {

    list.push(hook)
  }

  return off
})

return off
```

这里做了一项与原版不同的改进。

参考实现原版按照 callback 引用查找需要注销的监听器。

而本课按照 Hook 对象身份查找。

为什么？

假设两个插件注册了同一个函数。

```typescript
const listener = () => {

  console.log('hello')
}

const offA = ctxA.on('greet', listener)

const offB = ctxB.on('greet', listener)
```

虽然 callback 相同，但它们是两次不同的注册行为。

<figure class="hx"><figcaption>同一个回调的两份注册</figcaption><div class="hx-map"><div><span>Hook A<small>Fiber A</small></span><span>Hook B<small>Fiber B</small></span></div><div><span>同一 callback</span></div></div></figure>

注销 Hook B 时，不应该误删属于 Fiber A 的 Hook。

按注册对象身份注销，能够更准确地保护插件之间的资源归属。

这一边界已通过本课自动化测试验证。

### 30. 实现 Listener Snapshot

本课 `dispatch()` 的核心：

```typescript
const callbacks =

  (this.hooks.get(name) ?? [])

    .map(hook =>

      hook.callback.bind(thisArg)
    )
```

为什么需要创建新的 callback 数组？

考虑下面的场景：

```typescript
app.on('greet', () => {

  offB()
})

const offB = app.on('greet', () => {

  console.log('B')
})
```

触发事件时，Listener A 注销了 Listener B。

如果直接遍历原始监听器数组，可能会因为数组变化导致不可预期的遍历行为。

采用 Snapshot 后，本次事件按照已经捕获的监听器列表执行，监听器新增或注销影响后续事件。

这是 Event Bus 中常见的一种明确语义。

它与第八课的服务快照有相似之处：都是为了让某一次执行过程不直接依赖不断变化的全局登记结构。

### 31. 实现五种事件模式

下面是教学实现的主要逻辑。

#### emit

```typescript
emit(...raw) {

  const { callbacks, args } =
    this.dispatch('emit', raw)

  for (const cb of callbacks) {

    const result = cb(...args)

    if (isThenable(result)) {

      void Promise.resolve(result)
        .catch(error => {

          this.detachedErrors.push(error)
        })
    }
  }
}
```

这里没有等待异步监听器，但是会收集脱离主执行流程的 Promise rejection。

这是本课额外增加的诊断机制，避免普通 async 监听器失败后完全没有错误记录。

#### parallel

```typescript
async parallel(...raw) {

  const { callbacks, args } =
    this.dispatch('parallel', raw)

  const results =
    await Promise.allSettled(

      callbacks.map(async cb =>

        cb(...args)
      )
    )

  const errors = results.flatMap(r =>

    r.status === 'rejected'

      ? [r.reason]

      : []
  )

  if (errors.length) {

    throw new AggregateError(errors)
  }
}
```

#### serial

```typescript
async serial(...raw) {

  const { callbacks, args } =
    this.dispatch('serial', raw)

  for (const cb of callbacks) {

    const result = await cb(...args)

    if (isBailed(result)) {

      return result
    }
  }
}
```

#### bail

```typescript
bail(...raw) {

  const { callbacks, args } =
    this.dispatch('bail', raw)

  for (const cb of callbacks) {

    const result = cb(...args)

    // 完整源码还会检查 PromiseLike

    if (isBailed(result)) {

      return result
    }
  }
}
```

这四种模式的核心都非常简单。

区别只是使用怎样的循环、是否等待异步结果，以及是否根据返回值提前停止。

### 32. 实现完整 waterfall

这是本课教学源码中最重要的算法之一。

```typescript
waterfall(...raw: unknown[]): unknown {

  const { callbacks, args, thisArg } =

    this.dispatch('waterfall', raw)

  const inner = args.pop()

  if (typeof inner !== 'function') {

    throw new TypeError(
      'missing waterfall default'
    )
  }

  const invoke = (i: number): unknown => {

    if (i === callbacks.length) {

      return Reflect.apply(
        inner,
        thisArg,
        args
      )
    }

    let called = false

    const next = () => {

      if (called) {

        throw new Error(
          'next() called more than once'
        )
      }

      called = true

      return invoke(i + 1)
    }

    return callbacks[i](
      ...args,
      next
    )
  }

  return invoke(0)
}
```

这里没有将 waterfall 本身声明为 `async`。

为什么？

因为我们希望同时支持：

```typescript
const result = app.waterfall(...)
```

以及：

```typescript
const result = await app.waterfall(...)
```

如果所有 Middleware 都是同步函数，就可以直接返回同步结果。

如果其中的实现返回 Promise，也可以通过 Promise 传递异步结果。

这在框架中很有价值，因为并不是所有扩展点都需要异步化。

## 第十二部分：TypeScript 类型化事件系统

### 33. 为什么需要 Event Type Map？

参考实现的简化 Context 接口允许：

```typescript
ctx.emit(...args: any[])
```

这种设计非常灵活，但 TypeScript 无法提前检查很多参数错误。

例如：

```typescript
ctx.emit(
  'agent/text-delta',

  123
)
```

这个事件可能应该接收 Session 和文本，但是代码只传入一个数字。

第七、八课已经学习了 Module Augmentation 和 Indexed Access Types。

本课将这些知识应用到事件系统。

#### 33.1 定义事件接口

```typescript
export interface Events {

  'agent/text-delta'(

    sessionId: string,

    text: string

  ): void

  'tools/result'(

    exec: ToolExecution,

    result: ToolResult

  ): void
}
```

在 TypeScript 中，interface 可以使用这种方式定义函数签名。

#### 33.2 keyof Events

```typescript
type EventName =
  keyof Events & string
```

结果类似：

```typescript
type EventName =

  | 'agent/text-delta'

  | 'tools/result'
```

#### 33.3 Parameters 与 ReturnType

```typescript
type Args = Parameters<

  Events['agent/text-delta']

>
```

结果：

```typescript
type Args = [

  sessionId: string,

  text: string
]
```

而：

```typescript
type Result = ReturnType<

  Events['tools/result']

>
```

结果为：

```typescript
void
```

这两个内置类型工具非常适合实现类型化 EventBus。

### 33.4 交互式 TypeScript 类型推导

<figure class="hx"><figcaption>从事件名推导参数</figcaption><section data-scenarios="[[&quot;文本&quot;,[&quot;名称｜agent 文本事件&quot;,&quot;参数｜文本增量&quot;,&quot;返回｜void&quot;]],[&quot;审批&quot;,[&quot;名称｜工具执行前事件&quot;,&quot;参数｜工具调用对象&quot;,&quot;返回｜审批决定或继续&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">文本</button><button type="button">审批</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 34. 实现类型安全的 emit()

最简单的类型设计：

```typescript
emit<K extends keyof Events>(

  name: K,

  ...args: Parameters<Events[K]>

) {
  // ...
}
```

这样：

```typescript
app.emit(

  'agent/text-delta',

  'session-1',

  '你好'
)
```

可以通过类型检查。

但是：

```typescript
app.emit(
  'agent/text-delta',
  123,
  '你好'
)
```

应该被 TypeScript 拒绝。

本课同时支持 Cordis 的 thisArg 调用方式，因此完整类型更加复杂：

```typescript
export type CallArgs<K extends EventName> = {

  [P in K]:

    | [
        name: P,
        ...args: EventArgs<P>
      ]

    | [
        thisArg: ThisArg,
        name: P,
        ...args: EventArgs<P>
      ]

}[K]
```

这是一个非常实用的 Mapped Type（映射类型）与 Union Type 组合。

它能够保留事件名称和对应参数之间的关联。

如果简单地将所有事件名称和参数类型组成两个独立的联合类型，TypeScript 可能错误接受某些缺失参数的调用。

使用按事件名称映射的元组联合后，这个问题得到了修正。

### 35. 为什么将普通事件与 Middleware 类型分开？

普通事件：

```typescript
interface Events {

  'tools/result'(

    exec: ToolExecution,

    result: ToolResult

  ): void
}
```

Middleware：

```typescript
interface MiddlewareEvents {

  'tools/pre-execute'(

    exec: ToolExecution,

    next: () => MaybePromise<Decision>

  ): MaybePromise<Decision>
}
```

两者有不同的参数约束。

Middleware 最后一个参数必须是 next，而触发 waterfall 时最后一个参数则是默认实现。

所以本课增加了一个 TypeScript 类型工具：

```typescript
type TailArgs<T extends unknown[]> =

  T extends [...infer A, unknown]

    ? A

    : never
```

这个类型利用 Variadic Tuple Types（可变长度元组）和 `infer`，移除最后一个参数。

例如：

```typescript
type Args = TailArgs<[

  ToolExecution,

  () => Promise<ToolResult>

]>
```

得到：

```typescript
[ToolExecution]
```

这使我们可以从监听器类型中自动推导 waterfall 所需的业务参数。

### 36. Module Augmentation：每个插件扩展自己的事件

本课 `tool-runtime.ts`：

```typescript
declare module './events.ts' {

  interface Events {

    'tools/change'(): void

    'tools/result'(

      exec: ToolExecution,

      result: ToolResult

    ): void
  }

  interface MiddlewareEvents {

    'tools/pre-execute'(

      exec: ToolExecution,

      next: () => MaybePromise<Decision>

    ): MaybePromise<Decision>
  }
}
```

现在 ToolRuntime 模块可以定义自己的事件协议，而不需要修改框架核心 `events.ts`。

其他模块也可以独立扩展：

```typescript
declare module './events.ts' {

  interface Events {

    'session/saved'(

      sessionId: string,

      eventCount: number

    ): void
  }
}
```

这与第八课扩展 Service 类型是完全相同的设计思想。

- LLM · llm/
- Tools · tools/
- Session · session/
- 合并后的 Events Interface · 框架不需要提前知道所有业务模块的事件类型

特别注意：类型声明只在编译期生效。

它不会自动注册监听器，也不会在运行时校验外部传入的数据。

## 第十三部分：理解 Cordis 的整体扩展哲学

### 37. 将前九课的知识串联起来

现在我们已经学完 Cordis 的三个核心组成部分。

### Cordis 的三种核心关系

**① Plugin Tree · 归属关系**

第七课：谁安装了谁？谁负责资源释放？

**② Service Graph · 依赖关系**

第八课：谁需要谁的能力？谁需要随服务变化重新加载？

**③ Event Graph · 协作关系**

第九课：谁需要观察或参与某个业务执行流程？

一个插件可以同时存在于这三种关系中。

例如 Permission Guard：

```typescript
app.plugin({

  name: 'guard',

  inject: ['permissions'],

  apply(ctx) {

    ctx.on(
      'tools/pre-execute',
      handler
    )
  }
})
```

它在 Plugin Tree 中属于 Root。

它在 Service Graph 中依赖 permissions。

它在 Event Graph 中参与工具审批流程。

三种关系并不相同，但最终由同一个 Fiber 管理生命周期。

### 38. 为什么 DeepSeek Harness 采用 Cordis 很有价值？

假设你要给一个 Agent 增加十种新功能。

| 功能            | 可以选择的扩展点                           |
| ------------- | ---------------------------------- |
| 模型请求日志        | `internal/dispatch` 或 `llm/stream` |
| 工具权限审批        | `tools/pre-execute`                |
| 工具耗时统计        | `tools/execute`                    |
| 工具结果转换        | `tools/post-execute`               |
| Agent 流式 UI   | `agent/text-delta`                 |
| Agent 状态显示    | `agent/status`                     |
| 会话记录扩展        | `session/event`                    |
| 插件调试面板        | `internal/status`                  |
| 服务变化监控        | `internal/service`                 |
| 模型 Adapter 管理 | LlmRuntime Service                 |

这里的前提是原有核心模块已经暴露相应的扩展点。

如果没有扩展点，就仍然可能需要修改核心代码。

Cordis 的价值并不是让 Agent Loop 本身变得更加聪明，而是让复杂 Agent 应用中的能力能够以相对独立的插件形式进行组合、替换、协调和扩展。

这也是将来你对比 Cordis Agent 和其他 Agent Harness 时，值得关注的一个核心维度。

## 第十四部分：自动化测试

### 39. 本课实际测试结果

共 48 项测试，包括第 8 课的 25 项回归测试，以及事件分发、短路、中间件和监听器清理。

运行：

```bash
npm test
```

实际测试摘要：

```plaintext
tests 48
pass 48
fail 0
cancelled 0
skipped 0
```

### 39.1 最值得研究的测试：插件依赖热插拔

```typescript
const consumer = app.plugin({

  inject: ['cache'],

  apply(ctx) {

    ctx.on('greet', () => {

      seen.push(ctx.cache)
    })
  }
})
```

安装第一个 Provider：

```typescript
const a = app.plugin(ctx => {

  ctx.provide('cache', 'A')
})

await app.flush()

app.emit('greet', 'hello')
```

此时：

```typescript
assert.deepEqual(seen, ['A'])
```

卸载 Provider：

```typescript
await a.dispose()

assert.equal(
  consumer.state,
  'pending'
)

assert.equal(
  app.events.count('greet'),
  0
)
```

安装新的 Provider：

```typescript
app.plugin(ctx => {

  ctx.provide('cache', 'B')
})

await app.flush()

app.emit('greet', 'hello')
```

最终：

```typescript
assert.deepEqual(seen, ['A', 'B'])

assert.equal(
  app.events.count('greet'),
  1
)
```

这个测试同时验证了第七、八、九课的核心机制：

Context、Plugin、Fiber、DI、Service Snapshot、Effect 和 Event Bus。

### 40. 与参考实现原版实现对照

| 参考实现原版           | 第九课教学实现                     |
| -------------------- | --------------------------- |
| `EventsService`      | `EventBus`                  |
| `_hooks` 无原型对象       | `Map<string, Hook[]>`       |
| `ctx.on()`           | 支持                          |
| `prepend`            | 支持                          |
| `thisArg`            | 支持                          |
| `emit`               | 支持，额外记录异步错误                 |
| `parallel`           | allSettled + AggregateError |
| `serial`             | 支持                          |
| `bail`               | 支持，拒绝异步返回值                  |
| `waterfall`          | 递归 invoke + 单次 next         |
| 按 callback 注销        | 按 Hook 注册身份注销               |
| `ctx.fiber.effect()` | 复用第八课 Effect                |
| `internal/*`         | 支持教学版诊断事件                   |
| Module Augmentation  | 普通事件与 Middleware 分离类型化      |

本课并不是原版 Cordis 的逐行为兼容替代品，而是在保留其主要架构思想的基础上，增加了便于理解和测试的约束。

## 本课小结

先确定发布者需要通知、等待、短路还是包裹执行，再选择对应的分发方法。监听器应跟随所属插件卸载。相同的回调可以有不同的注册身份。
