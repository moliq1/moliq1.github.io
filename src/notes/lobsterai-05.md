---
title: "Tool Disclosure 与 Approval Guard"
date: "2026-12-24"
description: "从真实 LobsterAI 源码理解工具渐进披露、Session 级能力状态、Cordis restrict 与 guard、MCP 过滤、审批 waterfall、Electron Host 权限策略及最终执行边界。"
series: agent
topic: lobsterai-practice
lesson: 3
subtitle: "Progressive Tool Disclosure, Approval Policy & Execution Boundary"
tags: [LobsterAI, DeepSeek Harness, Cordis, MCP, Tool Calling, Approval]
draft: false
---

**[本课实战源码](https://github.com/moliq1/MoliDSH/tree/main/LobsterAI/lesson-03/)** · [mini-tool-governance.mjs](https://github.com/moliq1/MoliDSH/blob/main/LobsterAI/lesson-03/mini-tool-governance.mjs)

在[第一课](/notes/lobsterai-02/)中，我们学习了 LobsterAI 如何将 DeepSeek Harness（以下简称 DSH）嵌入自己的产品，并通过 Cordis Bundle 裁剪和扩展它。在[第二课](/notes/lobsterai-04/)中，我们已经知道如何接管模型能力，以及如何把 Electron 的宿主能力注册为 DSH 的工具。

现在假设我们已经完成了一个支持内置浏览器、Word、Excel、PPT、桌面控制、文件管理、本地 Shell、自定义 MCP Server 的 Agent。

问题又来了：

**工具越来越多，是否应该一次性把所有 Tool Schema 都发送给模型？如果模型发现了一个工具，它是否就有权执行？如果用户同意某次调用，下一次是否也应该自动允许？**

这正是本课要解决的问题。我们将把工具治理分成两个不同的模块：

- **Tool Disclosure**：控制哪些工具应该出现在当前 Agent 的工具列表中，以及什么时候披露更多能力。
- **Approval Guard**：根据工具参数、权限预设、会话身份和产品规则，判断某次调用能否真正执行。

学习完本课，你应该能够：

- 区分工具注册、工具披露、调用审批、实际执行四个阶段。
- 理解 LobsterAI 如何利用 Cordis 的 per-Agent restriction，而不是不断全局注册和注销工具。
- 看懂渐进式能力组、`lobster_enable_tools`、Skill 自动解锁、Session 恢复、自定义 MCP include/exclude 的实现。
- 理解 `tools/pre-execute` waterfall、`approval/request` 与 `ctx.tools.guard` 的分工。
- 追踪一次模型生成工具调用到 Electron 判断、用户审批、最终执行的路径。
- 自己手写一个支持工具渐进披露、异步审批和最终复核的 Mini Tool Governance，并验证其边界。

本课延续前两课使用的 LobsterAI 固定源码快照 [`87c83fba5bd7`](https://github.com/netease-youdao/lobsterai/tree/87c83fba5bd7ee2711b323f5580934651270f7dc)。标为真实源码的片段均来自该版本，架构图、交互和实战示例是教学简化，不需要启动实际 Electron 应用。

## 一、先建立认知：工具的四个状态

<figure class="hx"><figcaption>注册 ≠ 披露 ≠ 授权 ≠ 执行</figcaption><div class="hx-map"><div><span>工具注册（Registry）<small>Harness 知道工具实现和 Schema</small></span></div><div><span class="hx-custom">工具披露（Disclosure）<small>当前 Agent 能否发现该工具</small></span></div><div><span class="hx-custom">审批与策略（Approval）<small>这一次调用是否允许、拒绝或需要询问</small></span></div><div><span class="hx-custom">最终 Guard<small>执行前重新检查当前策略与调用身份</small></span></div><div><span>工具执行（Executor）<small>调用 DSH / Electron Host / MCP 实现</small></span></div></div></figure>

比如 Excel 编辑工具已经挂载在宿主中；用户正在问一道 Python 问题。这个工具可以处于“已注册，但对当前 Agent 隐藏”的状态。当用户上传表格，Excel 能力被解锁；模型可以看到 Schema，却未获得自动修改任意文件的权利。审批允许的只是符合当前策略的一次调用，也不意味着绕过其他 guard。

| 层 | 输入 | 输出 | 对应 LobsterAI 实现 |
| --- | --- | --- | --- |
| 注册 | 工具声明、实现 | 工具目录 | 第二课 Host Tools、DSH MCP |
| 披露 | Agent、能力组、当前策略 | 当前可见工具集合 | `tool-disclosure.mjs` |
| 审批 | 具体调用（工具名、参数、会话） | allow / deny / ask / cancel / passthrough | `approval-guard.mjs` + Electron |
| 最终执行检查 | 审批后实际调用与当前环境 | 继续或拒绝 | `ctx.tools.guard` |
| 执行 | 已通过适用检查的调用 | Tool Result | DSH 工具或 Host / MCP 服务 |

<figure class="hx"><figcaption>同一个工具的四种状态</figcaption><section data-scenarios="[[&quot;普通聊天&quot;,[&quot;已注册｜Excel 工具已经挂载。&quot;,&quot;未披露｜当前 Agent 无 Excel capability。&quot;,&quot;不执行｜模型不需要获取 Excel Schema。&quot;]],[&quot;需要处理表格&quot;,[&quot;已注册｜Excel 服务已存在。&quot;,&quot;按需解锁｜本会话披露 Excel 组。&quot;,&quot;提交工具调用｜模型提供实际操作参数。&quot;,&quot;检查通过｜在当前策略允许的情况下，工具执行。&quot;]],[&quot;解锁但被策略拦截&quot;,[&quot;已注册｜工具存在。&quot;,&quot;已披露｜Excel capability 已解锁。&quot;,&quot;审批检查｜该调用仍需接受权限规则。&quot;,&quot;拒绝｜解锁不代表授权，不能执行。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 同一个工具的四种状态</b><div class="hx-buttons"><button type="button">普通聊天</button><button type="button">需要处理表格</button><button type="button">解锁但被策略拦截</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 二、为什么大规模 Agent 不能总是展示全部工具

LLM 接口通常需要提供 Tool Schema，它包含工具名称、描述、参数结构、枚举、必填字段等。工具越多，请求 Token 开销、工具选择难度，以及错误调用的概率都可能增加。

LobsterAI 在 `tool-disclosure.mjs` 文件注释中列举了五个较重的内置 MCP 工具组（computer-use、browser、word、excel、ppt），并以约 41 个工具、约 37k 字符说明问题的规模。这里是该源码版本注释里的近似量，并非每次真实请求的 Token 数量，也不是固定上限。

举一个独立的教学估算：假设基础工具 10 个，每组 Office 工具 7 个，浏览器与桌面组各 10 个；如果每个工具的 schema 平均 400 Token，一次性展示 51 个需要约 20,400 Token；只展示 10 个基础工具、1 个解锁工具和 7 个 Excel 工具，则约 7,200 Token。真实服务的 Token 数需要序列化 schema 并使用该模型 tokenizer 测量，不能直接把字符数当 Token。

<figure class="hx"><figcaption>全量披露与按需披露</figcaption><div class="hx-map"><div><span>全量披露<small>每次向模型发送全部工具 Schema</small></span><span class="hx-custom">渐进披露<small>起始只暴露核心工具与能力入口</small></span></div><div><span>所有能力混在一个列表<small>增加选择和上下文成本</small></span><span class="hx-custom">命中任务再启用能力组<small>例如 Excel</small></span></div><div><span>无关 Schema 反复进入请求</span><span class="hx-custom">更新该 Agent 可见集合<small>下一轮模型就能选择组内工具</small></span></div></div></figure>

一个自然的想法是每次用户有需要才注册工具，结束后再全局注销。但多个 Agent 可能同时工作：Agent A 正在写 Excel，Agent B 正在操作浏览器。如果注销 Excel，会影响 A；如果对所有 Agent 公开 Excel，B 又看到了无关的工具。

所以 LobsterAI 的选择不是“工具按任务反复加载”这么简单，而是：

**注册表共享能力实现；在每个 Agent 的 Cordis Context 上应用 restriction，按当前任务决定可见性。**

---

## 三、课一的 Cordis Bundle，课三的治理插件

回到第一课的 `cordis.patch.yml`。LobsterAI 并没有修改整个 DSH Agent Loop 来实现披露和权限检查，而是把它们作为自己的 Bundle 插件装进去。

[cordis.patch.yml · L260–L271](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L260-L271)

```yaml
    - id: lobster-host-tools
      name: './plugins/host-tools.mjs'

    - id: lobster-tool-disclosure
      name: './plugins/tool-disclosure.mjs'

    - id: lobster-agent-delegation
      name: './plugins/agent-delegation.mjs'

    - id: lobster-approval-guard
      name: './plugins/approval-guard.mjs'

```

<figure class="hx"><figcaption>LobsterAI 工具治理的插件组合</figcaption><div class="hx-map"><div><span>Electron Main<small>产品的工具、权限预设、用户审批界面</small></span></div><div><span class="hx-custom">Host Tools<small>暴露原生能力</small></span><span class="hx-custom">Tool Disclosure<small>决定当前 Agent 看到什么</small></span><span class="hx-custom">Approval Guard<small>接入产品审批与硬规则</small></span></div><div><span>DSH Cordis Services<small>ctx.tools / ctx.agents / Session / approval</small></span></div><div><span>DSH Agent Loop<small>复用原有模型调用和工具执行机制</small></span></div></div></figure>

这些插件并不是三个互相替代的工具运行时：Host Tools 负责把能力引入，Disclosure 管理工具集合，Approval Guard 沿用 DSH 的工具执行和审批协议。

理解这点之后，后面的代码就不再是孤立的 TypeScript 或 JavaScript 文件，而是 Cordis 如何把可组合策略应用到原先的 Harness 上。

---

## 四、渐进披露的最小单位是 Capability Group

真实源码文件为 [tool-disclosure-helpers.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure-helpers.mjs)。它是一组近似纯函数，不依赖 DSH peer import，便于用单元测试验证。

[tool-disclosure-helpers.mjs · L19–L64](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure-helpers.mjs#L19-L64)

```javascript
export const PROGRESSIVE_TOOL_GROUPS = Object.freeze([
  {
    id: 'computer-use',
    prefix: 'mcp__computer-use__',
    skills: ['computer-use'],
    label: '桌面键鼠与窗口自动化（仅限用户明确要求操控桌面软件时启用，严禁用于预览或校验文档）',
  },
  {
    id: 'browser',
    prefix: 'mcp__lobster-browser__',
    skills: [],
    label: '内置浏览器与网页交互',
  },
  {
    id: 'word',
    prefix: 'mcp__lobster-word__',
    skills: ['docx'],
    label: 'Word 文档读写编辑',
  },
  {
    id: 'excel',
    prefix: 'mcp__lobster-excel__',
    skills: ['xlsx'],
    label: 'Excel 表格读写编辑',
  },
  {
    id: 'ppt',
    prefix: 'mcp__lobster-ppt__',
    skills: ['pptx'],
    label: 'PPT 演示文稿读写编辑',
  },
  {
    id: 'html-render',
    toolNames: ['lobsterai_render_html_to_image'],
    skills: [],
    label: '离屏 HTML 渲染为 PNG/JPEG 图片（封面、海报、社媒图文卡片）',
  },
  {
    id: 'skin-manage',
    toolNames: ['lobsterai_skin_manage'],
    skills: ['skin-creator'],
    label: 'LobsterAI 皮肤草稿创建、资源注册与应用',
  },
]);

export const PROGRESSIVE_CAPABILITY_IDS = Object.freeze(
```

前五个是通过工具名前缀归类的 MCP 组，后两个是按准确工具名归类的 Host Tools。

| Capability ID | Tool Group 的匹配规则 | 与 Skill 的关联 |
| --- | --- | --- |
| computer-use | `mcp__computer-use__` 前缀 | computer-use |
| browser | `mcp__lobster-browser__` 前缀 | 无 |
| word | `mcp__lobster-word__` 前缀 | docx |
| excel | `mcp__lobster-excel__` 前缀 | xlsx |
| ppt | `mcp__lobster-ppt__` 前缀 | pptx |
| html-render | `lobsterai_render_html_to_image` | 无 |
| skin-manage | `lobsterai_skin_manage` | skin-creator |

这里的 Capability 是披露粒度，并不是 OS 权限、MCP 权限申请或包安装动作。新增一个匹配的工具，组策略就可以对它生效，不必维护每个工具名的单独布尔开关。

[tool-disclosure-helpers.mjs · L89–L98](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure-helpers.mjs#L89-L98)

```javascript
export function resolveCapabilityForToolName(toolName) {
  if (typeof toolName !== 'string' || !toolName) return null;
  const exact = EXACT_TOOL_TO_CAPABILITY.get(toolName);
  if (exact) return exact;
  if (!toolName.startsWith('mcp__')) return null;
  for (const group of PROGRESSIVE_TOOL_GROUPS) {
    if (group.prefix && toolName.startsWith(group.prefix)) return group.id;
  }
  return null;
}
```

看这段代码的判断顺序：

1. 先匹配准确的工具名。
2. 不属于 MCP 工具就返回 null。
3. 检查已知内置组的前缀。
4. 不匹配则返回 null，表示不参与这种渐进披露，不表示该工具无条件允许执行。

例如 `mcp__lobster-excel__<operation>`（这里 operation 只是名称占位符）属于 Excel 组；用户自行添加的普通 MCP Server、常规 Host Tool、DSH 内置工具通常不属于这些特定能力组，但仍可能受到其他限制。

[tool-disclosure-helpers.mjs · L185–L195](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure-helpers.mjs#L185-L195)

```javascript
export function computeDeniedProgressiveTools(restrictableNames, unlockedCapabilities) {
  const denied = [];
  for (const name of restrictableNames) {
    const cap = resolveCapabilityForToolName(name);
    if (cap !== null && !unlockedCapabilities.has(cap)) {
      denied.push(name);
    }
  }
  denied.sort();
  return denied;
}
```

这段函数很像我们在 Python 里对一个集合做筛选：遍历候选工具，若其所在组未解锁，就加入 denyList；排序让输出稳定。

可以将核心思想表达成：

```text
渐进隐藏集合 = {tool ∈ 候选工具 | tool 属于受治理的组且组尚未解锁}
可见工具 = 候选工具 - 所有适用的隐藏集合
```

这里的“所有”很重要，因为 LobsterAI 不仅有渐进式披露，还有用户 MCP Filter、远程范围、其他产品策略。它们是叠加的，不是互相覆盖的。

---

## 五、Agent 级别状态：为什么不是全局 unlocked Set

<figure class="hx"><figcaption>一个共享注册表，多个独立工具视图</figcaption><div class="hx-map"><div><span>ctx.tools<small>注册表包含基础工具、Excel、Browser、Word 等</small></span></div><div><span class="hx-custom">Agent A Context<small>unlocked={excel}</small></span><span class="hx-custom">Agent B Context<small>unlocked={browser}</small></span><span class="hx-custom">Agent C Context<small>unlocked={}</small></span></div><div><span>A 可见：基础 + Excel</span><span>B 可见：基础 + Browser</span><span>C 可见：基础</span></div><div><span>底层工具实现共享<small>各自维护限制，不互相注销工具</small></span></div></div></figure>

真实源码：

[tool-disclosure.mjs · L72–L85](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L72-L85)

```javascript
export function apply(ctx) {
  const state = getHostState(ctx);
  /** @type {Map<string, { agent: any, unlocked: Set<string>, disposeRestriction: (() => void) | null, lastDenyKey: string }>} */
  const tracked = new Map();
  let reconciling = false;
  const plugins = pluginToolDisclosure(ctx, state, reconcileAgent);
  const enableTools = new AgentToolRegistry();

  // Pinned DSH 0.3's pre-restriction name index is also used by tools.restrict.
  // getAll(agent) would drop every locked tool on the second reconciliation
  // and PTC roots expose only run_code. Fail startup if the index moves again.
  if (typeof ctx.tools.names !== 'function') {
    throw new Error('DSH tool registration index is unavailable');
  }
```

`tracked` 是一个 Map，以当前 Agent 的 ID（必要时回落到 Session ID）作为索引。它的每一个 record 包含：

- `agent`：对应的真实 Agent 对象，避免同 ID 替换实例时继续使用过期记录。
- `unlocked`：该 Agent 已解锁的能力集合。
- `disposeRestriction`：撤销这份限制的函数。
- `lastDenyKey`：用于判断新的 denyList 是否确实变化。

注意这里并没有使用一个所有 Agent 共享的 `unlockedCapabilities` Set；插件是共享的，但记录是独立的。

### 为什么必须使用 names(agent).restrictable？

这个细节非常值得学习。源码甚至在找不到 `ctx.tools.names` 时让插件启动失败。

假设 registry 有 4 个工具：read、search、excel、browser。起初隐藏 excel 和 browser；错误地调用 `getAll(agent)` 得到的可能只剩 read、search（PTC root 的视图还可能只出现 run_code）。下一次重新计算 denyList 时，excel 和 browser 已经不在这个输入中了，旧限制若被清掉，就可能失去对这些工具的控制。

正确做法是从 **restriction 之前的、可以被 restrict 的候选名称索引** 计算 denyList，而不是从已经处理过的模型视图反推原始工具全集。

<figure class="hx"><figcaption>为什么不能基于已过滤的工具视图重新计算</figcaption><section data-scenarios="[[&quot;错误：使用 getAll(agent)&quot;,[&quot;原始集合｜read、search、excel、browser。&quot;,&quot;第一次限制｜隐藏 excel、browser，视图只剩 read 和 search。&quot;,&quot;第二次计算｜仅基于可见工具，得出空 deny 集合。&quot;,&quot;错误结果｜撤销旧遮罩后，原来隐藏的组可能重新暴露。&quot;]],[&quot;正确：使用 names(agent).restrictable&quot;,[&quot;候选全集｜从限制前的名称索引读取。&quot;,&quot;第一次限制｜隐藏 excel、browser。&quot;,&quot;解锁 excel｜再次读取完整候选全集，仍包含 browser。&quot;,&quot;新遮罩｜只隐藏 browser，Excel 可见，Browser 保持隐藏。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 为什么不能基于已过滤的工具视图重新计算</b><div class="hx-buttons"><button type="button">错误：使用 getAll(agent)</button><button type="button">正确：使用 names(agent).restrictable</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 如何初始化解锁状态

[tool-disclosure.mjs · L92–L128](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L92-L128)

```javascript
  function collectInitialUnlocked(agent) {
    const unlocked = new Set();

    // 1. Keep any capability already present in the session's logged request header.
    const headerTools = agent?.session?.requestHeader?.()?.tools;
    for (const cap of collectAdmittedCapabilitiesFromTools(headerTools)) {
      unlocked.add(cap);
    }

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

状态不是永远从空 Set 开始，它从三个来源恢复或初始化：

1. Session 已记录的 `requestHeader.tools`，用于恢复以前出现过的工具组，减少恢复会话时工具集合突变。
2. Host 通过 session binding 提前解锁的能力，以及绑定的 Agent spec 的 `hostCapabilities`。
3. 原生 subagent 创建时继承已跟踪父 Agent 的解锁集合（复制内容，不意味着共享一个 Set，也不意味着所有权限继承）。

这与后续第五课的 Session 生命周期以及第四课的多 Agent Scope 有联系，但本课只聚焦工具集合。完整的多 Agent 身份、协作和权限继承留到第四课。

源码 `ensureRecord` 还检查 Context 是否处于停止状态，并在同 ID 的 Agent 对象已经变化时尝试释放旧 restriction、创建新 record。有了这些检查，工具视图就不必依靠 UI 的页面存活来管理。

---

## 六、如何真正应用限制：reconcileAgent

我们把 reconcile（协调）理解成一个常见的工程模式：

**已知期望状态和当前系统状态，重新计算差异并将系统收敛到期望状态。**

先从真实函数中截取负责读取候选工具并计算遮罩的部分：

[tool-disclosure.mjs · L173–L187](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L173-L187)

```javascript
    const { restrictable: restrictableNames } = ctx.tools.names(agent);
    const headerTools = agent.session?.requestHeader?.()?.tools;
    const showEnable = headerTools?.some((tool) => tool.name === ENABLE_TOOLS_NAME)
      || hasAnyProgressiveToolMounted(allowedToolNames(restrictableNames, bound));
    enableTools.set(agent, showEnable ? [ENABLE_TOOLS_NAME] : []);

    const denyList = computeCombinedDeniedTools(
      restrictableNames,
      record.unlocked,
      state.mcpToolFilters,
      state.mcpRegisteredServers,
    );
    for (const name of restrictableNames) {
      if (remoteToolDenied(bound, name, undefined, state.remoteBrowserInApp) && !denyList.includes(name)) denyList.push(name);
    }
```

它不仅计算 progressive deny，还要加上远程限制等条件。完整函数还包括 web-search Skill 策略、todo、交互问题、Goal、Plugin 等场景。

再看限制更新的末尾：

[tool-disclosure.mjs · L220–L235](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L220-L235)

```javascript
    denyList.push(...plugins.denied(agent));
    denyList.sort();
    const denyKey = denyList.join('\0');
    if (denyKey === record.lastDenyKey) return;

    reconciling = true;
    try {
      // Publish the new mask before dropping the previous one. A failed
      // replacement must never leave the agent with an unrestricted tool set.
      const previous = record.disposeRestriction;
      record.disposeRestriction = denyList.length ? agent.ctx.tools.restrict({ deny: denyList }) : null;
      record.lastDenyKey = denyKey;
      previous?.();
    } finally {
      reconciling = false;
    }
```

关键是先安装新 mask，再释放旧 restriction。即使新的 restriction 创建失败，旧的遮罩也不会先被移除。这个顺序体现的是避免权限短暂扩大，而不是说整个事件系统提供数据库式事务。

`denyKey` 是排序后的工具名用分隔符拼接形成的稳定字符串。如果结果没变化，直接 return，避免重复限制和冗余 `tools/change`。

<figure class="hx"><figcaption>reconcileAgent 运行流程</figcaption><div class="hx-map"><div><span>Agent 创建、能力解锁、工具目录/绑定/策略变化</span></div><div><span>读取 ctx.tools.names(agent).restrictable</span></div><div><span class="hx-custom">计算 progressive deny</span><span class="hx-custom">计算 MCP filter deny</span><span class="hx-custom">计算产品与远程 deny</span></div><div><span>合并并排序 denyList<small>与 lastDenyKey 比较</small></span></div><div><span class="hx-custom">新 restriction 先安装<small>旧 restriction 后释放</small></span></div><div><span>当前 Agent 的新工具视图<small>下一轮模型请求读取</small></span></div></div></figure>

在这里看到第一课 Cordis 的价值了：插件能够在 `agent.ctx.tools` 上施加一份局部限制，还能持有它的 disposer。我们没有为了可见性治理重写 Agent Loop，也没有全局修改工具实现。

---

## 七、工具如何解锁：lobster_enable_tools 与 Skill

如果默认隐藏着 Excel 工具，模型怎么知道要启用它们？

答案是一个轻量的解锁工具：`lobster_enable_tools`。它的输入不是复杂的操作参数，而是一个能力组名称数组。

[tool-disclosure.mjs · L277–L298](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L277-L298)

```javascript
  // Register lightweight on-demand capability unlock tool (only shown when at
  // least one built-in progressive MCP tool group is mounted, or already used).
  enableTools.register(
    defineTool({
      name: ENABLE_TOOLS_NAME,
      description: `按需启用内置扩展工具组（启用后下一步即可直接调用对应工具）：${CAPABILITY_SUMMARY}。仅在当前任务需要时调用。`,
      parameters: {
        capabilities: {
          type: 'array',
          required: true,
          description: '需要启用的工具组名称列表。',
          items: {
            type: 'string',
            enum: [...PROGRESSIVE_CAPABILITY_IDS],
          },
        },
      },
      output: {
        schema: { type: 'json' },
        render: renderEnableToolsOutput,
      },
      isConcurrencySafe: () => true,
```

这里的 `PROGRESSIVE_CAPABILITY_IDS` 是允许的能力枚举。假设用户说“读取这份 Excel 表格并做汇总”，模型可以先调用：

```json
{
  "name": "lobster_enable_tools",
  "arguments": { "capabilities": ["excel"] }
}
```

这一步不读取用户文件、不修改表格，也不是用户批准某个写操作。它只是更新该 Agent 当前的能力披露状态。

[tool-disclosure.mjs · L299–L339](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L299-L339)

```javascript
      async execute(args, exec) {
        const agent = exec.agent;
        const requested = normalizeCapabilityIds(args?.capabilities);
        if (requested.length === 0) {
          throw new Error(`请至少指定一个有效工具组：${PROGRESSIVE_CAPABILITY_IDS.join(', ')}`);
        }

        if (!agent) throw new Error('lobster_enable_tools requires an agent');
        const bound = resolveSessionContext(ctx, state, agent.id);
        const allowedNames = allowedToolNames(ctx.tools.names(agent).restrictable, bound);
        unlockForAgent(agent, requested);

        const lines = [];
        /** @type {Record<string, string[]>} */
        const enabledTools = {};
        const unavailable = [];
        for (const cap of requested) {
          const tools = listMountedToolsForCapability(allowedNames, cap);
          if (tools.length > 0) {
            enabledTools[cap] = tools;
            lines.push(`- ${cap} 已启用（${tools.length} 个工具）：${tools.join(', ')}`);
          } else {
            unavailable.push(cap);
            lines.push(`- ${cap} 当前未挂载对应服务，暂无可用工具。`);
          }
        }

        if (unavailable.length > 0) {
          const availableGroups = Object.keys(groupMountedProgressiveTools(allowedNames));
          if (availableGroups.length > 0) {
            lines.push(`当前可启用的工具组：${availableGroups.join(', ')}`);
          }
        }

        return {
          ok: Object.keys(enabledTools).length > 0,
          enabledTools,
          unavailable,
          text: `${lines.join('\n')}\n下一步可直接调用已启用的工具。`,
        };
      },
```

注意真实代码的三个细节：

- 它检查输入并要求 `exec.agent`。不能在不知当前 Agent 身份的情况下解锁。
- 它先基于允许的已注册工具名称计算列表，再调用 `unlockForAgent` 更新集合。若某组尚未挂载，也会加入已请求的解锁状态，但结果把它列入 `unavailable`，不是凭空创建工具。
- 返回 `enabledTools` 和 `unavailable` 给模型。该结果表示当前发现到的工具，并不保证调用时所有其他 guard 和具体参数策略都通过。

Tool Runtime 产生 Tool Result 后，Agent Loop 再次进行 LLM 请求。新的工具视图中可以包含已解锁的组；模型在之后的步骤中才调用具体工具。

<figure class="hx"><figcaption>按需解锁的两轮模型调用</figcaption><div class="hx-map"><div><span>Turn 开始<small>用户希望分析表格</small></span></div><div><span>LLM 请求 #1<small>基础工具 + lobster_enable_tools</small></span></div><div><span>模型 Tool Call<small>capabilities = ['excel']</small></span></div><div><span class="hx-custom">unlockForAgent → reconcileAgent<small>更新 restriction；返回已挂载工具</small></span></div><div><span>LLM 请求 #2<small>获得新的 Excel Schema</small></span></div><div><span>模型调用具体 Excel 工具<small>仍经过审批和最终 guard</small></span></div></div></figure>

### 为什么 LobsterAI 还提供自动解锁？

并不是每一次都需要模型先推断能力组，再调用工具。产品已经知道用户上传了 xlsx 文件、主动选择了某个 Skill，或者 Agent spec 明确需要某类能力，这时可以省掉额外回合。

`dshRuntimeAdapter.ts` 的 [resolveUnlockedCapabilitiesForTurn（L662–720）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L662-L720) 收集 Agent 的 host capabilities、选择的 Skill、浏览器批注、选中文本来源、提示词与附件中的 Office 线索。真实源码还针对 HTML 渲染和皮肤管理场景提前解锁。

在每次 turn 的上下文绑定之前，Host Adapter [累积本 Session 的解锁集合（L4322–4344）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4322-L4344)，并在 [绑定参数中携带 unlockedCapabilities（L4419）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4419)，而不是每次都重新清空。

在 DSH 插件中，又监听 skill 的结果：

[tool-disclosure.mjs · L408–L433](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L408-L433)

```javascript
  });

  // Auto-unlock matching capability group when the model loads a related skill.
  ctx.on('tools/result', (exec, result) => {
    if (!exec?.agent || exec.name !== 'skill' || result?.isError) return;
    const skillName = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments.name : undefined;
    const cap = resolveCapabilityForSkillName(skillName);
    if (cap) {
      unlockForAgent(exec.agent, [cap]);
    }
  });

  // Auto-unlock matching capability group when the user invokes `/skill-name`.
  ctx.on('session/event', (session, event) => {
    if (event?.type === 'agent-preset/selected' || event?.type === SUBAGENT_CATALOG_EVENT) {
      const agent = ctx.agents.get(session.id);
      if (agent?.session === session) reconcileAgent(agent);
      return;
    }
    if (event?.type !== 'user/message' || event?.data?.source?.kind !== 'skill-invocation') return;
    const cap = resolveCapabilityForSkillName(event.data.source.name);
    if (!cap) return;
    const agent = ctx.agents.get(session.id);
    if (agent?.session === session) {
      unlockForAgent(agent, [cap]);
    }
```

只有 `skill` 调用没有报告 error 时，才按 Skill 名称自动解锁对应能力。用户主动以 `/skill-name` 形式调用 Skill 的事件也有独立的解锁流程。

为什么这样设计？Skill 更多是在教模型“应该怎么做”，Tool 是真正提供“能做什么”。加载 Word 的 Skill 时披露 Word 工具，能让方法知识和实际能力在正确的时间会合，而非一开始全部展开。

<figure class="hx"><figcaption>选择三种触发方式</figcaption><section data-scenarios="[[&quot;模型主动请求&quot;,[&quot;基础视图｜模型只知道基础工具、解锁入口。&quot;,&quot;调用 lobster_enable_tools｜指定 excel。&quot;,&quot;披露更新｜下一轮可见已注册且允许的 Excel 工具。&quot;,&quot;执行治理｜每次具体操作仍然独立检查。&quot;]],[&quot;用户附件 / Skill&quot;,[&quot;用户动作｜选择 xlsx Skill 或上传可识别的表格。&quot;,&quot;Host 或 Skill 事件｜识别 Excel capability。&quot;,&quot;提前披露｜Session 绑定或 skill 成功后更新 Agent record。&quot;,&quot;模型调用｜不必每次先执行解锁工具。&quot;]],[&quot;服务没有挂载&quot;,[&quot;用户请求｜模型提出解锁 PPT。&quot;,&quot;更新意向｜record 中加入 ppt。&quot;,&quot;检查实际注册表｜没有对应工具。&quot;,&quot;返回 unavailable｜没有可调用的 PPT 实现，不能声称执行成功。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 选择三种触发方式</b><div class="hx-buttons"><button type="button">模型主动请求</button><button type="button">用户附件 / Skill</button><button type="button">服务没有挂载</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 八、自定义 MCP、渐进组和产品规则如何叠加

可能有一个疑问：如果用户从设置页面安装了自己的 MCP Server，它的全部工具也要被 `lobster_enable_tools` 逐组解锁吗？

不是。渐进式组是 LobsterAI 定义的特定内置组与 Host Tools，不是所有 MCP 的泛化命名策略。自定义 MCP 可以通过用户配置的每个 server 的 `toolFilter` 做更精细的过滤。

源码 [mcp-tool-filter-helpers.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/mcp-tool-filter-helpers.mjs) 的核心原则是 include-then-exclude：

[mcp-tool-filter-helpers.mjs · L210–L228](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/mcp-tool-filter-helpers.mjs#L210-L228)

```javascript
export function isPublicMcpToolAllowed(serverName, publicName, filter) {
  if (!filter || typeof filter !== 'object') return true;
  if (typeof serverName !== 'string' || !serverName) return true;
  if (typeof publicName !== 'string') return true;

  const prefix = `mcp__${serverName}__`;
  if (!publicName.startsWith(prefix)) return true;

  const compiled = getCompiledFilter(serverName, filter);
  if (compiled.include.isEmpty && compiled.exclude.isEmpty) return true;

  const suffix = publicName.slice(prefix.length);
  const included = compiled.include.isEmpty || matchesCompiledSet(compiled.include, publicName, suffix);
  if (!included) return false;
  if (!compiled.exclude.isEmpty && matchesCompiledSet(compiled.exclude, publicName, suffix)) {
    return false;
  }
  return true;
}
```

代码既可比较完整 publicName，也可比较去掉 server 前缀后的 suffix；源码将配置编译成匹配集合。配置没有 include 条件时，默认先纳入；如果 exclude 命中，则剔除，即排除优先于包含。

例如下面是教学中的服务器工具名单（不是 LobsterAI 内置 server 名称）：

```json
{
  "server": "research",
  "toolFilter": {
    "include": ["search", "read", "export"],
    "exclude": ["export"]
  }
}
```

| Public Tool Name | include | exclude | 过滤结果 |
| --- | --- | --- | --- |
| mcp__research__search | 命中 | 未命中 | 允许进入后续工具视图 |
| mcp__research__read | 命中 | 未命中 | 允许进入后续工具视图 |
| mcp__research__export | 命中 | 命中 | 隐藏 |
| mcp__research__delete | 未命中 | 未命中 | 隐藏 |

Server 名称自身可能包含分隔符。LobsterAI 不简单地 split 字符串取某个字段，而在已注册和已配置的 server 名中选择最长的 `mcp__<serverName>__` 匹配前缀（见 [resolveMcpServerOwner](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/mcp-tool-filter-helpers.mjs#L239-L262)）。这是给大型插件系统设计 namespace 时很实用的细节。

`ops-rpc.mjs` 负责将用户每服务的 MCP filter 配置交换到 DSH 共享状态（[同步入口 L205–226](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L205-L226)、[批量替换 L262–274](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L262-L274)）。Disclosure 重新计算限制，仍然使用真实候选集合。

<figure class="hx"><figcaption>工具可见性是多个条件的交集</figcaption><div class="hx-map"><div><span>已注册且可被限制的工具候选全集</span></div><div><span class="hx-custom">渐进能力组<small>已解锁或非渐进组</small></span><span class="hx-custom">MCP 用户过滤<small>include 通过且未 exclude</small></span></div><div><span class="hx-custom">产品策略<small>Skill / Todo / Goal / Plugin / Side Chat 等适用条件</small></span><span class="hx-custom">远程工具范围<small>本会话可以获得的能力</small></span></div><div><span>当前 Agent 的工具视图</span></div><div><span>真正调用时<small>继续接受适用的执行权限检查</small></span></div></div></figure>

<figure class="hx"><figcaption>MCP Filter 和 Capability 不是同一个开关</figcaption><section data-scenarios="[[&quot;普通自定义 MCP&quot;,[&quot;注册｜research 搜索和导出工具存在。&quot;,&quot;用户 Filter｜include 搜索与导出，exclude 导出。&quot;,&quot;披露｜模型看得到搜索，看不到导出。&quot;,&quot;直接命名导出｜执行 guard 使用同一过滤规则拒绝。&quot;]],[&quot;内置组被其他规则禁止&quot;,[&quot;Excel 组｜当前尚未披露。&quot;,&quot;解锁｜excel 写入 unlocked。&quot;,&quot;额外策略｜当前远程或用户过滤规则仍禁止某工具。&quot;,&quot;结果｜被禁止工具保持受限，具体调用仍不能通过相应 guard。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · MCP Filter 和 Capability 不是同一个开关</b><div class="hx-buttons"><button type="button">普通自定义 MCP</button><button type="button">内置组被其他规则禁止</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 九、为什么只隐藏 Schema 还不够

LLM 的工具调用本质上仍然是一个结构化请求。即使没有看到某个工具的 Schema，模型可能猜出工具名、从之前的上下文记住工具名，或者另一个 tool 在内部发起调用。

因此，`tool-disclosure.mjs` 在维护 restriction 之外，还注册了同步 guard。

[tool-disclosure.mjs · L344–L366](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L344-L366)

```javascript
  // Also enforce session restrictions when a model or nested caller names a
  // tool directly, including tools admitted in a previous turn.
  const disposeToolGuard = ctx.tools.guard((exec) => {
    const toolName = exec?.name;
    // The optional DSH terminal-panel plugin can register both tools even
    // though desktop user terminals are private to the person at the keyboard.
    if (PRIVATE_TERMINAL_TOOLS.has(toolName)) {
      return { reason: 'Desktop user terminals are private.' };
    }
    const bound = resolveSessionContext(ctx, state, exec.agent?.id);
    const pluginBlock = plugins.guard(exec);
    if (pluginBlock) return pluginBlock;
    const sideChatBlock = evaluateSideChatToolGuard(toolName, bound?.sideChat === true);
    if (sideChatBlock) {
      return sideChatBlock;
    }
    const capability = resolveCapabilityForToolName(toolName);
    if (capability && exec.agent && !ensureRecord(exec.agent)?.unlocked.has(capability)) {
      return { reason: `Enable the ${capability} capability before calling this tool.` };
    }
    if (toolName === TODO_WRITE && bound?.skipTodoUpdates) {
      return { reason: 'Todo updates were explicitly skipped for this turn.' };
    }
```

它会拒绝私人终端工具、被 Plugin 或 Side Chat 策略拦截的工具，并检查：若这是受渐进披露管理的工具，但当前 Agent 没有解锁对应 capability，则拒绝实际调用。后续部分也检查 todo、用户问题、Goal 以及用户 MCP toolFilter：

[tool-disclosure.mjs · L376–L389](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L376-L389)

```javascript
    if (
      typeof toolName !== 'string'
      || !isUserMcpToolDenied(toolName, state.mcpToolFilters, state.mcpRegisteredServers)
    ) {
      return undefined;
    }
    return {
      reason: `MCP tool "${toolName}" is disabled by the server's toolFilter policy.`,
      info: {
        name: 'McpToolFilterError',
        code: 'MCP_TOOL_FILTER_DENIED',
      },
    };
  });
```

这形成双层保护：

- `restrict` 负责让工具不进入这个 Agent 的有效视图。
- `guard` 在实际调用边界，重新检查适用的限制，即使直接报出工具名也不能绕过。

请不要将它理解成操作系统沙箱。它是 Harness 工具执行协议中的产品治理机制，能约束经由这套 Runtime 执行的调用。原生服务和进程仍需要自己的认证、授权、文件权限、沙箱和网络策略。

<figure class="hx"><figcaption>限制与 Guard 的双重保护</figcaption><div class="hx-map"><div><span>模型获得过滤后的工具列表</span><span>模型或嵌套工具直接提交工具名</span></div><div><span>LLM 生成 Tool Call</span><span>不依赖 Schema 是否曾被披露</span></div><div><span class="hx-custom">ctx.tools.guard<small>检查此刻生效的披露与过滤策略</small></span></div><div><span>符合限制<small>继续执行适用的审批/工具流程</small></span><span>违反限制<small>拒绝调用</small></span></div></div></figure>

图中表达的是两种调用入口都会受到执行边界限制，并不代表 guard 在具体 DSH 调用顺序中先于 waterfall；真实 approval-guard 明确要求部分同步 guard 在审批之后再次执行。

---

## 十、插件生命周期：让状态跟着 Agent，而不是 UI

当一个 Agent 创建、Session 恢复、配置热更新或工具被卸载时，披露不能停在首次初始化。

[tool-disclosure.mjs · L391–L406](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L391-L406)

```javascript
  // Restrict locked progressive MCP tools when any agent is created or tools change.
  ctx.on('agent/created', ({ agent }) => {
    reconcileAgent(agent);
  });

  ctx.on('agent/disposed', ({ agent }) => {
    const sid = agent?.id || agent?.session?.id;
    if (!sid) return;
    const record = tracked.get(sid);
    if (record && record.agent === agent) {
      record.disposeRestriction = null;
      tracked.delete(sid);
    }
  });

  ctx.on('tools/change', () => {
```

此外插件会在初始化时 reconcile 已经存在的 Agent，并通过以下 cleanup 清理它管理的资源：

[tool-disclosure.mjs · L435–L457](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L435-L457)

```javascript

  // Apply restrictions to any already-running agents at plugin init time.
  reconcileAllAgents();

  ctx.effect(() => () => {
    plugins.dispose();
    disposeToolGuard();
    enableToolsDisposer();
    for (const record of tracked.values()) {
      if (record.disposeRestriction) {
        try {
          record.disposeRestriction();
        } catch {
          // ignore
        }
      }
    }
    tracked.clear();
    state.reconcileToolDisclosure = null;
    state.pluginsReady.toolDisclosure = false;
  }, 'lobster-tool-disclosure cleanup');

  state.pluginsReady.toolDisclosure = true;
```

这里恰好把 DSH 基础专题学过的 Cordis Context / Effect / Disposer 联系起来。Agent 正常销毁时，由其 Context 的生命周期解决局部限制；插件整体卸载时仍尝试释放自己持有的限制、guard 和 registry，并清空记录。Agent 被替换时还需要防止旧实例的 disposed 事件误删新实例的状态。

这些都是从一个“能跑的工具 demo”变成可长期运行的个人 AI 助手时才会遇到的问题。

---

## 十一、Approval Guard：从“能看到什么”变成“这次能做什么”

现在我们切换到本课的第二条主线。

假设 Excel 或文件操作工具已披露，模型生成了一个 Tool Call。问题不再是工具数量，而是模型提交的具体参数在当前 Session 权限下是否可以执行。

LobsterAI 使用两类 Cordis 扩展点：

| 扩展点 | 机制 | 主要职责 |
| --- | --- | --- |
| `ctx.on('tools/pre-execute', ...)` | 可以异步等待的 waterfall | 执行前向宿主策略请求 allow、deny、ask、cancel 或委托给后续处理 |
| `ctx.tools.guard(...)` | 同步执行边界检查 | 审批后检查不允许被审批覆盖的规则、策略变更和特定参数证明 |
| `ctx.tools.restrict(...)` | 局部工具遮罩 | 不同 Agent 的视图与可调用范围 |

这和之前学过的普通 Event Bus 很不同。

普通 emit 事件通常只是通知订阅者；waterfall 可以通过 next() 交给下一处理器，或者返回一个决定。这里的 `next()` 绝对不是“执行工具”，而是“这个策略不做最终决定，请后面的 Harness 原有审批逻辑继续处理”。

<figure class="hx"><figcaption>Approval Guard 的真实跨进程架构（简化）</figcaption><div class="hx-map"><div><span>DSH Agent Loop<small>Tool Call</small></span></div><div><span class="hx-custom">tools/pre-execute<small>本地前置规则，计划状态，会话上下文</small></span></div><div><span class="hx-custom">LobsterAI approval-guard.mjs<small>调用反向 HTTP Bridge</small></span></div><div><span class="hx-custom">Electron Main dshHostManager.ts<small>鉴权、解析、核对 Session、记录调用上下文</small></span></div><div><span class="hx-custom">dshHostBridgeWiring.ts<small>evaluateDshToolApproval</small></span></div><div><span>allow / deny / ask / passthrough / cancel<small>返回到 DSH waterfall</small></span></div><div><span>ask 时：DSH approval/request<small>Host UI 或适用的审批客户端提供决定</small></span></div><div><span class="hx-custom">最终同步 guards<small>重新检查不可突破的边界及证明</small></span></div><div><span>Tool Executor<small>DSH / MCP / Host Tools</small></span></div></div></figure>

请复习第二课：宿主工具执行使用 `/dsh-bridge/tool-execute`，这里的权限评估使用不同 endpoint：

```text
POST /dsh-bridge/approval-evaluate  → 评估调用
POST /dsh-bridge/tool-execute      → 执行原生工具
```

两个请求不是同一件事。第一条请求可以在工具实际执行之前返回 ask，期间用户可以拒绝或者取消。审批成功，也要通过下面的同步 guards 和 DSH 原本的限制。并且并非所有通过审批的工具都使用第二个 URL：DSH 自己的工具以及 MCP 服务保留各自的执行实现。

---

## 十二、源码追踪：tools/pre-execute 到 Electron

真实插件 [approval-guard.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs) 的前置 hook（prepend）会先拒绝不在本机的执行 host，并检查 Plan Mode 的工具规则。

[approval-guard.mjs · L78–L88](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L78-L88)

```javascript
  ctx.on('tools/pre-execute', (exec, next) => {
    // DSH 0.3 sets host only for execution on another machine. A desktop
    // workspace, command approval or file identity cannot authorize that host.
    if (exec.host !== undefined) {
      return { kind: 'deny', reason: 'LobsterAI desktop approvals only cover tools running on this machine.' };
    }
    const planDenial = planToolDenial(ctx, exec);
    if (planDenial) return { kind: 'deny', reason: planDenial };
    preflightPolicy.set(exec, policyOwner(exec));
    return next();
  }, { prepend: true });
```

这反映审批的适用范围：桌面机器的工作目录、审批决定、文件身份不能自然授权另一台机器。本机的授权边界不能自动扩大成远程所有机器的授权。

后续异步 hook 获取真实 Session 归属，先检查远程授权及敏感 Plugin 调用，再通过同一个本地桥与 Main 进程交互。

[approval-guard.mjs · L141–L154](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L141-L154)

```javascript
  ctx.on('tools/pre-execute', async (exec, next) => {
    const sessionId = resolveSessionId(exec);
    const bound = resolveSessionContext(ctx, state, sessionId);

    const remote = Array.isArray(bound?.remoteAllowedAgentIds);
    if (remote && (remoteToolDenied(bound, exec.name, exec.arguments, state.remoteBrowserInApp) || !bound.remoteRequestId || !state.bridgeUrl)) {
      return { kind: 'deny', reason: 'This tool requires a locally authorized session.' };
    }
    const sensitive = requiresPluginApproval(exec.name);
    const proof = sensitive && pluginApprovalProof(exec, bound, state.defaultPermissionPreset);
    if (sensitive && (!state.bridgeUrl || !proof)) {
      return { kind: 'deny', reason: 'This plugin operation requires a local interactive session.' };
    }
    if (!state.bridgeUrl) return next();
```

在 L155–189 附近，源码还为特定文件和 Shell 操作计算有效工作目录、参数证明等信息，目的是让 Host 能评估真正的调用参数而不只是界面显示的描述。

[approval-guard.mjs · L190–L211](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L190-L211)

```javascript
    const response = await callLobsterBridge(
      state,
      '/dsh-bridge/approval-evaluate',
      {
        toolName: exec.name,
        ...(sensitive ? { requiresPluginApproval: true } : {}),
        ...(deletion ? { workspaceDeletion: deletion } : {}),
        ...(effectiveWorkdir ? { effectiveWorkdir } : {}),
        ...(exec.name === 'pwsh' && effectiveWorkdir ? { pwshArgumentsAttested: true } : {}),
        ...(bashArgumentsAttested ? { bashArgumentsAttested } : {}),
        ...(fsArgumentsAttested ? { fsArgumentsAttested } : {}),
        ...(remote ? { remoteRequestId: bound.remoteRequestId } : {}),
        args: exec.arguments,
        callId: exec.callId,
        sessionId,
        agentId: bound?.agentId ?? 'main',
        coworkSessionId: bound?.coworkSessionId,
        executionMode: bound?.executionMode,
        permissionPreset: bound?.permissionPreset ?? state.defaultPermissionPreset,
      },
      exec.signal,
    );
```

这段代码传递的不是一个简化的布尔值 “isSafe”，而是：

| 字段 | 为什么要传递 |
| --- | --- |
| toolName / args | 具体哪个工具，实际打算做什么 |
| callId | 区分同一工具的多次不同调用 |
| sessionId / agentId / coworkSessionId | DSH 原生会话、产品 Agent、产品会话的归属 |
| permissionPreset | 本会话的权限预设 |
| effectiveWorkdir / 特定 attestation | 某些操作的有效工作目录和参数证明 |
| remoteRequestId | 远程请求的授权关联 |
| signal | 调用取消时向下传播 |

这里 `executionMode` 仍然被发送，但后面会看到产品不再把过时的 legacy auto mode 当作绕过权限的凭据。

`callLobsterBridge` 在 [shared-state.mjs（L272–307）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L272-L307) 中实现 HTTP 请求、认证头和 AbortSignal 传播。第二课已经分析过这个公共客户端；这里它被复用于审批评估，而不再创建一个独立通信系统。

### Electron Local Bridge 如何接收审批请求

阅读 [dshHostManager.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1847-L1986)，请求先通过方法、Bridge 授权及请求体检查。远程请求还需关联远程工具授权。

[dshHostManager.ts · L1924–L1946](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1924-L1946)

```typescript
      if (pathname === '/dsh-bridge/approval-evaluate') {
        const callId = typeof body.callId === 'string' ? body.callId : undefined;
        const toolName = String(body.toolName ?? '');
        const rawPreset = typeof body.permissionPreset === 'string' ? body.permissionPreset : undefined;
        const permissionPreset =
          rawPreset === DshPermissionPreset.ReadOnly
          || rawPreset === DshPermissionPreset.WorkspaceWrite
          || rawPreset === DshPermissionPreset.FullAccess
            ? rawPreset
            : undefined;
        // Children inherit the boundary from the original registered root.
        let policySession = typeof body.sessionId === 'string' ? body.sessionId : undefined;
        for (let depth = 0; policySession && depth < 4; depth++) {
          const parent = this.lastSubagentBindings.get(policySession)?.parentDshSessionId;
          if (!parent) break;
          policySession = parent;
        }
        const desired = policySession ? this.lastSessionPermissionPresets.get(policySession) : undefined;
        if (desired && desired !== permissionPreset) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ kind: 'deny', reason: 'Session permission update is pending.' }));
          return;
        }
```

注意主进程并不是盲目信任 DSH 传来的 permissionPreset；它会核对 Host 最后记录的 session 期望预设，如果两者不一致，直接拒绝并要求等待权限更新。这避免主进程和 DSH 异步更新状态期间使用过期边界。它也会查找有上级绑定的子 Agent 的原始 policy session。

Main 使用 callId 记录关联的调用参数与上下文，再将请求交给其审批 evaluator。注册发生在 [dshHostBridgeWiring.ts L749](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L749)：

```typescript
hostManager.setApprovalEvaluator((req) => evaluateDshToolApproval(req, allowRules));
```

这个结构非常像第一课的 DI：HTTP Server 只负责接收、核对、路由，具体产品策略通过注入的 evaluator 测试和替换。


---

## 十三、产品层如何决定权限：evaluateDshToolApproval

这是本课最值得精读的 Main 层函数。它是一个同步的纯 evaluator（允许注入 allowRules 查询接口），接收调用上下文并返回一个 decision。它不执行工具，不自己弹窗，不修改文件。

我们先画出其判断顺序，再分段读代码：

<figure class="hx"><figcaption>Electron Main 的审批策略决策顺序（简化）</figcaption><div class="hx-map"><div><span>实际 Tool Call<small>toolName、args、Session、preset</small></span></div><div><span class="hx-custom">优先强制规则<small>敏感插件本地确认、远程定时任务只读、禁止启动桌面 Office GUI</small></span></div><div><span class="hx-custom">产品特定工具规则<small>Skill 安装、Agent Rules 保存、文件交付</small></span></div><div><span>显式 FullAccess<small>仍需遵守前面的硬规则</small></span></div><div><span>原生工具的特定升级审批<small>委托 DSH 原生路径</small></span></div><div><span class="hx-custom">破坏性命令分类<small>需要确认，优先于 allow rules</small></span></div><div><span class="hx-custom">会话 / 持久允许规则<small>减少重复 caution 审批</small></span></div><div><span>其他 caution 命令需要确认<small>其余 passthrough 给 DSH</small></span></div></div></figure>

### 1. 权限预设是边界，执行模式不是权限凭证

LobsterAI 与 DSH 的三种权限 preset 对齐：

| 预设概念 | 常见含义 | 不代表 |
| --- | --- | --- |
| ReadOnly | 默认只读边界 | 所有读取都允许；网络、远程、特定产品工具仍可禁止 |
| WorkspaceWrite | 允许适用的工作区写入 | 可以任意写入工作区外，或所有操作无需确认 |
| FullAccess | 用户显式选择广泛执行权限，常规审批不弹窗 | 能突破强制产品 guard、机器归属、远程范围或敏感插件规则 |

某些工具的行为需要具体规则。例如 Skill 安装不是普通读取：

[dshHostBridgeWiring.ts · L167–L190](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L167-L190)

```typescript
  if (
    toolName === DSH_SKILL_INSTALL_TOOL
    && (request.args as { action?: unknown } | null)?.action === DshSkillInstallAction.Install
  ) {
    if (request.permissionPreset === DshPermissionPreset.ReadOnly) {
      return { kind: 'deny', reason: t('skillChatReadOnly') };
    }
    if (request.permissionPreset === DshPermissionPreset.FullAccess) {
      return { kind: 'allow' };
    }
    if (
      allowRules?.isToolAllowedAlways({
        toolName,
        args: request.args,
        sessionId: request.sessionId,
        coworkSessionId: request.coworkSessionId,
        agentId: request.agentId,
        scopeKey,
      })
    ) {
      return { kind: 'allow' };
    }
    return { kind: 'ask', reason: t('skillChatInstallPermission') };
  }
```

在 ReadOnly 下直接 deny；在 FullAccess 下该分支返回 allow；其他情况下询问已匹配的 allow rule，未匹配则 ask。Agent Rules 保存有类似分支（[L192–215](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L192-L215)）。

文件交付单独检查目标是否在工作区：

[dshHostBridgeWiring.ts · L217–L240](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L217-L240)

```typescript
  if (toolName === DSH_DELIVER_FILE_TOOL) {
    if (request.permissionPreset === DshPermissionPreset.ReadOnly) {
      return { kind: 'deny', reason: t('deliverFileReadOnly') };
    }
    if (request.permissionPreset === DshPermissionPreset.FullAccess) {
      return { kind: 'allow' };
    }
    if (isDeliverDestinationInsideWorkspace(request.args, request.effectiveWorkdir)) {
      return { kind: 'allow' };
    }
    if (
      allowRules?.isToolAllowedAlways({
        toolName,
        args: request.args,
        sessionId: request.sessionId,
        coworkSessionId: request.coworkSessionId,
        agentId: request.agentId,
        scopeKey,
      })
    ) {
      return { kind: 'allow' };
    }
    return { kind: 'ask', reason: t('deliverFileOutsideWorkspace') };
  }
```

这不是写一个简单的 `if (toolName === 'write')` 就能完成的，产品特定操作的语义需要产品层知道。文件交付目标与一般 Shell 命令或 MCP 服务的权限判断也不是同一套逻辑。

### 2. 为什么全权限不等于全局取消防护？

源码在处理普通 FullAccess 之前先检查三个规则：

[dshHostBridgeWiring.ts · L141–L165](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L141-L165)

```typescript
  if (request.requiresPluginApproval) {
    if (request.remoteRequestId || !request.coworkSessionId || !request.sessionId || !request.callId
      || request.permissionPreset !== DshPermissionPreset.WorkspaceWrite) {
      return { kind: 'deny', reason: t('dshPluginLocalApprovalRequired') };
    }
    return { kind: 'ask', reason: t('dshPluginConfirmOperation') };
  }

  if (request.remoteRequestId && toolName === BUILTIN_SCHEDULE_TOOL_NAME
    && (!request.args || typeof request.args !== 'object' || !('action' in request.args) || request.args.action !== LobsterScheduleAction.List)) {
    return { kind: 'deny', reason: t('remoteScheduleReadOnly') };
  }

  // Never allow shell commands to pop up desktop Office GUI applications
  // (WPS / Keynote / Pages / Microsoft Office / non-headless soffice) even under
  // full-access mode — redirect the model cleanly without disturbing the user.
  if (command) {
    const officeGuiBlock = detectDisallowedOfficeGuiLaunch(command);
    if (officeGuiBlock.matched) {
      return {
        kind: 'deny',
        reason: officeGuiBlock.reason ?? '禁止启动桌面办公软件进行预览或转换。',
      };
    }
  }
```

- 敏感 Plugin 操作要求本地绑定、有效 Session / callId，以及特定的 WorkspaceWrite 权限预设，满足条件也必须 ask。
- 远程定时任务非 list 操作拒绝。
- 禁止通过 Shell 启动桌面 Office GUI 进行预览或转换，即使显式 FullAccess。

之后才有：

[dshHostBridgeWiring.ts · L242–L246](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L242-L246)

```typescript
  // Explicit DSH `danger-full-access` preset sets DSH approvalPolicy='never' and
  // bypasses all interactive popups so the user is never interrupted repeatedly.
  if (request.permissionPreset === DshPermissionPreset.FullAccess) {
    return { kind: 'allow' };
  }
```

这种设计可以概括为：**用户可调整的权限 preset 不是最高优先级的全局 bypass。** 机器级、产品级、会话级硬规则在其前面，最终 guards 也仍独立生效。

### 3. Shell 风险分类与 allow rules 的顺序

LobsterAI 通过 [commandSafety.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/commandSafety.ts#L138) 中的命令危险等级分析，以及相应的 isDangerousCommand 判断，补充 DSH 审批策略。判断的对象是命令及参数，而不只是工具名 shell。一条只查看信息的命令与一条可能造成永久性修改的命令不能共享完全相同的交互策略。

在处理了特定的原生 sandbox 审批委托路径后，代码会先处理 destructive：

[dshHostBridgeWiring.ts · L272–L306](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L272-L306)

```typescript
  // High-severity destructive shell commands require explicit confirmation unless
  // the user explicitly switched the session/default mode to `danger-full-access`.
  if (command && danger.level === 'destructive') {
    return {
      kind: 'ask',
      reason: `Destructive command requires confirmation (${danger.reason}): ${command.slice(0, 160)}`,
    };
  }

  // Session-level or persisted allow rules short-circuit repeated caution prompts
  // (e.g. git-push or file-delete after clicking "Don't ask again in this session").
  if (
    allowRules?.isToolAllowedAlways({
      toolName,
      args: request.args,
      sessionId: request.sessionId,
      coworkSessionId: request.coworkSessionId,
      agentId: request.agentId,
      scopeKey,
    })
  ) {
    return { kind: 'allow' };
  }

  // `permissionPreset` is the single source of truth on DSH: never bypass
  // caution-level approvals based on stale legacy `executionMode === 'auto'`.
  if (command && isDangerousCommand(command)) {
    return {
      kind: 'ask',
      reason: `Potentially dangerous command requires confirmation (${danger.reason}): ${command.slice(0, 160)}`,
    };
  }

  return { kind: 'passthrough' };
}
```

注意顺序：destructive 检查在 allow-rules 之前。即便某条普通 caution 规则过去得到过授权，也不能因此将此类 destructive 分支自动变为 allow（显式 FullAccess 分支的优先级另计，并且其他硬规则仍在）。

这段最后的 passthrough 特别重要：LobsterAI 并没有在 Main 中复制整个 DSH 沙箱。它保留 DSH 的原生检查；适合交由 Harness 决定的场景就返回 passthrough。

### 4. Allow-session 不是打开全局开关

真正的规则查询会传入 toolName、args、Session、Agent、scopeKey。

[dshHostBridgeWiring.ts · L111–L126](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L111-L126)

```typescript
export function buildApprovalScopeKey(
  toolName: string,
  args: unknown,
  dangerReason?: string,
): string {
  const normalizedTool = toolName.trim().toLowerCase() || 'tool';
  if (SHELL_TOOL_NAMES.has(normalizedTool)) {
    const resolvedReason = dangerReason
      || (() => {
        const command = extractShellCommandFromArgs(args);
        return command ? getCommandDangerLevel(command).reason : '';
      })();
    return resolvedReason ? `shell:${resolvedReason}` : 'shell:exec';
  }
  return `tool:${normalizedTool}`;
}
```

对于 Shell，scopeKey 可以根据风险分类或理由形成 `shell:...`；其他工具则用规范化的 `tool:...`。这里 buildApprovalScopeKey 只是构造匹配范围的一个组成部分；整个实际授权还取决于持久化/会话规则存储和调用上下文，不能把 scopeKey 当成完整的权限令牌。

`dshRuntimeAdapter.ts` 在 [applyApprovalPolicy](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3101-L3146) 中对用户返回的 AllowSession 操作，把 scope 加到 `coworkSessionId` 对应的集合中；修改权限 preset 则走单独的 SetPermissionPreset 流程，核对目标 Session。这样用户不必对重复的适当操作每次确认，但一个会话的授权并不应自然覆盖另一个会话。

<figure class="hx"><figcaption>权限预设、硬规则与重复审批</figcaption><section data-scenarios="[[&quot;ReadOnly + 安装 Skill&quot;,[&quot;评估｜产品工具是安装，而非 inspect。&quot;,&quot;权限预设｜ReadOnly。&quot;,&quot;决策｜deny。&quot;,&quot;结果｜没有安装。&quot;]],[&quot;WorkspaceWrite + 工作区外交付&quot;,[&quot;评估｜检查实际目标是否位于有效工作区。&quot;,&quot;规则匹配｜此例目标不在工作区，且无匹配的 allow rule。&quot;,&quot;决策｜ask。&quot;,&quot;用户同意后｜还要通过 DSH 执行边界的其余检查。&quot;]],[&quot;FullAccess + 硬性禁止&quot;,[&quot;评估｜收到处于 FullAccess 的调用。&quot;,&quot;强制规则｜该调用违反桌面 Office GUI 禁止策略。&quot;,&quot;决策｜deny 在 FullAccess 分支之前返回。&quot;,&quot;结果｜不会因为全权限而启动 GUI。&quot;]],[&quot;常规 caution + 匹配 allow-session&quot;,[&quot;当前 Session｜曾获得相应范围的允许规则。&quot;,&quot;产品规则｜未命中更高优先级强制拒绝或 destructive。&quot;,&quot;决策｜匹配具体范围，返回 allow。&quot;,&quot;最终检查｜仍接受 applicable guard；不是解锁全部工具。&quot;]],[&quot;普通调用不需附加决策&quot;,[&quot;Main 评估｜没有命中产品额外策略。&quot;,&quot;返回 passthrough｜不是 allow。&quot;,&quot;DSH 继续 waterfall｜按其原生权限/沙箱机制处理。&quot;,&quot;结果｜后续策略决定能否执行。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 权限预设、硬规则与重复审批</b><div class="hx-buttons"><button type="button">ReadOnly + 安装 Skill</button><button type="button">WorkspaceWrite + 工作区外交付</button><button type="button">FullAccess + 硬性禁止</button><button type="button">常规 caution + 匹配 allow-session</button><button type="button">普通调用不需附加决策</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 十四、返回的五种结果是如何进入 Waterfall 的

Electron 返回的不只是 true / false。看 `approval-guard.mjs`：

[approval-guard.mjs · L213–L245](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L213-L245)

```javascript
    if (!response.available || !response.ok || !response.data || typeof response.data !== 'object') {
      return remote || sensitive ? { kind: 'deny', reason: 'Remote authorization unavailable.' } : next();
    }

    const decision = /** @type {Record<string, unknown>} */ (response.data);
    if (sensitive && decision.kind !== 'ask' && decision.kind !== 'deny' && decision.kind !== 'cancel') {
      return { kind: 'deny', reason: 'Plugin confirmation unavailable.' };
    }
    switch (decision.kind) {
      case 'allow':
        if (exec.agent?.session?.header?.origin === 'subagent') return next();
        return { kind: 'allow' };
      case 'deny':
        return {
          kind: 'deny',
          reason: typeof decision.reason === 'string' && decision.reason.length > 0
            ? decision.reason
            : `Tool "${exec.name}" was blocked by LobsterAI safety policy.`,
        };
      case 'ask':
        if (proof) pluginProofs.set(exec, proof);
        return {
          kind: 'ask',
          reason: typeof decision.reason === 'string' && decision.reason.length > 0
            ? decision.reason
            : `LobsterAI approval required for tool "${exec.name}".`,
        };
      case 'cancel':
        return { kind: 'cancel' };
      default:
        return next();
    }
  });
```

| Main 返回 | Approval Guard 的行为 |
| --- | --- |
| allow | 返回 allow；对原生 subagent 则 next()，保留原生判断 |
| deny | 返回拒绝及原因 |
| ask | 在需要时保存敏感操作 proof，返回请求询问 |
| cancel | 取消本次审批 |
| passthrough（或未识别的普通结果） | 调用 next() |

还有两个十分关键的异常分支：

1. Bridge 明确返回 unavailable、not ok、无有效数据时，远程或敏感操作走 deny；普通操作委托 DSH 后续策略。这是源码对**结构化失败响应**的处理，不应泛化成所有 HTTP 异常都被吞掉，抛出的异常仍可能向上传播。
2. 敏感调用只接受 ask、deny、cancel；即使 evaluator 意外返回 allow，也不会放行。

一条 Cordis waterfall 允许多个插件分别负责策略。LobsterAI 接管需要由产品决定的部分，其余仍可以复用 Harness 原生审批。

<figure class="hx"><figcaption>Waterfall 的五条决策路径</figcaption><div class="hx-map"><div><span>tools/pre-execute → LobsterAI evaluator</span></div><div><span>allow<small>当前策略同意</small></span><span>deny<small>停止</small></span><span>ask<small>暂停等待</small></span><span>cancel<small>取消</small></span><span>passthrough<small>next()</small></span></div><div><span>允许/用户同意的路径<small>仍接受适用的最终 guard</small></span><span>拒绝/取消<small>不执行</small></span><span>next()<small>由后续审批策略决定</small></span></div><div><span>通过所有适用检查 → Executor</span></div></div></figure>

---

## 十五、ask 如何变成用户看到的审批交互

这里非常容易把两套机制混淆。

- `/approval-evaluate` 是一次产品策略评估的 Host Bridge HTTP 调用。
- `approval/request` 是 DSH 的审批 waterfall 事件。ask 意味着进入 DSH 的审批协议，而不是在 `approval-guard.mjs` 里直接弹出 Electron 窗口。

回到第二课的通信补充阅读，Runtime Adapter 在绑定 DSH Client 时注册了：

[dshRuntimeAdapter.ts · L3480–L3485](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3480-L3485)

```typescript
    if (typeof client.onWaterfall === 'function') {
      this.unwireClientHandlers.push(
        client.onWaterfall('approval/request', (evt) => this.handleHostWaterfall('approval', evt)),
        client.onWaterfall('user-questions/request', (evt) => this.handleHostWaterfall('user-questions', evt)),
      );
    }
```

在 [handleHostWaterfall（L3772–3880）](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3772-L3880) 中，它会根据事件 agentId 找到产品 Session，处理 Side Chat 或子 Agent 的归属。如果不属于桌面此次控制的 turn、或由外部 DSH 客户端驱动，可能返回 next 交给真正的发起客户端。真实源码也有针对符合条件的普通调用的 autoApprove 路径，但敏感 Plugin 审批不走这个快速允许分支。

对于需交互的路径，实际通过 pendingInteractions 保存待决状态；每条请求有 requestId、coworkSessionId、原生 DSH Session ID 和 resolve 函数等信息。

[dshRuntimeAdapter.ts · L3826–L3847](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3826-L3847)

```typescript
    const permissionRequest: PermissionRequest = {
      requestId,
      toolName,
      toolInput,
      toolUseId: callId,
    };

    return new Promise<DshWaterfallOutcome>((resolve) => {
      const pending: PendingInteraction = {
        localOnly: false,
        requestId,
        coworkSessionId,
        dshSessionId: evt.agentId,
        kind,
        request: permissionRequest,
        resolve,
      };
      this.pendingInteractions.set(requestId, pending);
      const turn = this.activeTurns.get(coworkSessionId);
      if (turn) {
        turn.awaitingInteractionResume = true;
      }
```

其后适用的远程交互分发器可以接管此次决定；如果注册失败或不支持，则保留在原始桌面交互路径，发出 `permissionRequest` 事件给产品界面。AbortSignal 对应取消并移除待决交互，避免 Session 停止后它还在等待。

在本地待决路径的 [respondToPermission L3149–3179](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3149-L3179)，Adapter 应用用户返回的权限更新，再将结果 resolve 为 `allowed-once` 或 `rejected`。非本地交互使用确认式的响应协议，并不只是直接 resolve。

<figure class="hx"><figcaption>一次 ask 审批的双向协议</figcaption><div class="hx-map"><div><span>模型 Tool Call → DSH pre-execute</span></div><div><span>Electron 评估返回 ask</span></div><div><span>DSH approval/request waterfall → Client onWaterfall</span></div><div><span class="hx-custom">DshRuntimeAdapter<small>映射 Session、记录 pending、发 permissionRequest</small></span></div><div><span>用户审批<small>允许一次 / 拒绝 / 适用的权限更新；也可能中途取消</small></span></div><div><span class="hx-custom">Adapter 对应请求的审批结果 → DSH 恢复或终止</span></div><div><span>最终 guards + 适用权限通过 → 具体工具执行</span></div></div></figure>

<figure class="hx"><figcaption>模拟审批状态机（选择一种结果，逐步运行）</figcaption><section data-scenarios="[[&quot;允许一次&quot;,[&quot;工具调用｜参数已交给 evaluator。&quot;,&quot;ask｜DSH 发出 approval/request。&quot;,&quot;pending｜Electron 展示属于这次调用的审批。&quot;,&quot;用户同意｜结果回到原始请求。&quot;,&quot;最终 guard｜调用与策略仍符合要求。&quot;,&quot;执行｜返回 Tool Result。&quot;]],[&quot;用户拒绝&quot;,[&quot;工具调用｜需要用户决定。&quot;,&quot;pending｜未执行真实副作用。&quot;,&quot;用户拒绝｜返回 rejected。&quot;,&quot;停止｜Tool Runtime 不执行该操作。&quot;]],[&quot;取消 Session&quot;,[&quot;工具调用｜进入等待审批。&quot;,&quot;AbortSignal｜用户停止当前 turn。&quot;,&quot;清理 pending｜取消该请求并通知相应状态。&quot;,&quot;停止｜不能使用过期审批继续执行。&quot;]],[&quot;等待期间权限变更&quot;,[&quot;工具调用｜旧权限下请求用户决定。&quot;,&quot;pending｜用户尚未答复。&quot;,&quot;切换预设或会话边界｜当前状态已发生变化。&quot;,&quot;用户返回同意｜先完成适用的最终 guard 复核。&quot;,&quot;拒绝｜已批准的请求不能自然适用于新边界。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟审批状态机（选择一种结果，逐步运行）</b><div class="hx-buttons"><button type="button">允许一次</button><button type="button">用户拒绝</button><button type="button">取消 Session</button><button type="button">等待期间权限变更</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 十六、为什么审批结束后还必须有最终 Guard

想象一次文件操作的审批弹窗已经出现，但用户过了一分钟才确认。此时 Session 权限、文件参数或调用归属都可能发生变化。

因此除了异步的 approval waterfall，LobsterAI 在真实调用边界注册同步的、不可由某个审批 provider 随意覆盖的 guards。例如 Office GUI 与 Web Access 策略：

[approval-guard.mjs · L35–L62](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L35-L62)

```javascript
  // Monotonic synchronous guard that runs AFTER pre-execute/approval resolution
  // so desktop Office GUI launches (WPS / Keynote / Pages / MS Office / non-headless
  // soffice) are blocked reliably even under `danger-full-access` or subagents.
  const disposeOfficeGuiGuard = ctx.tools.guard((exec) => (
    evaluateOfficeGuiGuard(exec?.name, exec?.arguments)
  ));

  // Monotonic synchronous guard enforcing LobsterAI's browser/web access policy
  // (`webFetch.enabled`, `blockedHostnames`), `web-search` skill policy, and
  // `DshSearchPolicy` on DSH's `web_fetch` / `web_search` tools even under
  // `danger-full-access` or subagents.
  const disposeWebAccessGuard = ctx.tools.guard((exec) => {
    const sessionId = resolveSessionId(exec);
    const bound = sessionId ? resolveSessionContext(ctx, state, sessionId) : undefined;
    return evaluateWebAccessGuard(
      exec?.name,
      exec?.arguments,
      {
        webFetchEnabled: state.webAccessPolicy.webFetchEnabled,
        webSearchEnabled: isWebSearchEnabledByPolicy(state.skillsPolicy, bound?.allowedSkillIds),
        blockedHostnames: state.webAccessPolicy.blockedHostnames,
        searchPolicy: state.searchPolicy,
      },
      {
        llmProvider: exec?.agent?.session?.requestContext?.()?.provider,
      },
    );
  });
```

另外有一个更具体的最终检查：

[approval-guard.mjs · L102–L131](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L102-L131)

```javascript
  // Other approval providers may answer first. Reapply the machine-wide restrictions at
  // the final invocation boundary, including tools invoked from another tool.
  const disposeRemoteGuard = ctx.tools.guard(exec => {
    const planDenial = planToolDenial(ctx, exec);
    if (planDenial) return planDenial;
    const sessionId = resolveSessionId(exec);
    const bound = resolveSessionContext(ctx, state, sessionId);
    const proof = pluginProofs.get(exec);
    if (proof || requiresPluginApproval(exec.name)) {
      pluginProofs.delete(exec);
      if (!proof || proof !== pluginApprovalProof(exec, bound, state.defaultPermissionPreset)
        || preflightPolicy.get(exec) !== policyOwner(exec)) {
        return 'Plugin authorization is missing or the request changed after approval.';
      }
    }
    const deletion = deletionProofs.get(exec);
    if (deletion && (exec.arguments.workdir !== deletion.explicitWorkdir
      || workspaceDeletion(exec.arguments.command, deletion.workdir)?.fingerprint !== deletion.fingerprint)) {
      return 'Workspace deletion target changed after approval.';
    }
    const expectedFsArgs = fsArgsProofs.get(exec);
    if (expectedFsArgs !== undefined && JSON.stringify(exec.arguments) !== expectedFsArgs) {
      return 'File operation arguments changed after approval.';
    }
    const expected = bound?.permissionPreset ?? state.defaultPermissionPreset;
    if (bound?.permissionPreset && (preflightPolicy.get(exec) !== policyOwner(exec)
      || exec.agent?.session?.header?.origin !== 'subagent'
        && ctx.get('permissionPresets')?.current?.(exec.agent?.session) !== expected)) {
      return 'Session permission changed; obtain a new decision.';
    }
```

这里不是用一个 `approved = true` 永久标记工具。源码在特定的敏感 Plugin 调用上把 proof 与当前 exec 对象关联（WeakMap），并在检查时消费它；核对 proof、参数指纹和 policy owner。特定 workspace deletion 与 FS 参数也记录对应证明，并重新比对。不是每一种工具都使用完全相同的 proof 机制，不能概括成所有工具都有通用加密凭证。

后面的同一 guard 还检查远程 Session 是否具有适用的授权：

[approval-guard.mjs · L132–L139](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L132-L139)

```javascript
    const parent = state.sessionContexts.get(sessionId);
    if (exec.name === 'send_message' && parent?.traceId && parent.remoteRequestId === null
      && parent.remoteAllowedAgentIds === null) localRelays.set(exec, parent);
    if (Array.isArray(bound?.remoteAllowedAgentIds)
      && (remoteToolDenied(bound, exec.name, exec.arguments, state.remoteBrowserInApp) || !bound.remoteRequestId || !state.bridgeUrl)) {
      return 'This tool requires a locally authorized session.';
    }
  });
```

这个设计旨在缩小 TOCTOU（Time Of Check To Time Of Use）窗口：做决策时的输入和状态，必须与真正执行时的适用输入和状态一致。

<figure class="hx"><figcaption>审批与执行之间的状态变化</figcaption><div class="hx-map"><div><span>T1：模型提出操作<small>记录当前调用及相关策略</small></span></div><div><span>T2：用户等待和决定<small>可能发生配置、会话、参数变化</small></span></div><div><span class="hx-custom">T3：最终 guard<small>必要的 proof、参数、policy owner、远程授权再检查</small></span></div><div><span>一致并通过全部适用规则<small>执行</small></span><span>不一致或边界禁止<small>拒绝并重新决策</small></span></div></div></figure>

<figure class="hx"><figcaption>为什么用户同意了也可能无法执行</figcaption><section data-scenarios="[[&quot;调用保持不变&quot;,[&quot;请求｜敏感操作与当前 Session 关联。&quot;,&quot;评价｜ask，记录必要的 proof。&quot;,&quot;用户同意｜原请求恢复。&quot;,&quot;复核｜proof 和当前上下文匹配，消费一次性 proof。&quot;,&quot;结果｜通过其余检查后执行。&quot;]],[&quot;文件参数发生变化&quot;,[&quot;请求｜特定文件操作记录参数证明。&quot;,&quot;审批等待｜此时参数与已记录内容出现差异。&quot;,&quot;用户同意｜同意的是原来请求。&quot;,&quot;最终 guard｜比对预期参数失败。&quot;,&quot;拒绝｜必须针对新请求重新评估。&quot;]],[&quot;Web Access 硬规则&quot;,[&quot;请求｜模型提出 web_fetch。&quot;,&quot;审批｜某个上游提供者可能允许。&quot;,&quot;最终 guard｜核对 web access policy 与受限主机。&quot;,&quot;拒绝｜若违反策略，允许决定不能覆盖此硬规则。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 为什么用户同意了也可能无法执行</b><div class="hx-buttons"><button type="button">调用保持不变</button><button type="button">文件参数发生变化</button><button type="button">Web Access 硬规则</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

需要明确：这些具体 guard 降低了相关路径的竞态与越界风险，不意味着静态阅读能证明整个系统不存在安全漏洞。尤其宿主原生工具的实现、OS 文件权限、网络访问隔离等仍是额外防线。

---

## 十七、把前面连起来：从表格任务到 Tool Result

用一个日常任务串联前面所有模块。用户上传工作簿，希望 Agent 分析并汇总到同一工作区的另一份文件。

<figure class="hx"><figcaption>一个完整的 Agent 工具治理闭环</figcaption><div class="hx-map"><div><span>Renderer<small>用户提出表格处理任务</small></span></div><div><span class="hx-custom">Host Adapter<small>从附件/Skill 识别 Excel capability；绑定 Session</small></span></div><div><span class="hx-custom">Disclosure<small>在 Agent Context 上重算 mask，披露相关已注册的工具</small></span></div><div><span>DSH LLM Adapter<small>将当前工具 Schema 发送给模型</small></span></div><div><span>Tool Call<small>具体工具与参数</small></span></div><div><span class="hx-custom">Approval Guard<small>请求 Main 评估；必要时通过 DSH 审批事件询问用户</small></span></div><div><span class="hx-custom">最终执行 guards<small>校验许可是否仍然适用</small></span></div><div><span>DSH / Host Tools / MCP<small>执行当前具体操作</small></span></div><div><span>Tool Result → Session → Agent Loop → 下一轮模型请求</span></div></div></figure>

这里我们不假定具体 Excel MCP 操作一律自动允许或一律需要弹窗。它是否可用取决于挂载、过滤、远程 scope、产品规则、原生执行规则和实际参数；写工作区内的文件也不意味着每一种工具调用都自动通过。

<figure class="hx"><figcaption>跨越从工具披露到执行的完整链路</figcaption><section data-scenarios="[[&quot;Excel 分析&quot;,[&quot;工具已注册｜基础和 Excel 组在候选集合中。&quot;,&quot;触发披露｜附件 / Skill / 解锁工具启用本会话 Excel 能力。&quot;,&quot;生成调用｜模型读取已披露工具 Schema，提交具体操作。&quot;,&quot;审批评估｜Host 与 Harness 各自负责适用策略。&quot;,&quot;最终 guard｜策略和调用仍然有效。&quot;,&quot;结果｜示意执行成功，将结果反馈 Agent Loop。&quot;]],[&quot;模型命名一个隐藏的组&quot;,[&quot;新会话｜没有 Excel capability。&quot;,&quot;直接 Tool Call｜模型报出 Excel 工具名。&quot;,&quot;执行边界｜Disclosure guard 检查该 Agent 尚未解锁。&quot;,&quot;拒绝｜隐藏不是 UI 提示，直接命名也不能取得该能力。&quot;]],[&quot;已经披露但用户不允许&quot;,[&quot;模型可以看到相关工具｜并生成调用。&quot;,&quot;产品评估｜此次操作触发 ask。&quot;,&quot;等待用户｜尚未执行。&quot;,&quot;用户拒绝｜此次调用停止。&quot;,&quot;返回状态｜模型只能根据拒绝结果调整后续行为。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 跨越从工具披露到执行的完整链路</b><div class="hx-buttons"><button type="button">Excel 分析</button><button type="button">模型命名一个隐藏的组</button><button type="button">已经披露但用户不允许</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 十八、手写 Mini Tool Governance

如果只记住前面的文件名称，还没有真正掌握这种架构。现在把设计抽成一个可在 Node.js 直接运行的小程序，不依赖 DSH、Cordis、网络或 Electron。

和第二课的示例一样，我们保留真实的分层思想，但不复制整个源码实现。

- Registry 维护所有模拟工具，工具实现只返回示例结果。
- 每个 Session 有自己的 unlocked、preset、MCP deny、revision。
- Disclosure 维护当前工具视图；直接调用也检查 restriction。
- Approval evaluator 返回 allow、deny 或 ask。在这个教学程序中将 DSH 的后续审批简化为局部 mock 策略，不模拟真实 OS 沙箱。
- ask 异步等待人工决定，审批后再次检查参数指纹与策略版本；用一次性调用令牌保证审批不被其他调用复用。
- 当用户取消时中止等待，并清理未决记录。

<figure class="hx"><figcaption>Mini Tool Governance 模块依赖</figcaption><div class="hx-map"><div><span>Mock Registry<small>read / excel_read / excel_write / browser_lookup / mcp_export</small></span></div><div><span class="hx-custom">Session State<small>unlocked Set、preset、deny Set、revision</small></span></div><div><span class="hx-custom">Disclosure<small>visible() + invocation check</small></span><span class="hx-custom">Approval<small>evaluate() + pending decision</small></span></div><div><span class="hx-custom">Final Guard<small>revision、arguments、callId、abort</small></span></div><div><span>Mock Executor<small>只记录调用并返回模拟结果</small></span></div></div></figure>

创建 `mini-tool-governance.mjs` 文件，并复制下面完整代码。使用 Node.js 20+ 运行即可，不需要 npm install；所有测试都使用内存模拟工具，不读取、修改或发送真实用户数据。

```javascript
import assert from 'node:assert/strict';

// All executors below are mock functions; no actual tool, file or network calls.
const registry = new Map([
  ['read', { group: null, write: false }],
  ['excel_read', { group: 'excel', write: false }],
  ['excel_write', { group: 'excel', write: true }],
  ['browser_lookup', { group: 'browser', write: false }],
  ['mcp_export', { group: null, write: true }],
  ['private_terminal', { group: null, write: false, hardDeny: true }],
]);
const groups = new Set(['excel', 'browser', 'ppt']);
const skillGroups = new Map([['xlsx', 'excel'], ['browser-skill', 'browser']]);
const presets = new Set(['read-only', 'workspace-write', 'full-access']);

class Governance {
  sessions = new Map();
  pending = new Map();
  active = new Map();
  results = [];
  nextId = 0;

  createSession(id, preset = 'workspace-write', admitted = []) {
    if (!presets.has(preset) || this.sessions.has(id)) throw Error('invalid session');
    const s = { unlocked: new Set(admitted.filter(g => groups.has(g))),
      deny: new Set(), preset, revision: 0 };
    this.sessions.set(id, s);
    return s;
  }

  session(id) {
    const s = this.sessions.get(id);
    if (!s) throw Error('session missing');
    return s;
  }

  // The registry is the source of candidate names, not the previous visible list.
  visible(id) {
    const s = this.session(id);
    const names = [...registry.keys()].filter(name => !this.block(s, name));
    const mounted = [...registry.keys()].some(name => {
      const tool = registry.get(name);
      return tool.group && !tool.hardDeny && !s.deny.has(name);
    });
    return mounted ? [...names, 'lobster_enable_tools'] : names;
  }

  block(s, name) {
    const tool = registry.get(name);
    if (!tool) return 'tool missing';
    if (tool.hardDeny) return 'hard guard';
    if (s.deny.has(name)) return 'MCP/tool filter';
    if (tool.group && !s.unlocked.has(tool.group)) return 'capability locked';
    return null;
  }

  unlock(id, requested) {
    const s = this.session(id);
    const enabled = {};
    const unavailable = [];
    for (const g of new Set(requested.filter(v => typeof v === 'string')
      .map(v => v.trim().toLowerCase()).filter(v => groups.has(v)))) {
      if (!s.unlocked.has(g)) {
        s.unlocked.add(g);
        s.revision++;
      }
      const names = [...registry.keys()].filter(name =>
        registry.get(name).group === g && !this.block(s, name));
      if (names.length) enabled[g] = names;
      else unavailable.push(g);
    }
    return { enabled, unavailable };
  }

  skillResult(id, skill, ok) {
    const group = skillGroups.get(skill);
    if (ok && group) this.unlock(id, [group]);
  }

  setFilter(id, deny) {
    const s = this.session(id);
    s.deny = new Set(deny);
    s.revision++;
  }

  setPreset(id, preset) {
    if (!presets.has(preset)) throw Error('unknown preset');
    const s = this.session(id);
    if (s.preset !== preset) {
      s.preset = preset;
      s.revision++;
    }
  }

  evaluate(s, name) {
    const reason = this.block(s, name);
    if (reason) return { kind: 'deny', reason };
    const tool = registry.get(name);
    if (!tool.write) return { kind: 'allow' };
    if (s.preset === 'read-only') return { kind: 'deny', reason: 'read-only' };
    if (s.preset === 'full-access') return { kind: 'allow' };
    return { kind: 'ask' }; // teaching policy: all mock writes ask in workspace-write
  }

  // A decision applies only to an active request with that callId.
  answer(callId, allow) {
    const pending = this.pending.get(callId);
    if (!pending) return false;
    pending.finish(allow ? 'allow' : 'deny');
    return true;
  }

  waitForDecision(callId, signal) {
    return new Promise(resolve => {
      const finish = decision => {
        if (!this.pending.delete(callId)) return;
        signal.removeEventListener('abort', onAbort);
        resolve(decision);
      };
      const onAbort = () => finish('cancel');
      this.pending.set(callId, { finish });
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  }

  async invoke(id, name, args, callerSignal) {
    const s = this.session(id);
    const callId = ++this.nextId;
    const controller = new AbortController();
    const signal = controller.signal;
    const relayAbort = () => controller.abort();
    callerSignal?.addEventListener('abort', relayAbort, { once: true });
    if (callerSignal?.aborted) controller.abort();
    this.active.set(callId, { id, controller });

    const stop = reason => ({ ok: false, callId, reason });
    try {
      if (signal.aborted) return stop('cancelled');
      const decision = this.evaluate(s, name);
      if (decision.kind === 'deny') return stop(decision.reason);

      const revision = s.revision;
      // This is a toy JSON-only snapshot, not a cryptographic proof.
      const fingerprint = JSON.stringify(args);
      let permit = decision.kind === 'allow' ? callId : null; // never global
      if (decision.kind === 'ask') {
        const answer = await this.waitForDecision(callId, signal);
        if (answer !== 'allow') return stop(answer === 'cancel' ? 'cancelled' : 'user denied');
        permit = callId; // only after a matching pending request returned allow
      }

      // Final invocation boundary: check after await, immediately before mock execution.
      if (signal.aborted) return stop('cancelled');
      if (this.sessions.get(id) !== s || revision !== s.revision) return stop('policy changed');
      if (fingerprint !== JSON.stringify(args)) return stop('arguments changed');
      const blocked = this.block(s, name);
      if (blocked) return stop(blocked);
      if (permit !== callId) return stop('approval missing');
      permit = null; // consumed by this invocation
      const result = { ok: true, id, callId, tool: name, args: JSON.parse(fingerprint) };
      this.results.push(result); // mock execution only
      return result;
    } finally {
      callerSignal?.removeEventListener('abort', relayAbort);
      this.pending.delete(callId);
      this.active.delete(callId);
    }
  }

  disposeSession(id) {
    this.sessions.delete(id);
    for (const call of this.active.values()) {
      if (call.id === id) call.controller.abort();
    }
  }
}

// Integration-style unit checks for disclosure AND approval.
const g = new Governance();
let count = 0;
function passed(label) { count++; console.log('PASS ' + label); }
const lastPending = () => [...g.pending.keys()].at(-1);
g.createSession('A');
g.createSession('B');

assert.deepEqual(g.visible('A'), ['read', 'mcp_export', 'lobster_enable_tools']);
assert.equal((await g.invoke('A', 'excel_read', {})).reason, 'capability locked');
passed('registered-but-hidden tool / direct call refused');

const enabled = g.unlock('A', ['EXCEL', 'excel', 'ppt', 'invalid']);
assert.deepEqual(enabled.enabled.excel, ['excel_read', 'excel_write']);
assert.deepEqual(enabled.unavailable, ['ppt']);
assert(g.visible('A').includes('excel_write'));
assert(!g.visible('B').includes('excel_write'));
passed('on-demand disclosure and session isolation');

g.skillResult('B', 'xlsx', false);
assert(!g.visible('B').includes('excel_read'));
g.skillResult('B', 'xlsx', true);
assert(g.visible('B').includes('excel_read'));
passed('only successful skill loads unlock tools');

g.createSession('restored', 'read-only', ['browser']);
assert(g.visible('restored').includes('browser_lookup'));
assert(!g.visible('restored').includes('excel_read'));
passed('pre-unlocked groups restore session view');

g.setFilter('A', ['mcp_export', 'excel_write']);
g.unlock('A', ['excel']);
assert(!g.visible('A').includes('excel_write'));
assert.equal((await g.invoke('A', 'mcp_export', {})).reason, 'MCP/tool filter');
assert.equal((await g.invoke('A', 'excel_write', {})).reason, 'MCP/tool filter');
passed('deny masks survive unlock and direct calls');
g.setFilter('A', []);

g.setPreset('A', 'read-only');
assert(g.visible('A').includes('excel_write')); // disclosed is NOT authorized
assert.equal((await g.invoke('A', 'excel_write', {})).reason, 'read-only');
assert((await g.invoke('A', 'excel_read', {})).ok);
passed('disclosure and execution authority are separate');

g.setPreset('A', 'workspace-write');
const request = g.invoke('A', 'excel_write', { cell: 'A1', value: 1 });
const id = lastPending();
const before = g.results.length;
assert(g.pending.has(id));
assert.equal(g.results.length, before); // no mock write before approval
assert(g.answer(id, true));
assert((await request).ok);
assert.equal(g.results.length, before + 1);
assert(!g.answer(id, true));
passed('allow once, no early execution or approval replay');

const refused = g.invoke('A', 'excel_write', { cell: 'A2' });
assert(g.answer(lastPending(), false));
assert.equal((await refused).reason, 'user denied');
assert.equal(g.results.length, before + 1);
passed('user denial');

const params = { cell: 'A3', value: 1 };
const changed = g.invoke('A', 'excel_write', params);
params.value = 2; // simulate mutation during an approval wait
assert(g.answer(lastPending(), true));
assert.equal((await changed).reason, 'arguments changed');
passed('argument changes invalidate approval');

const stale = g.invoke('A', 'excel_write', { cell: 'A4' });
g.setPreset('A', 'read-only');
assert(g.answer(lastPending(), true));
assert.equal((await stale).reason, 'policy changed');
passed('permission changes invalidate approval');

g.setPreset('A', 'workspace-write');
const cancel = new AbortController();
const aborted = g.invoke('A', 'excel_write', {}, cancel.signal);
const cancelledId = lastPending();
cancel.abort();
assert.equal((await aborted).reason, 'cancelled');
assert(!g.answer(cancelledId, true));
passed('cancellation clears pending approval');

const disposed = g.invoke('B', 'excel_write', {});
g.disposeSession('B');
assert.equal((await disposed).reason, 'cancelled');
assert.equal(g.pending.size, 0);
assert.equal(g.active.size, 0);
passed('session disposal cancels active approval');

g.setPreset('A', 'full-access');
assert.equal((await g.invoke('A', 'private_terminal', {})).reason, 'hard guard');
assert((await g.invoke('A', 'excel_write', { cell: 'A5' })).ok);
passed('full-access does not override hard deny');
assert.equal(count, 13);
console.log('All 13 governance checks passed.');
```

运行：

```bash
node mini-tool-governance.mjs
```

本课实战的预期输出（并已在 Node 环境中验证）：

```text
PASS registered-but-hidden tool / direct call refused
PASS on-demand disclosure and session isolation
PASS only successful skill loads unlock tools
PASS pre-unlocked groups restore session view
PASS deny masks survive unlock and direct calls
PASS disclosure and execution authority are separate
PASS allow once, no early execution or approval replay
PASS user denial
PASS argument changes invalidate approval
PASS permission changes invalidate approval
PASS cancellation clears pending approval
PASS session disposal cancels active approval
PASS full-access does not override hard deny
All 13 governance checks passed.
```

### 核心代码如何映射到真实 LobsterAI

| 教学代码 | 真实原型 | 不同点 |
| --- | --- | --- |
| registry / visible | ctx.tools.names(agent).restrictable / restrict | 教学使用 Map，DSH 使用 Context 局部 mask |
| sessions.unlocked | tracked record / Host 绑定 | 教学没有 Session 持久化，仅传入已有组来模拟恢复 |
| unlock / skillResult | lobster_enable_tools / tools/result | 教学直接调用函数，真实系统注册 Tool 并监听事件 |
| block / setFilter | tool-disclosure guard / MCP filters | 教学仅用准确名称的 Set，真实 MCP 支持更细粒度匹配 |
| evaluate | Main evaluateDshToolApproval | 教学所有 mock 写操作均 ask（WorkspaceWrite），并非真实产品策略 |
| waitForDecision / answer | DSH approval/request / Host pendingInteractions | 教学通过 Promise 在单个进程中模拟，不实现真实 Bridge 与远程确认协议 |
| revision / fingerprint / permit | preflightPolicy、特殊参数证明及最终 guard | 教学用保守的版本比较与 JSON 字符串、局部许可，不是通用安全凭证 |
| disposeSession | Agent disposed / Context effect / AbortSignal | 教学中止内存等待，不涉及真实进程、文件与外部服务 |

其中最关键的一行不是注册 Excel，而是 `const decision = this.evaluate(s, name)` 后可能发生的 `await`。在它返回之前不能执行副作用；在它返回之后要重新确认旧决定仍适用。

特别注意：这里假定输入是可 JSON 序列化的普通数据。完整生产系统还需处理 Schema 验证、可信的调用身份、实际 OS / 网络权限、原生服务自身的验证、审批协议持久性、跨进程状态和更严格的参数绑定。不要把这个教学类直接当作处理不可信代码的生产级沙箱。

---

## 十九、动手练习：把它扩展成自己的工具治理层

这些是可继续改造实战源码的工程练习，而不是随堂选择题。

### 练习 A：增加一个工具组

加入一个新的 Mock Image Tool，使它在普通会话中隐藏。添加一个对应的 Skill 触发器，并编写测试验证：未解锁直接调用拒绝、A 启用后可见、B 的视图不变、没有安装的 capability 返回 unavailable。不要修改已有工具的执行器。

### 练习 B：支持 include + exclude

将当前 `deny Set` 换成每个模拟 MCP server 的配置，先 include，再 exclude。分别测试完整 public name 和 suffix；检查一个工具虽然曾被披露，但用户热更新 filter 后直接命名仍被拒绝。比较上面真实 `isPublicMcpToolAllowed` 的判断顺序。

### 练习 C：验证并发审批的归属

并行发起两次 mock write，不复用 callId；将第一个请求拒绝、第二个同意，再验证只有第二个结果进入 results。随后发起一个请求，dispose 它所属 Session，确保待决调用全部结束而其他 Session 不受影响。任务是为原有示例增加断言，不是实际写文件。

---

## 二十、建议按这个路径阅读真实源码

直接从文件搜索入手，避免第一次就跟完 Electron UI 的所有逻辑。下面链接均指向本课固定版本。

| 推荐顺序 | 源码入口 | 阅读重点 |
| --- | --- | --- |
| 1 | [cordis.patch.yml](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L260-L270) | 如何把治理插件加入 Bundle |
| 2 | [tool-disclosure-helpers.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure-helpers.mjs#L19-L195) | 组定义、名称匹配、恢复与 denyList |
| 3 | [tool-disclosure.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L72-L235) | 记录、初始解锁、reconcile、Cordis restriction |
| 4 | [tool-disclosure.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs#L277-L457) | 解锁工具、执行 guard、Skill 事件与生命周期 |
| 5 | [mcp-tool-filter-helpers.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/mcp-tool-filter-helpers.mjs#L210-L299) | include/exclude 及 server 归属 |
| 6 | [dshRuntimeAdapter.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L662-L720) | Host 根据产品输入预解锁能力 |
| 7 | [approval-guard.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L35-L245) | 前置 waterfall、最终 guard 和反向 HTTP 评估 |
| 8 | [dshHostManager.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1924-L1985) | Host 接收审批评估请求，核对 preset 与 callId |
| 9 | [dshHostBridgeWiring.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L111-L306) | 产品审批 evaluator 与决策优先级 |
| 10 | [dshRuntimeAdapter.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3772-L3880) | DSH waterfall 与待决交互映射 |
| 11 | [dshHostBridgeWiring.test.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.test.ts#L42-L183) | 上游纯策略测试：安装、规则保存、插件确认、权限预设、Office GUI 限制 |

在本地源码目录可使用以下搜索命令（安装 ripgrep 后）。这些命令只读搜索源码：

```bash
rg -n 'PROGRESSIVE_TOOL_GROUPS|resolveCapabilityForToolName|computeCombinedDeniedTools' dsh-bundles
rg -n 'reconcileAgent|lobster_enable_tools|ctx\.tools\.restrict|ctx\.tools\.guard' dsh-bundles/lobsterai-host
rg -n 'tools/pre-execute|approval-evaluate|evaluateDshToolApproval' dsh-bundles src/main
rg -n 'permissionPreset|handleHostWaterfall|approval/request|pendingInteractions' src/main/libs/agentEngine/dshRuntimeAdapter.ts
```

上游 `dshHostBridgeWiring.test.ts` 使用参数化请求和 Mock allow rules 去测试纯 evaluator：敏感 Plugin 需要本地交互、destructive 分支优先、旧 executionMode=auto 不能覆盖 preset 策略、全权限仍会拒绝禁止的 Office GUI。这样把策略判断从 Electron 和真实工具执行中分离出来，测试更容易、成本更低。上述实战及网页交互是本课新增的教学模拟；不是在桌面端真实跑完整产品的集成测试。

---

## 二十一、第三课总结：发现能力与执行权必须分开

三节课到这里形成了一个很实用的产品开发过程：第一课先把 Harness 变成自己的产品骨架；第二课让它接入自己的模型和原生能力；第三课在工具数量增长之后，让 Agent 只看到有用的能力，对每次具体执行建立可控的边界。

| 我们想解决的问题 | LobsterAI 的设计 |
| --- | --- |
| 工具太多，影响模型上下文 | Progressive Tool Disclosure，按能力组披露 |
| 多个 Agent 对工具的需求不同 | 每个 Agent 的 record 和 Cordis Context restriction |
| 用户不希望某个 MCP 工具出现 | include-then-exclude，最终 guard 使用相同的过滤策略 |
| 模型猜出隐藏工具名 | 执行边界继续校验，不只依靠 Schema |
| 某次调用是否要询问用户 | tools/pre-execute waterfall + Host evaluator |
| 审批成功之后进入什么流程 | 适用的原生审批、最终 guard、再执行工具 |
| 等待审批时权限或者参数变了 | 针对适用路径重新核对 owner、preset、参数证明 |
| 用户停止 Agent 或卸载插件 | AbortSignal、pending cleanup、disposer |

请记住本课最重要的三句话：

1. **注册了不表示可见。**
2. **解锁了不表示授权。**
3. **审批允许不表示可以跳过最终执行检查。**

这正是深度定制 Harness，而不是单纯堆叠越来越多 Tool 的意义。

## 下一课：Multi-Agent 与 Persona Scope

严格按照六课计划，第四课的核心问题是：**如何让多个 Agent 独立工作并相互协作？** 我们将继续研究 Agent spec 与 persona、父子 Agent、Session 归属、Agent Scope 和协作消息，进一步理解第三课中工具能力与会话权限在多 Agent 场景中的关系。第五课再学习 Memory、Session、Compaction；第六课才进入 Scheduler、IM 与 Remote Control。
