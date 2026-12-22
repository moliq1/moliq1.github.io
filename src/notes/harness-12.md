---
title: "综合实战：从零构建自己的 Agent Harness"
date: "2026-12-17"
description: "将 Mini Cordis、模型适配、工具、会话、Context、MCP、审批与取消整合为支持 CLI 和 Web 的本地 Agent。"
series: agent
shortTitle: "构建自己的 Agent Harness"
subtitle: "Building an Agent Harness"
topic: deepseek-harness
lesson: 12
tags: [DeepSeek Harness, Mini Harness, CLI, Web, MCP, Ollama, DeepSeek]
draft: false
---

最后一课将之前的业务模块和插件内核串起来，做成一个能运行的本地 Mini Harness。它用于验证学习理解，不是官方 Harness 的兼容替代品，也不是生产级编程 Agent。

[下载第 12 课完整 TypeScript 工程（ZIP）](/examples/harness-12.zip)

## 总体架构

```text
            CLI / Web Host
                   |
         AgentLoop（请求 scope）
     +-------------+---------------+
     |             |               |
   Model       ToolRuntime      SessionStore
  Adapter     schema / guard    JSONL / replay
  SSE           local / MCP        |
     |             |         Context Builder
 Mock / Ollama / DeepSeek      Memory / Skills

     Context / Service / Fiber / Event / Effect
          └──── 统一的插件内核 ────┘
```

Host 负责输入与显示，app.ts 为整个应用组装服务。AgentLoop 通过依赖使用模型、工具、会话和上下文构建器；实例的启动与热重启由内核管理。

## MiniDSH 的两条执行路径

先用 CLI 输入 12 + 30。沿 harness/app.ts 进入 AgentLoop，再跟踪一次请求里的两个 step。第一步把参数送给 add，第二步把已经提交的工具结果交回模型。对照网页的 SSE 输出，文字可以先显示，历史只在完整消息提交后改变。

再打开 MCP_DEMO，在网页里发送 mcp hello。审批通过独立的 POST 返回，不占用模型的输出流。拒绝和允许两次请求使用相同的工具名，却只有允许的一次进入子进程。接着建立 checkpoint，创建分支，再对模型服务做热更新。对比激活编号和会话 ID，就能看到运行实例与持久记录各自的生命周期。

从 Pi 的角度看，会话协调、分支和压缩都有对应的扩展入口。这个教学工程把模型提供者、工具服务与 AgentLoop 之间的启停关系也交给了插件内核。对照两者时，沿同一个请求观察谁拥有会话、谁负责取消、谁释放连接，比只对比组件名称更直观。

<figure class="hx"><figcaption>MiniDSH 的两条执行路径</figcaption><div class="hx-map"><div><span>CLI<small>命令与审批</small></span><span>Web<small>请求与 SSE</small></span></div><div><span>AgentLoop<small>控制每轮任务与取消</small></span></div><div><span>模型适配<small>Mock、Ollama、DeepSeek</small></span><span>工具服务<small>本地函数、MCP</small></span><span>会话与上下文<small>JSONL、记忆、技能</small></span></div><div><span>Mini Cordis<small>Context、Service、Fiber、Event、Effect</small></span></div></div><section data-scenarios="[[&quot;12 + 30&quot;, [&quot;busy｜接收用户消息。&quot;, &quot;step 1｜构建上下文，估算输入 362。&quot;, &quot;tool｜add 返回 42，保存调用结果。&quot;, &quot;step 2｜输入变为 445，加入工具消息。&quot;, &quot;文本流｜“工具结果：” → “42”。&quot;, &quot;idle｜完整回答写入会话。&quot;]], [&quot;拒绝 MCP&quot;, [&quot;mcp hello｜请求 demo__echo。&quot;, &quot;没有审批器｜默认拒绝。&quot;, &quot;返回｜[DENIED] 需要审批但未配置审批器&quot;]], [&quot;允许 MCP&quot;, [&quot;mcp hello｜模型选择 demo__echo。&quot;, &quot;批准｜向本地 stdio 子进程发送请求。&quot;, &quot;响应｜MCP echo: hello&quot;, &quot;下一轮｜模型根据工具结果作答。&quot;]], [&quot;分支与重启&quot;, [&quot;保存｜记录 math 记忆与 demo done 检查点。&quot;, &quot;fork｜新会话保留父会话与分支位置。&quot;, &quot;更新模型｜Agent activation 从 1 变为 2。&quot;, &quot;原会话｜仍可读取，状态为 idle。&quot;]], [&quot;中途取消&quot;, [&quot;Web｜已显示部分增量。&quot;, &quot;取消｜通知模型流和协作任务停止。&quot;, &quot;检查日志｜核对最后一次已提交消息。&quot;, &quot;恢复｜待确认的工具先人工处理，避免重复执行。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">12 + 30</button><button type="button">拒绝 MCP</button><button type="button">允许 MCP</button><button type="button">分支与重启</button><button type="button">中途取消</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 一次请求如何执行？

<figure class="hx hx-sequence"><figcaption>输入 12 + 30 后的两次请求</figcaption><div class="hx-map"><div><span>CLI / Web → Session<small>追加用户消息，取得会话执行权</small></span></div><div><span>AgentLoop → Adapter<small>第 1 步 · 发送上下文和工具列表</small></span></div><div><span>Adapter → Host<small>文本增量立即显示</small></span><span>Adapter → ToolRuntime<small>add 的调用参数为 12 和 30</small></span></div><div><span>ToolRuntime → Session<small>按 call ID 把 42 写回历史</small></span></div><div><span>AgentLoop → Adapter<small>第 2 步 · 重建包含工具结果的上下文</small></span></div><div><span>Session<small>提交最终消息，回到 idle</small></span><span>CLI / Web<small>显示“工具结果：42”</small></span></div></div></figure>

1. 在明确的会话范围进入请求，取得单会话锁，并为当前任务保留独立取消信号。
2. 追加 user 事件，从日志 replay 出模型历史；根据预算构建 system、memory、skills 与已授权工具清单。
3. Adapter 消费模型流，同时把文本增量发送给 Host。模型消息完成后提交，若含工具调用则逐个进入工具 Runtime。
4. 执行前校验和审批；以 call ID 保存结果，重新构建 context 并继续模型请求。
5. 当最终回答结束时提交会话；若中途取消且有待确认调用，则保留未知状态，之后人工核查与恢复。

同一会话串行，不同会话可以独立处理。流式输出是临时展示，不等于事件已持久化。

## 入口与模型选择

原毕业练习支持 Mock、Ollama 和 DeepSeek。Mock 可离线运行固定工具实验；Ollama 可测试本地支持工具的 Qwen 模型；DeepSeek 可配置真实 API。

在对应的本地练习目录（Node.js 22.18+）：

```bash
npm run demo    # 离线 Mock，并启动本地 MCP demo 子进程
npm run cli     # 交互式命令行
npm run web     # 本地 http://127.0.0.1:3000
npm test
```

测试时可先发送 12 + 30 或“现在时间”，再启用 MCP_DEMO=1 测试 echo 和人工审批。CLI 与 Web 不要同时将同一 DATA_DIR 作为写入目录。Web 是单用户本地演示，仅监听回环地址，不要将其公开部署。

例如在自己的 Ollama 环境下，选择 ollama list 中真实存在并支持所需协议的模型标签：

```bash
PROVIDER=ollama MODEL='你的模型标签' \
  BASE_URL=http://127.0.0.1:11434/v1 npm run cli
```

DeepSeek 入口使用本地环境的 DEEPSEEK_API_KEY，绝不把密钥提交到 Git。真实模型的 tool 能力、兼容 SSE、非思考模式及上下文预算需按照目标接口调整。之前的实验没有真实远程模型联调。

## MCP、审批与资源归属

本地 MCP demo 使用 Node 子进程与 stdio JSON-RPC，支持最小工具发现、调用与 text 返回。只启动宿主预先配置且信任的服务，使用 allowlist，必要工具默认请求审批，不能让模型指定任意可执行文件。

MCP 进程由 plugin scope 管理。卸载时关闭 transport，并等待进程终止。取消某个共享连接的请求可能影响其他请求；操作系统用户权限、沙箱与远端幂等仍需独立设计。

## 如何阅读毕业项目？

| 文件或模块 | 作用 |
| --- | --- |
| harness/app.ts | Host 组装、AgentLoop、模型切换、请求 scope |
| adapter.ts / sse.ts | 供应商协议和流式工具分片 |
| tool-runtime.ts / tool-schema.ts | 校验、中间件、审批、执行 |
| tool-mcp.ts / mcp-stdio.ts | MCP 注册、子进程协议 |
| session-store.ts / session-projection.ts / session-storage.ts | 锁、提交、恢复与持久化 |
| ce-context.ts / ce-history.ts | 预算与历史压缩 |
| ce-prompt.ts / ce-memory.ts | Skills、Prompt 与范围记忆 |
| cli.ts / web.ts | 命令行与本地 Web 接口 |
| context.ts / registry.ts / reflect.ts / fiber.ts / events.ts / resources.ts | 第 11 课的插件内核 |

先沿 app.ts 的创建入口看服务如何安装，再追踪一次请求；最后测试热更新、会话恢复和资源清理。不要把文件都读完才尝试运行。

## 验证与下一步

之前的离线验证记录共 182 项测试通过：87 项内核回归、82 项复用业务模块测试与 13 项集成测试。集成测试包括本地 HTTP SSE、审批交互、stdio 子进程、模拟上游 API、取消和同会话冲突。没有验证真实远程模型与第三方 MCP 服务的兼容性。

实践项目有明确边界：单用户、单进程写入、可信本地插件、有限协议子集、协作取消、启发式预算以及未确认工具结果需人工处理；它不提供生产认证、系统沙箱或 exactly-once 语义。

下一步我希望重点验证三件事：

- 重写 AgentLoop 的控制流程，确保工具失败、流中断和步数限制都能被观察。
- 在模型服务 A 与 B 之间切换，检查旧请求清理和已有会话保留。
- 为任务加入独立的 Steering 输入队列，明确新用户指令的生效边界，再与 Session 恢复机制整合；这是下一阶段练习，不是已经实现的功能。

从最小 Agent Loop 开始，到完整的插件运行环境，再回到实际应用。现在遇到新的 Agent 框架时，我可以沿业务请求链和模块生命周期两条线阅读，而不是只看目录中有多少模块。

## 配套工程与源码

[下载第 12 课完整 TypeScript 工程（ZIP）](/examples/harness-12.zip)

解压后进入 `harness-12` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>harness/app.ts · 133 行</summary>

```ts
import { Context } from '../context.ts'
import type { Fiber } from '../fiber.ts'
import { deadline } from '../resources.ts'
import { SessionStore } from './session-store.ts'
import { ContextBuilder } from './ce-context.ts'
import { SystemPrompt, SkillRegistry } from './ce-prompt.ts'
import { MemoryStore, type Memory } from './ce-memory.ts'
import type { Budget } from './ce-types.ts'
import { ToolRuntime, type Approver } from './tool-runtime.ts'
import type { Execution, Decision, ToolResult } from './tool-types.ts'
import type { LlmAdapter, GenerateOptions, StreamChunk } from './types.ts'
import { OpenAICompatibleAdapter } from './adapter.ts'
import { MockAdapter } from './mock.ts'
import { StdioMcp } from './mcp-stdio.ts'
import { installMcp } from './tool-mcp.ts'
import { readFile, appendFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
type Maybe<T> = T | Promise<T>
export type ModelConfig = { provider:'mock'|'ollama'|'deepseek'; model?:string; baseURL?:string; apiKey?:string; adapter?:LlmAdapter }
export type Config = { dataDir:string; model:ModelConfig; budget?:Budget; mcp?:{command:string;args:string[];allowlist:string[]}; skills?:{id:string;description:string;instructions:string}[] }
export const DEFAULT_BUDGET:Budget={window:8192,outputReserve:1024,safetyReserve:256,toolResultBytes:2048,memoryBudget:400,summaryBudget:500}
export type RunEvent = {type:'text';text:string}|{type:'status';status:'busy'|'idle'}|{type:'tool';name:string;id:string;result?:ToolResult}|{type:'context';estimated:number;limit:number;dropped:number}|{type:'request';step:number}
export type RunOptions = { signal?:AbortSignal; approve?:Approver; onEvent?:(e:RunEvent)=>void; skills?:string[]; timeoutMs?:number }
declare module '../context.ts' {interface Services { hLlm:LlmRuntime; hTools:ToolRuntime; hSessions:SessionStore; hContext:ContextBuilder; hMemory:LocalMemory; hSkills:SkillRegistry; hPrompt:SystemPrompt; hAgent:AgentLoop }}
declare module '../events.ts' {
  interface Events {'harness/event'(id:string,event:RunEvent):void}
  interface MiddlewareEvents {
    'harness/llm'(o:GenerateOptions,next:()=>AsyncIterable<StreamChunk>):AsyncIterable<StreamChunk>
    'harness/pre'(exec:Execution,next:()=>Maybe<Decision>):Maybe<Decision>
    'harness/execute'(exec:Execution,next:()=>Maybe<ToolResult>):Maybe<ToolResult>
    'harness/post'(exec:Execution,result:ToolResult,next:()=>Maybe<ToolResult>):Maybe<ToolResult>
  }
}
export class LocalMemory extends MemoryStore {
  constructor(privatePath:string){super();this.path=privatePath}
  private path:string
  static async open(path:string){const m=new LocalMemory(path);let text:string;try{text=await readFile(path,'utf8')}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return m;throw e}for(const l of text.split('\n').filter(Boolean)){const r=JSON.parse(l) as Memory;if(typeof r.id!=='string'||typeof r.scope!=='string'||typeof r.text!=='string'||!Array.isArray(r.tags)||!r.tags.every(t=>typeof t==='string'))throw new Error('Invalid memory');m.put(r)}return m}
  private tail=Promise.resolve()
  remember(scope:string,tags:string[],text:string){
    if(!text.trim()||text.length>2000||!tags.length||tags.length>20||tags.some(t=>!t.trim()||t.length>100))throw new Error('Invalid memory')
    const record={id:randomUUID(),scope,tags:[...tags],text};const p=this.tail.then(async()=>{await appendFile(this.path,JSON.stringify(record)+'\n',{mode:0o600,flush:true});this.put(record)});this.tail=p.catch(()=>{});return p
  }
}
export class LlmRuntime {
  constructor(privateCtx:Context,adapter:LlmAdapter){this.ctx=privateCtx;this.adapter=adapter}
  private ctx:Context;private adapter:LlmAdapter
  stream(o:GenerateOptions){return this.ctx.waterfall('harness/llm',o,()=>this.adapter.stream(o))}
}
export function createAdapter(c:ModelConfig):LlmAdapter{
  if(c.adapter)return c.adapter
  if(c.provider==='mock')return new MockAdapter()
  if(!c.model)throw new Error('MODEL is required')
  if(c.provider==='deepseek'&&!c.apiKey)throw new Error('DEEPSEEK_API_KEY required')
  return new OpenAICompatibleAdapter({model:c.model,baseURL:c.baseURL??(c.provider==='ollama'?'http://127.0.0.1:11434/v1':'https://api.deepseek.com'),apiKey:c.apiKey,extra:c.provider==='ollama'?{reasoning_effort:'none'}:{thinking:{type:'disabled'}}})
}
const modelPlugin={name:'llm-provider',apply(ctx:Context,c:ModelConfig){ctx.provide('hLlm',new LlmRuntime(ctx,createAdapter(c)))}}
const toolsPlugin={name:'tools',apply(ctx:Context){const tools=new ToolRuntime();ctx.provide('hTools',tools)
  ctx.effect(()=>tools.onPre((exec,next)=>ctx.waterfall('harness/pre',exec,next)))
  ctx.effect(()=>tools.onExecute((exec,next)=>ctx.waterfall('harness/execute',exec,next)))
  ctx.effect(()=>tools.onPost(({exec,result},next)=>ctx.waterfall('harness/post',exec,result,next)))
  ctx.effect(()=>tools.register({name:'add',description:'Add two finite numbers',parameters:{type:'object',properties:{a:{type:'number'},b:{type:'number'}},required:['a','b'],additionalProperties:false},parallelSafe:true,execute(a){const v=Number(a.a)+Number(a.b);if(!Number.isFinite(v))throw new Error('overflow');return String(v)}}))
  ctx.effect(()=>tools.register({name:'get_time',description:'Current server time in ISO 8601',parameters:{type:'object',properties:{},additionalProperties:false},parallelSafe:true,execute:()=>new Date().toISOString()}))
}}
export class AgentLoop {
  private busy=new Set<string>()
  constructor(privateCtx:Context,privateBudget:Budget){this.ctx=privateCtx;this.budget=privateBudget}
  private ctx:Context;private budget:Budget
  async run(id:string,input:string|undefined,opts:RunOptions={}):Promise<string>{
    if(this.busy.has(id))throw new Error('Session already running')
    // Capture service references and activation lifetime, not dynamic ctx after await.
    const {hSessions:sessions,hLlm:llm,hTools:tools,hContext:builder}=this.ctx
    this.busy.add(id)
    const emit=(e:RunEvent)=>{try{this.ctx.events.report('harness/event',id,e)}catch{};try{opts.onEvent?.(e)}catch{/* host observer cannot change transaction */}}
    let result='';let task:ReturnType<Context['spawn']>|undefined
    try {
      task=this.ctx.spawn(async activation=>{
        const parent=opts.signal?AbortSignal.any([activation,opts.signal]):activation
        const d=deadline(opts.timeoutMs??180_000,parent)
        try {
          d.signal.throwIfAborted();emit({type:'status',status:'busy'});let step=0;let advertised=new Set<string>()
          result=await sessions.run(id,input,(messages)=>{
            d.signal.throwIfAborted();emit({type:'request',step:++step});const schemas=tools.list();advertised=new Set(schemas.map(t=>t.name))
            const built=builder.build({history:messages.filter(m=>m.role!=='system'),tools:schemas,allowedTools:advertised,scope:id,skillIds:opts.skills,budget:this.budget})
            emit({type:'context',estimated:built.estimatedInput,limit:built.inputLimit,dropped:built.droppedTurns})
            return llm.stream({messages:built.messages,tools:built.tools,maxTokens:built.outputReserve,signal:d.signal})
          },async call=>{
            emit({type:'tool',id:call.id,name:call.name});if(!advertised.has(call.name))return '[DENIED] Tool was not advertised in this model request';const output=await tools.execute(call,{sessionId:id,signal:d.signal,approver:opts.approve,timeoutMs:30_000})
            emit({type:'tool',id:call.id,name:call.name,result:output})
            // A timed out tool could have external side effects: leave pending instead of automatic retry.
            if(output.isError&&(['TIMEOUT','CANCELLED'].includes(output.code)||(call.name.startsWith('demo__')&&['TOOL_ERROR','REMOTE_ERROR','MIDDLEWARE_ERROR'].includes(output.code))))throw new Error('Tool outcome uncertain; inspect and resolve pending call')
            return output.isError?`[${output.code}] ${output.content}`:output.content
          },{signal:d.signal,onDelta:text=>emit({type:'text',text})})
        } finally {d.close();emit({type:'status',status:'idle'})}
      },'agent request '+id)
      await task.done;return result
    }finally{this.busy.delete(id);if(task)await task.dispose()}
  }
}
export async function createHarness(config:Config){
  const app=new Context();let model:Fiber
  try{
    // Open single-writer store before publishing it; dependency ordering of other modules is intentionally shuffled.
    const sessions=await SessionStore.open(config.dataDir)
    const memory=await LocalMemory.open(join(config.dataDir,'memory.jsonl.data'))
    const agent=app.plugin({name:'agent-loop',inject:['hSessions','hLlm','hTools','hContext'],apply(ctx){ctx.provide('hAgent',new AgentLoop(ctx,config.budget??DEFAULT_BUDGET))}})
    const context=app.plugin({name:'context-builder',inject:['hMemory','hPrompt','hSkills'],apply(ctx){ctx.provide('hContext',new ContextBuilder(ctx.hPrompt,ctx.hMemory,ctx.hSkills))}})
    app.plugin({name:'session-store',apply(ctx){ctx.provide('hSessions',sessions)}})
    app.plugin({name:'memory',apply(ctx){ctx.provide('hMemory',memory)}})
    app.plugin({name:'prompt',apply(ctx){const p=new SystemPrompt();ctx.provide('hPrompt',p);ctx.effect(()=>p.section({id:'persona',order:0,render:()=> 'You are a helpful assistant. Use tools when necessary. Never repeat uncertain side-effecting actions.'}))}})
    app.plugin({name:'skills',apply(ctx){const s=new SkillRegistry();ctx.provide('hSkills',s);for(const skill of config.skills??[{id:'math',description:'Arithmetic',instructions:'Use add for addition; explain the result.'}])ctx.effect(()=>s.register(skill))}})
    const tools=app.plugin(toolsPlugin);model=app.plugin(modelPlugin,config.model)
    await app.flush();await Promise.all([agent.ready,context.ready,tools.ready,model.ready]);if(!app.get('hAgent'))throw new Error('Agent not ready')
    if(config.mcp){const mcp=app.plugin({name:'mcp-client',inject:['hTools'],async apply(ctx){
      const m=new StdioMcp(config.mcp!.command,config.mcp!.args)
      ctx.effect(()=>()=>m.close());await m.initialize(ctx.signal)
      const unregister=await installMcp(ctx.hTools,m,'demo',config.mcp!.allowlist)
      // Setup-return cleanup is tracked even when cancellation arrived while connecting.
      return unregister
    }});await mcp.ready;await app.flush()}
    return {app,model,agent,sessions,memory,run:(id:string,input:string|undefined,opts?:RunOptions)=>{const a=app.get('hAgent');if(!a)throw new Error('Agent unavailable');return a.run(id,input,opts)},close:()=>app.dispose()}
  }catch(e){await app.dispose();throw e}
}
export type Harness=Awaited<ReturnType<typeof createHarness>>
export function envConfig():Config{
  const provider=process.env.PROVIDER??'mock';if(!['mock','ollama','deepseek'].includes(provider))throw new Error('Invalid PROVIDER')
  const window=process.env.CONTEXT_WINDOW?Number(process.env.CONTEXT_WINDOW):DEFAULT_BUDGET.window
  let customMcp:Config['mcp']
  if(process.env.MCP_CONFIG){const x=JSON.parse(readFileSync(process.env.MCP_CONFIG,'utf8'));if(typeof x.command!=='string'||!x.command||!Array.isArray(x.args)||!x.args.every((a:unknown)=>typeof a==='string')||!Array.isArray(x.allowlist)||!x.allowlist.every((a:unknown)=>typeof a==='string'))throw new Error('Invalid MCP_CONFIG');customMcp=x}
  return {dataDir:process.env.DATA_DIR??'.minidsh',model:{provider:provider as ModelConfig['provider'],model:process.env.MODEL,baseURL:process.env.BASE_URL,apiKey:process.env.DEEPSEEK_API_KEY},budget:{...DEFAULT_BUDGET,window},...(customMcp?{mcp:customMcp}:process.env.MCP_DEMO==='1'?{mcp:{command:process.execPath,args:[...process.execArgv.filter(a=>a==='--experimental-strip-types'),fileURLToPath(new URL('./mcp-demo-server.ts',import.meta.url))],allowlist:['echo']}}:{})}
}
```

</details>

<details><summary>harness/demo.ts · 19 行</summary>

```ts
import {createHarness} from './app.ts'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
const dir=await mkdtemp(join(tmpdir(),'minidsh-demo-'))
const h=await createHarness({dataDir:dir,model:{provider:'mock'},mcp:{command:process.execPath,args:[...process.execArgv.filter(a=>a==='--experimental-strip-types'),fileURLToPath(new URL('./mcp-demo-server.ts',import.meta.url))],allowlist:['echo']}})
try{
 const id=await h.sessions.create();console.log('Session:',id)
 const trace=(e:unknown)=>console.log(JSON.stringify(e))
 console.log('RESULT',await h.run(id,'12 + 30',{onEvent:trace,skills:['math']}))
 console.log('DENY',await h.run(id,'mcp hello'))
 console.log('ALLOW',await h.run(id,'mcp hello',{approve:()=>({allow:true}),onEvent:trace}))
 await h.memory.remember(id,['math'],'Use concise math explanations.')
 const checkpoint=await h.sessions.checkpoint(id,'demo done');const branch=await h.sessions.fork(id,checkpoint.seq)
 console.log('FORK',branch,'parent',(await h.sessions.snapshot(branch)).header.parent)
 const before=h.agent.activation;await h.model.update({provider:'mock'});await h.app.flush();console.log('Agent activation',before,'->',h.agent.activation)
 console.log('Session still', (await h.sessions.snapshot(id)).phase)
}finally{await h.close();await rm(dir,{recursive:true,force:true})}
```

</details>

<details><summary>harness/mock.ts · 16 行</summary>

```ts
import {randomUUID} from 'node:crypto'
import type {GenerateOptions,LlmAdapter,StreamChunk} from './types.ts'
export class MockAdapter implements LlmAdapter {
  async *stream(o:GenerateOptions):AsyncGenerator<StreamChunk>{
    o.signal?.throwIfAborted();const last=o.messages.at(-1)!
    if(last.role==='tool'){yield {type:'text',text:'工具结果：'};yield {type:'text',text:last.content};return}
    const text=last.content; const sum=text.match(/(-?\d+(?:\.\d+)?)\s*\+\s*(-?\d+(?:\.\d+)?)/)
    const mcp=text.match(/^mcp\s+(.+)$/i)
    const tool=sum?'add':mcp?'demo__echo':/time|时间/i.test(text)?'get_time':undefined
    if(tool&&o.tools?.some(t=>t.name===tool)){
      yield {type:'text',text:'正在调用工具。\n'}
      yield {type:'tool-call',call:{id:randomUUID(),name:tool,arguments:JSON.stringify(sum?{a:Number(sum[1]),b:Number(sum[2])}:mcp?{text:mcp[1]}:{})}};return
    }
    for(const chunk of ['离线 Mock：',text]){o.signal?.throwIfAborted();yield {type:'text',text:chunk}}
  }
}
```

</details>

<details><summary>harness/mcp-stdio.ts · 63 行</summary>

```ts
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { deadline } from '../resources.ts'
import type { McpPort, RemoteTool } from './tool-mcp.ts'
// Deliberately limited MCP 2025-06-18 client. Only trusted host config may choose executable.
export class StdioMcp implements McpPort {
  private child: ChildProcessWithoutNullStreams
  private next = 0
  private pending = new Map<number, {resolve: (x: any)=>void; reject: (e: unknown)=>void}>()
  private closed: Promise<void>
  private closing?: Promise<void>
  private ended = false
  constructor(command: string, args: string[]) {
    this.child = spawn(command,args,{shell:false,stdio:'pipe',env:{PATH:process.env.PATH,HOME:process.env.HOME}})
    this.child.stderr.resume()
    this.closed = new Promise(resolve => this.child.once('close',()=>{this.ended=true;this.fail(new Error('MCP transport closed'));resolve()}))
    this.child.on('error',e=>this.fail(e)); this.child.stdin.on('error',e=>this.fail(e))
    const lines = createInterface({input:this.child.stdout,crlfDelay:Infinity})
    lines.on('line',line=>{
      try {
        if (Buffer.byteLength(line)>1_000_000) throw new Error('MCP frame too large')
        const msg=JSON.parse(line)
        if (msg.jsonrpc!=='2.0') throw new Error('Invalid JSON-RPC')
        if (typeof msg.method==='string') { // notifications ignored; server requests not supported
          if (msg.id!==undefined) this.send({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'Method not supported'}})
          return
        }
        const p=this.pending.get(msg.id); if (!p) return
        this.pending.delete(msg.id)
        if (msg.error) p.reject(new Error('MCP: '+String(msg.error.message)))
        else if (!Object.hasOwn(msg,'result')) p.reject(new Error('Missing MCP result'))
        else p.resolve(msg.result)
      } catch(e){this.fail(e);void this.close()}
    })
  }
  private fail(e: unknown){for(const p of this.pending.values())p.reject(e);this.pending.clear()}
  private send(msg: object){if(this.ended||this.closing)throw new Error('MCP closed');this.child.stdin.write(JSON.stringify(msg)+'\n')}
  private async rpc<T>(method: string,params: object, parent?:AbortSignal):Promise<T>{
    const d=deadline(15_000,parent);const id=++this.next
    // On cancellation, close this transport and join subprocess. No claim of remote rollback.
    const abort=()=>{void this.close()}
    try {
      d.signal.throwIfAborted();d.signal.addEventListener('abort',abort,{once:true})
      const value=await new Promise<T>((resolve,reject)=>{this.pending.set(id,{resolve,reject});try{this.send({jsonrpc:'2.0',id,method,params})}catch(e){this.pending.delete(id);reject(e)}})
      d.signal.throwIfAborted();return value
    }finally{d.close();d.signal.removeEventListener('abort',abort);if(d.signal.aborted)await this.close()}
  }
  async initialize(signal?:AbortSignal){
    const r=await this.rpc<{protocolVersion:string;capabilities:{tools?:unknown}}>('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'MiniDSH',version:'1.0'}},signal)
    if(r.protocolVersion!=='2025-06-18'||!r.capabilities?.tools)throw new Error('Unsupported MCP protocol/capabilities')
    this.send({jsonrpc:'2.0',method:'notifications/initialized'})
  }
  listTools(cursor?:string){return this.rpc<{tools:RemoteTool[];nextCursor?:string}>('tools/list',cursor?{cursor}:{})}
  callTool(name:string,args:Record<string,unknown>,signal:AbortSignal){return this.rpc<{content:unknown[];isError?:boolean}>('tools/call',{name,arguments:args},signal)}
  close():Promise<void>{
    if(this.closing)return this.closing
    this.closing=Promise.resolve().then(async()=>{
      this.child.stdin.end();if(!this.ended)this.child.kill('SIGTERM')
      const timer=setTimeout(()=>{if(!this.ended)this.child.kill('SIGKILL')},500)
      try{await this.closed}finally{clearTimeout(timer)}
    });return this.closing
  }
}
```

</details>

### 运行说明与实现边界

基于第十一课 Mini Cordis（根目录保留原框架源码和 87 项回归测试），复用第三至六课的业务模块，集成 CLI、Web、Mock / Ollama / DeepSeek、JSONL、MCP stdio、审批、协作取消。教学实现，不是官方 Cordis、DeepSeek Harness 或 Pi 的兼容替代品。

**Quick start**

推荐 Node.js >=22.18（支持直接运行可擦除 TypeScript）。没有第三方运行时依赖。

```bash
npm run demo       # 无模型，无网络；实际启动 MCP demo 子进程
npm run cli        # 交互输入 12 + 30 或 现在时间
npm run web        # http://127.0.0.1:3000
npm test          # 182 tests
npm install       # 仅用于安装 TypeScript / Node 类型开发依赖
npm run check
```

本次实际运行 Node 22.16.0 + `--experimental-strip-types`、TypeScript 5.8.3；`test-output.txt` 和 `demo-output.txt` 为本次真实运行记录。若使用 22.16，请直接执行 `node --experimental-strip-types harness/cli.ts` 等，或设置 `NODE_OPTIONS=--experimental-strip-types`（子进程继承规则可能不同；推荐升级）。

**CLI**

`/new`, `/list`, `/use ID`, `/status`, `/checkpoint LABEL`, `/fork [SEQ]`, `/resolve NOTE`, `/resume`, `/remember TAG1,TAG2 TEXT`, `/quit`。Ctrl+C 取消当前请求（空闲时退出）。输入 `mcp hello`（需开启 MCP demo）会弹出审批；默认拒绝。

非交互命令（审批一律默认拒绝）：

```bash
ID=$(npm run --silent cli -- new)
npm run --silent cli -- ask "$ID" '12 + 30'
npm run --silent cli -- show "$ID"
```

`SESSION_ID` 指定交互 CLI 的起始会话。CLI 与 Web 不要同时使用同一个 DATA_DIR；项目假定单进程单写者，不提供跨进程锁。

**Web**

```bash
MCP_DEMO=1 npm run web
```

浏览器打开 http://127.0.0.1:3000 。使用输入框发送 `12 + 30`，再发送 `mcp hello`，分别尝试拒绝/允许。可以新建会话、查看历史、建立 checkpoint、创建分支、取消流式请求、恢复模型轮次及手动保存记忆。浏览器以 fetch + SSE 读取增量，审批使用单独 POST。后端仅监听 127.0.0.1，使用本地 token/Host/Origin 校验；这是单用户本地演示，不是生产认证或安全沙箱。不要公开端口，不要部署到公网。

**Ollama / Qwen**

```bash
ollama list
PROVIDER=ollama MODEL='qwen3:30b' BASE_URL=http://127.0.0.1:11434/v1 npm run cli
```

以 `ollama list` 显示的实际模型标签替换示例。模型必须支持 tools 和 OpenAI 兼容 SSE。可用 SSH 隧道访问自己的 Ubuntu Ollama 服务（在客户端运行）：

```bash
ssh -N -L 11434:127.0.0.1:11434 user@your-server
```

在另一个终端运行上述 npm 命令。不需要把 Ollama 暴露到公网。对于不支持 `reasoning_effort: none` 的模型/版本，调整 `createAdapter()` 的 extra 或选择非思考模型。实际模型上下文配置要大于等于 CONTEXT_WINDOW；默认 8192。模型端输出上限通过 max_tokens=1024 设置；可改 DEFAULT_BUDGET。预算为 UTF-8 字节启发式估计而非真实 tokenizer。

**DeepSeek**

```bash
# 先在本地设置 DEEPSEEK_API_KEY，避免将密钥提交到 Git
PROVIDER=deepseek MODEL='你的实际模型ID' BASE_URL=https://api.deepseek.com npm run cli
```

使用 Chat Completions 非思考模式 `thinking: {type:'disabled'}`，因为教学版不保存 reasoning_content。选择支持该模式和 tools 的模型。API 可能计费。真实 Ollama 和 DeepSeek 未联调；通过注入 fetch 测试了 SSE HTTP 协议、工具分片、错误与取消。

**MCP**

```bash
MCP_DEMO=1 npm run cli
# 输入：mcp hello
```

真正的本地 Node 子进程通过 stdio JSON-RPC 实现 `initialize` / `notifications/initialized` / `tools/list` / `tools/call`，固定支持 2025-06-18 版本、分页发现、text content、allowlist、审批、断开清理。名称 `demo__echo`。外部可信 server 可用宿主配置（JSON 示例）:

```json
{"command":"node","args":["/absolute/path/to/trusted-server.js"],"allowlist":["echo"]}
```

```bash
MCP_CONFIG=/path/to/mcp.json npm run cli
```

只运行信任的可执行文件；配置不能由模型或 Web 输入控制。子进程不继承 API key 等环境变量（仅 PATH/HOME）；仍拥有当前用户的系统权限，不是 OS sandbox。MCP 子集不支持 sampling、resources、prompts、动态工具列表通知、Streamable HTTP、任意协议版本、图像/资源内容、完整 JSON Schema。遇到不支持的 schema 拒绝注册。取消请求会关闭整个 transport 并等待子进程退出，可能影响同一连接的其他请求；需重启 MCP 插件/应用才能恢复，不能证明远端副作用撤销。真实第三方 MCP server 未测试。工具审批不等于对服务器启动的授权；服务器启动由操作者配置决定。

**配置与数据**

`PROVIDER=mock|ollama|deepseek`、`MODEL`、`BASE_URL`、`DEEPSEEK_API_KEY`、`DATA_DIR`（默认 `.minidsh`）、`CONTEXT_WINDOW`、`PORT`、`SESSION_ID`、`SKILLS=math`、`MCP_DEMO=1`、`MCP_CONFIG`。`createHarness({dataDir,model,budget,skills,mcp})` 可编程配置。

会话：`DATA_DIR/<uuid>.jsonl`。仅 append、seq、ts、fsync，重启 replay；checkpoint 是逻辑标记不是物理快照；fork 复制完成轮次前缀并记录父 ID。取消或崩溃时若有 pending tool，不自动执行或重放；先人工检查，`/resolve NOTE` 为该 pending call 追加 outcome unknown，再 `/resume`。有多个 pending call 时逐一处理。恢复模型阶段可能再次产生工具调用；不能保证 exactly-once。日志损坏或尾部撕裂时 fail closed，备份后人工修复；不自动删除数据。

Memory：`memory.jsonl.data` 中显式保存会话范围记忆；按标签匹配、预算内注入 user-role reference envelope，不自动提取、不是 vector database，分支新 ID 不自动继承记忆。Skill：受信任宿主注册、按请求选中；默认 `math`，不会授予工具权限。历史压缩为确定性摘录，不改原始日志；当前轮工具链保持完整、工具结果只截断模型视图。无模型总结或持久化 compaction event。

**Source reading order**

| File | Responsibility |
|---|---|
| `harness/app.ts` | Host composition, typed services, AgentLoop, request scope, model selection, memory |
| `harness/session-store.ts` | Request loop under per-session mutex, commit and recovery |
| `harness/session-projection.ts` / `session-storage.ts` | Pure replay / durable writes |
| `harness/adapter.ts` / `sse.ts` | SSE -> text/tool-call; provider wire format |
| `harness/tool-runtime.ts` / `tool-schema.ts` | Validation, middleware, approval, cooperative deadline |
| `harness/tool-mcp.ts` / `mcp-stdio.ts` | Allowlisted registration / real JSON-RPC stdio |
| `harness/ce-context.ts` / `ce-history.ts` | Context budget and whole-turn compaction |
| `harness/ce-prompt.ts` / `ce-memory.ts` | Reviewed skills, ordered sections, scoped memory |
| `harness/cli.ts` / `web.ts` / `web.html` | CLI and HTTP SSE host |
| `context.ts` / `registry.ts` / `reflect.ts` / `fiber.ts` / `events.ts` / `resources.ts` | Lesson 11 kernel (unchanged) |

**Test coverage**

87 kernel regressions + 82 reused module tests (15 adapter, 24 tool, 20 session, 23 context) + 13 integration tests = 182. Older standalone Agent loop tests in lessons 3, 4, 6 are replaced by integrated tests. The lesson 5 separate-process CLI test was adapted to the new CLI and DATA_DIR. Test cases include real local HTTP SSE + approval and stdio child, mocked upstream API, hot restart abort, same-session rejection and independent sessions, unknown tool recovery, noncooperative deadline joining, unadvertised tool rejection. No remote APIs, no browser automation in this verification.

**Limitations and design decisions**

- Single user, trusted local plugins, no shell/file-write tools, no OS-level sandbox; never execute arbitrary commands supplied by the model. Demo local tools add/time plus explicit MCP. In-process plugins are trusted code and may bypass conventions.
- Session loop uses serial tool execution to keep replay/commit order; ToolRuntime retains opt-in bounded parallel batch API for independent safe tools. Not a full coding agent or multi-agent system.
- Provider plugin owns one active adapter (not original Mini Harness's multi-provider map); hot update changes service revision and restarts the AgentLoop. Existing sessions persist. Direct host calls to raw services outside the managed Agent run are host responsibility.
- `ctx.spawn` tracks Agent requests. Uncooperative promises can delay teardown indefinitely; timeout is cooperative, not a guaranteed wall-clock bound. No forced process isolation for arbitrary JS. Error after external side effects may be ambiguous; never assume an error proves no action occurred.
- Streaming is tentative until committed. Session storage uses a single process writer; no durable external tool idempotency, transactional outbox, cross-process lock or database-level exactly-once guarantees. Memory logs are simpler and not transactional with session logs.
- Context budgets are estimates; output limit and provider actual tokenizer may differ. Data can contain prompt injection; prompts, allowlists and approval help but do not constitute a complete security boundary. No encrypted session logs, retention/rotation, unbounded input protection everywhere or hardened network transport.
- Upstream API adapter supports text, single choice, tool calls, OpenAI compatible SSE `[DONE]`, non-thinking mode. No full multimodal/provider-specific reasoning support. The demo MCP server is trusted and tiny. Production use official MCP SDK and validated schema library.

**Source comparison**

Pi: https://github.com/earendil-works/pi — `packages/agent/src/agent-loop.ts`, `packages/coding-agent/src/core/agent-session.ts`, `packages/coding-agent/src/core/session-manager.ts`. Main branch inspected 2026-12-17; not pinned commit. Pi is extensible and has explicit session coordination, steer/follow-up queues, branching and compaction; the architectural contrast is not whether plugins exist but whether a generic DI/lifecycle kernel coordinates application modules.

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
Session: id-2f6996
{"type":"status","status":"busy"}
{"type":"request","step":1}
{"type":"context","estimated":362,"limit":6912,"dropped":0}
{"type":"text","text":"正在调用工具。\n"}
{"type":"tool","id":"id-3bf016","name":"add"}
{"type":"tool","id":"id-3bf016","name":"add","result":{"content":"42","isError":false}}
{"type":"request","step":2}
{"type":"context","estimated":445,"limit":6912,"dropped":0}
{"type":"text","text":"工具结果："}
{"type":"text","text":"42"}
{"type":"status","status":"idle"}
RESULT 工具结果：42
DENY 工具结果：[DENIED] 需要审批但未配置审批器
{"type":"status","status":"busy"}
{"type":"request","step":1}
{"type":"context","estimated":593,"limit":6912,"dropped":0}
{"type":"text","text":"正在调用工具。\n"}
{"type":"tool","id":"id-739b4b","name":"demo__echo"}
{"type":"tool","id":"id-739b4b","name":"demo__echo","result":{"content":"MCP echo: hello","isError":false}}
{"type":"request","step":2}
{"type":"context","estimated":683,"limit":6912,"dropped":0}
{"type":"text","text":"工具结果："}
{"type":"text","text":"MCP echo: hello"}
{"type":"status","status":"idle"}
ALLOW 工具结果：MCP echo: hello
FORK id-d3ad14 parent { id: 'id-2f6996', through: 13 }
Agent activation 1 -> 2
Session still idle
```

</details>
