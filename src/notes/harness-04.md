---
title: "Tool Calling 与 Tool Runtime"
date: "2026-12-15"
description: "设计工具注册表、参数校验、审批、中间件、超时与 MCP 适配，并将调用结果反馈给模型。"
series: agent
shortTitle: "工具调用与执行"
subtitle: "Tool Calling & Execution"
topic: deepseek-harness
lesson: 4
tags: [Tool Runtime, MCP, JSON Schema, Approval, Middleware]
draft: false
---

模型给出的工具调用是一条请求，不是执行权限。Tool Runtime 的关键价值，是将“模型想做什么”与“程序允许它做什么”分开。

[下载第 4 课完整 TypeScript 工程（ZIP）](/examples/harness-04.zip)

## 工具的契约

注册表保存工具名、描述、参数 Schema 及执行函数。向模型公布的是可用工具的定义，真正执行由宿主负责。

```js
const add = {
  name: 'add',
  description: '计算两个数字之和',
  inputSchema: {
    type: 'object',
    properties: { a: { type: 'number' }, b: { type: 'number' } },
    required: ['a', 'b'],
    additionalProperties: false
  },
  execute: ({ a, b }) => a + b
}
```

收到 call ID、工具名和 arguments 后，先找注册项，再解析 JSON 与校验。未知工具、参数不合法或需要审批却没有审批器，应该失败或拒绝，而非继续执行。

## 工具运行时的四条执行路径

看两次 add 请求。数字 12 和字符串 "12" 都是合法 JSON，只有前者满足工具定义里的 number。把断点放到 onPre，可以观察到第二次调用在进入中间件之前就已经失败。

MCP 例子把外部 echo 映射成 demo__echo。先列出工具，再按允许名单注册，调用时把参数交给对应的客户端。移除适配器后再次 list，注册表里就不再有这个名字。这里用的是模拟端口，到综合项目才会真正启动本地 stdio 子进程。

<figure class="hx"><figcaption>工具运行时的四条执行路径</figcaption><div class="hx-map"><div><span>ToolCall<small>名称、参数、ID</small></span></div><div><span>JSON 解析<small>语法</small></span><span>Schema<small>类型与必填项</small></span></div><div><span>前置检查<small>审批与策略</small></span></div><div><span>本地函数<small>add、slow</small></span><span>MCP 客户端<small>demo__echo</small></span></div><div><span>后置处理<small>结果或结构化错误</small></span></div></div><section data-scenarios="[[&quot;正常参数&quot;, [&quot;add｜{\&quot;a\&quot;:12,\&quot;b\&quot;:30}&quot;, &quot;校验通过｜进入 pre。&quot;, &quot;execute｜调用 add，返回 42。&quot;, &quot;post｜isError 为 false。&quot;]], [&quot;参数类型错误&quot;, [&quot;add｜{\&quot;a\&quot;:\&quot;12\&quot;,\&quot;b\&quot;:30}&quot;, &quot;JSON.parse 成功｜a 是字符串。&quot;, &quot;Schema 拒绝｜$.a: expected number，INVALID_ARGUMENTS。&quot;]], [&quot;超时&quot;, [&quot;slow｜请求等待 100 ms，调用期限为 20 ms。&quot;, &quot;execute｜进入异步工具。&quot;, &quot;20 ms｜调用方收到 TIMEOUT。&quot;, &quot;稍后｜工具层可能仍然返回，不能据此推断没有副作用。&quot;]], [&quot;MCP&quot;, [&quot;安装｜将 echo 注册为 demo__echo。&quot;, &quot;审批｜模拟审批器允许执行。&quot;, &quot;调用｜remote echo: 你好&quot;, &quot;卸载｜移除 demo__echo，保留本地工具。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">正常参数</button><button type="button">参数类型错误</button><button type="button">超时</button><button type="button">MCP</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 运行流水线

```text
lookup -> parse -> validate
  -> pre -> approval -> execute -> post
  -> ToolResult（保留 ID / 成功或错误）
```

pre 做运行前检查、trace；approval 提供用户决定；execute 执行工具；post 记录结果。洋葱中间件可以包裹下一层的执行，拒绝时不调用 next。

```js
async function trace(request, next) {
  const start = performance.now()
  try { return await next() }
  finally { recordDuration(request.id, performance.now() - start) }
}
```

中间件必须是可信应用代码，next 不应被重复调用。参数 Schema 校验不等于授权，例如路径合法仍可能不在允许访问的范围。

## 批量执行和超时

串行是默认策略，只有已明确声明可独立并行且免审批的工具才允许受控并行。结果仍按照输入顺序返回并保留各自 ID。

教学版用 AbortSignal 与 Promise 超时控制等待。但超时不表示远端没有执行；Promise.race 不能撤销外部副作用，也不能强制终止同步阻塞。生产场景需要独立资源限制、任务状态和幂等策略。

## MCP 是工具来源之一

MCP Client 连接可信服务后发现工具，将选中的工具注册到同一 Runtime。为防名字冲突，可以添加命名空间前缀；默认只暴露显式 allowlist，失效或卸载时注销。模型不应该能自行选择执行任意服务器命令。

本课 mcp.ts 使用已连接 client 的抽象和离线 Mock Port，支持基本文本工具演示；不等同于完整 MCP SDK、连接管理或安全沙箱。

## 原练习的阅读路线

types.ts → schema.ts → middleware.ts → runtime.ts → tools.ts → mcp.ts → agent.ts。运行 npm run demo 与 npm test，旧练习记录为 25 项测试通过；真实 MCP 服务未联调。Schema 只支持经过限制的教学子集，生产应用应选成熟校验器。

实践：依次提交不存在的工具、缺少参数的 add、拒绝审批的调用、合法的 add，验证前三者不会运行真实执行函数。再用 mock MCP 注册 echo 工具，卸载后确认 Runtime 不再暴露它。

## 配套工程与源码

[下载第 4 课完整 TypeScript 工程（ZIP）](/examples/harness-04.zip)

解压后进入 `harness-04` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>middleware.ts · 13 行</summary>

```ts
export type Middleware<C,R> = (ctx: C, next: () => Promise<R>) => R | Promise<R>
// 每次 dispatch 都有自己的 index，多个并发调用不会共享游标。
export async function compose<C,R>(hooks: readonly Middleware<C,R>[], ctx: C, terminal: () => R | Promise<R>): Promise<R> {
  let index = -1
  async function dispatch(i: number): Promise<R> {
    if (i <= index) throw new Error('next() called twice')
    index = i
    const hook = hooks[i]
    if (!hook) return terminal()
    return hook(ctx, () => dispatch(i + 1))
  }
  return dispatch(0)
}
```

</details>

<details><summary>runtime.ts · 151 行</summary>

```ts
import { assertSchema, isObject, validate } from './schema.ts'
import { compose } from './middleware.ts'
import type { Middleware } from './middleware.ts'
import { fail, ok } from './types.ts'
import type { Decision, Execution, ToolCall, ToolDefinition, ToolResult, ToolSchema } from './types.ts'

export interface RunOptions { sessionId?: string; signal?: AbortSignal; timeoutMs?: number }
export type Approver = (exec: Execution) => Decision | Promise<Decision>
export type PostContext = { exec: Execution; result: ToolResult }
export interface BatchOptions extends RunOptions { mode?: 'serial' | 'parallel'; concurrency?: number }
const abortResult = (signal: AbortSignal) => signal.reason instanceof DeadlineError ? fail('TIMEOUT','工具调用超时，实际副作用可能仍在进行') : fail('CANCELLED','工具调用已取消')
class DeadlineError extends Error {}
function frozen<T>(v: T): T {
  if (v && typeof v === 'object') { for (const x of Object.values(v)) frozen(x); Object.freeze(v) }
  return v
}
// 单次调用的 deadline：包含 pre、approval、execute；post 不在此预算内。
async function withDeadline<T>(parent: AbortSignal | undefined, ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const c = new AbortController()
  const forward = () => c.abort(parent?.reason)
  if (parent?.aborted) forward(); else parent?.addEventListener('abort',forward,{once:true})
  let timer: ReturnType<typeof setTimeout> | undefined
  let listener: (() => void) | undefined
  try {
    c.signal.throwIfAborted()
    const stopped = new Promise<never>((_,reject) => {
      listener = () => reject(c.signal.reason)
      c.signal.addEventListener('abort',listener,{once:true})
      timer = setTimeout(() => c.abort(new DeadlineError('deadline exceeded')),ms)
    })
    return await Promise.race([stopped, Promise.resolve().then(() => fn(c.signal))])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (listener) c.signal.removeEventListener('abort',listener)
    parent?.removeEventListener('abort',forward)
  }
}

export class ToolRuntime {
  private registry = new Map<string, ToolDefinition>()
  private pre: Middleware<Execution,Decision>[] = []
  private middle: Middleware<Execution,ToolResult>[] = []
  private post: Middleware<PostContext,ToolResult>[] = []
  private approver?: Approver
  constructor(approver?: Approver) { this.approver = approver }

  register(tool: ToolDefinition): () => void {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) throw new Error('invalid tool name')
    if (this.registry.has(tool.name)) throw new Error(`duplicate tool: ${tool.name}`)
    assertSchema(tool.parameters)
    if (tool.parameters.type !== 'object') throw new Error('root schema must be object')
    const saved = Object.freeze({...tool, parameters: frozen(structuredClone(tool.parameters))})
    this.registry.set(saved.name,saved)
    // 身份检查：旧 disposer 不会误删后来注册的同名工具。
    return () => { if (this.registry.get(saved.name) === saved) this.registry.delete(saved.name) }
  }
  list(): ToolSchema[] {
    return [...this.registry.values()].map(({name,description,parameters}) => ({name,description,parameters:structuredClone(parameters)}))
  }
  private add<C,R>(hooks: Middleware<C,R>[], fn: Middleware<C,R>) {
    // 包装使同一个函数重复注册时可以分别注销。
    const entry: Middleware<C,R> = (ctx,next) => fn(ctx,next)
    hooks.push(entry)
    return () => { const i = hooks.indexOf(entry); if (i >= 0) hooks.splice(i,1) }
  }
  onPre(fn: Middleware<Execution,Decision>) { return this.add(this.pre,fn) }
  onExecute(fn: Middleware<Execution,ToolResult>) { return this.add(this.middle,fn) }
  onPost(fn: Middleware<PostContext,ToolResult>) { return this.add(this.post,fn) }

  async execute(call: ToolCall, options: RunOptions = {}): Promise<ToolResult> {
    call = Object.freeze({...call})
    if (options.signal?.aborted) return fail('CANCELLED','工具调用已取消')
    const tool = this.registry.get(call.name)
    if (!tool) return fail('UNKNOWN_TOOL',`未知工具: ${call.name}`)
    let args: unknown
    try { args = JSON.parse(call.arguments) } catch { return fail('INVALID_ARGUMENTS','参数不是合法 JSON') }
    if (!isObject(args)) return fail('INVALID_ARGUMENTS','参数必须为 JSON object')
    const errors = validate(tool.parameters,args)
    if (errors.length) return fail('INVALID_ARGUMENTS',errors.join('; '))
    const ms = options.timeoutMs ?? 5000
    if (!Number.isFinite(ms) || ms <= 0 || ms > 2147483647) throw new RangeError('invalid timeoutMs')
    // 快照避免在异步审批时改变本次中间件列表。
    const pre = [...this.pre], middle = [...this.middle], post = [...this.post]
    const parsed = frozen(args)
    let exec: Execution | undefined
    let result: ToolResult
    try {
      result = await withDeadline(options.signal,ms,async signal => {
        exec = Object.freeze({call,args:parsed,sessionId:options.sessionId,signal})
        const decision = await compose(pre,exec,() => ({allow:true} as Decision))
        signal.throwIfAborted()
        if (!decision.allow) return fail('DENIED',decision.reason)
        if (tool.requiresApproval) {
          const answer = this.approver ? await this.approver(exec) : {allow:false,reason:'需要审批但未配置审批器'}
          signal.throwIfAborted()
          if (!answer.allow) return fail('DENIED',answer.reason)
        }
        const current = exec
        return compose(middle,current,async () => {
          signal.throwIfAborted()
          if (this.registry.get(call.name) !== tool) return fail('UNKNOWN_TOOL','工具在执行前已注销或替换')
          try {
            const value = await tool.execute(parsed,current)
            signal.throwIfAborted()
            return typeof value === 'string' ? ok(value) : value
          } catch (e) {
            if (signal.aborted) return abortResult(signal)
            return fail('TOOL_ERROR',String(e))
          }
        })
      })
    } catch (e) {
      result = e instanceof DeadlineError ? fail('TIMEOUT','工具调用超时，实际副作用可能仍在进行') : options.signal?.aborted ? fail('CANCELLED','工具调用已取消') : fail('MIDDLEWARE_ERROR',String(e))
    }
    // 已通过参数校验且开始 pipeline 的调用，即使拒绝/超时也会进入 post。
    if (exec) {
      try {
        const updated = await compose(post,{exec,result},() => result)
        // 后处理不能把失败伪装成成功。
        if (!result.isError || updated.isError) result = updated
      } catch (e) {
        if (!result.isError) result = fail('MIDDLEWARE_ERROR',`后处理失败（工具可能已经执行）: ${String(e)}`)
      }
    }
    return result
  }

  async runBatch(calls: readonly ToolCall[], options: BatchOptions = {}): Promise<ToolResult[]> {
    if (new Set(calls.map(c=>c.id)).size !== calls.length) throw new Error('duplicate call id')
    if (options.mode !== 'parallel') {
      const results: ToolResult[] = []
      for (const call of calls) results.push(await this.execute(call,options))
      return results
    }
    const cap = options.concurrency ?? 2
    if (!Number.isInteger(cap) || cap < 1) throw new Error('invalid concurrency')
    // 先检查整批；默认不允许未知、有副作用或需要审批的工具并行。
    const expected = calls.map(c => this.registry.get(c.name))
    if (expected.some(t => !t?.parallelSafe || t.requiresApproval)) throw new Error('parallel batch requires explicitly parallel-safe, non-approval tools')
    const results: ToolResult[] = []
    let cursor = 0
    await Promise.all(Array.from({length:Math.min(cap,calls.length)},async () => {
      while (cursor < calls.length) {
        const i = cursor++
        // 等待 worker 时若工具被替换，不运行新的未知实现。
        results[i] = this.registry.get(calls[i].name) === expected[i] ? await this.execute(calls[i],options) : fail('UNKNOWN_TOOL','工具已替换')
      }
    }))
    return results
  }
}
```

</details>

<details><summary>mcp.ts · 50 行</summary>

```ts
import { assertSchema, isObject } from './schema.ts'
import { fail, ok } from './types.ts'
import type { ToolRuntime } from './runtime.ts'
export interface RemoteTool { name: string; description?: string; inputSchema: unknown }
export interface McpPort {
  listTools(cursor?: string): Promise<{tools: RemoteTool[]; nextCursor?: string}>
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{content: unknown[]; isError?: boolean; structuredContent?: unknown}>
}
// Port 由已经完成连接和初始化的 MCP Client 实现。不是 MCP transport 本身。
export async function installMcp(runtime: ToolRuntime, port: McpPort, prefix: string, allowlist: readonly string[]): Promise<() => void> {
  const selected = new Set(allowlist)
  const installed: (()=>void)[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  const cursors = new Set<string>()
  try {
    for (let page=0; page<64; page++) {
      const response = await port.listTools(cursor)
      for (const remote of response.tools) {
        if (!selected.has(remote.name)) continue
        if (seen.has(remote.name)) throw new Error('duplicate remote tool')
        seen.add(remote.name)
        const schema = remote.inputSchema
        assertSchema(schema)
        installed.push(runtime.register({
          name: `${prefix}__${remote.name}`,
          description: remote.description ?? remote.name,
          parameters: schema,
          requiresApproval: true,
          parallelSafe: false,
          async execute(args,exec) {
            const r = await port.callTool(remote.name,args,exec.signal)
            // 教学版只支持 text blocks，不把图片/资源悄悄当作空文本。
            if (!Array.isArray(r.content) || !r.content.every(b=>isObject(b) && b.type==='text' && typeof b.text==='string')) return fail('REMOTE_ERROR','仅支持 MCP text content')
            const text = r.content.map(b=>(b as {text:string}).text).join('\n')
            return r.isError ? fail('REMOTE_ERROR',text || 'MCP tool failed') : ok(text)
          }
        }))
      }
      cursor = response.nextCursor
      if (!cursor) {
        if ([...selected].some(n=>!seen.has(n))) throw new Error('allowlisted tool not found')
        return () => { for (const dispose of installed) dispose() }
      }
      if (cursors.has(cursor)) throw new Error('repeated MCP cursor')
      cursors.add(cursor)
    }
    throw new Error('MCP pagination limit exceeded')
  } catch (e) { for (const dispose of installed) dispose(); throw e }
}
```

</details>

<details><summary>demo.ts · 25 行</summary>

```ts
import { ToolRuntime } from './runtime.ts'
import { installLocal } from './tools.ts'
import { installMcp } from './mcp.ts'
import type { McpPort } from './mcp.ts'
const runtime = new ToolRuntime(exec => {
  console.log('[approval simulator]',exec.call.name)
  return exec.call.name === 'demo__echo' ? {allow:true} : {allow:false,reason:'拒绝'}
})
installLocal(runtime)
runtime.onPre((ctx,next)=>{console.log('[pre]',ctx.call.name);return next()})
runtime.onExecute(async (ctx,next)=>{console.log('[execute >]',ctx.call.name);const result=await next();console.log('[execute <]',ctx.call.name);return result})
runtime.onPost(({exec,result},next)=>{console.log('[post]',exec.call.name,result.isError);return next()})
const mock: McpPort = {
  async listTools(){return {tools:[{name:'echo',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}}]}},
  async callTool(name,args,signal){signal.throwIfAborted();return {content:[{type:'text',text:`remote ${name}: ${args.text}`}]}}
}
const removeMcp = await installMcp(runtime,mock,'demo',['echo'])
console.log('model schemas:',runtime.list().map(t=>t.name))
console.log(await runtime.execute({id:'1',name:'add',arguments:'{"a":12,"b":30}'}))
console.log(await runtime.execute({id:'2',name:'add',arguments:'{"a":"12","b":30}'}))
console.log(await runtime.execute({id:'3',name:'slow',arguments:'{"ms":100}'},{timeoutMs:20}))
console.log(await runtime.execute({id:'4',name:'demo__echo',arguments:'{"text":"你好"}'}))
console.log(await runtime.runBatch([{id:'5',name:'add',arguments:'{"a":1,"b":2}'},{id:'6',name:'get_time',arguments:'{}'}],{mode:'parallel',concurrency:2}))
removeMcp()
console.log('after uninstall:',runtime.list().map(t=>t.name))
```

</details>

### 运行说明与实现边界

Node.js >= 22.18；无需运行时依赖，无需 API Key。`npm run demo`、`npm test`。可选 `npm install && npm run check` 安装类型检查开发依赖。

阅读顺序：types.ts → schema.ts → middleware.ts → runtime.ts → tools.ts → mcp.ts → agent.ts → demo.ts → test.ts。

- schema.ts：教学 JSON Schema 子集；不支持 $ref、anyOf、oneOf、allOf、pattern 等。未知关键字拒绝注册。生产使用成熟的 JSON Schema 验证库，并明确版本与资源限制。
- middleware.ts：类型化洋葱链，每次调用独立游标，拒绝重复 next()。中间件属于可信程序代码，不是隔离边界。
- runtime.ts：注册表、参数解析和校验、pre/approval/execute/post、取消、批量执行。无效参数、未知工具不进入三阶段。需要审批但没有审批器则拒绝。审批器是注入的回调，不自带 UI。
- timeoutMs 默认 5000ms，覆盖 pre/approval/execute，不覆盖注册、参数解析、post、队列等待。Promise.race 只结束等待，AbortSignal 是协作式取消；不能中断同步阻塞、撤销副作用或保证远端已经停止。并发限制是未返回的逻辑调用数量，不是失控后台任务数量。post 可能在底层操作清理前运行。生产需独立 post 超时、隔离、审计和任务状态管理。
- runBatch 串行为默认；并行只允许显式 parallelSafe 且不需审批的工具。返回顺序等于输入顺序。不是全局并发控制、任务依赖调度或事务。
- mcp.ts：适配已经连接的 MCP client；显式 allowlist、前缀、分页、失败回滚、默认审批、text content。只处理工具，不处理资源、提示词、structuredContent、通知、连接初始化、鉴权等。demo 使用 Mock MCP Port，不连接真实服务。卸载只注销工具，连接由调用者关闭。安装期间不应并发向模型暴露未完成的工具清单。
- agent.ts：与第三课 LlmAdapter 结构兼容，演示将 ToolResult 转为 role: tool 并保留 call ID。不是完整会话恢复实现。

**可选：真实 MCP SDK v2 接入示例（未实际联调）**

参见 https://ts.sdk.modelcontextprotocol.io/v2/get-started/first-client 和 https://ts.sdk.modelcontextprotocol.io/v2/clients/calling 。安装 `npm install @modelcontextprotocol/client`，准备自己信任的本地 MCP server。示例使用已配置的 server 路径，不自动下载或执行第三方包。把以下代码保存成 `live.ts`，按实际服务调整工具名与参数。仅支持本课 schema 子集；复杂 schema 需替换 validator。

```ts
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { createInterface } from 'node:readline/promises'
import { ToolRuntime } from './runtime.ts'
import { installMcp } from './mcp.ts'
import type { McpPort } from './mcp.ts'
const server = process.argv[2]
if (!server) throw new Error('Usage: node live.ts /path/to/trusted-server.js')
const client = new Client({name:'lesson04',version:'1.0.0'})
const transport = new StdioClientTransport({command:'node',args:[server]})
const rl = createInterface({input:process.stdin,output:process.stdout})
const runtime = new ToolRuntime(async exec => {
  const response = await rl.question(`Allow ${exec.call.name} ${JSON.stringify(exec.args)}? [y/N] `, {signal:exec.signal})
  return response === 'y' ? {allow:true} : {allow:false,reason:'User denied'}
})
let off: (()=>void)|undefined
try {
  await client.connect(transport)
  const port: McpPort = {
    async listTools(cursor) { return await client.listTools(cursor ? {cursor} : undefined) },
    async callTool(name,args,signal) { return await client.callTool({name,arguments:args},{signal}) }
  }
  off = await installMcp(runtime,port,'local',['echo'])
  console.log(await runtime.execute({id:'1',name:'local__echo',arguments:'{"text":"你好"}'},{timeoutMs:30000}))
} finally { off?.(); rl.close(); await client.close() }
```

真实服务的 schema、协议版本和 SDK 版本可能不同。SDK v1 与 v2 的导入路径和 callTool 参数签名不同，勿混用。

**第三课接入**

可把第四课 `types.ts`（工具类型）重命名为 `tool-types.ts` 并同步修改第四课工具模块的 import，放入第三课目录以避免 `types.ts` 冲突；或者保留两个目录，通过相对路径 import `runAgent`、`ToolRuntime` 和 `installLocal`。传入第三课 `OpenAICompatibleAdapter` 即可。运行真实模型仍需自己的 Ollama / DeepSeek 配置。课程离线测试不调用网络。

**测试范围**

Node.js 22.16.0 加 `--experimental-strip-types` 运行 demo 与 25 项 Node test，TypeScript 5.8.3 严格检查。真实 MCP SDK / 服务未联调。

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
model schemas: [ 'add', 'get_time', 'slow', 'demo__echo' ]
[pre] add
[execute >] add
[execute <] add
[post] add false
{ content: '42', isError: false }
{
  content: '$.a: expected number',
  isError: true,
  code: 'INVALID_ARGUMENTS'
}
[pre] slow
[execute >] slow
[post] slow true
{ content: '工具调用超时，实际副作用可能仍在进行', isError: true, code: 'TIMEOUT' }
[pre] demo__echo
[execute <] slow
[approval simulator] demo__echo
[execute >] demo__echo
[execute <] demo__echo
[post] demo__echo false
{ content: 'remote echo: 你好', isError: false }
[pre] add
[pre] get_time
[execute >] add
[execute >] get_time
[execute <] add
[execute <] get_time
[post] add false
[post] get_time false
[
  { content: '3', isError: false },
  { content: '2026-12-22T07:09:47.313Z', isError: false }
]
after uninstall: [ 'add', 'get_time', 'slow' ]
```

</details>
