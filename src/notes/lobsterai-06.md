---
title: "Multi-Agent 与 Persona Scope"
date: "2026-12-24"
description: "结合真实 LobsterAI 源码，理解 Agent Spec、会话绑定、Persona 与 Skills 的隔离、专业 Agent 委派、任务树、异步消息、权限继承、子任务投影与冷恢复。"
series: agent
topic: lobsterai-practice
lesson: 4
subtitle: "Multi-Agent Collaboration, Persona Scope & Delegated Sessions"
tags: [LobsterAI, DeepSeek Harness, Cordis, Multi-Agent, Persona, Subagent]
draft: false
---

**[本课实战源码](https://github.com/moliq1/MoliDSH/tree/main/LobsterAI/lesson-04/)** · [mini-multi-agent.mjs](https://github.com/moliq1/MoliDSH/blob/main/LobsterAI/lesson-04/mini-multi-agent.mjs)

[第一课](/notes/lobsterai-02/)讲了如何将 DSH 变成自己的产品；[第二课](/notes/lobsterai-04/)讲了如何接管模型与原生工具能力；[第三课](/notes/lobsterai-05/)讲了大量工具的披露与执行权限。

现在，假设我们的 AI 助手里已经有三个独立的 Agent：一个软件开发专家、一个资料研究专家、一个文档编辑专家。每个 Agent 可以配置自己的 System Prompt、Skill、工作目录和模型。

如果用户说“分析一个项目，找出关键问题并整理成报告”，主 Agent 如何让三个 Agent 分工？它应该把另外三个 Agent 的人设都塞进自己的 System Prompt 吗？子 Agent 如何知道自己是哪个专家？如果它们共享一个进程，如何避免混用记忆、Skill 与权限？

**本课的核心问题是：如何让多个 Agent 独立工作并相互协作？**

我们从真实源码追踪完整链路：

- 产品 Agent、DSH Agent Preset 和一次运行中的 Agent 实例有何区别。
- Electron 如何构造并同步 Agent Spec，以及如何将一次 Session 绑定到指定产品 Agent。
- Persona Scope 怎样依据真实运行 Session 组装人设、Skill 和工作区信息。
- 主 Agent 如何发现可协作的专家，如何通过统一的 `subagent` 工具启动两类子任务。
- DSH 如何复用任务树、异步通知、`send_message` 与结果投影，LobsterAI 如何补充产品身份绑定及冷恢复。
- 如何限制循环委派、深度、远程范围与权限继承。
- 自己实现一个可运行、可测试的 Mini Multi-Agent Harness，真正理解对应的运行机制。

沿用前面三课的固定源码快照 [`87c83fba5bd7`](https://github.com/netease-youdao/lobsterai/tree/87c83fba5bd7ee2711b323f5580934651270f7dc)。下文链接到该 commit 的实际文件及行号。图示、交互和实战为教学简化，不请求模型 API，也不启动 LobsterAI。

---

## 一、先建立认知：为什么 Multi-Agent 不是简单地多调用几次 LLM

假设我们用上一课的 Mini Tool Governance 实现了一个能完成复杂任务的 Agent。如果它遇到陌生的领域，我们可以在提示词中写：

```text
你既是代码审查专家，也是资料研究专家，也是报告编辑专家。
先检查项目结构，再查找资料，再写成报告。
```

这仍然是同一个 Agent：通常只有一个 Session、一份角色提示词和一套当前工具上下文。它确实可以完成这项工作，但是所有中间结果、推理、权限与模型选择混在一起。

另一种思路是：

<figure class="hx"><figcaption>一个通用 Agent 与三个独立运行的专家</figcaption><div class="hx-map"><div><span>单 Agent<small>一个上下文承担所有职责</small></span><span class="hx-custom">多 Agent<small>主 Agent 负责拆分任务</small></span></div><div><span>软件、研究、写作指令混合</span><span class="hx-custom">开发专家<small>独立 Session、代码 Skills</small></span><span class="hx-custom">研究专家<small>独立 Session、研究 Skills</small></span><span class="hx-custom">编辑专家<small>独立 Session、文档 Skills</small></span></div><div><span>在一个对话中串行积累历史</span><span class="hx-custom">各自执行、发送结果，主 Agent 汇总</span></div></div></figure>

多 Agent 并不必然更快、效果更好。一个简单任务拆成三份会额外消耗启动、上下文与协调成本。真正适合分工的是可以独立推进、有清晰交付边界或需要不同专业配置的任务。

对于产品开发来说，Multi-Agent 的工程难点不在多发几次 HTTP 请求，而在于：

| 问题 | 需要的系统能力 |
| --- | --- |
| 谁是研究专家、谁是代码专家？ | Agent Registry / Agent Spec |
| 谁在当前这个 Session 中运行？ | Session Binding |
| 应该装配哪套角色与 Skill？ | Persona Scope |
| 这次任务交给谁？ | Delegation Routing |
| 子任务运行到哪里了？ | Subagent Session / Task Tree |
| 如何继续指导这个子任务？ | Tree-based Messaging |
| 如何限制无限派生和越权？ | Depth、Ancestry、Collaboration Policy、Permission Guard |
| 进程重启后还能认出专家吗？ | Durable Child Binding、Projection |

**LobsterAI 的策略不是重写 DSH 的整个 Multi-Agent Runtime，而是复用 DSH 原生的 Subagent、Session 和消息机制，在其上增加能够识别产品专家身份的那一层。**

---

## 二、四个不能混淆的概念：Agent Spec、Preset、Session、Tree Name

如果只看到产品界面中有一个“Agent”，很容易混淆下面这些身份。

| 概念 | 例子（教学命名） | 含义 |
| --- | --- | --- |
| 产品 Agent ID | researcher | 用户在 LobsterAI 配置的某个研究专家 |
| DSH Agent Preset | lobsterai、pi | Harness 的运行预设，决定级联插件、提示组织等；不是具体产品专家 ID |
| DSH Session ID / childId | s-100、s-101 | 一次独立运行实例及其历史在 Harness 中的标识 |
| Tree Name | lead、researcher、researcher-2 | 同一任务树中用于寻址已启动成员的短名称 |
| Cowork Session ID | cowork-001 | Electron 产品会话；一个 Root 会话可关联多条原生 DSH 子 Session |

这里使用 s-100 之类的短名称是为了教学，真实 childId 由 randomUUID 生成，并不是顺序数字。

<figure class="hx"><figcaption>一个专家配置可以对应多次不同的运行</figcaption><div class="hx-map"><div><span>产品配置<small>Agent ID = researcher；角色、Skill、模型</small></span></div><div><span class="hx-custom">Root A<small>Cowork A，原生 DSH Session A</small></span><span class="hx-custom">Root B<small>Cowork B，原生 DSH Session B</small></span></div><div><span class="hx-custom">Child A1<small>独立 UUID，tree name researcher</small></span><span class="hx-custom">Child A2<small>独立 UUID，tree name researcher-2</small></span><span class="hx-custom">Child B1<small>独立 UUID，tree name researcher</small></span></div><div><span>同一专家 spec 可以复用<small>每个 child 有不同 Session、历史和任务归属</small></span></div></div></figure>

同一个研究专家可以被两条用户会话分别委派，也可在同一棵树中运行两次。不能把 Agent ID 当作 Session ID；否则一个专家的多个任务会覆盖彼此的状态。

同样，主 Agent 使用 `send_message` 时应该把消息发给已启动的某个树节点，而不是直接发给产品 Agent ID。产品 Agent ID 用于选定**谁来创建任务实例**，Tree Name 用于沟通**已有任务实例**。

<figure class="hx"><figcaption>区分产品身份与运行身份</figcaption><section data-scenarios="[[&quot;一个专家，两次委派&quot;,[&quot;配置｜researcher 只是专家定义。&quot;,&quot;第一次委派｜创建 childId A，tree name researcher。&quot;,&quot;第二次委派｜创建 childId B，tree name researcher-2。&quot;,&quot;结果｜两条独立 Session，角色相同而任务不同。&quot;]],[&quot;跨会话使用相同专家&quot;,[&quot;Cowork A｜自己的 Root DSH Session。&quot;,&quot;Cowork B｜自己的 Root DSH Session。&quot;,&quot;分别创建子节点｜两次都可以选择 researcher。&quot;,&quot;归属｜UUID 与 root 归属区分两次运行。&quot;]],[&quot;发消息给哪个实例&quot;,[&quot;专家目录｜产品 ID researcher。&quot;,&quot;子任务运行｜返回 researcher-2 和 childId。&quot;,&quot;后续沟通｜使用已启动节点 researcher-2。&quot;,&quot;不会新建｜send_message 不是另一次 spawn。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 区分产品身份与运行身份</b><div class="hx-buttons"><button type="button">一个专家，两次委派</button><button type="button">跨会话使用相同专家</button><button type="button">发消息给哪个实例</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 三、回到第一课：Cordis Bundle 如何扩展 DSH 的多 Agent 能力

找到 `dsh-bundles/lobsterai-host/cordis.patch.yml`。这个文件作出了一个非常重要的选择：在 `preset-lobsterai` 中保留原生 Subagent Control 插件，却没有装入 stock `@deepseek-ai/dsh-tool-subagent`；改由 LobsterAI 自己的统一工具注册。

[cordis.patch.yml · L227–L236](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L227-L236)

```yaml
          - id: tool-subagent-control
            name: '@deepseek-ai/dsh-tool-subagent-control'
            config:
              interrupt: false
          # Omit stock `@deepseek-ai/dsh-tool-subagent` in `preset-lobsterai`:
          # `lobster-agent-delegation` registers the unified `subagent` tool
          # (routing configured specialist agents via `agent_id` as well as
          # same-agent subtasks, while preventing specialist impersonation).
          - id: tool-ask-user
            name: '@deepseek-ai/dsh-tool-ask-user'
```

具体负责扩展的两个插件：

[cordis.patch.yml · L257–L270](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L257-L270)

```yaml
    - id: lobster-persona-scope
      name: './plugins/persona-scope.mjs'

    - id: lobster-host-tools
      name: './plugins/host-tools.mjs'

    - id: lobster-tool-disclosure
      name: './plugins/tool-disclosure.mjs'

    - id: lobster-agent-delegation
      name: './plugins/agent-delegation.mjs'

    - id: lobster-approval-guard
      name: './plugins/approval-guard.mjs'
```

它们分别注入不同的服务：

[persona-scope.mjs · L36–L44](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L36-L44)

```javascript
export const name = 'lobster-persona-scope';
export const inject = ['systemPrompt', 'skills'];

export function apply(ctx) {
  const state = getHostState(ctx);
  /** @type {WeakMap<object, string[]>} */
  const sessionRuleUpdates = new WeakMap();
  /** @type {WeakSet<object>} */
  const sessionRulesReplaced = new WeakSet();
```

[agent-delegation.mjs · L50–L54](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L50-L54)

```javascript
export const name = 'lobster-agent-delegation';
export const inject = ['tools', 'subagents', 'systemPrompt', 'agents'];

const SUBAGENT_BINDING_BRIDGE_PATH = '/dsh-bridge/subagent-binding';
const DEFAULT_AGENT_ID = 'main';
```

这恰好体现第一课中的 Cordis 思路：

- `persona-scope.mjs` 依赖 DSH 的 systemPrompt 和 skills 服务，在组装请求时动态决定内容。
- `agent-delegation.mjs` 依赖 tools、subagents、systemPrompt、agents；自己注册模型可以调用的统一 subagent 工具，最终还是调用原生 `ctx.subagents.startActivation`。
- `@deepseek-ai/dsh-tool-subagent-control` 保留原生协作工具的能力，但此配置把 `interrupt` 设为 false，不能认为所有可能的原生控制能力都自动暴露。
- 上一课的 disclosure 和 approval guard 依然存在，每个新运行的 Agent 并不会失去相应的工具治理。

<figure class="hx"><figcaption>复用与扩展的整体架构</figcaption><div class="hx-map"><div><span>Electron 产品层<small>专家 Agent 配置、Cowork 会话、持久绑定、任务投影</small></span></div><div><span class="hx-custom">ops-rpc<small>Agent Spec / Session Context / Bindings 同步</small></span></div><div><span class="hx-custom">Persona Scope<small>针对 Session 的人设/Skill</small></span><span class="hx-custom">Agent Delegation<small>统一 subagent 入口与专家名单</small></span></div><div><span>DSH Cordis Services<small>systemPrompt、skills、tools、agents、subagents</small></span></div><div><span>DSH 原生任务树与 Session<small>独立子任务运行、消息、完成通知</small></span></div><div><span class="hx-custom">Host Adapter<small>把原生事件投影到产品 UI</small></span></div></div></figure>

---

## 四、Agent Registry：Electron 如何把产品专家同步给 DSH

我们在第二课看到 Electron 把 Provider、Host Tool 描述同步给 DSH。这里同样需要一次结构转换，而不是把整个 SQLite Agent Record 交给模型。

真实的产品端接口定义为：

[dshHostManager.ts · L198–L216](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L198-L216)

```typescript
export interface DshHostAgentSpec {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  presetId?: string;
  systemPrompt?: string;
  workingDirectory?: string;
  allowedSkillIds: string[] | null;
  hostCapabilities?: DshProgressiveCapability[];
  modelSelection?: {
    provider: string;
    model: string;
    reasoningEffort?: string;
  };
  collaborationMode: SubagentCollaborationMode;
  allowAgentIds: string[];
  skillSummaries?: DshHostAgentSkillSummary[];
}
```

可见一个 Spec 含有真正决定专家路由的字段，而不是简单的名字加角色描述。

`DshHostAgentSpec` 里的 allowedSkillIds 表示可用 Skill 的范围；hostCapabilities 则是第三课渐进工具能力的预解锁配置。两者不是一个东西。modelSelection 是路由参数，不是另起一套 LLM Adapter。

在 [main.ts（L3552–3576）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/main.ts#L3552-L3576) 中，Main 收集已配置的 Agent、Skill 信息、解析模型引用并传入 `buildDshHostAgentSpecs`，这是一个不依赖 Electron 的纯转换函数。

[dshAgentSync.ts · L130–L155](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshAgentSync.ts#L130-L155)

```typescript
export function buildDshHostAgentSpecs(input: BuildDshHostAgentSpecsInput): DshHostAgentSpec[] {
  const enabledSkills = (input.skills ?? []).filter(skill => skill.enabled);
  const specs: DshHostAgentSpec[] = [];
  const seen = new Set<string>();

  for (const agent of input.agents) {
    const id = agent.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const isMain = id === AgentId.Main;
    const explicitSkillIds = Array.isArray(agent.skillIds)
      ? agent.skillIds.map(s => s.trim()).filter(Boolean)
      : [];
    const allowedSkillIds = !isMain && explicitSkillIds.length > 0 ? explicitSkillIds : null;

    const usesInheritModel = agent.modelSelectionMode === AgentModelSelectionMode.Inherit;
    const rawResolvedModel = !usesInheritModel && agent.model.trim().length > 0
      ? input.resolveExplicitModel?.(agent) ?? null
      : null;
    const resolvedModel = rawResolvedModel
      ? {
          ...rawResolvedModel,
          provider: canonicalizeDshProviderId(rawResolvedModel.provider),
        }
      : null;
```

继续看构造 Spec 的位置：

[dshAgentSync.ts · L157–L182](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshAgentSync.ts#L157-L182)

```typescript
    const collaborationMode: SubagentCollaborationMode = normalizeSubagentCollaborationMode(
      agent.subagentCollaborationMode,
    );
    const allowAgentIds = normalizeAllowAgentIds(id, agent.subagentAllowAgentIds);
    const skillSummaries = buildSkillSummariesForAgent(allowedSkillIds, enabledSkills);
    const hostCapabilities = isMain ? [] : resolveHostCapabilitiesForAgent(agent);

    specs.push({
      id,
      name: agent.name.trim() || id,
      description: deriveAgentRoutingDescription(agent),
      enabled: Boolean(agent.enabled),
      ...(agent.presetId?.trim() ? { presetId: agent.presetId.trim() } : {}),
      ...(agent.systemPrompt?.trim() ? { systemPrompt: agent.systemPrompt } : {}),
      ...(agent.workingDirectory?.trim() ? { workingDirectory: agent.workingDirectory.trim() } : {}),
      allowedSkillIds,
      ...(hostCapabilities.length > 0 ? { hostCapabilities } : {}),
      ...(resolvedModel ? { modelSelection: resolvedModel } : {}),
      collaborationMode,
      allowAgentIds,
      ...(skillSummaries.length > 0 ? { skillSummaries } : {}),
    });
  }

  return specs;
}
```

两个容易误解的细节：

1. Main 或者未显式配置非空 Skill 列表的专家，允许列表转成 null，而不是 []。这表示没有额外的 per-agent allowlist，不等于所有 Skill 都授权执行。真正的显式 [] 在某些 Session / Turn 中表示不允许 Skill。
2. 专家允许使用自己的显式模型，也可以选择继承父模型。产品侧解析、规范化 provider ID，委派时还会对模型路由做 preflight。

Spec 中的 skillSummaries 刻意只给显式 Skill allowlist 的 Agent 附上简要说明（[L102–128](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshAgentSync.ts#L102-L128)），否则像 main 这种不受额外 Skill 白名单限制的 Agent 可能把整个技能库都放进专家名单。

### 同步如何到达 Cordis？

[dshHostManager.ts · L1160–L1173](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1160-L1173)

```typescript
  async syncAgents(
    agents: DshHostAgentSpec[],
    workspaceDirectories?: string[],
    knownSessions?: DshWorkspaceSessionRef[],
  ): Promise<Record<string, unknown>> {
    const payload = {
      agents,
      workspaceDirectories,
      ...(knownSessions ? { knownSessions } : {}),
    };
    this.lastAgentSync = payload;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncAgents, payload);
  }
```

Main 缓存 lastAgentSync。Host 未 ready 时返回 deferred，而非声称已同步成功；启动恢复时可以重放。

DSH 的 [ops-rpc.mjs（L488–586）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L488-L586) 处理 SyncAgents，构造新的 Map 和顺序，最后：

[ops-rpc.mjs · L543–L569](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L543-L569)

```javascript
              nextAgents.set(id, {
                id,
                name: typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : id,
                description: typeof item.description === 'string' ? item.description.trim() : '',
                enabled: item.enabled !== false,
                ...(typeof item.presetId === 'string' && item.presetId.trim().length > 0
                  ? { presetId: item.presetId.trim() }
                  : {}),
                ...(typeof item.systemPrompt === 'string' && item.systemPrompt.trim().length > 0
                  ? { systemPrompt: item.systemPrompt }
                  : {}),
                ...(typeof item.workingDirectory === 'string' && item.workingDirectory.trim().length > 0
                  ? { workingDirectory: item.workingDirectory.trim() }
                  : {}),
                allowedSkillIds,
                ...(hostCapabilities.length > 0 ? { hostCapabilities } : {}),
                ...(modelSelection ? { modelSelection } : {}),
                collaborationMode,
                allowAgentIds,
                skillSummaries,
              });
              nextOrder.push(id);
            }
            state.agents = nextAgents;
            state.agentOrder = nextOrder;
            state.invalidateSkills?.();
            state.reconcileToolDisclosure?.();
```

这一步不只是赋值，它还使 Skill cache 失效，并重算工具披露状态。上一课的架构继续复用：角色、可调用能力或技能配置发生变化时，需要重新求得下一次请求的有效视图。

<figure class="hx"><figcaption>Agent Spec 同步与热更新</figcaption><div class="hx-map"><div><span>用户配置<small>Agent ID、名称、模型、目录、Skill、协作范围</small></span></div><div><span class="hx-custom">Main buildDshHostAgentSpecs<small>转换并规范化</small></span></div><div><span class="hx-custom">DshHostManager.syncAgents<small>记住最后配置；ready 后 RPC</small></span></div><div><span class="hx-custom">ops-rpc<small>state.agents、state.agentOrder</small></span></div><div><span>失效 Skill cache / 重算 disclosure</span></div><div><span>委派路由查询与 Persona Scope<small>读取当前位置的 Agent Spec</small></span></div></div></figure>

---

## 五、Session Binding：为什么角色需要跟随 Session

如果我们只保存一份 state.currentAgentId 会怎么样？

用户在窗口 A 调用开发专家，同时窗口 B 调用研究专家。窗口 B 的配置覆盖 state.currentAgentId，正在执行的窗口 A 下一个模型步骤可能就变成研究专家。这里的问题不是调用模型的问题，而是共享状态设计问题。

我们需要让请求在任何时间点都能根据其 Session 找到真正的产品角色及当前执行边界。

`shared-state.mjs` 的根状态结构：

[shared-state.mjs · L24–L52](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L24-L52)

```javascript
export function getHostState(ctx) {
  const root = ctx[CORDIS_ROOT] ?? ctx;
  let state = rootStates.get(root);
  if (!state) {
    state = {
      bootedAt: Date.now(),
      bridgeUrl: (process.env[ENV_KEYS.bridgeUrl] || '').replace(/\/+$/, ''),
      bridgeSecret: process.env[ENV_KEYS.bridgeSecret] || '',
      proxyUrl: (process.env[ENV_KEYS.proxyUrl] || '').replace(/\/+$/, ''),
      workspacesDir: process.env[ENV_KEYS.workspacesDir] || '',
      skillsDir: process.env[ENV_KEYS.skillsDir] || '',
      instanceId: process.env[ENV_KEYS.instanceId] || '',
      searchPolicy: process.env[ENV_KEYS.searchPolicy] || 'allow_all',
      defaultPermissionPreset: 'workspace-write',
      memoryEnabled: true,
      /** @type {Map<string, Record<string, unknown>>} */
      sessionContexts: new Map(),
      /** @type {Map<string, Record<string, unknown>>} */
      agents: new Map(),
      /** @type {string[]} */
      agentOrder: [],
      /**
       * Durable child DSH session -> delegated LobsterAI target agent mapping
       * (`{ targetAgentId, parentDshSessionId?, rootCoworkSessionId?, workspaceDir? }`).
       * Kept separate from `sessionContexts` so cold resumes and follow-ups
       * always pick up the parent's latest `traceId` while keeping target persona/skills.
       * @type {Map<string, { targetAgentId: string, parentDshSessionId?: string, rootCoworkSessionId?: string, workspaceDir?: string }>}
       */
      delegatedChildAgents: new Map(),
```

三个不同的 Map：

| Map | Key | Value |
| --- | --- | --- |
| state.agents | 产品 Agent ID | 专家 Spec |
| state.sessionContexts | 原生 DSH Session ID | Host 当前绑定的 Agent / Cowork / 权限 / Skill 等上下文 |
| state.delegatedChildAgents | child DSH Session ID | 委派的 targetAgentId、parent、root 归属等 |

这三个表分别回答“有什么专家”“当前 Session 用什么上下文”“这个 child 是委派给谁的”。同根 Cordis Context 可以共享这份 Host State，不同 Cordis root 使用 WeakMap 隔离；共享 registry 并不意味着每个 Agent 都共享同一份执行上下文。

产品开始一次 turn 之前，Runtime Adapter 构造绑定参数：

[dshRuntimeAdapter.ts · L4395–L4423](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4395-L4423)

```typescript
      const goalToolsEnabled = Boolean(session.goal || latestSessionMeta?.goal || goalPrompt);
      const desktopTitle = latestSessionMeta?.title ?? session.title;
      const contextPayload: DshHostSessionContext = {
        sessionId: dshSessionId,
        agentId,
        coworkSessionId: sessionId,
        traceId: llmTrace.traceId,
        requestId,
        ...(params.imSessionTitle && desktopTitle ? { sessionTitle: { channelTitle: params.imSessionTitle, desktopTitle } } : {}),
        workspaceDir: params.workspaceRoot || session.cwd,
        remoteAllowedAgentIds: params.remoteTurn ? params.remoteTurn.allowedAgentIds ?? [] : null,
        remoteRequestId: params.remoteTurn ? requestId : null,
        userQuestionsDisabled: session.userQuestionsDisabled,
        ...(goalToolsEnabled ? { goalToolsEnabled: true } : {}),
        allowedSkillIds,
        selectedSkillIds: resolveSelectedSkillIdsForTurn(persistedContent, params.messageSkillIds),
        customSystemPrompt: boundCustomSystemPrompt,
        skipTodoUpdates: params.skipTodoUpdates === true || requestsNoTodoUpdates(prompt),
        ...(officeAgentPrompt ? { officeAgentPrompt } : {}),
        mediaTurnInstruction: params.mediaInstruction ?? '',
        imDeliveryInstruction: params.imDeliveryInstruction ?? '',
        ...(session.executionMode ? { executionMode: session.executionMode } : {}),
        permissionPreset: effectivePermissionPreset,
        ...(!params.autoApprove && explicitPermissionPreset ? { permissionPresetExplicit: true } : {}),
        ...(unlockedCapabilities.length > 0 ? { unlockedCapabilities } : {}),
        contextWindowSelection,
        contextWindowOverride,
      };
      await this.bindTurnContext(sessionId, contextPayload, params.checkAccount);
```

重点是 `sessionId: dshSessionId`、`agentId`、`coworkSessionId: sessionId`。模型本身不应该靠自然语言猜当前身份，而是运行时用绑定传递准确身份。

`ops-rpc` 的 [bindSessionContext（L740–780）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L740-L780) 将 Session ID 和 context 关联，mergeBoundSessionContext 处理更新；更换 Agent、Skill 白名单或者当轮选中 Skill 时会让 SkillRegistry cache 失效，同时重算 Tool Disclosure，应用权限预设或为下次 activation 配置。

<figure class="hx"><figcaption>真实请求的身份解析</figcaption><div class="hx-map"><div><span>当前 Tool exec / System Prompt assembly / Skill list scope</span></div><div><span class="hx-custom">resolveSessionId<small>取 Session ID 或 Agent 对象中的 session.id</small></span></div><div><span class="hx-custom">resolveSessionContext<small>查直接绑定；必要时查 delegated binding / native parent</small></span></div><div><span class="hx-custom">Agent Spec + 当前执行上下文<small>目标角色、技能、有效工作目录、当前权限</small></span></div><div><span>Persona / Skills / Tool Governance / Host Bridge<small>共享相同的身份解析机制</small></span></div></div></figure>

这是整个第四课的基础，后面我们会看到同一个 resolveSessionContext 如何同时为 Persona、Skills、工具和审批服务。

---

## 六、Persona Scope：人设不是字符串拼接这么简单

先区分两个目录概念：

- Persona 根目录下按 agentId 划分的目录（例如 `<workspacesDir>/researcher/`）保存该产品 Agent 自己的角色资料、用户偏好与长期记忆。
- 当前 Session 的项目工作目录（cwd / workspaceDir）决定正在处理的项目、相应项目线索或工具的执行基准。

两个目录可以碰巧相同，但概念上并不相等。尤其当一个研究专家为不同项目服务时，用同一个角色资料目录，却要基于各次 Session 的项目 cwd 过滤相关资料。

[persona-helpers.mjs · L119–L154](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L119-L154)

```javascript
export const PERSONA_FILES = Object.freeze([
  { file: 'SOUL.md', heading: '角色设定' },
  { file: 'IDENTITY.md', heading: '身份信息' },
  { file: 'USER.md', heading: '用户信息' },
  { file: 'AGENTS.md', heading: '工作区指令', sanitize: 'agents' },
  { file: 'MEMORY.md', heading: '长期记忆', sanitize: 'memory' },
]);

/** Simple mtime-keyed file cache so synchronous prompt assembly stays fast. */
const fileCache = new Map();

export function readTextCached(filePath) {
  try {
    if (!existsSync(filePath)) return '';
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return '';
    const cached = fileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && cached.ino === stat.ino) {
      return cached.content;
    }
    const raw = readFileSync(filePath, 'utf8');
    const content = raw.length > MAX_PERSONA_FILE_BYTES
      ? `${raw.slice(0, MAX_PERSONA_FILE_BYTES)}\n...(已截断)`
      : raw;
    fileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino, content });
    return content;
  } catch {
    return '';
  }
}

export function sanitizeAgentId(agentId) {
  const raw = typeof agentId === 'string' ? agentId.trim() : '';
  if (!raw || !/^[a-zA-Z0-9_-]{1,64}$/.test(raw)) return DEFAULT_AGENT_ID;
  return raw;
}
```

五个文件分别有不同职责：

| 文件 | 用途 |
| --- | --- |
| SOUL.md | 角色设定、工作方式、行为约定 |
| IDENTITY.md | 身份信息 |
| USER.md | 用户偏好与相关信息 |
| AGENTS.md | 工作区规则 |
| MEMORY.md | 长期记忆（范围和截断在第五课详谈） |

例如，下面是自拟的教学角色文件，不是项目中的现成专家模板：

```markdown
# SOUL.md — researcher
你是一名技术研究专家。
先核对来源与事实，再给出明确结论。
对没有证据支持的判断注明不确定性。
```

```markdown
# AGENTS.md — researcher
默认输出研究结论、关键证据和需要进一步验证的问题。
不要擅自修改开发专家正在编辑的文件。
```

`readTextCached` 用 mtime、size 和 inode 作为文件快照判断依据，避免同步 prompt assembly 每次都完整读取相同文件。注意变量名 MAX_PERSONA_FILE_BYTES，但真实截断使用字符串长度，不能直接当作严格的字节限额。sanitizeAgentId 对 ID 进行格式约束，异常值回落 main；这不是操作系统目录沙箱，实际安全还需要宿主路径与访问边界。

### 如何组装对应专家的人设？

核心是 `assembleWorkspacePersona`：

[persona-helpers.mjs · L315–L334](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L315-L334)

```javascript
export function assembleWorkspacePersona(workspacesDir, agentId, customSystemPrompt, options = {}) {
  const sections = [];
  const memoryEnabled = options?.memoryEnabled !== false;
  const activeProjectKeys = resolveProjectMemoryKeys(options?.workspaceDir);

  if (workspacesDir) {
    const safeId = sanitizeAgentId(agentId);
    const dir = resolve(workspacesDir, safeId);
    const isNonMainExpert = safeId !== DEFAULT_AGENT_ID;
    const mainDir = isNonMainExpert ? resolve(workspacesDir, DEFAULT_AGENT_ID) : null;

    const pushSection = (heading, text) => {
      const trimmed = typeof text === 'string' ? text.trim() : '';
      if (trimmed.length > 0) {
        sections.push(`## ${heading}\n\n${trimmed}`);
      }
    };

    pushSection('角色设定', readTextCached(join(dir, 'SOUL.md')));
    pushSection('身份信息', readTextCached(join(dir, 'IDENTITY.md')));
```

它解析安全化的 product agentId，对应固定的 Persona 路径；使用当前项目的 memory keys 做有关项目范围的过滤。

后半部分：

[persona-helpers.mjs · L336–L379](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L336-L379)

```javascript
    if (memoryEnabled) {
      if (mainDir) {
        const globalUser = filterMarkdownForProject(
          readTextCached(join(mainDir, 'USER.md')),
          [],
          { stripTags: true, globalOnly: true },
        );
        pushSection('Global User Preferences', globalUser);

        const globalMemoryFiltered = filterMarkdownForProject(
          readTextCached(join(mainDir, 'MEMORY.md')),
          [],
          { stripTags: true, globalOnly: true },
        );
        pushSection('Global Memory', sanitizeMemoryMarkdownForPrompt(globalMemoryFiltered));
      }

      const ownUser = filterMarkdownForProject(
        readTextCached(join(dir, 'USER.md')),
        activeProjectKeys,
        { stripTags: true },
      );
      pushSection('用户信息', ownUser);
    }

    const agentsText = readTextCached(join(dir, 'AGENTS.md'));
    if (agentsText) {
      pushSection('工作区指令', stripLegacyOpenClawAgentsBoilerplate(agentsText));
    }

    if (memoryEnabled) {
      const ownMemoryFiltered = filterMarkdownForProject(
        readTextCached(join(dir, 'MEMORY.md')),
        activeProjectKeys,
        { stripTags: true },
      );
      pushSection('长期记忆', sanitizeMemoryMarkdownForPrompt(ownMemoryFiltered));
    }
  }
  if (typeof customSystemPrompt === 'string' && customSystemPrompt.trim().length > 0) {
    sections.push(customSystemPrompt.trim());
  }
  return sections.join('\n\n');
}
```

这里最值得注意的是非 main 专家可以共享 main 的**全局**用户偏好和记忆（memoryEnabled 时），不等于默认将 main 的全部项目记忆和私有角色设定复制给所有专家。专家自己的 USER/MEMORY 由当前项目键过滤，SOUL/IDENTITY 和 AGENTS 则独立读取对应角色目录。

LobsterAI 的 Persona Scope 是产品语义上的选择性共享与隔离，不是声称不同 Agent 身处独立的 OS 安全域。工具访问文件仍需要第三课的权限与宿主安全控制。

<figure class="hx"><figcaption>Persona 资料与当前项目 cwd 的关系</figcaption><div class="hx-map"><div><span>workspacesDir/main<small>共享全局偏好与全局记忆</small></span></div><div><span class="hx-custom">workspacesDir/developer<small>SOUL、IDENTITY、AGENTS、自己的 USER / MEMORY</small></span><span class="hx-custom">workspacesDir/researcher<small>另一套角色资料</small></span></div><div><span>当前 Session 的 Agent Binding + Project CWD</span></div><div><span class="hx-custom">assembleWorkspacePersona<small>读目标角色；按项目键过滤相关用户/记忆条目</small></span></div><div><span>最终角色 Prompt<small>选择性共享全局信息，不直接混合其他专家的人设</small></span></div></div></figure>

<figure class="hx"><figcaption>Persona Scope 的场景选择</figcaption><section data-scenarios="[[&quot;开发专家&quot;,[&quot;Session d-1｜绑定 developer。&quot;,&quot;角色路径｜读取 developer 的 SOUL、IDENTITY、AGENTS。&quot;,&quot;记忆｜若开启，加入允许范围的全局与自身项目内容。&quot;,&quot;结果｜当前运行是开发专家。&quot;]],[&quot;研究专家，同一产品&quot;,[&quot;Session r-1｜绑定 researcher。&quot;,&quot;角色路径｜读取 researcher 的角色文件。&quot;,&quot;项目 cwd｜过滤当前项目相关信息。&quot;,&quot;结果｜不把 developer 的角色文件直接装入研究专家的 Prompt。&quot;]],[&quot;关闭记忆&quot;,[&quot;Session｜绑定 researcher 且 memoryEnabled=false。&quot;,&quot;读取角色｜SOUL、IDENTITY、AGENTS 仍生效。&quot;,&quot;跳过用户/长期记忆相关部分｜不注入该函数的 USER/MEMORY。&quot;,&quot;结果｜角色仍然存在，但关闭了这条 Persona 记忆注入路径。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · Persona Scope 的场景选择</b><div class="hx-buttons"><button type="button">开发专家</button><button type="button">研究专家，同一产品</button><button type="button">关闭记忆</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>


---

## 七、真正接入 DSH System Prompt：section 与 context

前面我们只是理解了读出哪些内容，接下来要看它如何接入 DSH 模型请求。

`persona-scope.mjs` 首先注册一个固定的宿主身份 section：

[persona-scope.mjs · L97–L108](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L97-L108)

```javascript
  // A child's persona can replace deployment:persona-prefix. The host identity
  // must still precede that persona and the editable workspace documents.
  // Third-party agent presets (e.g. `pi` / `pi-plus`) own their own identity.
  ctx.systemPrompt.section({
    name: 'lobsterai:host-identity',
    order: -500,
    text: (assemblyCtx) => (
      isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, assemblyCtx))
        ? 'You are LobsterAI, a desktop AI assistant running on the LobsterAI DSH host.'
        : ''
    ),
  });
```

注意 order 为 -500，宿主身份在 editable workspace persona 前面。即使原生子 Agent 替换了 deployment 的 persona-prefix，LobsterAI 的默认 preset 仍应知道自己运行在哪个 Host 上。

再看 workspace-persona 的装配：

[persona-scope.mjs · L110–L143](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L110-L143)

```javascript
  // 1. Register workspace persona & long-term memory system prompt section.
  ctx.systemPrompt.section({
    name: 'lobsterai:workspace-persona',
    order: 200,
    interpolate: false,
    text: (assemblyCtx) => {
      const sessionId = resolveSessionId(assemblyCtx?.scope)
        ?? resolveSessionId(assemblyCtx?.agent);
      const bound = resolveSessionContext(ctx, state, sessionId);
      const customSystemPrompt = bound && typeof bound.customSystemPrompt === 'string'
        ? bound.customSystemPrompt
        : '';
      if (!isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, assemblyCtx))) {
        return customSystemPrompt.trim();
      }
      const agentId = bound && typeof bound.agentId === 'string'
        ? bound.agentId
        : DEFAULT_AGENT_ID;
      const workspaceDir = resolveSessionWorkspaceDir(
        ctx,
        state,
        sessionId,
        bound,
        assemblyCtx?.agent,
      );
      const memoryEnabled = typeof bound?.memoryEnabled === 'boolean'
        ? bound.memoryEnabled
        : state.memoryEnabled !== false;
      const persona = assembleWorkspacePersona(
        state.workspacesDir,
        agentId,
        customSystemPrompt,
        { workspaceDir, memoryEnabled },
      );
```

真正重要的是 `text: (assemblyCtx) => ...` 而不是启动时一次性把字符串读出来。每次组装时都用当前 scope / agent 查准这个 Session，然后读绑定的角色。

如果是非默认 DSH preset，例如 pi / pi-plus，代码在 L122–124 返回 customSystemPrompt，不再注入默认 LobsterAI 的整套 workspace Persona。Preset 是运行框架的配置，不是产品专家身份；分开治理使第三方预设能够保有自己精简的提示方式。

`interpolate: false` 也值得注意：用户 Markdown 可能包含字面的大括号模板，源码特意关闭默认插值，避免把用户写的内容误当作模板处理异常。

### 为什么有 systemPrompt.section 和 systemPrompt.context 两种扩展？

<figure class="hx"><figcaption>稳定人设与每轮上下文的分工</figcaption><div class="hx-map"><div><span class="hx-custom">systemPrompt.section<small>Host identity、Workspace Persona、工具使用说明</small></span></div><div><span>DSH Prompt Assembly<small>构建相对稳定的 System Prompt</small></span></div><div><span class="hx-custom">systemPrompt.context<small>本轮动态指令、协作者名单、规则更新提醒</small></span></div><div><span>DSH 请求<small>既保留稳定的前缀组织，又能提供当前运行状态</small></span></div></div></figure>

源码 [L161–179](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L161-L179) 使用 context 注入本轮媒体工作流指令，而不是把 Host 的运行约束塞到用户消息里。这样模型不会将宿主系统的指令误解成用户永久偏好。

同样，协作者名单也会走动态 context，因为专家是否被禁用、允许的委派对象或任务树深度都可能变化。长期稳定 Prompt 与短期运行状态不应混为一谈。这一思想与下一课的 Context Compaction 和 Prefix/KV Cache 有直接关系。

---

## 八、Scoped Skills：同一技能库，不同 Agent 的有效技能视图

假设研究专家允许 web-search、paper-analysis，而文档专家允许 docx、pptx。所有技能文件可能储存在同一个产品库，但让每个专家都看到所有技能并不合适。

Persona Scope 直接注册 DSH 的技能 Provider：

[persona-scope.mjs · L245–L268](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L245-L268)

```javascript
  // 2. Register LobsterAI scoped skills provider into DSH's skill registry.
  ctx.skills.registerProvider((control) => {
    state.invalidateSkills = () => control.invalidate();
    return {
      name: 'lobsterai-skills',
      async list(options) {
        const sessionId = resolveSessionId(options?.scope);
        const bound = resolveSessionContext(ctx, state, sessionId);
        const allowedSkillIds = bound && Array.isArray(bound.allowedSkillIds)
          ? new Set(bound.allowedSkillIds.filter((s) => typeof s === 'string'))
          : null;
        const selectedSkillIds = bound && Array.isArray(bound.selectedSkillIds)
          ? new Set(bound.selectedSkillIds.filter((s) => typeof s === 'string'))
          : null;
        const roots = [
          ...(state.skillsDir ? [state.skillsDir] : []),
          ...state.skillsPolicy.extraDirs,
        ];
        return discoverLobsterSkills(roots, state.skillsPolicy, allowedSkillIds, {
          cwd: options?.cwd,
          isSkillName,
          selectedSkillIds,
        });
      },
```

这里的数据来源跟角色装配一样：从当前 scope 取 sessionId，通过 resolveSessionContext 找到当前身份，再读取 allowedSkillIds 和 selectedSkillIds。

三个范围应分开理解：

| 范围 | 意义 |
| --- | --- |
| 全局 skillsPolicy | 产品对安装/启用的 Skill 统一管理 |
| allowedSkillIds | Agent 或 Session/Turn 额外允许的 Skill 集合 |
| selectedSkillIds | 当轮用户选择的技能，影响优先路由和可调用提示（不绕过前两层限制） |

Main 侧的真实 `resolveAllowedSkillIdsForTurn`：

[dshAgentSync.ts · L219–L242](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshAgentSync.ts#L219-L242)

```typescript
export function resolveAllowedSkillIdsForTurn(input: {
  agentId?: string;
  agentSkillIds?: readonly string[] | null;
  optionSkillIds?: readonly string[];
}): string[] | null {
  if (Array.isArray(input.optionSkillIds) && input.optionSkillIds.length === 0) {
    return [];
  }

  const normalizedAgentId = input.agentId?.trim() || AgentId.Main;
  const normalizedAgentSkillIds = normalizedAgentId !== AgentId.Main
    ? normalizeSkillIdList(input.agentSkillIds)
    : [];

  if (normalizedAgentSkillIds.length > 0) {
    if (Array.isArray(input.optionSkillIds) && input.optionSkillIds.length > 0) {
      const allowedSet = new Set(normalizedAgentSkillIds);
      return normalizeSkillIdList(input.optionSkillIds).filter((id) => allowedSet.has(id));
    }
    return normalizedAgentSkillIds;
  }

  return null;
}
```

这段函数明确体现 null 与 [] 的差异。如果用户选择的 Skill 不在某个受限专家的列表中，则取交集，而不是把该 Skill 强行加进去。对于不限额 Agent，用户选中 Skill 通常作为本轮候选提示；选中的非空数组并非全局白名单。

在 `discoverLobsterSkills` 中，先处理只读 bundled core skills，然后产品管理的 user skill roots，最后项目局部 `.dsh/skills` 与 `.agents/skills`。核心内置技能拥有保留名称和优先权，不允许项目目录里的同名内容覆盖。Core skills 不受全局的普通 disabled toggle，但仍受 per-agent allowlist；用户 Skill 需要遵守全局配置与专家范围。

以产品管理的 user Skill 为例：

[persona-helpers.mjs · L748–L765](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L748-L765)

```javascript
      // Apply global LobsterAI skill toggle policy.
      if (matchesAnyIdentifier(disabledIds, identifiers)) {
        for (const id of identifiers) blockedByManagedPolicy.add(id);
        continue;
      }
      if (enabledIds !== null && !matchesAnyIdentifier(enabledIds, identifiers)) {
        for (const id of identifiers) blockedByManagedPolicy.add(id);
        continue;
      }

      // Apply per-agent / per-turn skill allowlist when the session restricts skills.
      if (allowedSkillIds !== null && !matchesAnyIdentifier(allowedSkillIds, identifiers)) {
        continue;
      }

      if (seen.has(skillName)) continue;
      const invocation = resolveCandidateInvocation(meta, identifiers, modelHiddenIds, selectedSkillIds);
      pushCandidate(skillName, meta, skillDir, skillFile, invocation);
```

项目本地同样不能重新引入禁用或保留的 Skill（[L788–804](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L788-L804)）。

代码还有 `resolveCandidateInvocation`，处理 SKILL.md 元数据中的 user-invocable、disable-model-invocation、modelHiddenIds 和 selectedSkillIds：

[persona-helpers.mjs · L510–L520](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L510-L520)

```javascript
function resolveCandidateInvocation(meta, identifiers, modelHiddenIds, selectedSkillIds) {
  const userInvocable = parseFrontmatterBoolean(meta['user-invocable']) !== false;
  const disableModelInvocation = parseFrontmatterBoolean(meta['disable-model-invocation']) === true;
  const dynamicallyHidden = matchesAnyIdentifier(modelHiddenIds, identifiers);
  const explicitlySelected = matchesAnyIdentifier(selectedSkillIds, identifiers);
  const modelInvocable = (!disableModelInvocation && !dynamicallyHidden) || explicitlySelected;
  return {
    modelInvocable,
    userInvocable,
  };
}
```

只有进入候选列表的 Skill 才会设置调用属性；选择器不是绕过全局禁用与专家白名单的后门。web-search 是特殊例子，源代码在相应候选发现处将其从普通 Skill catalog 去掉，更通过原生 web_search 工具接入，并在工具治理中受政策限制。

<figure class="hx"><figcaption>同一个 Skill Registry 的不同视图</figcaption><div class="hx-map"><div><span>Skill Catalog<small>bundled core + 用户安装 + 项目局部</small></span></div><div><span class="hx-custom">全局配置/保留内置名/来源优先级<small>筛除不合格候选</small></span></div><div><span class="hx-custom">当前 Session allowedSkillIds<small>per-Agent / per-turn 白名单</small></span></div><div><span class="hx-custom">候选 invocation 属性<small>用户可调用、模型可调用、当轮选中</small></span></div><div><span>开发专家的 Skill 目录</span><span>研究专家的 Skill 目录</span><span>编辑专家的 Skill 目录</span></div><div><span>调用时<small>工具披露与审批仍独立生效</small></span></div></div></figure>

<figure class="hx"><figcaption>Skill 范围与当轮选择</figcaption><section data-scenarios="[[&quot;开发专家选择合法 Skill&quot;,[&quot;已启用 catalog｜code-review、docx 等。&quot;,&quot;专家 allowlist｜code-review。&quot;,&quot;用户选择｜code-review。&quot;,&quot;结果｜交集保留 code-review。&quot;]],[&quot;选中专家范围外 Skill&quot;,[&quot;已启用 catalog｜code-review、docx。&quot;,&quot;开发专家 allowlist｜code-review。&quot;,&quot;用户当轮选择｜docx。&quot;,&quot;结果｜交集为空，不越过专家 allowlist。&quot;]],[&quot;全局禁用且项目同名&quot;,[&quot;产品策略｜某用户 Skill 已被禁用。&quot;,&quot;项目目录｜出现同名可读技能文件。&quot;,&quot;候选发现｜禁止被项目副本复活。&quot;,&quot;结果｜不披露该技能。&quot;]],[&quot;Plan Mode 抑制 Skill&quot;,[&quot;Host 输入｜传入 optionSkillIds=[]。&quot;,&quot;解析｜显式空集合。&quot;,&quot;Provider 过滤｜每个候选均不命中 allowlist。&quot;,&quot;结果｜此范围不披露 Skill。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · Skill 范围与当轮选择</b><div class="hx-buttons"><button type="button">开发专家选择合法 Skill</button><button type="button">选中专家范围外 Skill</button><button type="button">全局禁用且项目同名</button><button type="button">Plan Mode 抑制 Skill</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 九、多 Agent 怎样发现可以协作的对象？

我们已经理解了“运行时如何成为某个专家”。现在反过来：主 Agent 怎样知道有哪些专家可以调用？

LobsterAI 不会把所有用户配置的 Agent 无条件暴露给每个运行中的 Agent。它先计算当前可协作的目标，主要由 `resolveCollaborators` 决定。

[agent-delegation-helpers.mjs · L41–L76](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation-helpers.mjs#L41-L76)

```javascript
export function resolveCollaborators(agentsMap, agentOrder, currentAgentId, ancestorAgentIds = new Set()) {
  if (!agentsMap || typeof agentsMap.get !== 'function' || agentsMap.size === 0) return [];
  const normalizedCurrent = typeof currentAgentId === 'string' && currentAgentId.trim().length > 0
    ? currentAgentId.trim()
    : 'main';
  const currentSpec = agentsMap.get(normalizedCurrent);
  const mode = currentSpec?.collaborationMode === 'allowlist' || currentSpec?.collaborationMode === 'disabled'
    ? currentSpec.collaborationMode
    : 'all';

  if (mode === 'disabled') return [];

  const allowSet = mode === 'allowlist'
    ? new Set(Array.isArray(currentSpec?.allowAgentIds) ? currentSpec.allowAgentIds : [])
    : null;
  if (allowSet && allowSet.size === 0) return [];

  const blocked = new Set(ancestorAgentIds);
  blocked.add(normalizedCurrent);

  const orderedIds = Array.isArray(agentOrder) && agentOrder.length > 0
    ? agentOrder
    : [...agentsMap.keys()];

  const result = [];
  const seen = new Set();
  for (const id of orderedIds) {
    if (seen.has(id) || blocked.has(id)) continue;
    const spec = agentsMap.get(id);
    if (!spec || spec.enabled === false) continue;
    if (allowSet && !allowSet.has(spec.id)) continue;
    seen.add(id);
    result.push(spec);
  }
  return result;
}
```

这一小段函数就是一套路由规则：

- all：允许所有启用的其他专家，但仍排除自己和祖先身份。
- allowlist：只允许配置列表中的启用专家，自己和祖先仍被排除。
- disabled：不允许跨专家协作。注意本地同身份 generic subtask 不完全等同于跨专家协作；被此规则阻止的是专家 roster。
- disabled target：目标专家本身已禁用，不进入可用列表。

`agentOrder` 是产品给定的专家顺序，避免依赖随机迭代顺序。

在插件中，进一步把当前 Agent 的可见 roster 与远程范围求交集：

[agent-delegation.mjs · L184–L191](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L184-L191)

```javascript
  const getAvailableCollaboratorsForAgent = (agent) => {
    if (!agent) return [];
    const currentAgentId = getCurrentAgentId(ctx, state, agent);
    const ancestors = collectAncestorAgentIds(ctx, state, agent);
    const collaborators = resolveCollaborators(state.agents, state.agentOrder, currentAgentId, ancestors);
    const allowed = resolveSessionContext(ctx, state, resolveSessionId(agent))?.remoteAllowedAgentIds;
    return Array.isArray(allowed) ? collaborators.filter((target) => allowed.includes(target.id)) : collaborators;
  };
```

`collectAncestorAgentIds` 会沿 DSH native subagent header 或持久 delegated binding 寻找祖先 Session，并从其绑定取 product agent ID（[L69–92](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L69-L92)）。这样即便 A → B → C 的第三层仍能排除 A 和 B，不只是检查当前执行节点名。

<figure class="hx"><figcaption>协作名单实际上是一个有向图与当前调用路径的交集</figcaption><div class="hx-map"><div><span>已配置专家<small>lead-product、developer、researcher、editor</small></span></div><div><span class="hx-custom">当前角色 collaborationMode / allowAgentIds</span></div><div><span class="hx-custom">目标 enabled；排除当前 agentId；排除当前祖先 agentIds</span></div><div><span class="hx-custom">适用的远程允许列表</span></div><div><span>当前可调用的专家 roster</span></div><div><span>每次具体委派<small>重新读取 roster 并匹配真实目标</small></span></div></div></figure>

用集合表达：

```text
可协作目标 = 产品启用的 Agent
           ∩ 当前角色允许的目标
           − 自己与本次委派路径中的祖先
           ∩（若适用）远程允许的目标
```

这不是把整个产品的协作关系变成无环图。同一配置 A 可允许 B、B 也可允许 A；只是在某条实际运行路径 A → B 上，不允许 B 再向祖先 A 发起跨专家委派。不同 Root 会话独立运行。

<figure class="hx"><figcaption>协作范围、循环与深度</figcaption><section data-scenarios="[[&quot;all：普通跨专家委派&quot;,[&quot;目录｜main、developer、researcher。&quot;,&quot;当前 main｜配置 all。&quot;,&quot;筛选｜排除自己，且其他专家 enabled。&quot;,&quot;结果｜developer 和 researcher 可进入 roster。&quot;]],[&quot;allowlist：只允许指定专家&quot;,[&quot;当前 developer｜allowlist=[researcher]。&quot;,&quot;产品目录｜还有 editor。&quot;,&quot;交集｜保留 researcher，过滤 editor。&quot;,&quot;结果｜向 editor 委派时目标无法解析。&quot;]],[&quot;阻止循环 A → B → A&quot;,[&quot;任务树｜A 委派 B。&quot;,&quot;B 检索 roster｜读取当前祖先 Session。&quot;,&quot;祖先身份｜A 已在本次链路中。&quot;,&quot;拒绝｜不能再通过跨专家委派回到 A。&quot;]],[&quot;深度上限&quot;,[&quot;任务树｜Root 深度 0，最多四层委派。&quot;,&quot;当前｜depth=4。&quot;,&quot;判断｜depth &gt;= DELEGATE_MAX_DEPTH。&quot;,&quot;拒绝｜直接完成工作或向父 Agent 报告。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 协作范围、循环与深度</b><div class="hx-buttons"><button type="button">all：普通跨专家委派</button><button type="button">allowlist：只允许指定专家</button><button type="button">阻止循环 A → B → A</button><button type="button">深度上限</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 模型传来的 agent_id 如何解析？

模型可能提交中文显示名、@ 开头的名称或大小写不同的 id。真正代码不拿它当任意目标，而是只在通过上面筛选的 roster 中做匹配。

[agent-delegation-helpers.mjs · L84–L123](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation-helpers.mjs#L84-L123)

```javascript
export function resolveTargetAgentInput(collaborators, rawAgentId) {
  const rawQuery = typeof rawAgentId === 'string' ? rawAgentId.trim() : '';
  const query = rawQuery.replace(/^@+/, '').trim() || rawQuery;
  if (!query) {
    return { ok: false, error: 'agent_id must be a non-empty string.' };
  }

  const exactId = collaborators.find((agent) => agent.id === rawQuery || agent.id === query);
  if (exactId) return { ok: true, agent: exactId };

  const lowered = query.toLowerCase();
  const ciIdMatches = collaborators.filter((agent) => agent.id.toLowerCase() === lowered);
  if (ciIdMatches.length === 1) return { ok: true, agent: ciIdMatches[0] };

  const exactNameMatches = collaborators.filter((agent) => agent.name === rawQuery || agent.name === query);
  if (exactNameMatches.length === 1) return { ok: true, agent: exactNameMatches[0] };
  if (exactNameMatches.length > 1) {
    return {
      ok: false,
      error: `Multiple collaborator agents share the name "${query}". Pass an exact agent_id: ${exactNameMatches.map((a) => a.id).join(', ')}`,
    };
  }

  const ciNameMatches = collaborators.filter((agent) => agent.name.toLowerCase() === lowered);
  if (ciNameMatches.length === 1) return { ok: true, agent: ciNameMatches[0] };
  if (ciNameMatches.length > 1) {
    return {
      ok: false,
      error: `Multiple collaborator agents match "${query}". Pass an exact agent_id: ${ciNameMatches.map((a) => a.id).join(', ')}`,
    };
  }

  const available = collaborators.map((agent) => `${agent.id} (${agent.name})`).join(', ');
  return {
    ok: false,
    error: available
      ? `Agent "${query}" is not available for delegation from this agent (either not found, disabled, not allowed, or already in the current delegation ancestry). Available agents: ${available}`
      : `Agent "${query}" cannot be delegated: no collaborator agents are currently available from this agent.`,
  };
}
```

优先 exact ID，再唯一大小写不敏感 ID，之后唯一显示名称匹配；如果重名则返回错误并要求准确 ID。这种做法比“从字符串中尽量猜一个 Agent”更安全，也更易测试。

---

## 十、专家目录与运行任务树是两套列表

模型如何获知刚才算出的 roster？

`agent-delegation.mjs` 在 `systemPrompt.context` 中注册 `lobsterai:collaborators`（[L622–645](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L622-L645)），然后用以下 helper 生成当轮专家名单：

[agent-delegation-helpers.mjs · L430–L451](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation-helpers.mjs#L430-L451)

```javascript
export function formatCollaboratorRosterPrompt(collaborators, options = {}) {
  if (!Array.isArray(collaborators) || collaborators.length === 0) return '';
  const maxInline = typeof options.maxInline === 'number' && options.maxInline > 0
    ? options.maxInline
    : MAX_INLINE_COLLABORATORS;

  const shown = collaborators.slice(0, maxInline);
  const lines = [
    '## Available Specialist Agents',
    `Proactively delegate matching tasks by calling \`${SUBAGENT_TOOL_NAME}\` with \`agent_id\` set to one of the specialists below (runs with that specialist's own persona, memory, skills, working directory, and model). Pass a self-contained \`prompt\` with absolute paths, then end your turn when only waiting. For follow-ups use the tree name returned at creation.`,
    '',
    ...shown.map(formatAgentRow),
  ];

  if (collaborators.length > maxInline) {
    lines.push(
      '',
      `(${collaborators.length - maxInline} more specialist agents omitted; call \`${LIST_COLLABORATORS_TOOL_NAME}\` to inspect the full list.)`,
    );
  }
  return lines.join('\n');
}
```

当专家数量大于 MAX_INLINE_COLLABORATORS（20）时，只内联前 20 个，其余提示模型调用 `list_collaborator_agents` 查询完整的可协作列表。这个设计和第三课 Tool Disclosure 一脉相承：不让每一个大型目录都无限膨胀在请求前缀里。

本课有三个不同工具：

| 工具名称 | 作用 | 使用什么 ID |
| --- | --- | --- |
| list_collaborator_agents | 查询当前允许调用的产品专家（按条件披露） | 产品 Agent ID |
| subagent | 创建新的同身份/专家子任务 | 产品 agent_id 或 self |
| list_agents / send_message | 查看和沟通当前已经运行在这棵任务树中的成员 | Tree Name（已有实例） |

不要把 list_agents 当作产品的所有专家列表。Root Prompt 对这一点给出了明确的指导：

[agent-delegation-helpers.mjs · L412–L424](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation-helpers.mjs#L412-L424)

```javascript
export function formatRootSubagentIdentity(name, { canDelegate, canMessage, hasCollaborators }) {
  const lines = [`You are the root agent. Your name is ${JSON.stringify(name)}.`];
  if (canDelegate) {
    lines.push(hasCollaborators
      ? 'Start a new delegation with `subagent({ agent_id, description, prompt })` using an ID from "Available Specialist Agents".'
      : 'Start a new subtask with `subagent({ description, prompt })`.');
  }
  if (canMessage) {
    lines.push('Use `send_message` only for an existing member of this tree, addressed by its tree name. A specialist ID or display name does not start a delegation.');
    lines.push('Use list_agents({}) to inspect already-started subagents in this tree. It does NOT list configured specialist agents.');
  }
  return lines.join('\n');
}
```

真实插件在 [L582–602](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L582-L602) 按读取 scope 判断工具可见性：

[agent-delegation.mjs · L585–L602](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L585-L602)

```javascript
  const delegationTools = [unifiedSubagentTool, legacyDelegateTool, listCollaboratorsTool];
  function visibleTo(tool, agent) {
    if (agent === undefined) return true;
    if (!agent?.session) return false;
    if (hasToolInRequestHeader(agent, tool.name)) return true;
    if (tool === legacyDelegateTool) return false;
    if (!isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, { agent }))) return false;
    if (!ctx.subagents.getProvider('spawn') || delegationDepthOf(agent) >= DELEGATE_MAX_DEPTH) return false;
    if (tool === listCollaboratorsTool) {
      return getAvailableCollaboratorsForAgent(agent).length > MAX_INLINE_COLLABORATORS;
    }
    const bound = resolveSessionContext(ctx, state, resolveSessionId(agent));
    return !Array.isArray(bound?.remoteAllowedAgentIds) || getAvailableCollaboratorsForAgent(agent).length > 0;
  }
  const disposeDelegationTools = ctx.tools.include({
    get: (name, scope) => delegationTools.find((tool) => tool.name === name && visibleTo(tool, scope)),
    getAll: (scope) => delegationTools.filter((tool) => visibleTo(tool, scope)),
  });
```

先检查已记录的 request header tool，保留恢复时曾使用的工具 schema；legacy `delegate_agent` 只供此类旧 Session 使用，新 Session 统一走 subagent。正常新增工具还要求默认 preset、有 spawn provider 并符合深度规则；完整 roster 查询工具在专家超过内联限制时披露；远程 Session 必须有可用专家。实际执行仍再次验证，不应把历史 header 的披露当作永久授权。

这个工具 registry 不需要在每次查询时变更全局状态；同一套实现，在不同 Context 查询时给出不同视图。相比手动对共享 Registry 进行增删更适合多个 Agent 并行。

<figure class="hx"><figcaption>静态工具入口 + 动态专家 roster + 实例消息</figcaption><div class="hx-map"><div><span class="hx-custom">subagent 工具 schema<small>通用创建入口</small></span></div><div><span class="hx-custom">动态 runtime context<small>本次 Agent 可用的专家名录；超过 20 个用查询工具</small></span></div><div><span>模型选择产品 agent_id → 创建新的 childId 和树名称</span></div><div><span>DSH 任务树目录<small>实际运行节点；list_agents 查询</small></span></div><div><span>后续消息<small>send_message 按 tree name 寻址，不重新创建专家</small></span></div></div></figure>

<figure class="hx"><figcaption>选择正确的工具</figcaption><section data-scenarios="[[&quot;发现新专家&quot;,[&quot;用户需求｜要求某个专业任务。&quot;,&quot;读取 roster｜从动态 context 获得专家列表。&quot;,&quot;数量多｜超出内联 20 个才使用列表工具查询其余。&quot;,&quot;选择 ID｜下一步调用 subagent。&quot;]],[&quot;已经启动的专家&quot;,[&quot;任务创建｜模型收到 childId 和 tree name。&quot;,&quot;需要补充信息｜使用 list_agents 确认已有成员。&quot;,&quot;send_message｜发给已有 tree name。&quot;,&quot;结果｜同一实例收到新消息，不创建新 UUID。&quot;]],[&quot;旧会话恢复&quot;,[&quot;历史 requestHeader｜记录过 delegate_agent。&quot;,&quot;工具视图｜保留 legacy alias 以维持恢复兼容。&quot;,&quot;具体执行｜仍重新计算协作者与权限。&quot;,&quot;新会话｜默认使用统一 subagent。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 选择正确的工具</b><div class="hx-buttons"><button type="button">发现新专家</button><button type="button">已经启动的专家</button><button type="button">旧会话恢复</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 十一、一个 subagent 工具，两条截然不同的路径

我们终于来到最核心的文件 `agent-delegation.mjs`。

LobsterAI 并没有为同身份子任务和专家委派分别设计两套 Tool Calling RPC，而是统一：

[agent-delegation.mjs · L404–L432](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L404-L432)

```javascript
  const unifiedSubagentTool = defineTool({
    name: SUBAGENT_TOOL_NAME,
    description:
      'Delegate a self-contained task to a configured specialist agent (pass `agent_id` from "Available Specialist Agents" so it runs with its own persona, memory, skills, cwd, and model) or a generic same-agent subagent (omit `agent_id` or pass `"self"`). '
      + 'Returns immediately with its name; its completion notice is delivered automatically when done. Use `send_message` for follow-ups.',
    parameters: {
      agent_id: {
        type: 'string',
        description: 'Target specialist `agent_id` (or display name) from "Available Specialist Agents". Always set for specialists; omit or `"self"` only for generic same-agent subtasks.',
      },
      description: {
        type: 'string',
        required: true,
        description: 'Short (3-8 word) task summary in the user\'s language.',
      },
      prompt: {
        type: 'string',
        required: true,
        description: 'Complete, self-contained task prompt with absolute file paths and required context.',
      },
      cwd: {
        type: 'string',
        description: 'Optional working directory override (defaults to the specialist\'s configured cwd or yours).',
      },
      name: {
        type: 'string',
        description: 'Optional short name for this run (auto-normalized if non-ASCII/invalid; `lead` is reserved).',
      },
    },
```

输出 schema 包含 activation、name、childId、可选的 agentId/agentName。关键执行分支：

[agent-delegation.mjs · L451–L466](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L451-L466)

```javascript
      presentationMeta: (_args, value) => ({
        kind: value.kind,
        name: value.name,
        childId: value.childId,
        ...(value.agentId ? { agentId: value.agentId } : {}),
      }),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const rawAgentId = typeof args.agent_id === 'string' ? args.agent_id.trim() : '';
      if (!rawAgentId || isExplicitSelfAgentId(rawAgentId)) {
        return executeSelfSubagent(args, exec, { explicitSelf: isExplicitSelfAgentId(rawAgentId) });
      }
      return executeSpecialistDelegation(args, exec, rawAgentId);
    },
  });
```

这段代码很简单，但背后的意义很大：

```json
{
  "agent_id": "self",
  "description": "独立检查测试结果",
  "prompt": "核对给定的测试摘要，列出失败原因。"
}
```

这个是同身份的并行子任务，运行实例不同，但产品人格与相应身份沿 native subagent parent 解析。

```json
{
  "agent_id": "researcher",
  "description": "核对项目的外部资料",
  "prompt": "独立阅读给定的资料清单，列出证据与不确定性。"
}
```

这个是跨专家子任务，必须找到可协作的 researcher Spec、为其预先设置 delegated binding，然后调用原生 spawn。这次运行不需要启动另一个独立 Electron 或 DSH 进程。

<figure class="hx"><figcaption>统一 subagent 的双路路由</figcaption><div class="hx-map"><div><span>模型调用 subagent({ agent_id?, description, prompt, cwd?, name? })</span></div><div><span class="hx-custom">agent_id omitted / self<small>同身份通用子任务</small></span><span class="hx-custom">agent_id 指定专家<small>跨 Agent 专业委派</small></span></div><div><span>检查深度、远程范围、误选专家提示</span><span>检查深度、collaborator roster、目标身份/模型/cwd</span></div><div><span>原生子 Session<small>沿 parent 解析同一产品上下文</small></span><span class="hx-custom">预留 childId + delegated binding<small>使用目标专家 Persona 与 Skill</small></span></div><div><span>同一个 ctx.subagents.startActivation<small>provider: spawn，delivery: parent</small></span></div><div><span>activation 返回 + 后续完成通知</span></div></div></figure>

为什么给同身份分支留一个 explicit self？因为模型可能说“请研究专家帮忙”，却只在 prompt 或 name 写了研究专家名称，没有传 agent_id。这样如果直接 spawn，就只创建主 Agent 的通用副本，不会成为那个真正的研究专家。

真实函数先判断远程范围，拒绝未指定授权专家的远程委派；然后在未显式 self 时调用 `detectUnintendedSpecialistTarget`：

[agent-delegation.mjs · L330–L363](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L330-L363)

```javascript
  async function executeSelfSubagent(args, exec, { explicitSelf }) {
    const parent = exec.agent;
    if (!parent) {
      throw new Error('subagent requires a calling agent (exec.agent was undefined)');
    }

    const depth = delegationDepthOf(parent);
    if (depth >= DELEGATE_MAX_DEPTH) {
      throw new Error(
        `Delegation depth ${depth + 1} exceeds maximum allowed delegation depth (${DELEGATE_MAX_DEPTH}). Complete the task directly or report back to your parent agent.`,
      );
    }

    const parentSessionId = resolveSessionId(parent);
    const remoteScope = resolveSessionContext(ctx, state, parentSessionId);
    if (Array.isArray(remoteScope?.remoteAllowedAgentIds)) {
      throw new Error('Remote delegation requires specifying an authorized specialist `agent_id`.');
    }

    if (!explicitSelf) {
      const collaborators = getAvailableCollaboratorsForAgent(parent);
      const unintended = detectUnintendedSpecialistTarget(collaborators, {
        name: args.name,
        description: args.description,
        prompt: args.prompt,
      });
      if (unintended) {
        throw new Error(
          `Target "${unintended.name}" (agent_id: "${unintended.id}") is a configured specialist agent. `
          + `Re-call \`${SUBAGENT_TOOL_NAME}\` with \`agent_id: "${unintended.id}"\` so the task runs with "${unintended.name}"'s own persona, memory, skills, working directory, and model. `
          + `Only pass \`agent_id: "${SELF_AGENT_ID}"\` if you intentionally want a generic subtask under your own identity.`,
        );
      }
    }
```

它会尝试识别针对已配置专家的名字、description 或 prompt；发现模型意图用某个真正的专家却未传 ID 时，返回提示要求重新呼叫。这个识别属于有规则的意图防误用，不应认为所有自然语言歧义都能完美识别。显式 self 则表示确实想沿用当前身份做通用子任务；远程限制仍优先。

同身份路径最终调用：

[agent-delegation.mjs · L365–L383](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L365-L383)

```javascript
    const takenNames = collectTakenChildNames(parent);
    const nameResolution = deriveDelegationChildName(null, takenNames, args.name);
    const explicitCwd = typeof args.cwd === 'string' && args.cwd.trim().length > 0
      ? args.cwd.trim()
      : undefined;
    const childId = randomUUID();

    const startWithName = (candidateName) => ctx.subagents.startActivation({
      provider: 'spawn',
      childId,
      parent,
      label: args.description,
      ...(candidateName !== undefined ? { name: candidateName } : {}),
      ...(explicitCwd !== undefined ? { cwd: explicitCwd } : {}),
      prompt: [{ type: 'text', text: args.prompt }],
      maxDepth: DELEGATE_MAX_DEPTH,
      signal: exec.signal,
      delivery: 'parent',
    });
```

这里没有生成 targetAgentId 的跨人设绑定；DSH native child 通过 header 的 parentSession 继承上下文。区别不仅仅是 prompt 内容，而在于运行时查找身份的来源。

<figure class="hx"><figcaption>同身份子任务与专家委派</figcaption><section data-scenarios="[[&quot;显式 self&quot;,[&quot;Root｜main。&quot;,&quot;调用｜agent_id=self，独立检查一个测试摘要。&quot;,&quot;spawn｜预留 UUID，创建 native child。&quot;,&quot;解析身份｜沿 native parent，仍为 main。&quot;,&quot;结果｜独立子 Session，完成后通知 parent。&quot;]],[&quot;指定 researcher&quot;,[&quot;Root｜main，研究专家可协作。&quot;,&quot;调用｜agent_id=researcher。&quot;,&quot;绑定｜childId → researcher，对应目标 persona/spec。&quot;,&quot;spawn｜新子 Session。&quot;,&quot;结果｜由 researcher 身份执行。&quot;]],[&quot;遗漏专家 ID&quot;,[&quot;模型｜prompt 明确称呼一个配置中的专家。&quot;,&quot;参数｜未传 agent_id。&quot;,&quot;识别｜命中未显式 self 的防误选规则。&quot;,&quot;失败｜提示使用目标专家 ID 重新调用。&quot;]],[&quot;远程 generic subtask&quot;,[&quot;会话｜存在远程 allowedAgentIds。&quot;,&quot;调用｜agent_id=self / omitted。&quot;,&quot;执行前｜同身份分支拒绝远程 generic 委派。&quot;,&quot;提示｜只能指定已授权的专家目标。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 同身份子任务与专家委派</b><div class="hx-buttons"><button type="button">显式 self</button><button type="button">指定 researcher</button><button type="button">遗漏专家 ID</button><button type="button">远程 generic subtask</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>


---

## 十二、专业 Agent 的委派：在启动前完成正确的身份绑定

重点阅读 `executeSpecialistDelegation`，现在我们按照真实的调用顺序跟踪一次跨角色委派。

### 第一步：校验、解析目标、确定名称

[agent-delegation.mjs · L193–L215](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L193-L215)

```javascript
  async function executeSpecialistDelegation(args, exec, rawAgentId) {
    const parent = exec.agent;
    if (!parent) {
      throw new Error('subagent requires a calling agent (exec.agent was undefined)');
    }

    const depth = delegationDepthOf(parent);
    if (depth >= DELEGATE_MAX_DEPTH) {
      throw new Error(
        `Delegation depth ${depth + 1} exceeds maximum allowed delegation depth (${DELEGATE_MAX_DEPTH}). Complete the task directly or report back to your parent agent.`,
      );
    }

    const collaborators = getAvailableCollaboratorsForAgent(parent);
    const targetResolution = resolveTargetAgentInput(collaborators, rawAgentId);
    if (!targetResolution.ok) {
      throw new Error(targetResolution.error);
    }
    const targetAgent = targetResolution.agent;

    const takenNames = collectTakenChildNames(parent);
    const nameResolution = deriveDelegationChildName(targetAgent, takenNames, args.name);

```

`delegationDepthOf` 是 DSH 原生 Subagent 服务导出的函数，LobsterAI 增加的 DELEGATE_MAX_DEPTH = 4。

使用产品 targetAgent.id 不仅用于角色绑定，也用于从配置获得名字、初始工作目录和模型选择。Tree Name 的生成不能直接使用任意产品显示名，DSH 对树节点短名有格式限制、lead 为保留名。真实 `deriveDelegationChildName` 处理合法名称、中文和混合大小写、冲突后缀以及退回 DSH 自动命名：

[agent-delegation-helpers.mjs · L266–L285](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation-helpers.mjs#L266-L285)

```javascript
export function deriveDelegationChildName(targetAgent, takenNames = new Set(), requestedName) {
  if (requestedName !== undefined) {
    const trimmed = typeof requestedName === 'string' ? requestedName.trim() : '';
    if (isValidDshAgentName(trimmed)) {
      if (!takenNames.has(trimmed)) {
        return { ok: true, name: trimmed, explicit: true };
      }
      return { ok: true, name: pickUniqueSlug(trimmed, takenNames), explicit: false };
    }
    const sanitized = toAsciiSlugCandidate(trimmed);
    if (sanitized) {
      return { ok: true, name: pickUniqueSlug(sanitized, takenNames), explicit: false };
    }
  }

  const base = toAsciiSlugCandidate(targetAgent?.presetId)
    || toAsciiSlugCandidate(targetAgent?.id)
    || toAsciiSlugCandidate(targetAgent?.name);
  return { ok: true, name: pickUniqueSlug(base, takenNames), explicit: false };
}
```

如果名称已被使用，自动生成不冲突名字；对于自动名在实际启动时遇到 DUPLICATE_AGENT_NAME 的竞态，源码还有一次 DSH 自动命名退路（L308–314）。Tree Name 是路由别名，UUID 才是真正区别运行实例的标识。

### 第二步：选择有效工作目录与模型

[agent-delegation.mjs · L216–L235](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L216-L235)

```javascript
    const explicitCwd = typeof args.cwd === 'string' && args.cwd.trim().length > 0
      ? args.cwd.trim()
      : undefined;
    let resolvedCwd = explicitCwd;
    if (!resolvedCwd && typeof targetAgent.workingDirectory === 'string' && targetAgent.workingDirectory.trim().length > 0) {
      if (isExistingDirectory(targetAgent.workingDirectory.trim())) {
        resolvedCwd = targetAgent.workingDirectory.trim();
      } else {
        ctx.logger.warn(
          `[LobsterAI:AgentDelegation] target agent "${targetAgent.id}" workingDirectory does not exist: "${targetAgent.workingDirectory}"; inheriting parent cwd`,
        );
      }
    }

    const remoteScope = resolveSessionContext(ctx, state, resolveSessionId(parent));
    if (Array.isArray(remoteScope?.remoteAllowedAgentIds) && explicitCwd) {
      throw new Error('Remote delegation requires an authorized agent workspace.');
    }
    const targetModelOptions = await resolveTargetAgentModelOptions(ctx, targetAgent, exec.signal);
    exec.signal.throwIfAborted();
```

工作目录优先考虑本地显式 cwd（产品仍需其他执行检查），其次目标专家设置的有效目录，否则不传 cwd，让 DSH 继承父目录。远程委派不能用显式 cwd 覆盖专家授权工作区。

模型的解析则复用第二课的 `ctx.llm` 服务。在 [resolveTargetAgentModelOptions（L128–179）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L128-L179) 中，先获得目标专家配置的 provider/model/reasoningEffort，使用 resolveCallConfig 预检。若 reasoning effort 不被接受，尝试去掉该字段；路由仍不可用时返回 undefined，交给 DSH 继承父模型。源码记录警告。不要因此认为专家永远使用其设定的模型：这是带 fallback 的模型路由机制。

<figure class="hx"><figcaption>工作目录与模型的选择</figcaption><div class="hx-map"><div><span>目标专家已解析<small>从 Agent Spec 读取配置</small></span></div><div><span class="hx-custom">本地 cwd 明确指定 / 目标目录有效 / DSH 继承父 cwd</span><span class="hx-custom">专家模型有效 / 去除不支持的 effort / DSH 继承父模型</span></div><div><span>远程显式 cwd 不允许<small>执行范围仍受原生权限</small></span><span>模型预检后检查 AbortSignal 与 roster 是否改变</span></div><div><span>startActivation 的实际参数</span></div></div></figure>

### 第三步：为什么 childId 必须在 spawn 之前确定？

[agent-delegation.mjs · L237–L250](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L237-L250)

```javascript
    const parentSessionId = resolveSessionId(parent);
    const parentBound = resolveSessionContext(ctx, state, parentSessionId);
    if (!getAvailableCollaboratorsForAgent(parent).some((target) => target.id === targetAgent.id)) {
      throw new Error('The delegated agent is no longer available.');
    }
    const childId = randomUUID();

    state.delegatedChildAgents.set(childId, {
      targetAgentId: targetAgent.id,
      ...(parentBound?.remoteRequestId ? { remoteRequestId: parentBound.remoteRequestId } : {}),
      ...(parentSessionId ? { parentDshSessionId: parentSessionId } : {}),
      ...(parentBound?.coworkSessionId ? { rootCoworkSessionId: parentBound.coworkSessionId } : {}),
      ...(resolvedCwd ? { workspaceDir: resolvedCwd } : {}),
    });
```

这是整个跨专家路径最重要的工程细节之一。假设我们先调用 DSH startActivation，再去写 childId → researcher 的绑定。DSH 子 Agent 可能已经开始组装 system prompt 和调用 Skill list，此时 resolver 还不知道应该使用 researcher，甚至会按 generic child 继承父 persona。

所以先生成 childId，再把身份绑定放入 Map，并在必要时告知 Main 做授权和持久化，最后才激活这个 child。

<figure class="hx"><figcaption>先绑定、后 activation，解决身份竞态</figcaption><div class="hx-map"><div><span>已确认目标 researcher</span></div><div><span class="hx-custom">预留唯一 childId</span></div><div><span class="hx-custom">内存 delegatedChildAgents<small>childId → targetAgentId + parent/root</small></span></div><div><span class="hx-custom">反向 Bridge<small>本地持久化，远程适用授权</small></span></div><div><span>DSH startActivation(childId)<small>创建运行实例</small></span></div><div><span>Persona / Skill 装配<small>第一次请求便能按 childId 解析研究专家</small></span></div></div></figure>

此外，在调用异步模型预检后，代码重新检查当前 roster；持久化后也再次检查取消信号与可用性。这避免在等待期间专家被禁用、白名单改变或用户停止，但仍不能证明整个系统没有所有并发竞态。

### 第四步：用 DSH 原生 startActivation 执行

[agent-delegation.mjs · L284–L296](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L284-L296)

```javascript
    const startWithName = (candidateName) => ctx.subagents.startActivation({
      provider: 'spawn',
      childId,
      parent,
      label: args.description,
      ...(candidateName !== undefined ? { name: candidateName } : {}),
      ...(resolvedCwd !== undefined ? { cwd: resolvedCwd } : {}),
      prompt: [{ type: 'text', text: args.prompt }],
      ...(targetModelOptions !== undefined ? { agentOptions: targetModelOptions } : {}),
      maxDepth: DELEGATE_MAX_DEPTH,
      signal: exec.signal,
      delivery: 'parent',
    });
```

注意：

- provider 是 spawn，而不是自定义的一套 Agent Loop。
- parent 是正在调用工具的实际运行 Agent。
- childId 是刚才已经预留的 ID。
- label 是用户语言的简短任务描述。
- prompt 是完整、独立的子任务内容，而不是把父 Agent 全部历史硬塞进去。
- agentOptions 可以实现专家模型不同于父模型。
- delivery 是 parent；完成结果按 DSH 的子任务交付机制返回父节点。
- signal 让本次启动操作尊重取消；不能仅凭这一参数断言后续所有运行子树的取消语义完全相同。

源码 [L298–327](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L298-L327) 执行持久化、重新检查、启动与返回；如果失败，则删除提前设置的 delegatedChildAgents，尝试持久解绑再抛出异常。

[agent-delegation.mjs · L316–L328](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L316-L328)

```javascript
      return {
        kind: 'activation',
        name: started.name,
        childId: started.childId,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
      };
    } catch (error) {
      state.delegatedChildAgents.delete(childId);
      await persistBinding('delete');
      throw error;
    }
  }
```

这里返回 kind: activation，而非任务最终产物。这正是下一节异步协作的起点。

---

## 十三、为什么持久化 Child Binding，而非复制整个上下文

真实源码中的 `persistBinding` 调用反向桥：

[agent-delegation.mjs · L252–L282](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L252-L282)

```javascript
    const persistBinding = async (action) => {
      const requireGuard = action === 'set' && Array.isArray(parentBound?.remoteAllowedAgentIds);
      if (requireGuard && (!state.bridgeUrl || !parentSessionId || !parentBound?.coworkSessionId || !parentBound?.remoteRequestId)) {
        throw new Error('Remote delegation guard unavailable.');
      }
      if (!state.bridgeUrl || !parentSessionId || !parentBound?.coworkSessionId) return;
      try {
        const reply = await callLobsterBridge(
          state,
          SUBAGENT_BINDING_BRIDGE_PATH,
          action === 'delete'
            ? { action: 'delete', childSessionId: childId }
            : {
                action: 'set',
                ...(requireGuard ? { remoteRequestId: parentBound.remoteRequestId } : {}),
                childSessionId: childId,
                parentDshSessionId: parentSessionId,
                rootCoworkSessionId: parentBound.coworkSessionId,
                targetAgentId: targetAgent.id,
              },
          action === 'delete' ? undefined : exec.signal,
        );
        if (reply.error === 'SETTINGS_OPERATION_PENDING') throw new Error(reply.error);
        if (requireGuard && (!reply.ok || reply.data?.ok !== true)) throw new Error('Remote delegation authorization failed.');
      } catch (error) {
        if (requireGuard || error?.message === 'SETTINGS_OPERATION_PENDING') throw error;
        ctx.logger.warn(
          `[LobsterAI:AgentDelegation] failed to ${action} durable subagent binding for "${childId}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
```

我们已经熟悉第二、三课的 Bridge，它分别用于宿主工具执行和审批。本课增加的是：

```text
POST /dsh-bridge/subagent-binding
  action = set / delete
  childSessionId
  parentDshSessionId
  rootCoworkSessionId
  targetAgentId
  remoteRequestId（适用时）
```

对于本地场景，缺少 Bridge 或普通持久化失败时可以继续，源码会记录警告；如果遇到 SETTINGS_OPERATION_PENDING 则异常传播。远程场景 requireGuard 必须具备授权相关字段与成功响应，不满足就失败，并非发了 HTTP 请求就算允许。

在 Electron Main 端，`dshHostManager.ts` [L1996–2034](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1996-L2034) 接收请求，检查参数，并调用注入的 binding handler，再记录 lastSubagentBindings。Bootstrap 安装 handler：

[dshBootstrap.ts · L843–L863](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshBootstrap.ts#L843-L863)

```typescript
    this.hostManager.setSubagentBindingHandler((request) => {
      if (request.action === 'delete') {
        this.subagentSessions.deleteAgentBinding(request.childSessionId);
        return;
      }
      assertAgentSettingsLocalWriteAllowed(request.targetAgentId);
      if (request.remoteRequestId) this.runtimeAdapter.assertRemoteDelegation(
        request.rootCoworkSessionId, request.remoteRequestId, request.targetAgentId, request.parentDshSessionId,
      );
      this.subagentSessions.recordAgentBinding({
        remoteRequestId: request.remoteRequestId,
        childSessionId: request.childSessionId,
        parentDshSessionId: request.parentDshSessionId,
        rootCoworkSessionId: request.rootCoworkSessionId,
        targetAgentId: request.targetAgentId,
      });
    });
    const persistedBindings = this.subagentSessions.listAgentBindings();
    if (persistedBindings.length > 0) {
      void this.hostManager.syncSubagentBindings(persistedBindings, { replace: true }).catch((): void => undefined);
    }
```

这意味着远程委派 Main 层另外核对产品 Session、远程请求、目标 Agent 和实际 parent 归属，然后将绑定记录到 `DshSubagentSessions`。不是只信任模型传入的 agent_id。

SQLite 表的创建：

[dshSubagentSessions.ts · L70–L82](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshSubagentSessions.ts#L70-L82)

```typescript
    db.exec(`CREATE TABLE IF NOT EXISTS dsh_subagent_agent_bindings (
      child_session_id TEXT PRIMARY KEY,
      parent_dsh_session_id TEXT NOT NULL,
      root_cowork_session_id TEXT NOT NULL,
      target_agent_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    if (!(db.pragma('table_info(dsh_subagent_agent_bindings)') as Array<{ name: string }>)
      .some(column => column.name === 'remote_request_id')) {
      db.exec('ALTER TABLE dsh_subagent_agent_bindings ADD COLUMN remote_request_id TEXT');
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_dsh_subagent_bindings_root
      ON dsh_subagent_agent_bindings(root_cowork_session_id)`);
```

绑定记录的持久化采用 child_session_id 主键（[recordAgentBinding L133–161](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshSubagentSessions.ts#L133-L161)），还用于修正 UI 已有 run 的产品 agent_id。

需要精确阅读一个细节：内存 binding 有时还保存 workspaceDir，但是上述这个 POST 请求和 SQLite 表没有把该字段持久化。所以冷恢复时不能凭空断言原先显式 cwd override 总会从该绑定表恢复；源码的 resolver 会回退至当前 Agent Spec 的 workingDirectory 或祖先 workspaceDir，并有 Session header 等读取路径。实际 native 执行 cwd 还取决于 DSH 自身 Session 状态。

### 冷启动时怎样还原？

Bootstrap 启动时读取有限集合的持久绑定，调用 syncSubagentBindings；Host manager 保存 replay 状态，在就绪后重放 Agent Spec 和 bindings：

[dshHostManager.ts · L1517–L1525](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1517-L1525)

```typescript
    if (this.lastAgentSync) {
      await client.callOps(DshOpsAction.SyncAgents, this.lastAgentSync);
    }
    if (this.lastSubagentBindings.size > 0) {
      await client.callOps(DshOpsAction.SyncSubagentBindings, {
        bindings: [...this.lastSubagentBindings.values()],
        replace: true,
      });
    }
```

DSH `ops-rpc.mjs` 的 [syncSubagentBindings（L588–627）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L588-L627) 将映射重新装入 delegatedChildAgents，重新失效 Skill cache 与披露状态。

为什么不把子 Agent 创建时那份完整 session context 复制进数据库？因为其中 traceId、当前权限、远程请求等可能会随着新 turn 变化。持久的是稳定身份与归属，运行时通过最新的父绑定和目标 Spec 计算有效上下文。

<figure class="hx"><figcaption>冷恢复的两种来源</figcaption><div class="hx-map"><div><span>SQLite<small>childSessionId → parentDshSessionId、rootCoworkSessionId、targetAgentId</small></span></div><div><span>当前 Agent Spec<small>角色资料、Skill、模型、工作目录</small></span></div><div><span>Bootstrap → Host Manager<small>读绑定，准备 replay</small></span></div><div><span>ops-rpc<small>恢复 agents / delegatedChildAgents</small></span></div><div><span class="hx-custom">resolveSessionContext<small>用稳定身份 + 祖先现时上下文重新计算</small></span></div><div><span>继续会话<small>目标角色不因进程重启而退化为主 Agent</small></span></div></div></figure>

<figure class="hx"><figcaption>委派绑定的生命周期</figcaption><section data-scenarios="[[&quot;成功启动&quot;,[&quot;目标已解析｜生成 childId。&quot;,&quot;先内存绑定｜绑定 researcher，记录 parent/root。&quot;,&quot;宿主确认｜持久化/适用授权。&quot;,&quot;DSH 激活｜第一次 Prompt 就能解析目标身份。&quot;,&quot;完成｜保存 run 与持久映射。&quot;]],[&quot;启动失败&quot;,[&quot;预绑定｜为尚未启动的 child 保留身份。&quot;,&quot;启动｜模拟 provider activation 失败。&quot;,&quot;回滚｜删除内存绑定；请求持久 delete。&quot;,&quot;结果｜不把失败启动当成已运行任务。&quot;]],[&quot;冷启动继续&quot;,[&quot;进程重启｜内存 Map 消失。&quot;,&quot;Main 读取 SQLite｜加载持久 child 与目标专家的映射。&quot;,&quot;RPC replay｜恢复绑定与专家 spec。&quot;,&quot;解析｜使用目标身份和当前可找到的祖先上下文。&quot;]],[&quot;远程授权未通过&quot;,[&quot;请求｜远程 Session 试图委派目标。&quot;,&quot;授权｜需要 Main 的绑定 decision。&quot;,&quot;Bridge 不可用或返回失败｜requireGuard 阻止 activation。&quot;,&quot;清理｜失败 path 移除预绑定。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 委派绑定的生命周期</b><div class="hx-buttons"><button type="button">成功启动</button><button type="button">启动失败</button><button type="button">冷启动继续</button><button type="button">远程授权未通过</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 十四、最重要的函数：resolveSessionContext 怎样让子 Agent 拥有正确身份

之前一直在使用这个函数，现在认真看它的真实逻辑。

前半段：先尝试直接的绑定；如果没有，检查是否是跨专家 delegated binding。

[shared-state.mjs · L185–L200](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L185-L200)

```javascript
export function resolveSessionContext(ctx, state, sessionId) {
  const visited = new Set();
  let currentId = sessionId;
  while (currentId && !visited.has(currentId)) {
    const bound = state.sessionContexts.get(currentId);
    if (bound) return bound;
    visited.add(currentId);

    const binding = state.delegatedChildAgents?.get?.(currentId);
    if (binding && typeof binding.targetAgentId === 'string' && binding.targetAgentId.length > 0) {
      const ancestor = findAncestorBoundContext(ctx, state, currentId);
      const spec = state.agents?.get?.(binding.targetAgentId);
      const coworkSessionId = ancestor?.coworkSessionId ?? binding.rootCoworkSessionId;
      const workspaceDir = binding.workspaceDir
        || (typeof spec?.workingDirectory === 'string' && spec.workingDirectory.length > 0 ? spec.workingDirectory : undefined)
        || ancestor?.workspaceDir;
```

若存在目标，查祖先的当前绑定和当前目标 spec。返回值的关键部分：

[shared-state.mjs · L206–L231](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L206-L231)

```javascript
      return {
        agentId: binding.targetAgentId,
        ...(binding.remoteRequestId && !localActivation ? {
          remoteRequestId: binding.remoteRequestId,
          remoteAllowedAgentIds: ancestor?.remoteRequestId === binding.remoteRequestId
            && Array.isArray(ancestor?.remoteAllowedAgentIds) ? ancestor.remoteAllowedAgentIds : [],
        } : Array.isArray(ancestor?.remoteAllowedAgentIds)
          ? { remoteRequestId: ancestor.remoteRequestId, remoteAllowedAgentIds: ancestor.remoteAllowedAgentIds } : {}),
        ...(coworkSessionId ? { coworkSessionId } : {}),
        ...(ancestor?.traceId ? { traceId: ancestor.traceId } : {}),
        ...(workspaceDir ? { workspaceDir } : {}),
        allowedSkillIds: spec && Array.isArray(spec.allowedSkillIds) ? spec.allowedSkillIds : null,
        ...(typeof spec?.systemPrompt === 'string' && spec.systemPrompt.length > 0
          ? { customSystemPrompt: spec.systemPrompt }
          : {}),
        ...(typeof ancestor?.officeAgentPrompt === 'string' && ancestor.officeAgentPrompt.length > 0
          ? { officeAgentPrompt: ancestor.officeAgentPrompt }
          : {}),
        ...(ancestor?.executionMode ? { executionMode: ancestor.executionMode } : {}),
        ...(ancestor?.userQuestionsDisabled ? { userQuestionsDisabled: true } : {}),
        ...(Array.isArray(spec?.hostCapabilities) && spec.hostCapabilities.length > 0
          ? { unlockedCapabilities: spec.hostCapabilities }
          : {}),
        ...(ancestor?.permissionPreset ? { permissionPreset: ancestor.permissionPreset } : {}),
        ...(typeof ancestor?.memoryEnabled === 'boolean' ? { memoryEnabled: ancestor.memoryEnabled } : {}),
      };
```

此片段引用前面 L201–205 的 localActivation 变量，远程绑定在尚未形成合格本地接续关系时仍保留相应远程请求约束；没有匹配的远程 allowedAgentIds 时走空列表而非自动授权。不要把目标专家的 persona 或普通目录设置当作远程授权凭据。

对比普通同身份子任务：

[shared-state.mjs · L234–L239](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L234-L239)

```javascript
    const header = ctx?.get?.('agents')?.get?.(currentId)?.session?.header;
    if (header?.origin !== 'subagent') return undefined;
    currentId = header.parentSession;
  }
  return undefined;
}
```

只有 header.origin === 'subagent' 才沿 parentSession 继续查询。普通 fork 或其他未绑定会话不能仅凭父会话的存在就继承 Cowork 权限。

把这一过程画出来：

<figure class="hx"><figcaption>三种 Session Context 解析路径</figcaption><div class="hx-map"><div><span>给定当前原生 DSH Session ID</span></div><div><span>直接 state.sessionContexts 命中<small>优先直接绑定</small></span></div><div><span class="hx-custom">delegatedChildAgents 命中<small>取得 targetAgentId + 找祖先当前 context</small></span><span>普通 native subagent<small>沿 header.parentSession 查找</small></span></div><div><span>新专家身份与专家 Skill / cwd / prompt + 祖先权限 / trace / Cowork 归属</span><span>保持同身份子任务的父上下文</span></div><div><span>没有直接、委派或合法 native parent 路径<small>返回 undefined；不任意继承</small></span></div></div></figure>

| 字段 | 跨专家子 Agent 使用的来源 |
| --- | --- |
| agentId | binding.targetAgentId |
| allowedSkillIds | 目标 spec；null 表示无额外专家 allowlist |
| customSystemPrompt | 目标 spec |
| workspaceDir | binding 中记录的目录、目标 spec、祖先目录等回退 |
| unlockedCapabilities | 目标 spec 的 hostCapabilities（实际 Disclosure 还会处理原生父节点能力） |
| coworkSessionId | 可得的祖先绑定或 durable rootCoworkSessionId |
| traceId / executionMode / permissionPreset / memoryEnabled | 可得的当前祖先绑定 |
| 远程相关字段 | binding 与当前远程上下文匹配，考虑合格的本地接续 |
| 模型 | activation 时由目标模型预检与 DSH fallback 确定，不是由此 resolver 返回 |

**身份是目标专家，授权边界仍属于实际调用链。** 这是 Multi-Agent 不能只靠 prompt 角色扮演的原因。

<figure class="hx"><figcaption>解析同一任务树里不同节点</figcaption><section data-scenarios="[[&quot;Root 直接绑定&quot;,[&quot;输入｜Root s0。&quot;,&quot;直接绑定｜agentId=main，permissionPreset=workspace-write。&quot;,&quot;返回｜真实 Cowork/trace/policy。&quot;,&quot;人格｜main。&quot;]],[&quot;专业子 Agent&quot;,[&quot;输入｜child s1，delegated binding 指向 researcher。&quot;,&quot;找到祖先 s0｜取其当前 trace 和权限。&quot;,&quot;读取 researcher spec｜使用对应 persona、Skill 与目录。&quot;,&quot;返回｜researcher 身份 + 祖先运行边界。&quot;]],[&quot;同身份孙 Agent&quot;,[&quot;输入｜s2，无跨专家 binding，origin=subagent。&quot;,&quot;查父节点｜沿 native parentSession 到 s1。&quot;,&quot;绑定｜s1 匹配 researcher 委派绑定。&quot;,&quot;返回｜仍是 researcher，而不是退回 main。&quot;]],[&quot;普通 Fork&quot;,[&quot;输入｜没有直接上下文的普通 fork。&quot;,&quot;检查 header.origin｜并非 subagent。&quot;,&quot;停止继承｜不沿任意父会话借权限。&quot;,&quot;结果｜需本身合法绑定，不能从普通 fork 推断授权。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 解析同一任务树里不同节点</b><div class="hx-buttons"><button type="button">Root 直接绑定</button><button type="button">专业子 Agent</button><button type="button">同身份孙 Agent</button><button type="button">普通 Fork</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 十五、启动不等于完成：用异步消息组织协作

真实 subagent 工具返回的是 activation metadata，描述“任务实例已启动”。模型不应该把这个当作最终答案。

用一个软件项目学习任务为例。主 Agent 需要开发专家读代码，研究专家整理外部资料，自己归纳问题与组织报告。两项任务独立，可以并行发出。它们共享同一 Root 任务树关系，但各自有独立会话。

<figure class="hx"><figcaption>异步协作的时间线（并行，只表达逻辑顺序）</figcaption><div class="hx-map"><div><span>Root lead<small>拆分代码分析和资料核对</small></span></div><div><span class="hx-custom">subagent developer<small>activation: dev, child UUID A</small></span><span class="hx-custom">subagent researcher<small>activation: research, child UUID B</small></span></div><div><span>开发专家独立处理代码</span><span>研究专家独立处理资料</span><span>Root 可以继续其他有用工作</span></div><div><span>向现存树节点补充指导<small>send_message(treeName)</small></span></div><div><span>独立完成通知<small>child B 先完成 / child A 后完成</small></span></div><div><span>Root 被结果事件重新激活<small>收集需要的结果，核对与整合</small></span></div></div></figure>

`buildUnifiedSubagentSectionPrompt` 在 [L392–409](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation-helpers.mjs#L392-L409) 中指导模型：将独立委派一起提交，运行期间继续有用的工作，若只剩等待则结束本轮而不要 sleep/poll。子节点完成通知会触发后续的父 Agent turn。该 Prompt 还提醒同时执行 Shell、格式化器、代码生成器可能产生写入冲突，整合者需要 review diff 并运行测试。

这正是异步事件驱动的思想：Root 不阻塞一个 LLM HTTP 请求等到所有专家做完，而是可以在任务等待时让出 turn。注意这里说的是 DSH 的协作提示和事件机制，不保证所有模型都完全按照提示行为。

DSH 原生 Subagent Control 提供 `send_message` 等机制，LobsterAI 的 wrapper 不自己重实现消息总线。Root `subagent:identity` 的动态 context 明确区分运行树成员与配置专家 roster。其注册仅对 root（不是子 Agent 或 Side Chat）：

[agent-delegation.mjs · L647–L663](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L647-L663)

```javascript
  // DSH refreshContext() re-reads registered providers after system-prompt/assemble.
  // Scope the override to the root so children keep DSH's parent routing instructions.
  ctx.on('agent/created', ({ agent }) => {
    if (!agent.session?.header || agent.session.header.origin) return;
    if (resolveSessionContext(ctx, state, resolveSessionId(agent))?.sideChat) return;
    agent.ctx.systemPrompt.context({
      name: 'subagent:identity',
      order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
      required: true,
      interpolate: false,
      text: ({ scope }) => formatRootSubagentIdentity(ROOT_AGENT_NAME, {
        canDelegate: ctx.tools.get(SUBAGENT_TOOL_NAME, scope) === unifiedSubagentTool,
        canMessage: Boolean(ctx.tools.get(SEND_MESSAGE_TOOL_NAME, scope)),
        hasCollaborators: getAvailableCollaboratorsForAgent(agent).length > 0,
      }),
    });
  });
```

### Electron 如何知道还有子任务未完成？

上一课我们看到工具审批通过 callId 识别调用；这里 Runtime Adapter 从 Tool Result metadata 中提取 activation 信息：

[dshRuntimeAdapter.ts · L5693–L5710](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L5693-L5710)

```typescript
        const resultMeta = record(data.meta);
        const resultMetadata = dshToolResultMetadata(data);
        const { isError } = resultMetadata;
        const subagentRunId = resultMeta.kind === DshChildEvent.Activation
          ? (
              (typeof resultMeta.name === 'string' ? turn.subagentIdsByName.get(resultMeta.name) : undefined)
              ?? (typeof resultMeta.childId === 'string' && resultMeta.childId.trim()
                ? formatStoredDshSessionId(resultMeta.childId.trim())
                : undefined)
            )
          : undefined;
        const task = turn.subagentTasksByCall.get(callId);
        if (subagentRunId && task !== undefined && !isError) turn.pendingSubagentResults.add(subagentRunId);
        if (subagentRunId && task) this.subagentSessions?.setTask(coworkSessionId, subagentRunId, task);
        if (subagentRunId && typeof resultMeta.agentId === 'string' && resultMeta.agentId.trim()) {
          this.subagentSessions?.setDelegatedAgent?.(coworkSessionId, subagentRunId, resultMeta.agentId.trim());
        }
        turn.subagentTasksByCall.delete(callId);
```

`pendingSubagentResults` 保存尚未得到完成通知的本次子任务。此处 get name 映射或 childId 作为回退；metadata 的 agentId 还能校正产品任务投影中的专家身份。

在收到子 Agent settlement 的用户事件时：

[dshRuntimeAdapter.ts · L5549–L5552](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L5549-L5552)

```typescript
        this.subagentSessions?.observeNotice(coworkSessionId, data, ev.time);
        if (source.kind === DshChildEvent.Settled && typeof source.senderSessionId === 'string') {
          turn.pendingSubagentResults.delete(formatStoredDshSessionId(source.senderSessionId));
        }
```

移除已完成的 pending id。Root 的 native turn 结束时，如果仍等待相关子任务，Adapter 不急于完成整个产品 turn：

[dshRuntimeAdapter.ts · L5932–L5936](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L5932-L5936)

```typescript
        } else {
          turn.ignoreStaleAbortedTurnEnd = false;
          // A model can yield the native turn after delegating. Each child's settlement
          // schedules another parent turn on this same stream.
          if (turn.pendingSubagentResults.size > 0) return false;
```

也就是产品层连接同一个事件流继续跟进，等后续子任务的 settlement 推动原有父 Session 的 turn。与“主 Agent 在 while 循环里不断 HTTP 轮询三个模型”不同。

<figure class="hx"><figcaption>选择一条并行任务的运行路径</figcaption><section data-scenarios="[[&quot;两个子任务均成功&quot;,[&quot;Root｜同时发出 dev 和 research 子任务。&quot;,&quot;activation｜两条独立 childId 被记录 pending。&quot;,&quot;research 首先完成｜其 pending 移除。&quot;,&quot;Root｜仍有 dev 待处理；必要时 yield。&quot;,&quot;dev 完成｜两条 pending 均清除。&quot;,&quot;汇总｜检查证据和输出，完成最终报告。&quot;]],[&quot;跟进已有任务&quot;,[&quot;Root｜dev 已在运行。&quot;,&quot;用户补充要求｜需要 dev 增加一项测试检查。&quot;,&quot;路由｜向当前 tree name dev 发送消息。&quot;,&quot;child｜收到同一运行实例的消息。&quot;,&quot;结果｜后续通知返回父节点，而不是另起一个 dev。&quot;]],[&quot;一个子任务失败&quot;,[&quot;两个 activation｜独立子任务 A 与 B。&quot;,&quot;两个终态｜A 完成，B error settlement。&quot;,&quot;Root｜收到两个终态，记录失败与成功。&quot;,&quot;整合｜不能把 B 视为有效产物，可依策略重试或说明缺失。&quot;]],[&quot;Root 只剩等待&quot;,[&quot;Root｜已完成自己的分析，仍有 pending 子任务。&quot;,&quot;模型决策｜结束本轮而不 sleep。&quot;,&quot;Host｜继续跟随对应 stream；没有提前结束产品任务。&quot;,&quot;子 Agent 完成｜触发后续父 turn。&quot;,&quot;Root｜继续整合。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 选择一条并行任务的运行路径</b><div class="hx-buttons"><button type="button">两个子任务均成功</button><button type="button">跟进已有任务</button><button type="button">一个子任务失败</button><button type="button">Root 只剩等待</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 为什么仍然需要并发写入协调？

独立上下文不等于独立物理文件系统。如果两个专家都修改同一个项目文件，即便 Session 不同，仍可能互相覆盖。

一种合理的工程策略（教学设计，不声称是真实插件强制实现）是让 Root 分配独立文件或 Git worktree，要求专家只返回 patch 或可验证产物，由负责整合的一方统一合并、review 与测试。若两个专家需要修改同一区域，则改成串行或采用文件所有权约定。Multi-Agent 是一种协作能力，不是自动消除数据竞争的机制。

---

## 十六、权限与工具隔离：专家不能通过委派提升权限

这一节将第三课与第四课连接起来。

假设当前根会话处于只读权限，主 Agent 把工作交给配置了丰富工具的开发专家。如果专家的 Persona 写着“可以直接修改文件”，是否能产生写权限？

不能将这样的 prompt 当成授权。专家 Spec 负责角色、允许 Skill、模型选择、工作目录及 host capabilities；当前运行调用链的 permissionPreset 仍由 resolveSessionContext 返回祖先绑定，并由 Approval Guard 与 DSH 原生权限继续判断。

还记得第三课的 collectInitialUnlocked 吗？

[tool-disclosure.mjs · L101–L128](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L101-L128)

```javascript
    // 2. Apply capabilities pre-unlocked via `bindSessionContext` or bound agent's `hostCapabilities`.
    const sid = agent?.id || agent?.session?.id;
    const bound = resolveSessionContext(ctx, state, sid);
    if (bound && Array.isArray(bound.unlockedCapabilities)) {
      for (const cap of normalizeCapabilityIds(bound.unlockedCapabilities)) {
        unlocked.add(cap);
      }
    }
    const agentSpec = bound?.agentId ? state.agents?.get?.(bound.agentId) : undefined;
    if (agentSpec && Array.isArray(agentSpec.hostCapabilities)) {
      for (const cap of normalizeCapabilityIds(agentSpec.hostCapabilities)) {
        unlocked.add(cap);
      }
    }

    // 3. Inherit parent session's unlocked capabilities for native subagents.
    const header = agent?.session?.header;
    if (header?.origin === 'subagent' && typeof header.parentSession === 'string') {
      const parentRecord = tracked.get(header.parentSession);
      if (parentRecord) {
        for (const cap of parentRecord.unlocked) {
          unlocked.add(cap);
        }
      }
    }

    return unlocked;
  }
```

不同 child 的 record 各自维护 unlocked Set，但 native subagent 初始化还会纳入父 Agent 已解锁组的内容，以及目标 spec / session binding 的预解锁能力。也就是说 LobsterAI 的 progressive groups 不是严格的“专家专属 Tool allowlist”，不能把专属 Skills 的隔离等同于所有 Tool 的隔离。额外的 MCP filters、产品限制、远程 scope 和最终 guards 仍独立起作用。

第三课的 Approval Guard 在 Main 决策返回 allow 时，对原生 child 还有：

[approval-guard.mjs · L221–L224](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L221-L224)

```javascript
    switch (decision.kind) {
      case 'allow':
        if (exec.agent?.session?.header?.origin === 'subagent') return next();
        return { kind: 'allow' };
```

注意这段片段只显示 switch 的 allow 分支：原生 subagent 收到 allow 时返回 next()，让后续原生判断继续，而不是借 Main 的 allow 一次性突破父级边界。

<figure class="hx"><figcaption>专家身份不同，执行权限不自然提升</figcaption><div class="hx-map"><div><span>Root<small>permissionPreset = ReadOnly（示例）</small></span></div><div><span class="hx-custom">委派 developer<small>读取目标 persona / allowedSkillIds / model / CWD</small></span></div><div><span class="hx-custom">当前调用链的权限上下文<small>仍以可得祖先绑定为依据</small></span></div><div><span>Tool Disclosure<small>目标与父级已解锁能力形成实际视图；叠加其他限制</small></span></div><div><span>Approval Guard / 原生检查<small>审查具体工具与参数</small></span></div><div><span>允许只读分析或符合全部规则的操作<small>越界写入仍应拒绝或由原生流程决定</small></span></div></div></figure>

远程任务另有实际授权的专家 allowlist、远程 scope 与 Main binding guard，普通 fork 也不能借 native subagent 继承逻辑自动获得父授权。第六课再研究 IM Remote Control 与远程任务完整协议。

---

## 十七、子 Agent 如何出现在产品的 UI：Session Projection

到现在，DSH runtime 已经能够运行 Agent 树。但用户界面需要展示任务列表、所属专家、运行状态、查看具体 child 历史、重启后恢复，这不是简单的在 React 中摆几张卡片。

真实实现 DshSubagentSessions 负责将 DSH 原生目录与事件投影到 Electron 的数据库中。先看新子节点如何登记：

[dshSubagentSessions.ts · L214–L240](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshSubagentSessions.ts#L214-L240)

```typescript
    const parent = this.parent(parentId);
    if (!parent || this.db.prepare('SELECT 1 FROM dsh_deleted_subagents WHERE parent_session_id = ? AND child_id = ?')
      .get(parentId, entry.id)) return;
    const label = typeof entry.label === 'string' ? entry.label : typeof entry.name === 'string' ? entry.name : null;
    const agentId = binding?.targetAgentId || parent.agentId || AgentId.Main;
    this.runs.insertSubagentRun({
      id,
      parentSessionId: parentId,
      sessionKey: id,
      agentId,
      label,
      task: null,
      status: RunStatus.Running,
      createdAt: entry.createdAt,
    });
    this.emitChanged({
      parentSessionId: parentId,
      agentIds: [agentId],
      runId: id,
      status: RunStatus.Running,
    });
    return id;
  }

  observeCatalog(parentId: string, data: Record<string, unknown>): string | undefined {
    return this.remember(parentId, { ...data, id: data.childId, createdAt: data.childCreatedAt });
  }
```

`remember` 检查 root 存在和 deleted tombstone，避免被用户显式删除的历史子节点因原生不可变 parent catalog 还存在而重新显示。产品 runId 通过 DSH Session 前缀与 entry.id 构成，对应稳定的 childId，不使用可能重名的 label。

产品 agentId 优先来自 SQLite 的 binding，其次回落到 root parent 的 agentId。如果是同身份 native child，通常没有专门的跨角色 binding；注意真实投影展示的 fallback 是直接使用当前查询的 root parent 记录（可能不等于复杂嵌套场景的精确执行身份），所以不能把 UI 的 fallback 当成身份授权。实际执行身份仍由 shared-state resolver 决定。

在 `observeNotice` 中消费 settlement：

[dshSubagentSessions.ts · L272–L289](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshSubagentSessions.ts#L272-L289)

```typescript
  observeNotice(parentId: string, data: Record<string, unknown>, time: unknown): void {
    const source = record(data.source);
    if (source.kind !== DshChildEvent.Settled || typeof source.senderSessionId !== 'string') return;
    const id = DSH_SESSION_ID_PREFIX + source.senderSessionId;
    const existing = this.runs.getSubagentRun(id);
    if (existing?.parentSessionId !== parentId) return;
    const status = source.stopReason === 'completed' ? RunStatus.Done : RunStatus.Error;
    this.runs.updateSubagentRunStatus(id, status, typeof time === 'number' ? time : undefined);
    this.emitChanged({
      parentSessionId: parentId,
      agentIds: [existing.agentId || AgentId.Main],
      runId: id,
      status,
    });
    if (status === RunStatus.Done) {
      this.notifyDelegatedRunCompleted(parentId, id);
    }
  }
```

产品层可以更新 Running → Done / Error，并在适用的 Done 时通知 delegated run 完成 callback。

冷恢复或者打开列表时，不仅依赖曾经收到的实时事件，`syncCatalog` 还调用原生 `getSessionProjections`，读取 `subagentCatalog` 和子节点的 `subagentTiming` 重建状态。真实实现递归采集深度受限的嵌套目录，并维护 visited 集合；对 external child 则不继续此种采集。

[dshSubagentSessions.ts · L307–L314](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshSubagentSessions.ts#L307-L314)

```typescript
  private async syncCatalog(parentId: string, nativeId: string): Promise<void> {
    const client = this.host.getClient();
    const projection = await client.getSessionProjections(nativeId);
    const catalog = record(projection?.values).subagentCatalog;
    if (!Array.isArray(catalog)) return;
    const visited = new Set<string>([nativeId]);
    await this.syncCatalogEntries(client, parentId, nativeId, catalog, 1, visited);
  }
```

查看 child 的历史必须核对 run 隶属当前 Cowork Session，并且读取嵌套历史时准确使用 directParentDshId，而不把 root Session 错当成二级、三级 child 的直接父节点：

[dshSubagentSessions.ts · L440–L459](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshSubagentSessions.ts#L440-L459)

```typescript
    if (!parent.storedId || !isDshBackedSessionId(parent.storedId)) return [];
    await this.host.start();
    const client = this.host.getClient();
    const childSessionId = stripDshSessionPrefix(run.id);
    const projection = await client.getSessionProjections(childSessionId);
    const identity = record(record(projection?.values).subagent);
    if (typeof identity.seq !== 'number') return [];
    const mode = identity.mode === ChildMode.Continuable || identity.mode === ChildMode.OneShot
      ? identity.mode : ChildMode.Unknown;
    const directParentDshId = this.getDirectParentDshSessionId(
      childSessionId,
      stripDshSessionPrefix(parent.storedId),
    );
    return readDshChildHistory(
      client,
      { kind: 'subagent', parentSessionId: directParentDshId, childSessionId, mode },
      identity.seq,
      runId,
    );
  }
```

<figure class="hx"><figcaption>原生 Runtime 与产品展示的职责分离</figcaption><div class="hx-map"><div><span>DSH Session / task tree<small>subagent/catalog、activation、settled、原生 events / projections</small></span></div><div><span class="hx-custom">RuntimeAdapter<small>事件解析，pending 与任务描述、身份映射</small></span></div><div><span class="hx-custom">DshSubagentSessions<small>SQLite binding、run status、history lookup、删除标记</small></span></div><div><span>Electron / UI<small>用户查看专家任务、状态、子历史</small></span></div><div><span>重启或重新打开列表<small>从 durable binding 和原生 projection 恢复，而非依靠旧 UI 内存</small></span></div></div></figure>

在第五课我们会系统理解 DSH 的事件日志、Session 读取、Memory 和 Context Compaction。这里仅取与多 Agent 身份和任务树相关的投影逻辑。


---

## 十八、动手实践：从零手写 Mini Multi-Agent Harness

我们已经看过真实的 Agent Spec、Scope、Delegation、Session、消息与持久化代码。现在把架构压缩成一个可以直接运行的 Node.js 程序。

这里不需要安装 DSH、Cordis 或访问大模型。用异步 Mock Worker 表示独立 Agent，让我们先验证身份解析、规则和运行机制，而不被模型的随机行为干扰。

本示例具备：

- 共享 Agent Registry、每个 Root 自己的上下文。
- 同身份与跨专家两类子任务，每次调用创建唯一 childId。
- 专家协作名单、allowedSkillIds、祖先环与深度限制。
- 先绑定身份，再激活 Worker；模拟 durable binding 与冷恢复。
- Promise 与 mailbox 表达异步激活、后续消息、完成通知、并行结果整合、取消。
- 根权限和 Trace 的动态解析，专家不能单纯靠 persona 提升权限。
- 不会执行真实文件写入、程序命令、外部网络或模型请求。

<figure class="hx"><figcaption>Mini Multi-Agent Harness 结构</figcaption><div class="hx-map"><div><span>Agent Specs<small>身份配置、模型、目录、Skills、协作规则</small></span></div><div><span class="hx-custom">Root Context Map<small>当前 Cowork、trace、permission</small></span><span class="hx-custom">Binding Map<small>child → target、parent、root</small></span></div><div><span class="hx-custom">resolveSessionContext<small>目标角色与当前根运行边界</small></span><span class="hx-custom">collaborators / spawn<small>名单校验、预绑定、激活</small></span></div><div><span>Mock Worker A<small>独立身份、邮箱</small></span><span>Mock Worker B<small>独立身份、邮箱</small></span></div><div><span class="hx-custom">Events / settle / collect<small>启动即返回；异步结果回传与汇总</small></span></div></div></figure>

将下面完整代码保存到 `mini-multi-agent.mjs`（Node.js 20+），无需 npm install。程序结尾包含可执行的自动化检查，而不是仅有接口草图。

```javascript
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const MAX_DEPTH = 4;
const clone = (x) => structuredClone(x);

// A mailbox for teaching. Only local in-memory messages, no real tool/network I/O.
class Mailbox {
  queue = [];
  waiting = [];
  closed = false;
  push(value) {
    if (this.closed) return false;
    const next = this.waiting.shift();
    if (next) next(value);
    else this.queue.push(value);
    return true;
  }
  take() {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    if (this.closed) return Promise.resolve(null);
    return new Promise(resolve => this.waiting.push(resolve));
  }
  close() {
    this.closed = true;
    this.queue.length = 0;
    for (const resolve of this.waiting.splice(0)) resolve(null);
  }
}

class MiniMultiAgent {
  specs = new Map();
  roots = new Map();      // DSH session ID -> current root context
  sessions = new Map();   // native session / task-tree nodes
  bindings = new Map();   // specialist child ID -> target ID + ancestry
  durable = new Map();    // toy stand-in for Host SQLite
  events = [];
  jobs = new Map();

  constructor(specs) {
    for (const spec of specs) this.specs.set(spec.id, clone(spec));
  }

  createRoot(id, context) {
    assert(!this.sessions.has(id));
    assert(this.specs.has(context.agentId));
    this.roots.set(id, clone(context));
    this.sessions.set(id, { id, root: id, parent: null, name: 'lead', depth: 0,
      origin: 'root', status: 'running', inbox: new Mailbox() });
  }

  // Find the latest actually bound root; only follow native child headers.
  ancestorContext(id) {
    const seen = new Set();
    for (let cur = id; cur && !seen.has(cur); ) {
      if (this.roots.has(cur)) return this.roots.get(cur);
      seen.add(cur);
      const node = this.sessions.get(cur);
      if (node?.origin !== 'subagent') break;
      cur = node.parent;
    }
    return undefined;
  }

  resolveSessionContext(id) {
    const seen = new Set();
    for (let cur = id; cur && !seen.has(cur); ) {
      if (this.roots.has(cur)) return clone(this.roots.get(cur));
      seen.add(cur);
      const binding = this.bindings.get(cur);
      if (binding) {
        const spec = this.specs.get(binding.targetAgentId);
        const owner = this.ancestorContext(binding.parent);
        if (!spec || !owner) return undefined;
        return {
          ...clone(owner),
          agentId: spec.id,
          persona: spec.persona,
          allowedSkillIds: spec.skills ?? null,
          cwd: spec.cwd ?? owner.cwd,
          model: spec.model ?? this.resolveSessionContext(binding.parent)?.model,
          // policy and trace deliberately come from the current root, not spec.
        };
      }
      const node = this.sessions.get(cur);
      if (node?.origin !== 'subagent') return undefined;
      cur = node.parent;
    }
    return undefined;
  }

  ancestry(id) {
    const blocked = new Set();
    const seen = new Set();
    for (let cur = id; cur && !seen.has(cur); ) {
      seen.add(cur);
      const context = this.resolveSessionContext(cur);
      if (context) blocked.add(context.agentId);
      cur = this.sessions.get(cur)?.parent;
    }
    return blocked;
  }

  collaborators(id) {
    const context = this.resolveSessionContext(id);
    if (!context) return [];
    const current = this.specs.get(context.agentId);
    if (current?.mode === 'disabled') return [];
    const blocked = this.ancestry(id);
    return [...this.specs.values()].filter(spec =>
      spec.enabled !== false && !blocked.has(spec.id)
      && (current?.mode !== 'allowlist' || (current.allow ?? []).includes(spec.id))
      && (!Array.isArray(context.remoteAllow) || context.remoteAllow.includes(spec.id)));
  }

  skills(id, chosen, globallyDisabled = []) {
    const context = this.resolveSessionContext(id);
    if (!context) return [];
    const explicit = context.allowedSkillIds;
    const installed = ['code-review', 'research', 'docx'];
    return installed.filter(name =>
      !globallyDisabled.includes(name)
      && (explicit === null || explicit === undefined || explicit.includes(name))
      && (!Array.isArray(chosen) || (chosen.length > 0 &&
        (explicit == null || chosen.includes(name)))));
  }

  // Exact ID or unique display name, scoped to the allowed roster.
  target(id, query) {
    const allowed = this.collaborators(id);
    const exact = allowed.find(s => s.id === query);
    if (exact) return exact;
    const matches = allowed.filter(s => s.name === query);
    if (matches.length !== 1) throw Error('target unavailable or ambiguous');
    return matches[0];
  }

  nameFor(parent, suggested) {
    const base = String(suggested || 'agent').toLowerCase().replace(/[^a-z0-9-]/g, '-')
      .replace(/^-+/, '').slice(0, 24);
    const stem = /^[a-z]/.test(base) && base !== 'lead' ? base : 'agent';
    const taken = new Set([...this.sessions.values()]
      .filter(node => node.parent === parent).map(node => node.name));
    for (let i = 1; ; i++) {
      const name = i === 1 ? stem : stem + '-' + i;
      if (!taken.has(name)) return name;
    }
  }

  async spawn(parentId, { agent_id = 'self', prompt, name, preflight, failStart }, worker) {
    const parent = this.sessions.get(parentId);
    const before = this.resolveSessionContext(parentId);
    if (!parent || !before || parent.status !== 'running') throw Error('parent unavailable');
    if (parent.depth >= MAX_DEPTH) throw Error('depth limit');
    const generic = agent_id === 'self';
    if (generic && Array.isArray(before.remoteAllow)) throw Error('remote specialist required');
    const selected = generic ? null : this.target(parentId, agent_id);

    // Model preflight represented by an async test hook.
    await preflight?.();
    const current = this.resolveSessionContext(parentId);
    if (parent.status !== 'running' || !current) throw Error('parent unavailable');
    if (generic && Array.isArray(current.remoteAllow)) throw Error('remote specialist required');
    if (selected && !this.collaborators(parentId).some(s => s.id === selected.id)) {
      throw Error('target no longer available');
    }

    const childId = randomUUID();
    const treeName = this.nameFor(parentId, name ?? selected?.id);
    if (selected) {
      const binding = { targetAgentId: selected.id, parent: parentId, root: parent.root };
      // identity is available before the first activation and before the worker begins.
      this.bindings.set(childId, binding);
      this.durable.set(childId, clone(binding));
    }

    try {
      if (failStart) throw Error('activation failed');
      const node = { id: childId, parent: parentId, root: parent.root,
        name: treeName, depth: parent.depth + 1, origin: 'subagent',
        status: 'running', inbox: new Mailbox(), controller: new AbortController() };
      this.sessions.set(childId, node);
      this.events.push({ kind: 'activation', childId, parentId, name: treeName });

      // A successful activation is not a settled result.
      const settle = (status, value) => {
        if (node.status !== 'running') return node.outcome;
        node.status = status;
        node.inbox.close();
        node.outcome = { kind: 'settled', childId, parentId, status, value };
        this.events.push(node.outcome);
        return node.outcome;
      };
      let resolveJob;
      const job = new Promise(resolve => { resolveJob = resolve; });
      this.jobs.set(childId, job);
      node.controller.signal.addEventListener('abort', () =>
        resolveJob(settle('cancelled', 'cancelled')), { once: true });
      Promise.resolve().then(() => {
        if (node.controller.signal.aborted) return null;
        return worker({
          id: childId,
          prompt,
          context: () => this.resolveSessionContext(childId),
          receive: () => node.inbox.take(),
          signal: node.controller.signal,
        });
      }).then(
        value => resolveJob(settle('done', value)),
        error => resolveJob(settle('error', error.message)),
      );
      return { kind: 'activation', childId, name: treeName, agentId: selected?.id };
    } catch (error) {
      this.bindings.delete(childId);
      this.durable.delete(childId);
      throw error;
    }
  }

  // Teaching simplification: only direct parent/child routes by the short name.
  sendMessage(fromId, name, content) {
    const from = this.sessions.get(fromId);
    if (!from || from.status !== 'running') return false;
    const target = [...this.sessions.values()].find(node =>
      node.status === 'running' && node.root === from.root
      && node.name === name && (node.parent === fromId || from.parent === node.id));
    if (!target) return false;
    const sent = target.inbox.push({ from: from.name, content });
    if (sent) this.events.push({ kind: 'message', from: fromId, to: target.id });
    return sent;
  }

  async collect(parentId, childIds) {
    for (const id of childIds) {
      if (this.sessions.get(id)?.parent !== parentId) throw Error('wrong parent');
      if (!this.jobs.has(id)) throw Error('worker not running in this engine');
    }
    return Promise.all(childIds.map(id => this.jobs.get(id)));
  }

  cancel(id) {
    const node = this.sessions.get(id);
    if (!node) return;
    for (const child of this.sessions.values()) {
      if (child.parent === id) this.cancel(child.id);
    }
    if (node.controller && node.status === 'running') node.controller.abort();
  }

  mockWrite(id) {
    const context = this.resolveSessionContext(id);
    // Illustrative, intentionally conservative. Never actually changes a file.
    return ['workspace-write', 'full-access'].includes(context?.permissionPreset);
  }

  snapshot() {
    return {
      specs: [...this.specs.values()].map(clone),
      roots: [...this.roots.entries()].map(clone),
      nodes: [...this.sessions.values()].map(({ id, root, parent, name, depth, origin, status }) =>
        ({ id, root, parent, name, depth, origin, status })),
      bindings: [...this.durable.entries()].map(clone),
    };
  }

  static restore(snapshot) {
    const engine = new MiniMultiAgent(snapshot.specs);
    engine.roots = new Map(clone(snapshot.roots));
    engine.bindings = new Map(clone(snapshot.bindings));
    engine.durable = new Map(clone(snapshot.bindings));
    for (const node of snapshot.nodes) {
      // Restore metadata and identity only; do not claim to restart a worker.
      engine.sessions.set(node.id, { ...node,
        status: node.status === 'running' && node.origin === 'subagent' ? 'suspended' : node.status,
        inbox: new Mailbox() });
    }
    return engine;
  }
}

const specs = [
  { id: 'main', name: '主助手', persona: '协调', mode: 'all', skills: null },
  { id: 'dev', name: '开发', persona: '代码审查', mode: 'allowlist',
    allow: ['main', 'research'], skills: ['code-review'], cwd: '/mock/dev', model: 'mock-code' },
  { id: 'research', name: '研究', persona: '证据核对', mode: 'all',
    skills: ['research'], cwd: '/mock/research', model: 'mock-research' },
  { id: 'editor', name: '编辑', persona: '报告编辑', mode: 'all', skills: ['docx'] },
  { id: 'disabled', name: '禁用专家', enabled: false },
];
const h = new MiniMultiAgent(specs);
const root = { agentId: 'main', persona: '协调', cwd: '/mock/project', model: 'mock-main',
  allowedSkillIds: null, coworkSessionId: 'cowork-A', traceId: 'trace-1',
  permissionPreset: 'read-only' };
h.createRoot('A', root);
h.createRoot('B', { ...root, coworkSessionId: 'cowork-B' });
let count = 0;
const pass = name => { count++; console.log('PASS ' + name); };
const noop = async () => 'done';

// Independent identities, allowed roster, and asynchronous activation.
assert.deepEqual(h.collaborators('A').map(x => x.id), ['dev', 'research', 'editor']);
await assert.rejects(h.spawn('A', { agent_id: 'disabled' }, noop), /unavailable/);
pass('roster excludes disabled and self');

const dev = await h.spawn('A', { agent_id: 'dev', prompt: 'review' }, async run => {
  const message = await run.receive(); // wait event-driven for follow-up
  return { persona: run.context().persona, message: message?.content };
});
const devContext = h.resolveSessionContext(dev.childId);
assert.equal(devContext.agentId, 'dev');
assert.equal(devContext.model, 'mock-code');
assert.equal(devContext.cwd, '/mock/dev');
assert.equal(devContext.permissionPreset, 'read-only');
assert(!h.mockWrite(dev.childId));
assert.equal(h.sessions.get(dev.childId).status, 'running');
pass('specialist persona / model / cwd / inherited permission');

assert.deepEqual(h.collaborators(dev.childId).map(s => s.id), ['research']);
await assert.rejects(h.spawn(dev.childId, { agent_id: 'main' }, noop), /unavailable/);
pass('allowlist and ancestor cycle prevention');

const generic = await h.spawn(dev.childId, { agent_id: 'self' }, noop);
assert.equal(h.resolveSessionContext(generic.childId).agentId, 'dev');
assert(!h.bindings.has(generic.childId));
await h.collect(dev.childId, [generic.childId]);
pass('same-identity child inherits native parent');

assert.deepEqual(h.skills(dev.childId), ['code-review']);
assert.deepEqual(h.skills(dev.childId, ['docx']), []);
assert.deepEqual(h.skills(dev.childId, ['code-review'], ['code-review']), []);
assert.deepEqual(h.skills('A', []), []);
pass('Skill candidate scope and empty selection');

const again = await h.spawn('A', { agent_id: 'dev' }, noop);
const elsewhere = await h.spawn('B', { agent_id: 'dev' }, noop);
assert.notEqual(again.childId, dev.childId);
assert.notEqual(again.name, dev.name);
assert.equal(elsewhere.name, dev.name);
await assert.rejects(h.collect('B', [dev.childId]), /wrong parent/);
pass('unique children and separate tree ownership');

assert(!h.sendMessage('B', again.name, 'wrong tree'));
assert(h.sendMessage('A', dev.name, 'also check tests'));
const [done] = await h.collect('A', [dev.childId]);
assert.deepEqual(done.value, { persona: '代码审查', message: 'also check tests' });
pass('follow-up message and async settlement');

const research = await h.spawn('A', { agent_id: 'research' }, async run => {
  // Execution reads the current bound context, not a copied old trace.
  await run.receive();
  return run.context().traceId;
});
h.roots.get('A').traceId = 'trace-2';
assert.equal(h.resolveSessionContext(research.childId).traceId, 'trace-2');
assert(h.sendMessage('A', research.name, 'continue'));
assert.equal((await h.collect('A', [research.childId]))[0].value, 'trace-2');
pass('latest root binding is resolved');

const restored = MiniMultiAgent.restore(h.snapshot());
assert.equal(restored.resolveSessionContext(research.childId).agentId, 'research');
assert.equal(restored.resolveSessionContext(research.childId).traceId, 'trace-2');
assert.equal(restored.jobs.size, 0);
pass('durable identity restore without pretending to restart workers');

h.sessions.set('fork', { id: 'fork', parent: 'A', origin: 'fork' });
assert.equal(h.resolveSessionContext('fork'), undefined);
pass('unbound ordinary fork cannot inherit');

h.createRoot('remote', { ...root, remoteAllow: ['research'] });
assert.deepEqual(h.collaborators('remote').map(s => s.id), ['research']);
await assert.rejects(h.spawn('remote', { agent_id: 'self' }, noop), /remote specialist/);
await assert.rejects(h.spawn('remote', { agent_id: 'dev' }, noop), /unavailable/);
pass('remote collaborator range');

let depthParent = 'A';
for (let i = 0; i < MAX_DEPTH; i++) {
  const child = await h.spawn(depthParent, { agent_id: 'self' },
    async run => run.receive());
  depthParent = child.childId;
}
await assert.rejects(h.spawn(depthParent, { agent_id: 'self' }, noop), /depth limit/);
pass('depth limit also applies to generic children');

const before = h.bindings.size;
await assert.rejects(h.spawn('A', { agent_id: 'editor', failStart: true }, noop), /activation failed/);
assert.equal(h.bindings.size, before);
assert.equal(h.durable.size, before);
await assert.rejects(h.spawn('A', { agent_id: 'editor', preflight: async () => {
  h.specs.get('editor').enabled = false;
}}, noop), /no longer available/);
pass('rollback and recheck after async preflight');

const waiting = await h.spawn('B', { agent_id: 'research' }, async run => run.receive());
h.cancel(waiting.childId);
assert.equal((await h.collect('B', [waiting.childId]))[0].status, 'cancelled');
const failed = await h.spawn('B', { agent_id: 'research' }, async () => { throw Error('mock failure'); });
assert.equal((await h.collect('B', [failed.childId]))[0].status, 'error');
h.cancel('A'); // also settles the depth-test subtree
pass('cancellation and error settlement');

// Two parallel specialists settle in a different order; collect respects requested order.
const par1 = await h.spawn('B', { agent_id: 'dev', name: 'parallel-dev' },
  async run => (await run.receive()).content);
const par2 = await h.spawn('B', { agent_id: 'research', name: 'parallel-research' },
  async run => (await run.receive()).content);
const collected = h.collect('B', [par1.childId, par2.childId]);
assert(h.sendMessage('B', par2.name, 'second finished first'));
await h.jobs.get(par2.childId);
assert.equal(h.sessions.get(par1.childId).status, 'running');
assert(h.sendMessage('B', par1.name, 'first finished second'));
assert.deepEqual((await collected).map(x => x.value),
  ['first finished second', 'second finished first']);
pass('parallel activation and event-driven result collection');

assert.equal(count, 15);
console.log('All 15 multi-agent checks passed.');
```

运行：

```bash
node mini-multi-agent.mjs
```

运行输出（已验证）：

```text
PASS roster excludes disabled and self
PASS specialist persona / model / cwd / inherited permission
PASS allowlist and ancestor cycle prevention
PASS same-identity child inherits native parent
PASS Skill candidate scope and empty selection
PASS unique children and separate tree ownership
PASS follow-up message and async settlement
PASS latest root binding is resolved
PASS durable identity restore without pretending to restart workers
PASS unbound ordinary fork cannot inherit
PASS remote collaborator range
PASS depth limit also applies to generic children
PASS rollback and recheck after async preflight
PASS cancellation and error settlement
PASS parallel activation and event-driven result collection
All 15 multi-agent checks passed.
```

### 代码与真实系统的一一对应

| Mini Harness | 对应真实实现 | 教学简化 |
| --- | --- | --- |
| specs | state.agents / DshHostAgentSpec | 只含必要字段，不做真实 RPC |
| roots | state.sessionContexts | 只保存 Root 的内存上下文 |
| bindings | state.delegatedChildAgents | 预留 childId，记录专家映射 |
| resolveSessionContext | shared-state.mjs | 仅模拟明确的本地和远程 roster 边界，不实现真实 remote relay proof |
| collaborators / target | resolveCollaborators / resolveTargetAgentInput | 显式 ID/名称匹配更简单 |
| skills | scoped skills provider | 静态安装名单，保留 null/[]、全局禁用、专家白名单语义 |
| spawn | executeSelfSubagent / executeSpecialistDelegation + DSH startActivation | Mock Worker；预检钩子模拟异步阶段，不调用实际模型 |
| mailbox / sendMessage | native subagent message routing | 本例只允许当前任务树中的直接父子节点；真实 DSH 路由更丰富 |
| jobs / events / collect | DSH settlement / Runtime Adapter pending state | 使用 Promise.all 表示事件到达，不重写原生 Agent Loop |
| durable / snapshot / restore | SQLite child bindings / Host replay | 使用内存快照模拟持久化，只恢复身份和状态，不重启 worker |
| mockWrite / cancel | 适用的权限检查与取消 | mockWrite 只返回布尔值，未覆盖真实 Tool Guard、审批与 OS 沙箱；取消采用自拟的树级中止示例 |

请重点理解代码里的三个时序问题：

1. 先进行独立 Spec 解析与校验，再建立绑定，最后创建子节点，worker 才能读到正确身份。
2. 预检有 await，返回后再次核对 roster，避免过去允许的操作被无条件沿用。
3. activation 只返回元数据，worker 仍可能正在等待输入；settle 通过事件和 Promise 到达，父 Agent 在这个示例中只 collect 自己的子节点。两条模拟 worker 可不同顺序完成，最终仍稳定按请求顺序整合。

这不是可以直接用于执行不可信程序的安全沙箱，也不是实际的 DSH fork 或生产级事件日志。它是一份最小可运行的教学原型。如果未来想逐步替换模型、工具、会话或事件部分，建议从之前的 MoliDSH 实战框架开始接入。

---

## 十九、动手扩展（非随堂测试）

### 练习 A：支持同一 Agent 多会话

新增一个设计专家 Spec。让两个不同 root 分别创建三次设计专家子任务，确保：

- 所有 childId 都互不相同。
- 同一个 root 下名称不冲突，跨 root 可有相同树名称。
- 不可向其他 root 的 child 发送消息或收集结果。
- 新的角色配置不应该覆盖已经属于其他身份的 Session。

### 练习 B：模拟动态的 Persona 与 Skill Provider

将 hardcoded persona 字符串换成一个由角色身份选择的内存 Markdown map；给两个专家不同的 SOUL/AGENTS 内容和 Skill allowlist。在 worker 执行时输出当前 resolveSessionContext(id) 的角色和技能集合，修改任一专家 spec 后重新装配，并验证另一个专家的角色没受影响。不要直接把所有 Agent 的人设拼接成一个大 System Prompt。

进阶：模拟一个全局偏好和一个项目 A 私有线索；专家位于 project B 时，只注入全局与 B 的内容，不能直接拼接所有项目。不需要读实际个人文档。

### 练习 C：并发任务与失败补偿

让 Root 同时委派三个 Mock Worker，其中 B 先完成、A 后完成，C 失败。收集三种终态并生成一份报告，必须明确 C 没有产生有效结果；进一步模拟在 B 预检时目标被禁用、或者未完成时被取消。测试 parent、childId、根会话归属与错误回滚，不使用 sleep 来猜测任务已经运行完。

### 练习 D：持久绑定表示的是身份，而不是旧权限

对一个已经委派到 research 的 Session 保存快照，然后恢复新实例并修改 root trace 与 permissionPreset。检查 research 的身份与对应角色仍然存在，当前 trace/权限应该跟随新绑定，不能依赖启动时复制的旧布尔值。尝试向恢复的 suspended worker 请求 collect，程序应该报告尚无 live worker，而非伪装已经恢复执行。这为第五课 Session 恢复建立直觉。

---

## 二十、建议按这个路径阅读真实源码

所有链接仍指向本课固定 commit，不依赖上游 main 分支的后续改动。

| 顺序 | 源码入口 | 重点 |
| --- | --- | --- |
| 1 | [cordis.patch.yml](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L227-L270) | 复用原生控制插件，定制统一 subagent 与 Persona |
| 2 | [dshAgentSync.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshAgentSync.ts#L130-L182) | 产品 Agent Record → Host Spec |
| 3 | [ops-rpc.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L543-L627) | 专家配置、delegated binding 同步 |
| 4 | [shared-state.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L141-L260) | Session ID、父/子/专家身份解析与有效 cwd |
| 5 | [persona-helpers.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L315-L379) | 目标角色资料与按项目过滤 |
| 6 | [persona-scope.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L97-L159) | 注册 Host identity、Persona section |
| 7 | [persona-scope.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L245-L293) | Scoped Skill Provider |
| 8 | [agent-delegation-helpers.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation-helpers.mjs#L41-L123) | 协作者目录与目标解析 |
| 9 | [agent-delegation.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L193-L402) | 双路径、预绑定、模型、工作目录、原生 activation |
| 10 | [agent-delegation.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs#L582-L674) | 动态工具视图、Prompt context、Root identity 与清理 |
| 11 | [dshBootstrap.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshBootstrap.ts#L843-L863) | 绑定请求的产品授权与重放 |
| 12 | [dshRuntimeAdapter.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L5693-L5710) | activation 元数据、pending 子任务与专家归属 |
| 13 | [dshSubagentSessions.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshSubagentSessions.ts#L291-L375) | 原生 projection、嵌套任务和运行状态 |
| 14 | [tests/dshAgentDelegation.test.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/tests/dshAgentDelegation.test.ts#L13-L133) | roster、目标名、命名与防循环规则的单元测试 |
| 15 | [tests/dshPersonaHelpers.test.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/tests/dshPersonaHelpers.test.ts#L267-L385) | main 全局资料共享、专家私有与项目隔离 |
| 16 | [tests/dshSubagentHostScope.test.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/tests/dshSubagentHostScope.test.ts#L6-L43) | Cordis root 隔离、机器边界、native child 继承 |
| 17 | [dshSubagentSessions.test.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshSubagentSessions.test.ts#L144-L237) | 持久目标 Agent ID、嵌套 child 的直接 parent 历史读取 |

本地检索命令（安装 ripgrep 后使用，均为只读搜索）：

```bash
rg -n 'buildDshHostAgentSpecs|syncAgents|bindSessionContext' src/main dsh-bundles
rg -n 'resolveSessionContext|delegatedChildAgents|assembleWorkspacePersona' dsh-bundles/lobsterai-host
rg -n 'resolveCollaborators|executeSpecialistDelegation|executeSelfSubagent|startActivation' dsh-bundles/lobsterai-host
rg -n 'send_message|subagentCatalog|pendingSubagentResults|observeNotice' src/main dsh-bundles
rg -n 'subagent-binding|recordAgentBinding|syncSubagentBindings' src/main dsh-bundles
```

上游通过 [dshAgentSync.test.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshAgentSync.test.ts) 验证 spec、collaboration mode、Skill 范围；通过 dshAgentDelegation.test.ts 验证祖先防环、同名匹配与冷恢复；通过 dshSubagentSessions.test.ts 验证子任务投影、nested history 与产品身份。这些测试体现了把纯策略从真正 worker 执行中隔离出来的好处。

本课教学程序与网页交互独立运行测试；对实际 LobsterAI 产品的行为结论来自固定源码静态分析与其上游测试设计，未在 Electron 上完成真实多 Agent 端到端运行测试。

---

## 二十一、第四课总结：多 Agent 不等于多个角色 Prompt

<figure class="hx"><figcaption>Multi-Agent 与 Persona Scope 的完整闭环</figcaption><div class="hx-map"><div><span>用户任务 → 产品 Root Agent</span></div><div><span class="hx-custom">Agent Registry + Scoped Collaborator Roster<small>目标专家可以被当前角色调用？</small></span></div><div><span class="hx-custom">统一 subagent Tool<small>同身份通用子任务或跨专家委派</small></span></div><div><span class="hx-custom">Child ID + Durable Binding<small>先确定身份、父节点与根归属，再原生 activation</small></span></div><div><span class="hx-custom">Persona / Skills / Tool Disclosure<small>当前 child 的身份与能力视图，沿当前运行链解析权限</small></span></div><div><span>DSH Agent Loop / Subagent Control<small>独立执行、消息、完成通知</small></span></div><div><span class="hx-custom">Root 整合 + Host Projection<small>收集结果，展示任务状态、保留历史归属</small></span></div></div></figure>

四节课串起来，一个产品级 Agent Harness 已经初具形状：

| 层次 | 我们已经掌握的能力 |
| --- | --- |
| 第一课：DSH 嵌入与 Cordis Bundle | 把通用 Harness 变成产品 |
| 第二课：Model Bridge 与 Host Tools | 接管模型路由、宿主工具 |
| 第三课：Tool Disclosure 与 Approval Guard | 按需披露、权限治理、防止授权越界 |
| 第四课：Multi-Agent 与 Persona Scope | 分配角色、隔离运行实例、原生子任务与协作 |

本课请重点记住：

- **专家配置是定义，child Session 是实例。**
- **身份绑定先于启动，目标专家人设并不自动扩大当前权限。**
- **专家目录是产品能力名单，任务树是活跃或已有实例的路由。**
- **activation 不是完成。要让 Agent 异步交付结果，而不是用阻塞轮询拼接多模型。**
- **Session 独立不是文件系统隔离。协作需要明确交付与并发写入边界。**

## 下一课：Memory、Session、Compaction

按照六课计划，第五课将围绕 **如何管理长期运行的 Agent？** 深入 DSH Session 的事件日志、LobsterAI 的长期记忆与项目范围、上下文预算和压缩、恢复与持续运行。第三、四课中暂时涉及的 memoryEnabled、项目记忆、持久子任务绑定、runtime context 与 Prompt re-anchor，届时再形成完整的知识体系。

第六课继续 Scheduler、IM 与 Remote Control，不改变正式六课的学习主线。
