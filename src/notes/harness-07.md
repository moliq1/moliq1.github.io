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

[MoliDSH 第 07 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-07) · [下载源码 ZIP](/examples/harness-07.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-07/README.md)

阅读顺序：[`context.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-07/context.ts) · [`registry.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-07/registry.ts) · [`fiber.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-07/fiber.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-07`，或在仓库中进入 `lessons/lesson-07`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

前六课，我们一直在学习 Agent 的业务层：Agent Loop、LLM Adapter、Tool Runtime、Session 和 Context Engineering。

从第七课开始，我们正式进入 **Framework 层**。

之前我们手写的 Agent，需要主动创建模块、传递依赖、管理各个模块的初始化和清理。但是在参考实现中，组装整个 Agent 只需要类似下面的代码：

```typescript
const app = new Context()

app.plugin(LlmRuntime)
app.plugin(SessionStore)
app.plugin(ToolRuntime)
app.plugin(SystemPrompt)
app.plugin(AgentLoop)
```

为什么调用几次 `plugin()`，框架就能够管理整个 Agent？

答案就藏在 Cordis 的 Context、Registry、Fiber 和 ReflectService 中。

这一课不涉及大模型推理，主要研究 JavaScript 和 TypeScript 的底层对象机制，以及现代插件框架的设计思想。

## 1. 本课知识地图

<figure class="hx"><figcaption>应用与插件框架</figcaption><div class="hx-map"><div><span>应用<small>模型、工具、会话和 Agent</small></span></div><div><span>Cordis<small>统一的 Context 入口</small></span></div><div><span>Registry<small>管理插件</small></span><span>Fiber<small>管理实例</small></span><span>Reflect<small>解析服务</small></span></div></div></figure>

学完这一课，你应该能够独立解释：

- 为什么每个插件都需要一个自己的 Context？
- 为什么 Cordis 使用 `Object.create()` 而不是复制整个对象？
- `ctx.llm` 这种看似普通的属性访问，为什么能连接到动态注册的服务？
- 函数、class、带 `apply()` 的对象，如何统一成插件？
- 一个插件被安装三次，Registry 中到底有几个对象？
- 父插件卸载时，子插件为什么能够自动卸载？

## 第一部分：参考架构

### 2. 本课源码阅读路线

| 源码                                                                                                                | 核心职责          | 学习优先级 |
| ----------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| `context.ts`   | Context 创建与继承 | 本课重点  |
| `registry.ts` | 插件身份与实例注册     | 本课重点  |
| `reflect.ts`   | Proxy 与服务访问   | 本课入门  |
| `fiber.ts`       | 插件实例及生命周期     | 本课入门  |
| `service.ts`   | 服务基类          | 第八课重点 |

这里所说的参考代码指参考实现仓库中的迷你 Cordis 实现，不是未经验证的完整 DeepSeek Harness 私有实现。

### 3. Context 到底是什么？

先看真实的 `context.ts` 构造函数：

```typescript
constructor() {

  const self = new Proxy<this>(
    this,
    ReflectService.handler
  )

  this.root = self

  this.logger = createLogger()

  this.fiber = new Fiber(
    self,
    {},
    Object.create(null),
    null
  )

  this.reflect = new ReflectService(self)

  this.registry = new RegistryService()

  this.events = new EventsService()

  return self
}
```

这段代码可以说是整个参考实现框架层的入口。

- new Context() · 创建 Context 实例
- Proxy(Context) · 拦截和处理属性访问
- RegistryService 管理插件登记表。
- ReflectService 管理服务登记表。
- EventsService 分发事件。
- Logger 记录日志。
- 根 Fiber 的 UID 为 0，初始状态为 ACTIVE。

Context 可以理解为插件与整个框架交互的入口。

插件不需要分别拿到 Registry、Event Bus、Service Container 和资源管理器，只需要拿到一个 `ctx`。

```typescript
ctx.plugin(...)
ctx.provide(...)
ctx.inject(...)
ctx.on(...)
ctx.emit(...)
ctx.effect(...)
```

这些方法表面上属于 Context，实际上会将工作委托给对应的内部模块。

例如：

```typescript
plugin(plugin: Plugin, config?: any) {
  return this.registry.plugin(
    this,
    plugin,
    config
  )
}
```

这里的 Context 本身并不负责实现插件加载逻辑，而是将其交给 Registry。

这种对外提供统一入口、对内协调多个子系统的设计，也具有 Facade Pattern（外观模式）的特点。

## 第二部分：本课完整实战源码

### 4. 手写 Mini Cordis

本课项目结构：

```plaintext
harness-07/
├── experiments.ts       # JavaScript 原型链与 Proxy 实验
├── types.ts             # Plugin 类型定义
├── context.ts           # 根 Context、子 Context、Proxy
├── registry.ts          # Plugin Registry
├── fiber.ts             # 简化的插件实例生命周期
├── index.ts             # 框架统一入口
├── demo.ts              # 插件树与动态卸载演示
├── test.ts              # 21 项自动化测试
├── type-experiments.ts  # TypeScript 编译期类型实验
├── package.json
├── tsconfig.json
└── README.md
```

解压后使用 VS Code 打开。

```bash
# JavaScript 底层机制实验
npm run experiments

# Mini Cordis 综合演示
npm run demo

# 自动化测试
npm test

# 安装开发依赖并检查类型
npm install
npm run check
```

推荐使用 Node.js 22.18 或以上版本。本课实际使用 Node.js 22.16.0 的 `--experimental-strip-types` 参数和 TypeScript 5.8.3 完成验证。

本课没有第三方运行时依赖，也不需要 Ollama 或 API Key。

## 第三部分：JavaScript 原型链

### 5. 为什么学习 Cordis 必须理解原型链？

如果你熟悉 Python 的 class，可能会习惯这样理解继承：

```typescript
class Parent {
  hello() {
    console.log('Hello')
  }
}

class Child extends Parent {}
```

但 JavaScript 还有一种非常重要的继承形式：**对象直接继承另一个对象。**

不需要为每个子对象定义新的 class。

这正是 Cordis 创建子 Context 的基础。

### 5.1 从一个最简单的对象开始

```javascript

const parent = {
  name: 'Parent',

  greet() {
    return `Hello, ${this.name}`
  }
}

const child = Object.create(parent)

child.name = 'Child'

console.log(child.name)
console.log(child.greet())

console.log(
  Object.getPrototypeOf(child) === parent
)

console.log(
  Object.hasOwn(child, 'greet')
)

```

输出：

```plaintext
Child
Hello, Child
true
false
```

这里最重要的是最后一个 `false`。

`child` 可以调用 `greet()`，但是它自己并没有这个方法。

那么 JavaScript 是如何找到它的？

<figure class="hx"><figcaption>原型链</figcaption><div class="hx-map"><div><span>child<small>先查自有属性</small></span></div><div><span>parent<small>查找继承属性</small></span></div><div><span>Object.prototype</span></div><div><span>null<small>查找结束</small></span></div></div></figure>

当访问：

```typescript
child.greet
```

JavaScript 会先检查 child 自己有没有这个属性。

如果没有，就沿着 `[[Prototype]]` 查找 parent。

一直查找到对应属性，或者到达 `null`。

这就是 Prototype Chain（原型链）。

### 5.2 交互式原型链查找实验

<figure class="hx"><figcaption>读取 child 的属性</figcaption><section data-scenarios="[[&quot;自有属性&quot;,[&quot;child｜命中 name&quot;,&quot;结果｜不再向上查找&quot;]],[&quot;继承属性&quot;,[&quot;child｜未命中&quot;,&quot;parent｜找到继承属性&quot;]],[&quot;不存在&quot;,[&quot;child｜未命中&quot;,&quot;parent｜未命中&quot;,&quot;Object.prototype｜未命中&quot;,&quot;null｜返回 undefined&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">自有属性</button><button type="button">继承属性</button><button type="button">不存在</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

建议你分别尝试 `name`、`greet` 和 `toString`。

这能够帮助你理解：对象可以访问一个属性，不代表这个属性属于它自己。

### 6. prototype 与 `[[Prototype]]` 的区别

这两个概念非常容易混淆。

```typescript
class Context {
  plugin() {}
}

const app = new Context()
```

此时：

```typescript
Object.getPrototypeOf(app)
  === Context.prototype

// true
```

<figure class="hx"><figcaption>实例与原型</figcaption><div class="hx-map"><div><span>Context 实例<small>内部原型指向 Context.prototype</small></span></div><div><span>Context.prototype<small>共享方法</small></span></div><div><span>Object.prototype</span></div></div></figure>

| 概念                           | 含义                     |
| ---------------------------- | ---------------------- |
| `Context.prototype`          | 构造函数上的普通属性，用作实例的原型     |
| `Object.getPrototypeOf(app)` | 获取 app 实际继承的原型对象       |
| `[[Prototype]]`              | JavaScript 对象内部的原型关联   |
| `__proto__`                  | 历史遗留的原型访问器，不建议作为主要 API |

当 Cordis 执行：

```typescript
const child = Object.create(app)
```

它建立的是：

```plaintext
child
  ↓
app
  ↓
Context.prototype
  ↓
Object.prototype
  ↓
null
```

因此 child 不仅可以访问 app 的属性，还可以通过原型链访问 Context 的所有方法。

### 6.1 `instanceof` 又是如何工作的？

```typescript
const app = new Context()

const child = Object.create(app)

console.log(child instanceof Context)
```

通常会输出：

```plaintext
true
```

因为默认的 `instanceof` 判断会检查 `Context.prototype` 是否存在于 child 的原型链上。

即使 child 没有直接通过 `new Context()` 创建，它仍然可以是 Context 的实例类型。

## 第四部分：Object.create 与 Context.extend

### 7. Object.create() 和对象复制有什么区别？

假设我们希望让多个插件共享一个全局 Registry，同时又拥有自己的 Fiber。

有三种实现思路。

```typescript
const child1 = { ...parent }

const child2 = Object.assign({}, parent)

const child3 = Object.create(parent)
```

前两种属于浅复制，第三种建立原型关系。

**对象浅复制**

复制当时的可枚举自有属性。不会持续继承父对象的新属性。

**原型继承**

子对象只保存自己的属性，其余属性可以动态向父对象查找。

### 7.1 交互式继承实验

<figure class="hx"><figcaption>继承与复制</figcaption><section data-scenarios="[[&quot;Object.create&quot;,[&quot;创建｜子对象通过原型读取 version = 1&quot;,&quot;修改父对象｜version = 2&quot;,&quot;读取｜子对象得到 2&quot;]],[&quot;展开复制&quot;,[&quot;创建｜复制 version = 1&quot;,&quot;修改父对象｜version = 2&quot;,&quot;读取｜副本仍为 1&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">Object.create</button><button type="button">展开复制</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

重点观察两个现象。

父对象的属性发生改变时，原型继承的子对象可以看到变化。

但是，如果子对象定义了自己的同名属性，就会优先使用自己的属性。

这叫 Property Shadowing（属性遮蔽）。

### 7.2 为什么共享对象还需要特别小心？

运行下面的实验：

```javascript

const parent = {
  name: 'root',

  registry: {
    count: 0
  }
}

const a = Object.create(parent)
const b = Object.create(parent)

a.name = 'Plugin A'
b.name = 'Plugin B'

a.registry.count++

console.log(parent.name)
console.log(a.name)
console.log(b.name)

console.log(b.registry.count)

console.log(
  a.registry === b.registry
)

```

输出：

```plaintext
root
Plugin A
Plugin B
1
true
```

`a.name` 和 `b.name` 是独立的属性。

但是两个对象访问的 `registry` 是同一个对象。

<figure class="hx"><figcaption>上下文隔离</figcaption><div class="hx-map"><div><span>Context A<small>fiber A</small></span><span>Context B<small>fiber B</small></span></div><div><span>共享的根 Context</span></div></div></figure>

现在你就能够理解 Cordis 为什么需要原型继承了。

它希望多个插件共享框架能力，但同时拥有不同的身份及资源归属。

不过，共享对象也意味着这些插件并不是完全安全隔离的。原型继承提供的是结构与作用域机制，不是内存安全沙箱。

### 8. 精读 Context.extend()

回到参考实现的参考代码。

```typescript
extend(meta: object = {}): this {

  const self = Object.create(this)

  for (const prop of Reflect.ownKeys(meta)) {

    Object.defineProperty(
      self,
      prop,
      Reflect.getOwnPropertyDescriptor(
        meta,
        prop
      )!
    )
  }

  return self
}
```

这段代码看起来很短，但是至少涉及四个 JavaScript 知识点。

#### 8.1 为什么不是直接 Object.assign()？

作者可以写：

```typescript
return Object.assign(
  Object.create(this),
  meta
)
```

但是这种写法不能完整保留属性描述符。

例如：

```typescript
const meta = {
  get time() {
    return Date.now()
  }
}
```

如果使用 `Object.assign()`，getter 会在复制过程中被读取，结果作为普通属性保存。

如果复制 Property Descriptor，就能够保留 getter 本身。

### 8.2 什么是 Property Descriptor？

JavaScript 中一个属性除了具有名称和值，还可以包含额外配置。

```typescript
const obj = {}

Object.defineProperty(obj, 'name', {
  value: 'MoliDSH',
  writable: false,
  enumerable: false,
  configurable: false
})
```

| 属性描述符          | 作用            |
| -------------- | ------------- |
| `value`        | 属性的值          |
| `writable`     | 是否允许修改        |
| `enumerable`   | 是否可以被常规枚举方法获取 |
| `configurable` | 是否允许删除或重新定义   |
| `get`          | 读取属性时执行的函数    |
| `set`          | 设置属性时执行的函数    |

数据属性和访问器属性是两种不同的描述符形式，不能任意混用。

#### Getter 实验

```javascript

let counter = 0

const source = {
  get value() {
    return ++counter
  }
}

const a = Object.assign({}, source)

const b = {}

Object.defineProperty(
  b,
  'value',
  Object.getOwnPropertyDescriptor(
    source,
    'value'
  )
)

console.log(a.value)
console.log(a.value)

console.log(b.value)
console.log(b.value)

```

输出：

```plaintext
1
1
2
3
```

`a.value` 是复制时计算出来的固定值。

`b.value` 则仍然是一个 getter。

这就是参考实现在 `extend()` 中复制属性描述符的原因之一。

### 8.3 Object.keys 与 Reflect.ownKeys

```javascript

const token = Symbol('token')

const obj = {
  name: 'MoliDSH',
  [token]: 'internal'
}

Object.defineProperty(obj, 'hidden', {
  value: 123,
  enumerable: false
})

console.log(Object.keys(obj))

console.log(Reflect.ownKeys(obj))

```

输出：

```plaintext
[ 'name' ]

[ 'name', 'hidden', Symbol(token) ]
```

`Reflect.ownKeys()` 可以获得全部自有属性键，包括不可枚举属性和 Symbol 属性。

因此，参考实现的 `extend()` 并不只复制一般字符串字段，也可以保留更丰富的内部元数据。

### 8.4 自己实现一个类型安全的 extend()

本课下载源码中的版本：

```typescript
extend<
  M extends object = Record<never, never>
>(
  meta: M = {} as M
): this & M {

  const child =
    Object.create(this) as this & M

  for (const key of Reflect.ownKeys(meta)) {

    Object.defineProperty(
      child,

      key,

      Reflect.getOwnPropertyDescriptor(
        meta,
        key
      )!
    )
  }

  return child
}
```

相较于参考实现返回 `this` 的设计，本课通过泛型增加了一个学习用的类型推导能力。

```typescript
const app = new Context()

const child = app.extend({
  workspace: '/project',

  debug: true
})
```

TypeScript 可以同时知道：

```typescript
child.plugin(...)
child.extend(...)

child.workspace
child.debug
```

因为返回类型是：

```typescript
this & M
```

这里的 `&` 是 Intersection Type（交叉类型）。

它表示子 Context 同时拥有 Context 的接口与新增元数据的接口。

实际框架还应管理保留字段与元数据冲突，本课假设调用方传入的元数据是可信且合理的。

## 第五部分：Proxy 与 Reflect

### 9. 为什么 Context 需要 Proxy？

现在你已经知道 Context 可以通过原型链共享方法。

但是还剩下一个问题。

例如：

```typescript
ctx.llm.stream(...)
```

在 Context 的 class 中，并没有定义 `llm` 属性。

为什么这段代码能够运行？

答案是 Proxy。

Proxy 允许 JavaScript 拦截对象的某些基本操作。

例如读取属性、写入属性、检查属性是否存在等。

### 9.1 第一个 Proxy 实验

```javascript

const target = {
  name: 'MoliDSH'
}

const proxy = new Proxy(target, {

  get(target, prop, receiver) {

    console.log(
      '正在读取:',
      String(prop)
    )

    return Reflect.get(
      target,
      prop,
      receiver
    )
  }
})

console.log(proxy.name)
console.log(proxy.version)

```

输出：

```plaintext
正在读取: name
MoliDSH

正在读取: version
undefined
```

<figure class="hx"><figcaption>代理读取</figcaption><div class="hx-map"><div><span>proxy.name</span></div><div><span>get(target, prop, receiver)</span></div><div><span>Reflect.get(target, prop, receiver)</span></div></div></figure>

Proxy 中常见的拦截器叫 Trap。

| Trap             | 拦截的操作                  |
| ---------------- | ---------------------- |
| `get`            | `obj.property`         |
| `set`            | `obj.property = value` |
| `has`            | `'property' in obj`    |
| `deleteProperty` | `delete obj.property`  |
| `ownKeys`        | 获取自有属性键                |
| `apply`          | 调用函数                   |
| `construct`      | 使用 `new` 创建实例          |

对于 Cordis 来说，最重要的就是 `get`、`set` 和 `has`。

### 9.2 从零实现动态服务访问

先写一个不涉及 Cordis 的最小实验。

```typescript

const services = new Map<string, unknown>()

services.set('llm', {
  generate() {
    return 'Hello from LLM'
  }
})

services.set('tools', {
  list() {
    return ['get_time']
  }
})

const ctx = new Proxy(
  { name: 'root' },
  {
    get(target, prop, receiver) {

      if (Reflect.has(target, prop)) {

        return Reflect.get(
          target,
          prop,
          receiver
        )
      }

      if (typeof prop === 'string') {
        return services.get(prop)
      }

      return undefined
    }
  }
)

// 为方便实验，暂时用类型断言描述动态属性。
const dynamic = ctx as typeof ctx & {
  llm: {
    generate(): string
  }

  tools: {
    list(): string[]
  }
}

console.log(dynamic.name)
console.log(dynamic.llm.generate())
console.log(dynamic.tools.list())

```

输出：

```plaintext
root
Hello from LLM
[ 'get_time' ]
```

虽然 `llm` 和 `tools` 没有定义在原始 target 上，但是 Proxy 可以将属性访问转换为 Map 查找。

这就是 Cordis 动态服务访问机制的基本原理。

真实 Cordis 还会进行依赖声明检查、服务状态检查与生命周期管理，我们将在第八课完整实现这些能力。

### 10. 本课最重要的 JavaScript 知识：receiver

Proxy 的 `get` 拦截器中有三个参数。

```typescript
get(target, prop, receiver)
```

前两个参数比较好理解。

但是第三个参数 `receiver`，对理解 Cordis 至关重要。

| 参数         | 含义                                      |
| ---------- | --------------------------------------- |
| `target`   | Proxy 包装的原始对象                           |
| `prop`     | 当前访问的属性键                                |
| `receiver` | 发起属性访问时的接收者，直接访问时通常是 Proxy，经继承访问时可能是子对象 |

#### 10.1 一个反直觉的实验

```javascript

const target = {
  name: 'root',

  get label() {
    return this.name
  }
}

const proxy = new Proxy(target, {

  get(target, prop, receiver) {

    return Reflect.get(
      target,
      prop,
      receiver
    )
  }
})

const child = Object.create(proxy)

Object.defineProperty(child, 'name', {
  value: 'Plugin A'
})

console.log(proxy.label)
console.log(child.label)

```

输出：

```plaintext
root
Plugin A
```

注意：

`label` 这个 getter 明明定义在 root target 上，但访问 `child.label` 时，它返回了 Plugin A。

因为 Reflect.get 的第三个参数指定了 getter 中应该使用的 `this`。

如果把代码改成：

```typescript
get(target, prop, receiver) {
  return target[prop]
}
```

此时：

```plaintext
root
root
```

因为 getter 的 `this` 变成了原始 target。

### 10.2 交互式 receiver 调试器

<figure class="hx"><figcaption>getter 中的 this</figcaption><section data-scenarios="[[&quot;传入 receiver&quot;,[&quot;读取｜Plugin A.label&quot;,&quot;代理｜Reflect.get(target, prop, receiver)&quot;,&quot;this｜Plugin A&quot;]],[&quot;直接取值&quot;,[&quot;读取｜Plugin A.label&quot;,&quot;代理｜target[prop]&quot;,&quot;this｜root&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">传入 receiver</button><button type="button">直接取值</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

因为 Cordis 最巧妙的设计之一，就是**根 Context 只有一个 Proxy，但可以根据 receiver 判断当前到底是哪一个插件在访问服务。**

### 11. 对照参考实现的 ReflectService

对照参考代码：`packages/cordis/src/reflect.ts`。

下面是作者实际使用的 `get` Handler。

```typescript
static handler: ProxyHandler<Context> = {

  get(target, prop, ctx: Context) {

    if (
      isSpecialProperty(prop) ||
      Reflect.has(target, prop)
    ) {

      return Reflect.get(
        target,
        prop,
        ctx
      )
    }

    // 根 Context 可以直接取服务。
    if (!ctx.fiber.runtime) {

      return target.reflect.get(
        prop,
        false
      )
    }

    let fiber = ctx.fiber

    while (true) {

      const impl =
        fiber.store?.[prop]

      if (impl) {
        return impl.value
      }

      if (prop in fiber.inject) {
        throw new Error(
          `cannot get required service "${prop}" in inactive context`
        )
      }

      if (!fiber.runtime) {
        throw new Error(
          `cannot get property "${prop}" without inject`
        )
      }

      fiber = fiber.parent.fiber
    }
  },

  // set 和 has 省略
}
```

你应该已经能够理解这段代码的第一部分了。

```typescript
get(target, prop, ctx: Context)
```

作者直接将 receiver 命名为 `ctx`。

它表示发起此次属性访问的 Context，而不一定是根 Context。

例如：

```typescript
pluginAContext.llm
```

<figure class="hx"><figcaption>定位调用方</figcaption><div class="hx-map"><div><span>Plugin A<small>读取 ctx.llm</small></span></div><div><span>Root Proxy<small>receiver 指向 A</small></span></div><div><span>服务解析<small>使用 A 的依赖快照</small></span></div></div></figure>

这说明 Cordis 使用的 Proxy 不是为了简单实现动态属性，而是为了在统一接口下管理**插件身份、服务访问和依赖关系**。

不过，参考实现仍然假设插件本身是可信代码。例如根 Context 和显式的 `ctx.get()` 有不同访问规则。这套依赖注入约束不应被视为针对恶意插件的安全隔离机制。

第八课会重点分析这里的 `fiber.store`、`fiber.inject` 和服务状态变化。

### 11.1 为什么要特殊处理 then？

参考代码中还有这样一个函数：

```typescript
function isSpecialProperty(
  prop: string | symbol
) {

  return (
    typeof prop === 'symbol' ||

    prop === 'then' ||

    prop === 'prototype' ||

    prop.startsWith('_')
  )
}
```

这里的 `then` 尤其值得关注。

JavaScript 在处理：

```typescript
await obj
```

时，会检查对象是否存在可以调用的 `then` 方法。

如果 Proxy 把每一次未知属性读取都当成服务访问，那么读取 `then` 可能意外触发服务查找或者抛出异常。

因此，某些 JavaScript 协议相关的属性需要单独处理。

这也说明：实现一个通用 Proxy 时，不能只关注自己的业务属性，还需要了解 JavaScript 运行时会主动读取哪些特殊属性。

## 第六部分：根 Context 与子 Context

### 12. 每个插件为什么需要自己的 Context？

假设两个插件都在注册事件监听器。

```typescript
function pluginA(ctx: Context) {
  ctx.on('agent/request', listenerA)
}

function pluginB(ctx: Context) {
  ctx.on('agent/request', listenerB)
}
```

如果两个插件拿到完全相同的全局对象，事件系统怎样知道每个监听器属于谁？

可能需要要求每次调用都额外传入 Plugin ID：

```typescript
events.on(
  pluginId,
  'agent/request',
  listener
)
```

Cordis 采用了更自然的方式。

每次安装插件时，框架为其创建一个独立的子 Context。

参考代码在 `fiber.ts` 中：

```typescript
this.ctx = parent.extend({
  fiber: this
})
```

每个子 Context 都有自己的 `fiber`。

所以：

```typescript
ctx.on(...)
```

本质上包含了当前插件身份。

### 12.1 插件 Context 的结构

<figure class="hx"><figcaption>上下文层次</figcaption><div class="hx-map"><div><span>Root Context</span></div><div><span>LLM Fiber</span><span>Tools Fiber</span><span>Agent Fiber</span></div></div></figure>

三个子 Context 都可以继承根 Context 的方法和共享服务，但各自具有独立的 Fiber。

例如：

```typescript
llmCtx.registry === toolsCtx.registry
// true

llmCtx.root === toolsCtx.root
// true

llmCtx.fiber === toolsCtx.fiber
// false
```

这三个结果是理解 Cordis Context 设计的关键。

### 12.2 this 与资源归属

真实的 `Context.on()`：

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

这里第一个传入 `events.on()` 的参数就是 `this`。

在子 Context 调用 `ctx.on()` 时，即使这个方法来自父 Context 或 `Context.prototype`，调用时的 `this` 仍然是子 Context。

于是事件服务就可以通过：

```typescript
ctx.fiber.effect(...)
```

把注销监听器的操作记在正确的插件实例名下。

这让插件开发者不需要每次手动传递资源归属信息。

## 第七部分：插件的三种形式

### 13. Cordis 支持哪些插件？

参考实现的 `registry.ts` 定义了三种插件形式。

#### 13.1 Function Plugin：函数式插件

```typescript
function hello(
  ctx: Context,

  config: {
    name: string
  }
) {

  console.log(
    `Hello, ${config.name}`
  )
}

app.plugin(hello, {
  name: 'MoliDSH'
})
```

适合简单功能、小型组件以及资源注册。

#### 13.2 Object Plugin：对象式插件

```typescript
const hello = {

  name: 'hello',

  inject: ['llm'],

  apply(
    ctx: Context,

    config: {
      name: string
    }
  ) {

    console.log(
      `Hello, ${config.name}`
    )
  }
}

app.plugin(hello, {
  name: 'MoliDSH'
})
```

这种方式可以自然地携带插件名称、依赖声明和配置定义。

参考实现的很多包会使用 ES Module 的导出形式：

```typescript
export const name = 'tool-time'

export const inject = ['tools']

export function apply(ctx: Context) {
  // 注册工具
}
```

然后：

```typescript
import * as toolTime from './tool-time.ts'

app.plugin(toolTime)
```

`import * as` 得到一个 Module Namespace Object（模块命名空间对象），其中包含导出的 `name`、`inject` 和 `apply`。

这正好符合 Object Plugin 的结构。

#### 13.3 Class Plugin：类式插件

参考实现的 AgentLoop、ToolRuntime、SessionStore 都采用类似这种方式。

```typescript
class AgentLoop extends Service {

  static inject = [
    'llm',
    'tools',
    'sessions',
    'systemPrompt'
  ]

  constructor(
    ctx: Context,
    config: Config
  ) {

    super(ctx, 'agentLoop')

    // 初始化实例
  }
}
```

使用：

```typescript
app.plugin(AgentLoop)
```

这里传入的是 class 本身，而不是提前创建的实例。

不是：

```typescript
app.plugin(
  new AgentLoop(...)
)
```

因为创建实例属于框架的职责。

### 13.4 三种方式的比较

| 形式       | 执行方式          | 典型用途              |
| -------- | ------------- | ----------------- |
| Function | 调用函数          | 小型逻辑、注册工具         |
| Object   | 调用 `apply()`  | 插件模块、配置与依赖声明      |
| Class    | 使用 `new` 构造实例 | Service、具有复杂状态的模块 |

虽然它们形式不同，但从框架的角度看，都可以统一为插件定义。

### 14. TypeScript 知识：Callable 与 Constructable

TypeScript 可以直接描述一个函数的调用签名。

```typescript
interface FunctionPlugin<C> {

  (
    ctx: Context,

    config: C
  ): void
}
```

同样，也可以描述一个构造函数。

```typescript
interface ClassPlugin<C> {

  new (
    ctx: Context,

    config: C
  ): object
}
```

这里的 `new (...)` 并不是实际创建对象，而是在类型层描述：

这个值必须能够作为构造函数使用。

对象式插件则可以这样定义：

```typescript
interface ObjectPlugin<C> {

  name?: string

  apply(
    ctx: Context,

    config: C
  ): void
}
```

最终通过 Union Type 统一。

```typescript
type Plugin<C> =

  | FunctionPlugin<C>

  | ClassPlugin<C>

  | ObjectPlugin<C>
```

这就是参考实现的 `Plugin<T>` 类型设计思想。

### 14.1 从零实现自己的 Plugin 类型

本课的 `types.ts`：

```typescript
import type {
  Context
} from './context.ts'

export type Cleanup =
  () => void | Promise<void>

export type SetupResult =
  void | Cleanup

export type FunctionPlugin<C> = (

  ctx: Context,

  config: C

) => SetupResult | Promise<SetupResult>

export type ClassPlugin<C> =

  new (
    ctx: Context,

    config: C

  ) => object

export type ObjectPlugin<C> = {

  name?: string

  apply: FunctionPlugin<C>

  call?: never
}

export type Plugin<C = undefined> =

  | FunctionPlugin<C>

  | ClassPlugin<C>

  | ObjectPlugin<C>
```

这里额外加入了一个值得研究的类型约束：

```typescript
call?: never
```

JavaScript 函数本身就有 `.apply()` 方法。

由于 TypeScript 使用结构化类型系统，如果对象式插件只要求拥有 `apply` 方法，某些不符合配置要求的函数可能意外匹配到 ObjectPlugin 分支。

本课使用 `call?: never` 排除普通函数的这种结构匹配。

这是编译期反例测试能发现的类型问题。

生产框架也可以使用明确的类型标记、重载或其他类型设计解决类似问题，并不一定要采用这个具体写法。

### 14.2 TypeScript 结构化类型系统

TypeScript 的接口通常关注对象具有什么结构，而不是对象是否显式声明实现某个接口。

例如：

```typescript
interface Plugin {
  name: string

  apply(): void
}

const hello = {
  name: 'hello',

  apply() {
    console.log('Hello')
  }
}

const plugin: Plugin = hello
```

`hello` 没有写：

```typescript
implements Plugin
```

但是 TypeScript 仍然认为它符合 Plugin 类型。

这就是 Structural Typing（结构化类型）。

它给插件框架提供了很大的灵活性，同时也需要我们注意不同接口之间是否会意外重叠。

## 第八部分：Plugin Registry

### 15. Registry 保存的究竟是什么？

对照参考模块 `packages/cordis/src/registry.ts`。

首先看参考代码：

```typescript
export class RegistryService {

  private _counter = 0

  private _internal =
    new Map<Function, PluginRuntime>()

  get counter() {
    return ++this._counter
  }

  // ...
}
```

最重要的是：

```typescript
Map<Function, PluginRuntime>
```

为什么 Key 是 `Function`，而不是插件名称字符串？

因为 Cordis 使用函数对象身份来识别插件。

### 15.1 resolve() 的真实实现

```typescript
resolve(
  plugin: Plugin
): Function | undefined {

  if (typeof plugin === 'function') {
    return plugin
  }

  if (
    plugin &&
    typeof plugin === 'object' &&
    typeof plugin.apply === 'function'
  ) {
    return plugin.apply
  }
}
```

三种插件最终被转换成一个函数对象。

- Function · hello
- Object · plugin.apply
- Class · AgentLoop
- Registry.resolve() · 统一获得 callback
- Function Identity · 作为 PluginRuntime 的 Map Key

注意，class 在 JavaScript 运行时同样具有：

```typescript
typeof AgentLoop === 'function'
```

但是 class 不能像普通函数一样直接调用。

```typescript
AgentLoop(ctx)
```

会发生错误。

因此 Registry 负责识别插件身份，Fiber 的执行逻辑再判断应该通过普通函数调用，还是使用 `new` 构造实例。

### 15.2 函数的身份与名称不是一回事

```javascript

const a = function hello() {}

const b = function hello() {}

const c = a

console.log(a.name)
console.log(b.name)

console.log(a === b)
console.log(a === c)

const registry = new Map()

registry.set(a, 'Runtime A')
registry.set(b, 'Runtime B')

console.log(registry.size)
console.log(registry.get(c))

```

输出：

```plaintext
hello
hello
false
true
2
Runtime A
```

两个函数虽然名称相同，但是仍然是不同的对象。

因此可以对应不同的插件 Runtime。

反过来：

```typescript
const pluginA = {
  name: 'A',
  apply: hello
}

const pluginB = {
  name: 'B',
  apply: hello
}
```

按照参考实现的 `resolve()` 规则，这两个对象会解析到同一个 `hello` 函数，因此共享一个 PluginRuntime。

插件名称主要用于显示和诊断，函数引用才是这里的身份依据。

### 16. Plugin、PluginRuntime、Fiber 的区别

这是整个第七课最重要的架构知识点。

假设：

```typescript
app.plugin(hello, {
  name: 'A'
})

app.plugin(hello, {
  name: 'B'
})

app.plugin(hello, {
  name: 'C'
})
```

Registry 中到底有多少个对象？

答案是：

一个 Plugin 定义，一个共享的 PluginRuntime，三个 Fiber，以及三个独立的子 Context。

<figure class="hx"><figcaption>定义与实例</figcaption><div class="hx-map"><div><span>Plugin Definition<small>同一函数或类</small></span></div><div><span>PluginRuntime<small>按定义复用</small></span></div><div><span>Fiber A</span><span>Fiber B</span></div></div></figure>

可以类比 class 与实例，但不完全相同。

| 概念                | 职责           | 生命周期               |
| ----------------- | ------------ | ------------------ |
| Plugin Definition | 定义插件怎样运行     | 通常由模块加载决定          |
| PluginRuntime     | 框架保存的插件级登记信息 | 多个安装实例共享           |
| Fiber             | 某一次实际安装的运行实例 | 每次 `plugin()` 创建一个 |
| Context           | 该实例与框架交互的环境  | 与对应 Fiber 关联       |

#### 16.1 交互式 Plugin Registry

<figure class="hx"><figcaption>同一插件的两个实例与一棵插件树</figcaption><div class="hx-map"><div><span>根 Context<small>root #0</small></span></div><div><span>hello #1<small>配置 A</small></span><span>hello #2<small>配置 B</small></span><span>suite #3<small>父插件</small></span></div><div><span>suite #3 → Worker #4<small>仅属于 suite</small></span></div></div><section data-scenarios="[[&quot;安装与卸载&quot;, [&quot;挂载｜两次安装 hello，配置分别是 A、B。&quot;, &quot;就绪｜hello 共享 Runtime，fibers.size = 2。&quot;, &quot;对象插件｜suite 在自己的上下文中安装 Worker。&quot;, &quot;实例树｜root 下有 hello #1、hello #2、suite #3。Worker #4 属于 suite。&quot;, &quot;卸载 suite｜先清理 Worker，再执行 suite cleanup。&quot;, &quot;根节点｜两个 hello 仍处于 active。&quot;, &quot;卸载根｜按 B、A 的次序执行清理。&quot;]], [&quot;只卸载 A&quot;, [&quot;安装｜hello #1 和 #2 已就绪。&quot;, &quot;释放 #1｜只调用 cleanup: A。&quot;, &quot;再次查看｜#2 保留配置 B，共享 Runtime 仍有一个实例。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">安装与卸载</button><button type="button">只卸载 A</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

同一个 hello 插件安装五次，会得到五个 Fiber，但仍只对应一个 PluginRuntime。

最后一个实例卸载后，对应的 Runtime 登记项也可以被移除。

## 第九部分：精读 ctx.plugin() 调用链

### 17. Registry.plugin() 实际做了什么？

以下是参考实现的真实核心实现。

```typescript
plugin(
  ctx: Context,
  plugin: Plugin,
  config?: any
): Fiber & PromiseLike<Fiber> {

  const callback = this.resolve(plugin)

  if (!callback) {
    throw new Error('invalid plugin')
  }

  ctx.fiber.assertActive()

  let runtime =
    this._internal.get(callback)

  if (!runtime) {

    let name = plugin.name

    if (name === 'apply') {
      name = undefined
    }

    runtime = {
      name,
      callback,
      fibers: new DisposableList(),
      Config: plugin.Config
    }

    this._internal.set(
      callback,
      runtime
    )
  }

  const fiber = new Fiber(

    ctx,

    config,

    Inject.resolve(plugin.inject),

    runtime
  )

  // 返回可 await 的 Fiber Proxy
  // 后面单独分析
}
```

整个调用链可以拆成七个步骤。

<figure class="hx"><figcaption>跟踪 ctx.plugin</figcaption><section data-scenarios="[[&quot;挂载&quot;,[&quot;Context.plugin｜接收定义和配置&quot;,&quot;Registry.plugin｜转交注册表&quot;,&quot;resolve｜识别插件定义&quot;,&quot;Runtime｜查找或创建运行时&quot;,&quot;Fiber｜创建实例&quot;,&quot;Context｜派生子上下文&quot;,&quot;返回｜启动初始化，返回实例句柄&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">挂载</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

你可以在 VS Code 中按照上面的顺序设置断点。

本课最推荐的调试变量是：

`plugin`、`callback`、`runtime`、`fiber`、`fiber.ctx`、`fiber.parent`。

### 17.1 自己手写 Registry

对应本课的 `registry.ts`。

先定义共享 Runtime：

```typescript
export type Runtime = {

  name: string

  callback: Function

  fibers: Set<Fiber>
}
```

然后实现登记表：

```typescript
export class Registry {

  private entries =
    new Map<Function, Runtime>()

  private counter = 0

  resolve<C>(
    plugin: Plugin<C>
  ): Function {

    if (typeof plugin === 'function') {
      return plugin
    }

    if (
      plugin &&
      typeof plugin === 'object' &&
      typeof plugin.apply === 'function'
    ) {

      return plugin.apply
    }

    throw new TypeError(
      'invalid plugin'
    )
  }
}
```

挂载方法：

```typescript
mount<C>(

  ctx: Context,

  plugin: Plugin<C>,

  config: C

): Fiber {

  ctx.fiber.assertOpen()

  const callback =
    this.resolve(plugin)

  let runtime =
    this.entries.get(callback)

  if (!runtime) {

    runtime = {
      name:
        plugin.name ||
        callback.name ||
        'anonymous',

      callback,

      fibers: new Set()
    }

    this.entries.set(
      callback,
      runtime
    )
  }

  const fiber = new Fiber(
    ctx,
    runtime,
    ++this.counter
  )

  runtime.fibers.add(fiber)

  ctx.fiber.children.add(fiber)

  // 安排插件异步初始化
  fiber.start(/* setup */)

  return fiber
}
```

这里是完整教学源码中的核心结构，初始化回调稍后讲解。

与参考实现相比，本课暂时不处理 `Inject.resolve()`、配置 Schema 和依赖变化触发的自动重载。

我们先把插件身份、实例登记与父子归属学透。

## 第十部分：为什么插件是异步加载的？

### 18. app.plugin() 是否立即执行插件？

看下面的代码。

```typescript
console.log('1. before')

const fiber = app.plugin(() => {
  console.log('3. setup')
})

console.log('2. after')

await fiber.ready

console.log('4. ready')
```

本课教学框架实际输出：

```plaintext
1. before
2. after
3. setup
4. ready
```

为什么 `setup` 在 `app.plugin()` 返回之后才执行？

因为框架将初始化任务安排在 Promise 的微任务中。

对应教学源码：

```typescript
this._state = 'loading'

this._ready = Promise.resolve()
  .then(async () => {

    const cleanup = await setup()

    // 保存清理函数

    this._state = 'active'
  })
```

这有什么意义？

插件初始化可能需要连接数据库、读取配置、启动 HTTP 服务或者建立 MCP 连接。

通过异步初始化，框架能够统一处理这些不同的加载过程。

它也允许将加载失败记录在对应插件实例中，而不是让同步的 `plugin()` 调用直接拖垮整个应用。

### 19. 为什么原版 Cordis 可以直接 await app.plugin()？

本课教学代码使用：

```typescript
const fiber = app.plugin(hello)

await fiber.ready
```

而参考实现原版可以这样写：

```typescript
const fiber = await app.plugin(hello)
```

同时还支持：

```typescript
const fiber = app.plugin(hello)

fiber.dispose()
```

也就是说，返回值既可以像 Fiber 一样使用，又可以被 `await`。

这是通过 Thenable 和 Proxy 实现的。

#### 19.1 什么是 Thenable？

在 JavaScript 中，`await` 不仅可以等待真正的 Promise，还可以等待具有可调用 `then` 方法的对象。

```typescript

const obj = {

  name: 'plugin',

  then(
    resolve: (value: string) => void
  ) {

    console.log('then 被调用')

    resolve('加载完成')
  }
}

console.log(obj.name)

const result = await obj

console.log(result)

```

输出：

```plaintext
plugin
then 被调用
加载完成
```

这个对象并不是 Promise，但它满足 Thenable 协议。

### 19.2 参考实现的实现

Registry 创建 Fiber 后，返回：

```typescript
return new Proxy(fiber, {

  get: (target, prop) => {

    if (prop === 'then') {

      return (
        onFulfilled: any,

        onRejected: any
      ) => fiber
        .await()
        .then(
          onFulfilled,
          onRejected
        )
    }

    const value =
      Reflect.get(target, prop)

    return typeof value === 'function'

      ? value.bind(target)

      : value
  }
}) as any
```

这里有两个非常精巧的设计。

第一，当 JavaScript 读取 `then` 时，Proxy 返回用于等待 Fiber 状态切换的函数。

第二，当读取普通 Fiber 方法时，会通过 `.bind(target)` 保留正确的 `this`。

- Fiber Proxy · await proxy
- 读取 then 属性 · fiber.await()
- proxy.dispose() · 读取普通方法
- dispose.bind(fiber)

原版最终通过 `fiber.await()` 返回原始 Fiber，而不是再次返回带有同一 `then` 代理的对象。

否则可能出现 Thenable 被反复解析的问题。

本课为了让初学阶段的异步生命周期更加清晰，选择显式的 `.ready` Promise，没有实现这个 Thenable Proxy。

## 第十一部分：Plugin Tree 与 Fiber

### 20. 什么是插件树？

插件内部还可以继续安装插件。

例如：

```typescript
app.plugin({
  name: 'agent-spine',

  apply(ctx) {

    ctx.plugin(LlmRuntime)

    ctx.plugin(SessionStore)

    ctx.plugin(ToolRuntime)

    ctx.plugin(AgentLoop)
  }
})
```

这会构建一棵树，而不是简单的插件列表。

<figure class="hx"><figcaption>插件所有权</figcaption><div class="hx-map"><div><span>Root Context</span></div><div><span>agent-spine</span></div><div><span>模型</span><span>工具</span><span>会话</span></div></div></figure>

上图对应参考实现的组装思想：`agent-spine` 安装核心 Agent 模块，而模型提供商和网页入口由应用额外安装。

这棵树表达的是 **Ownership（归属关系）**。

它表示某个插件由谁安装，以及父插件卸载时哪些子插件需要被释放。

### 21. 插件树与依赖图不是一回事

这一点非常重要，也容易成为下一课的理解障碍。

假设：

```typescript
app.plugin(LlmRuntime)

app.plugin(ToolRuntime)

app.plugin(AgentLoop)
```

AgentLoop 声明：

```typescript
static inject = [
  'llm',
  'tools'
]
```

那么系统中存在两种不同关系。

**Plugin Tree · 插件归属**

三个插件都是 Root 的直接子插件。

**Dependency Graph · 服务依赖**

AgentLoop 依赖另外两个插件提供的服务。

| 关系               | 回答的问题            |
| ---------------- | ---------------- |
| Plugin Tree      | 谁安装了谁？           |
| Dependency Graph | 谁依赖谁提供的服务？       |
| Fiber            | 某个插件实例当前是什么状态？   |
| Context          | 当前操作是由哪个插件实例发起的？ |

在真实 Cordis 中，即使两个插件没有父子关系，也可以通过服务建立依赖关系。

因此，卸载一个服务提供者可能导致非子插件的依赖方停止运行。

而卸载一个父插件，则会通过 Ownership 关系级联卸载子插件。

这是两种不同的生命周期传播机制。

### 22. 父插件为什么能够自动卸载子插件？

参考实现的 Fiber 构造函数中包含这样的代码：

```typescript
this.dispose = parent.fiber.effect(() => {

  const remove =
    runtime.fibers.push(this)

  return async () => {

    // 移除插件实例登记

    // 切换生命周期状态

    // 等待本实例资源释放
  }

}, 'ctx.plugin()')
```

它将子插件的挂载本身记录为父插件的一个 Effect。

这意味着：

**挂载子插件是一种资源获取操作，而卸载子插件就是对应的资源清理操作。**

这一设计可以推广到其他资源：

```typescript
ctx.effect(() => {

  const timer = setInterval(
    () => {
      console.log('running')
    },
    1000
  )

  return () => {
    clearInterval(timer)
  }
})
```

只要框架知道这个 timer 属于哪个 Fiber，就可以在卸载插件时自动清理它。

这也是 Cordis 动态热插拔机制的重要基础。

### 22.1 交互式插件树卸载实验

<figure class="hx"><figcaption>安装与卸载插件树</figcaption><div class="hx-map"><div><span>Context<small>属性继承</small></span></div><div><span>Registry<small>插件身份</small></span></div><div><span>Runtime<small>多个 Fiber</small></span></div><div><span>Fiber<small>独立资源与子树</small></span></div></div><section data-scenarios="[[&quot;重复安装&quot;, [&quot;步骤 1｜根 Registry 接收 hello 定义&quot;, &quot;步骤 2｜创建 Runtime 和 Fiber A&quot;, &quot;步骤 3｜再次安装同一 callback，创建 Fiber B&quot;, &quot;步骤 4｜卸载 A，B 仍存在&quot;]], [&quot;父子插件&quot;, [&quot;步骤 1｜父 Fiber P 激活&quot;, &quot;步骤 2｜P.ctx.plugin 创建子 Fiber C&quot;, &quot;步骤 3｜dispose P，先等待 C 清理&quot;, &quot;步骤 4｜再清理 P，独立兄弟插件不受影响&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">重复安装</button><button type="button">父子插件</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 第十二部分：从零实现 Mini Cordis

### 23. 完整框架的模块结构

现在把前面所有知识组合起来。

- Application · app.plugin() / fiber.ready / fiber.dispose()
- context.ts · 根 Proxy、Context.extend、方法委托
- registry.ts · 插件身份、Runtime、实例登记、卸载
- fiber.ts · 实例状态、子 Context、异步加载、Effect 记录与释放
- Plugin Implementation · Function / Object / Class

### 23.1 实现 Context

本课 `context.ts` 的核心代码如下。

```typescript
export class Context {

  declare readonly root: Context

  declare readonly registry: Registry

  declare readonly fiber: Fiber

  constructor() {

    const self = new Proxy(this, {

      get(target, prop, receiver) {

        if (Reflect.has(target, prop)) {

          return Reflect.get(
            target,
            prop,
            receiver
          )
        }

        if (prop === 'pluginName') {

          return (
            receiver as Context
          ).fiber.name
        }

        return Reflect.get(
          target,
          prop,
          receiver
        )
      }
    })

    Object.defineProperties(this, {

      root: {
        value: self
      },

      registry: {
        value: new Registry()
      },

      fiber: {
        value: new Fiber(
          self,
          null,
          0
        )
      }
    })

    return self
  }

  // extend()、plugin()、effect()
}
```

这里我们暂时用虚拟属性：

```typescript
ctx.pluginName
```

来替代完整的服务查找逻辑。

它可以根据 receiver 动态获得当前插件名称。

例如：

```typescript
console.log(app.pluginName)
// root

app.plugin({
  name: 'hello',

  apply(ctx) {
    console.log(ctx.pluginName)
    // hello
  }
})
```

虽然 `pluginName` 并不是一个实际保存的普通属性，但我们能够通过 Proxy 动态计算它。

这就是第八课实现 `ctx.llm` 动态服务注入之前的最小准备实验。

### 23.2 实现插件执行

本课 `registry.ts` 中的初始化逻辑：

```typescript
fiber.start(async () => {

  if (
    /^class\s/.test(
      Function.prototype
        .toString
        .call(callback)
    )
  ) {

    const instance =
      Reflect.construct(
        callback,
        [fiber.ctx, config]
      ) as PluginInstance

    return instance[init]?.()
  }

  return Reflect.apply(
    callback,

    undefined,

    [fiber.ctx, config]

  ) as SetupResult | Promise<SetupResult>
})
```

这里又使用了两个 Reflect API。

| 方法                                 | 对应操作  |
| ---------------------------------- | ----- |
| `Reflect.apply(fn, thisArg, args)` | 调用函数  |
| `Reflect.construct(Class, args)`   | 构造类实例 |

例如：

```typescript
Reflect.construct(
  AgentLoop,

  [ctx, config]
)
```

可以近似理解为：

```typescript
new AgentLoop(ctx, config)
```

本课使用函数源码的前缀来识别普通原生 ES class。这是一种教学简化策略，不适用于所有被转译、绑定或者代理过的构造函数。

### 23.3 为什么使用 Symbol 作为初始化方法？

参考实现的 `Service` 中存在：

```typescript
static readonly init = symbols.init
```

而 Fiber 在创建实例后会执行：

```typescript
instance?.[symbols.init]?.()
```

本课仿照这个思想，定义：

```typescript
export const init =
  Symbol('plugin.init')
```

然后编写 class：

```typescript
class Database {

  private ctx: Context

  constructor(ctx: Context) {
    this.ctx = ctx
  }

  async [init]() {

    console.log('连接数据库')

    // await connect()

    return () => {
      console.log('关闭数据库')
    }
  }
}
```

`constructor()` 用于同步创建实例。

`[init]()` 则可以执行异步初始化。

使用 Symbol 作为协议方法的标识，可以减少与插件普通业务方法发生名称冲突的可能性。

这里的数据库连接只是说明初始化机制的示例，没有真正发起网络连接。

### 24. 实现 Fiber 的最小生命周期

本课的 Fiber 并不尝试完整复刻真实 Cordis，因为第十课会专门研究 Fiber 状态机和依赖变化。

这里只实现必要状态。

<figure class="hx"><figcaption>简化的实例状态</figcaption><div class="hx-map"><div><span>pending<small>创建实例</small></span></div><div><span>loading<small>执行 setup()</small></span></div><div><span>active<small>成功</small></span><span>failed<small>失败</small></span></div><div><span>disposing<small>释放子插件和本地资源</small></span></div><div><span>disposed<small>结束</small></span></div></div></figure>

简化教学状态机。真实 Cordis 还会根据依赖变化反复进入加载与卸载阶段。

Fiber 构造函数：

```typescript
constructor(

  ctx: Context,

  runtime: Runtime | null,

  uid: number
) {

  this.runtime = runtime

  this.uid = uid

  this.parent =
    runtime ? ctx : null

  this.ctx = runtime

    ? ctx.extend({
        fiber: this
      })

    : ctx

  this._state =
    runtime ? 'pending' : 'active'
}
```

如果 `runtime` 为 null，代表根 Fiber。

否则为本次插件安装创建独立 Context。

在我们的教学框架中，插件没有声明依赖等待功能，因此 pending 只作为初始化过程中的起始状态，并不会长期等待其他服务。

### 24.1 最小 Effect 实现

```typescript
effect(
  setup: () => Cleanup | void
): () => Promise<void> {

  this.assertOpen()

  const cleanup = setup()

  if (cleanup === undefined) {
    return async () => {}
  }

  if (typeof cleanup !== 'function') {
    throw new TypeError(
      'invalid effect'
    )
  }

  return this.track(cleanup)
}
```

内部的 `track()` 方法：

```typescript
private track(
  cleanup: Cleanup
): () => Promise<void> {

  let task: Promise<void> | undefined

  const off = () =>

    task ??=
      Promise.resolve().then(cleanup)

  this.cleanups.push(off)

  return off
}
```

这里使用了第三课学习的 Promise，以及第四课学习的闭包和 `??=` 运算符。

第一次调用 `off()` 会创建清理 Promise。

后续再次调用，会返回同一个 Promise，而不会重新执行 cleanup。

这保证了同一个清理函数的幂等性。

### 24.2 实现父子插件级联清理

教学源码中的核心逻辑：

```typescript
private async release() {

  const errors: unknown[] = []

  for (
    const child
    of [...this.children].reverse()
  ) {

    try {
      await child.dispose()
    } catch (e) {
      errors.push(e)
    }
  }

  for (
    const cleanup
    of this.cleanups.splice(0).reverse()
  ) {

    try {
      await cleanup()
    } catch (e) {
      errors.push(e)
    }
  }

  if (errors.length) {

    throw new AggregateError(
      errors,
      'cleanup failed'
    )
  }
}
```

本课采用明确的清理顺序：

先清理子插件，然后按照本地资源注册的逆序进行清理。

逆序清理是一种 LIFO（Last In, First Out）策略。

例如：

```plaintext
打开数据库连接
创建数据库查询模块
启动 HTTP Server
```

清理时可能更适合：

```plaintext
停止 HTTP Server
释放数据库查询模块
关闭数据库连接
```

需要注意：这是本课的教学策略，并不是参考实现的精确清理顺序。原版会逆序取得 Effect 清理函数，但使用 `Promise.all()` 等待它们，异步清理之间并不保证严格串行完成。

## 第十三部分：TypeScript Module Augmentation

### 25. 为什么明明没有 llm 属性，TypeScript 却允许 ctx.llm？

前面我们已经解决了运行时问题：Proxy 可以动态返回服务。

但是 TypeScript 在编译阶段并不知道 Proxy 最后会返回什么。

例如：

```typescript
class Context {
  plugin() {}
}

const ctx = new Context()

ctx.llm
```

如果 Context 没有声明 `llm`，TypeScript 就会提示属性不存在。

Cordis 的解决方案是 Module Augmentation（模块扩展）。

打开参考实现的 `packages/llm/src/index.ts`，可以找到：

```typescript
declare module './context' {

  interface Context {

    llm: LlmRuntime
  }
}
```

Tool Runtime 中则存在：

```typescript
declare module './context' {

  interface Context {

    tools: ToolRuntime
  }
}
```

这两个模块分别为 Context 增加类型声明。

<figure class="hx"><figcaption>类型声明合并</figcaption><div class="hx-map"><div><span>llm 模块</span><span>tools 模块</span><span>session 模块</span></div><div><span>Context<small>合并服务的类型声明</small></span></div></div></figure>

TypeScript 编译期合并接口声明，不会自动创建任何运行时属性。

这使得各个插件模块可以独立声明 Context 的扩展类型，而不需要修改 Cordis 核心的 `context.ts`。

### 25.1 自己手写 Module Augmentation

本课采用相同机制。

```typescript
declare module './context.ts' {

  interface Context {

    readonly pluginName: string
  }
}
```

现在 VS Code 就能够正确推导：

```typescript
const name: string =
  ctx.pluginName
```

这里一定要区分两个层面。

| 层面             | 实现方式                |
| -------------- | ------------------- |
| TypeScript 编译期 | Module Augmentation |
| JavaScript 运行时 | Proxy、服务注册与实际属性查找   |

Module Augmentation 不会真正创建 JavaScript 属性。

如果删除 Proxy 中处理 `pluginName` 的代码，虽然 TypeScript 可能仍然认为它是 string，但真实运行时可能得到 undefined。

这也解释了为什么参考实现仍然需要 `static inject` 和 Fiber 依赖检查。

**类型上存在一个服务，不代表该服务此时已经在运行时加载完成。**

### 26. 如何通过泛型约束插件配置？

本课 `Context.plugin()` 使用了函数重载。

```typescript
plugin(
  plugin: Plugin<undefined>
): Fiber

plugin<C>(
  plugin: Plugin<C>,
  config: C
): Fiber

plugin<C>(
  plugin: Plugin<C>,
  config?: C
): Fiber {

  return this.registry.mount(
    this,
    plugin,
    config as C
  )
}
```

因此，对于插件：

```typescript
function hello(

  ctx: Context,

  config: {
    text: string
  }
) {

  console.log(config.text)
}
```

下面的写法合法：

```typescript
app.plugin(hello, {
  text: 'Hello'
})
```

下面的写法应该在 TypeScript 编译阶段被拒绝：

```typescript
app.plugin(hello, {
  text: 123
})
```

本课还增加了 `type-experiments.ts`，用于验证这种约束确实生效。

```typescript
// @ts-expect-error
app.plugin(hello, {
  text: 123
})
```

`@ts-expect-error` 表示我们预期下一行存在编译错误。

如果这行意外不再报错，TypeScript 反而会提示这个指令没有被使用。

所以我们可以用它来测试类型系统本身是否符合框架设计。

注意，编译期类型约束仍然不能替代运行时的配置验证。参考实现另外提供了 Standard Schema 的配置校验接口，本课暂未实现。

## 第十四部分：实际运行 Mini Cordis

### 27. 从零组装一个插件树

现在可以运行下载项目中的：

```bash
npm run demo
```

核心示例：

```typescript
import {
  Context,
  init,
  type Fiber
} from './index.ts'

const app = new Context()

const trace: string[] = []

function hello(

  ctx: Context,

  config: {
    text: string
  }
) {

  trace.push(
    `${ctx.pluginName}: ${config.text}`
  )

  ctx.effect(() => {

    return () => {

      trace.push(
        `cleanup: ${config.text}`
      )
    }
  })
}

class Worker {

  private ctx: Context

  constructor(ctx: Context) {
    this.ctx = ctx
  }

  async [init]() {
    trace.push(
      `class: ${this.ctx.pluginName}`
    )
  }
}

const a = app.plugin(hello, {
  text: 'A'
})

const b = app.plugin(hello, {
  text: 'B'
})

let child!: Fiber

const suite = app.plugin({

  name: 'suite',

  apply(ctx) {

    child = ctx.plugin(Worker)

    return () => {
      trace.push('suite cleanup')
    }
  }
})

await Promise.all([
  a.ready,
  b.ready,
  suite.ready
])

await child.ready
```

我们已经同时使用了三种 Plugin。

两个 hello 是同一个函数式插件的不同实例；suite 是对象式插件；Worker 是类式子插件。

同一个插件定义可以有多个实例。卸载 suite 后，它拥有的 Worker 也会被回收，独立安装的 hello 实例仍然存在。

最终执行：

```typescript
await app.dispose()
```

教学框架会释放剩余的所有插件实例。

实际演示的最后几条清理记录：

```plaintext
suite cleanup
cleanup: B
cleanup: A
```

到这里，我们已经拥有了自己的 Mini Cordis 插件框架雏形。

## 第十五部分：自动化测试与源码对照

### 28. 本课测试结果

21 项测试覆盖 Context 继承、插件注册、异步初始化、重复安装和级联卸载。

### 28.1 特别值得阅读的测试

例如验证同一个插件多次安装：

```typescript
test(
  'same callback one runtime multiple instances',

  async () => {

    const app = new Context()

    const plugin = () => {}

    const a = app.plugin(plugin)

    const b = app.plugin(plugin)

    await Promise.all([
      a.ready,
      b.ready
    ])

    assert.notEqual(
      a.uid,
      b.uid
    )

    assert.notEqual(
      a.ctx,
      b.ctx
    )

    assert.equal(
      app.registry.get(plugin)?.fibers.size,
      2
    )

    await a.dispose()

    assert.equal(
      app.registry.get(plugin)?.fibers.size,
      1
    )

    await b.dispose()

    assert.equal(
      app.registry.get(plugin),
      undefined
    )
  }
)
```

这个测试完整验证了 Definition、Runtime 与 Fiber 的区别。

另一个值得研究的测试是异步加载期间执行卸载。

```typescript
const fiber = app.plugin(
  async () => {

    await sleep()

    return () => {
      cleanupCount++
    }
  }
)

await Promise.resolve()

await fiber.dispose()
```

即使插件还没有完成初始化，框架也需要正确处理最终返回的清理函数。

本课实现会等待初始化完成或失败，再进行卸载处理，但不支持强制取消一个永远不结束的初始化任务。

这部分问题将在第十、十一课进一步深入。

### 28.2 与参考架构对照

| 参考实现                  | 本课教学实现                     |
| ------------------------ | -------------------------- |
| `Context`                | `context.ts`               |
| `Context.extend()`       | 泛型 extend                  |
| `ReflectService.handler` | 虚拟 pluginName Proxy        |
| `Plugin<T>`              | Function、Class、Object 联合类型 |
| `RegistryService`        | `Registry`                 |
| `PluginRuntime`          | `Runtime`                  |
| `DisposableList<Fiber>`  | `Set<Fiber>`               |
| `Fiber.await()`          | `.ready` Promise           |
| Fiber Proxy Thenable     | 本课仅讲解                      |
| `ctx.effect()`           | 简化的资源记录机制                  |
| `ctx.provide()`          | 第八课实现                      |
| `ctx.inject()`           | 第八课实现                      |
| Event Bus                | 第九课实现                      |
| Epoch 自动重载               | 第十课实现                      |

本课的 Mini Cordis 并不是一次性复制整个原版源码，而是先实现最核心的插件框架结构。

## 本课小结

Registry 通过插件定义定位 Runtime，每次安装产生自己的 Fiber。子 Context 继承公共能力，并保留调用者身份。卸载沿所有权树进行，服务依赖还需要单独管理。
