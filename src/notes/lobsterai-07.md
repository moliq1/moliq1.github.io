---
title: "Memory、Session、Compaction"
date: "2026-12-24"
description: "跟踪一次跨天的代码审查，从原生会话绑定、事件同步、项目记忆检索，到上下文预算、工具配对、分块摘要、溢出重试与空闲回收。"
series: agent
topic: lobsterai-practice
lesson: 5
subtitle: "Long-Running Agents, Session Recovery & Context Compaction"
tags: [LobsterAI, DeepSeek Harness, Cordis, Memory, Session, Compaction]
draft: false
---

**[本课实战源码](https://github.com/moliq1/MoliDSH/tree/main/LobsterAI/lesson-05/)** · [mini-session-memory.mjs](https://github.com/moliq1/MoliDSH/blob/main/LobsterAI/lesson-05/mini-session-memory.mjs)

[第四课](/notes/lobsterai-06/)里，主 Agent 把代码审查交给了开发专家。专家读了几十个文件，运行了测试，还剩一个失败用例。你合上电脑。第二天打开原来的对话，只输入两个字，“继续”。

开发专家要从哪里知道昨天测到了哪一步？如果换一个新会话，它还记得这个仓库用 pnpm 吗？如果昨天的日志已经占满了模型窗口，连“继续”都放不进去，又怎么办？

**第五课的核心问题是，如何管理长期运行的 Agent？**

本课会沿着一条实际任务线，分别追踪三种信息的去向。

- “这个项目统一用 pnpm”是一条可跨会话复用的项目约定。
- “昨天执行了哪条命令，输出了什么”是一段有顺序的会话历史。
- “只剩 retry.test.ts 失败，下一步检查超时断言”是继续工作需要的上下文。

沿用前四课的 [LobsterAI 固定源码快照 87c83fba5bd7](https://github.com/netease-youdao/lobsterai/tree/87c83fba5bd7ee2711b323f5580934651270f7dc)。每段源码都链接到对应行号。图中项目名、序号、摘要和交互轨迹均为教学示例。文末提供一份可以直接运行的 Node.js 实验。

---

## 一、先把“记住了”拆开看

如果自己写过 Agent Loop，很容易把所有历史放进一个 messages 数组。最初这样写就能工作。

```javascript
const messages = []
async function chat(text) {
  messages.push({ role: "user", content: text })
  const answer = await model.generate(messages)
  messages.push({ role: "assistant", content: answer })
  return answer
}
```

关掉进程，数组消失。把它存成 JSON 能解决重启问题，但下一次仍然要发送所有日志。如果每十轮清空一次，上一轮刚刚查明的失败原因也跟着消失。再把所有历史跨项目共享，另一个使用 npm 的仓库就可能收到错误指令。

<figure class="hx"><figcaption>先区分信息的寿命，再决定它该放在哪里</figcaption><div class="hx-map"><div><span>用户输入<small>继续修昨天的失败用例</small></span></div><div><span>Session<small>记录发生过什么</small></span><span>Memory<small>保存可复用的事实</small></span></div><div><span class="hx-custom">Surface<small>这次沿用哪些历史节点</small></span><span>Persona<small>本轮适用哪些约定</small></span></div><div><span>模型请求<small>系统提示、历史、工具与新输入</small></span></div><div><span>Compaction<small>历史太长时重写可见部分</small></span></div></div></figure>

| 操作 | 同一会话的历史 | 适用的项目记忆 | 活跃运行实例 |
| --- | --- | --- | --- |
| 在原对话继续 | 按绑定恢复 | 可重新加载 | 可复用或恢复 |
| 同项目新建对话 | 从新会话开始 | 仍可能检索到 | 可重新创建 |
| 在另一项目新建对话 | 从新会话开始 | 原项目专属块应被过滤 | 依新绑定运行 |
| 压缩旧历史 | 当前可见节点发生变化 | 无需写入记忆文件 | 可以继续运行 |
| 回收空闲实例 | 回收动作本身不删除历史 | 文件仍保留 | 释放 |

<figure class="hx"><figcaption>同一句“继续”，为什么会有不同结果</figcaption><section data-scenarios="[[&quot;原对话&quot;,[&quot;定位｜本地对话 C1 关联原生 S1&quot;,&quot;恢复｜S1 当前可见历史包含失败用例&quot;,&quot;继续｜从断言开始排查&quot;]],[&quot;新对话&quot;,[&quot;定位｜同仓库新建 S2&quot;,&quot;命中｜项目记忆给出 pnpm&quot;,&quot;缺口｜缺少 S1 的失败日志，需要重新定位&quot;]],[&quot;新项目&quot;,[&quot;定位｜在 B 仓库打开 S3&quot;,&quot;过滤｜A 的项目键不匹配&quot;,&quot;行动｜读取 B 的项目配置再确定包管理器&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 同一句“继续”，为什么会有不同结果</b><div class="hx-buttons"><button type="button">原对话</button><button type="button">新对话</button><button type="button">新项目</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 二、点开旧对话，究竟恢复了哪个 Session

[第一课](/notes/lobsterai-02/)讲过 Electron 宿主与 DSH 运行时的分工。这里正好能看到分工带来的一个问题。界面上点中的会话 ID 属于产品，运行时读取历史要用自己的 ID。

[dshRuntimeAdapter.ts · L4235–L4242](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4235-L4242)

```typescript
      // Scheduled runs share a local transcript, but each trigger starts with an empty model context.
      const existingDshSessionId = isolatedScheduledRun ? null : this.resolveExistingDshSessionId(sessionId);
      let dshSessionId = existingDshSessionId;
      let lazyBridgePrefix = '';
      if (!dshSessionId) {
        const previousClaudeSessionId = session.claudeSessionId;
        const staged = pendingModelBinding(this.store.remote, sessionId, previousClaudeSessionId);
        const requestedAgentPreset = session.dshAgentPreset?.trim();
```

读第一行条件分支。普通续聊优先查已有的原生 ID。隔离的定时运行可以共享本地展示记录，每次触发仍从空的模型上下文开始。这个例外到第六课再展开。

[dshRuntimeAdapter.ts · L4243–L4249](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4243-L4249)

```typescript
        const nativeId = staged.read() ?? (await client.createSession({
          cwd: params.workspaceRoot || session.cwd,
          ...(requestedAgentPreset && requestedAgentPreset !== DEFAULT_DSH_AGENT_PRESET_ID
            ? { agentPreset: requestedAgentPreset }
            : {}),
        })).sessionId;
        if (abortController.signal.aborted) return;
```

没有现成绑定时，先看是否已有暂存结果。只有暂存也为空才异步创建 Session。传入 cwd 是为了确定工作目录，agentPreset 则决定采用哪个预设。这里的 await 意味着用户可能在等待期间停止任务或改变历史。

[dshRuntimeAdapter.ts · L4250–L4256](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4250-L4256)

```typescript
        params.checkAccount?.();
        if (this.store.getSession(sessionId, 0)?.claudeSessionId !== previousClaudeSessionId) throw new Error('Original session history changed');
        dshSessionId = nativeId;
        this.store.runSessionTransaction(() => {
          this.store.updateSession(sessionId, { claudeSessionId: formatStoredDshSessionId(nativeId) });
          staged.clear(nativeId);
        });
```

所以返回时还要检查账号和历史。想象在创建 S2 期间，用户已经把 C1 切到了 S3。缺少这一行检查，迟到的 S2 就会把新选择覆盖掉。注意历史字段名 `claudeSessionId`，这里实际写入的是经过格式化的 DSH ID。只看列名很容易误判运行引擎。

<figure class="hx"><figcaption>一次异步创建中的时间顺序</figcaption><div class="hx-map"><div><span>C1<small>读取旧绑定</small></span></div><div><span>已有 S1<small>普通续聊</small></span><span class="hx-custom">无可用 ID<small>暂存结果或创建</small></span></div><div><span>等待返回<small>期间用户可能切换历史</small></span></div><div><span>校验通过<small>事务更新</small></span><span>历史变化<small>停止此次绑定</small></span></div></div></figure>

[dshRuntimeAdapter.ts · L4397–L4408](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4397-L4408)

```typescript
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
```

原生 ID 解决了“接着哪段历史工作”。绑定本轮上下文还要回答“以哪个产品 Agent 的身份、在哪个目录工作”。这里就接上了第四课的 Persona Scope。

[dshRuntimeAdapter.ts · L4611–L4620](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4611-L4620)

```typescript
      // Open `session/follow` stream BEFORE calling `session/prompt` so zero
      // live tokens or tool events are ever missed.
      const followStream = client.followSession<Record<string, unknown>>(
        {
          address: { kind: 'session', sessionId: dshSessionId },
          assistantStream: true,
          activate: true,
        },
        abortController.signal,
      );
```

再读 [dshRuntimeAdapter.ts · L4621–L4638](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4621-L4638)。注意订阅和发起请求的顺序。如果模型首段响应非常快，等请求结束后才开始监听就可能漏掉早期事件。

<figure class="hx"><figcaption>会话绑定的四条路径</figcaption><section data-scenarios="[[&quot;普通续聊&quot;,[&quot;读取｜C1 已有 S1&quot;,&quot;复用｜沿 S1 继续&quot;,&quot;绑定｜补上本轮工作区与身份&quot;]],[&quot;首次启动&quot;,[&quot;查找｜没有旧绑定&quot;,&quot;创建｜暂存为空，等待原生 ID&quot;,&quot;提交｜核对历史后写回 C1&quot;]],[&quot;历史被改&quot;,[&quot;发起｜等待创建 S2&quot;,&quot;并发｜C1 已改绑 S3&quot;,&quot;拦截｜历史校验失败，保留更新后的指向&quot;]],[&quot;隔离触发&quot;,[&quot;界面｜本地显示同一任务历次输出&quot;,&quot;入口｜跳过原生旧 ID 的复用&quot;,&quot;结果｜新一轮没有自动携带上次模型上下文&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 会话绑定的四条路径</b><div class="hx-buttons"><button type="button">普通续聊</button><button type="button">首次启动</button><button type="button">历史被改</button><button type="button">隔离触发</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 三、屏幕上的记录是怎样追上运行时的

假设 Agent 已经生成了 105 个事件，界面只同步到序号 99。重连后把整段回答再追加一遍，用户会看到重复消息。只取正在推送的新消息，又会跳过断线期间的内容。

[dshTypertClient.ts · L1172–L1189](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L1172-L1189)

```typescript
  getSessionEvents(
    session: string | DshSessionAddress,
    options: { throughSeq?: number; beforeSeq?: number; maxMessages?: number } = {},
  ): Promise<Record<string, unknown>> {
    return this.call('session/events', {
      request: {
        address: typeof session === 'string' ? { kind: 'session', sessionId: session } : session,
        ...options,
      },
    });
  }

  followSession<TFrame = Record<string, unknown>>(
    params: DshSessionFollowParams,
    signal?: AbortSignal,
  ): AsyncGenerator<TFrame, void, void> {
    return this.openStream<TFrame>('session/follow', { request: params }, signal);
  }
```

观察三种读法。[dshTypertClient.ts · L1159–L1171](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L1159-L1171) 中的 Projection 适合拿状态快照，Events 适合回查一段历史，followSession 可以边执行边消费。这里的异步生成器允许调用方用 `for await` 按到达顺序处理事件。

[localDshSessionBindingStore.ts · L97–L110](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/localDshSessionBindingStore.ts#L97-L110)

```typescript
export function ensureLocalDshSessionBindingsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_dsh_session_bindings (
      cowork_session_id TEXT PRIMARY KEY,
      dsh_session_id TEXT NOT NULL UNIQUE,
      synced_seq INTEGER NOT NULL DEFAULT -1,
      title_seq INTEGER NOT NULL DEFAULT -1,
      origin TEXT NOT NULL DEFAULT 'desktop',
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (cowork_session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_local_dsh_bindings_dsh_id
      ON local_dsh_session_bindings(dsh_session_id);
  `);
```

在外部会话同步链路里，绑定表还记录了同步进度。`synced_seq` 从 -1 开始，所以序号 0 也能被处理。标题有自己的进度，不能拿标题更新判断正文是否已经同步。

[localDshSessionBindingStore.ts · L204–L215](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/localDshSessionBindingStore.ts#L204-L215)

```typescript
  advanceSyncedSeq(dshSessionId: string, seq: number): boolean {
    const normalized = normalizeDshSessionId(dshSessionId);
    if (!normalized || !Number.isInteger(seq) || seq < 0) return false;
    const result = this.db
      .prepare(
        `UPDATE local_dsh_session_bindings
         SET synced_seq = MAX(synced_seq, ?), updated_at = ?
         WHERE dsh_session_id = ?`,
      )
      .run(seq, Date.now(), normalized);
    return result.changes > 0;
  }
```

在同一个绑定上让游标单调推进，可以抵抗迟到的旧进度。换了原生会话后，两个序号空间失去可比性。结合 [localDshSessionBindingStore.ts · L160–L194](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/localDshSessionBindingStore.ts#L160-L194) 阅读重绑处理。

<figure class="hx"><figcaption>事件同步有两种方向</figcaption><div class="hx-map"><div><span>原生 S1<small>0 … 99、100、101、102、103、104</small></span></div><div><span class="hx-custom">已同步<small>到 99</small></span><span>待补齐<small>100 … 104</small></span></div><div><span>分页读取<small>固定本轮上界，向旧页回查</small></span></div><div><span>导入<small>跳过已同步事件，向新进度推进</small></span></div></div></figure>

[dshExternalSessionSync.ts · L819–L824](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshExternalSessionSync.ts#L819-L824)

```typescript
    const syncedSeq = binding?.syncedSeq ?? -1;

    const rawEvents = await this.fetchEventsAfterSeq(client, dshSessionId, syncedSeq);
    if (rawEvents.length === 0) return;

    // Re-check after async RPC in case LobsterAI took over or created the session concurrently.
```

[dshExternalSessionSync.ts · L1032–L1041](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshExternalSessionSync.ts#L1032-L1041)

```typescript
      if (typeof page.cursor === 'number' && throughSeq === undefined) {
        throughSeq = page.cursor;
      }
    }

    const merged = pages.reverse().flat();
    merged.sort((a, b) => (a.seq as number) - (b.seq as number));
    return merged;
  }
```

第一次返回的 cursor 给本轮分页确定了一个上界。翻第二页时即便产生了 105，也可以下一轮再追。`beforeSeq` 控制往前翻，`throughSeq` 控制翻的是哪一批，两者解决的问题不同。

[dshExternalSessionSync.ts · L863–L871](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshExternalSessionSync.ts#L863-L871)

```typescript

    for (const item of translatedEvents) {
      if (item.seq <= syncedSeq) continue;

      if (item.kind === 'title') {
        latestTitle = item;
        continue;
      }
      if (item.kind === 'turnStart' || item.kind === 'turnEnd') {
```

[dshExternalSessionSync.ts · L888–L895](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshExternalSessionSync.ts#L888-L895)

```typescript
    }

    if (maxObservedSeq > syncedSeq) {
      this.bindingStore.advanceSyncedSeq(dshSessionId, maxObservedSeq);
    }

    if (latestTitle) {
      const isInheritedForkTitle = this.isInheritedForkTitleEvent(
```

把过滤和推进放在一起看。序号衡量的是事件进度，一条屏幕消息可能由多个事件组成。这几行也不足以保证跨崩溃的“恰好一次”写入。若写消息后、写游标前进程退出，还要看目标端是否能按稳定标识去重。

<figure class="hx"><figcaption>断线、分页与重放</figcaption><section data-scenarios="[[&quot;首次同步&quot;,[&quot;初值｜游标为 -1&quot;,&quot;首条｜0 大于 -1，进入处理&quot;,&quot;推进｜记录已观察到的新进度&quot;]],[&quot;重复页&quot;,[&quot;本地｜已到 99&quot;,&quot;收到｜98、99、100&quot;,&quot;过滤｜仅 100 跨过旧游标&quot;]],[&quot;翻页中有新事件&quot;,[&quot;首屏｜固定上界 104&quot;,&quot;并发｜105 在翻页时到达&quot;,&quot;续查｜本轮先补齐到 104，后续再追 105&quot;]],[&quot;改绑&quot;,[&quot;旧会话｜S1 已到 104&quot;,&quot;新会话｜S2 首条为 0&quot;,&quot;关键｜不能拿 S1 的 104 去过滤 S2&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 断线、分页与重放</b><div class="hx-buttons"><button type="button">首次同步</button><button type="button">重复页</button><button type="button">翻页中有新事件</button><button type="button">改绑</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 四、为什么压缩过后，事件序号看起来倒退了

先看压缩引擎怎样把会话转换为模型消息。

[compaction-engine.mjs · L137–L144](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L137-L144)

```javascript
function deriveSurfaceMessages(session) {
  const messages = [];
  for (const seq of session.surface.nodes) {
    const derived = session.deriveEventMessage(session.eventAt(seq));
    if (derived !== null) messages.push(derived);
  }
  return messages;
}
```

关键在循环遍历的对象。它沿着 `session.surface.nodes` 逐个取事件，再尝试转换为消息。并非每个事件都产生一条模型消息。把 Surface 理解成“当前要读的事件编号清单”，就能看懂后面的范围选择。

<figure class="hx"><figcaption>一次示意性的检查点替换</figcaption><div class="hx-map"><div><span>事件追加顺序<small>0 → 1 → 2 → 3 → 4 → 5</small></span></div><div><span>旧 Surface<small>0 → 1 → 2 → 3 → 4 → 5</small></span></div><div><span class="hx-custom">新事件 6<small>概括 1、2、3</small></span></div><div><span>新 Surface<small>0 → 6 → 4 → 5</small></span></div></div></figure>

[compaction-helpers.mjs · L665–L669](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L665-L669)

```javascript
export function nodesInSurfaceRange(nodes, range) {
  const first = nodes.indexOf(range.start);
  const last = nodes.indexOf(range.end);
  return first < 0 || last < first ? [] : nodes.slice(first, last + 1);
}
```

在新清单 `[0, 6, 4, 5]` 中，从 6 读到 4 应该得到 `[6, 4]`。如果写成 `seq >= 6 && seq <= 4`，结果永远为空。把清单按数值排序也会犯错，模型会先看到最新追问，最后才看到前情摘要。

```javascript
const surface = [0, 6, 4, 5]
const range = surface.slice(surface.indexOf(6), surface.indexOf(4) + 1)
console.log(range) // [6, 4]
```

这也解释了为什么上一节的同步游标仍可按序号比较。同步器追踪新增事件，引擎在组织阅读顺序。两种顺序有各自的用途。这里讨论的是当前视图，底层日志能保留多久还取决于存储和清理策略。

<figure class="hx"><figcaption>亲手跟踪编号 6 的位置</figcaption><section data-scenarios="[[&quot;追加&quot;,[&quot;初始｜原始事件 0 到 5&quot;,&quot;生成｜概括 1 到 3，写出事件 6&quot;,&quot;事件流｜最新追加编号为 6&quot;]],[&quot;替换&quot;,[&quot;定位｜旧清单的第二到第四项&quot;,&quot;替换｜用摘要 6 覆盖这些位置&quot;,&quot;阅读｜依次读取 0、6、4、5&quot;]],[&quot;选区&quot;,[&quot;起点｜6 位于下标 1&quot;,&quot;终点｜4 位于下标 2&quot;,&quot;切片｜取下标 1 到 2，得到 6 和 4&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 亲手跟踪编号 6 的位置</b><div class="hx-buttons"><button type="button">追加</button><button type="button">替换</button><button type="button">选区</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 五、哪些信息值得带到下一个 Session

回到代码审查。今天跑了 17 次测试，其中 16 次输出完全相同。明天再启动专家，需要把 17 份日志全部塞进系统提示吗？

| 事实 | 建议去向 | 理由 |
| --- | --- | --- |
| 用户希望回答使用中文 | 全局偏好 | 不依赖仓库 |
| A 仓库只允许 pnpm | 项目长期记忆 | 换对话仍适用 |
| 今天复现了一次超时 | 项目日记 | 有时间背景，后续可能失效 |
| 某次完整 stderr | 工具事件或原始产物 | 排障时按需核实 |
| 下一步检查重试上限 | 当前任务摘要 | 任务完成后就可能过期 |

这是设计建议。真实调用里，写到哪里和对谁可见由两个参数分别决定。回忆[第二课](/notes/lobsterai-04/)的 Host Tools，模型提出保存请求，宿主负责具体的写入。

[dshHostBridgeWiring.ts · L649–L660](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L649-L660)

```typescript
  registerBuiltin(BUILTIN_MEMORY_TOOL_NAMES.Save, (req) => {
    if (!memoryEnabled()) {
      return {
        ok: false,
        disabled: true,
        text: 'Memory is currently disabled in settings; nothing was saved.',
      };
    }
    const rawContent = typeof req.args.content === 'string' ? req.args.content.trim() : '';
    if (!rawContent) {
      throw new Error('Memory content cannot be empty');
    }
```

关闭记忆会返回带有 disabled 的业务结果。空内容会抛错。应用判断“已经记住”时，至少要区分这两种结果与真正的成功返回。

[dshHostBridgeWiring.ts · L661–L668](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L661-L668)

```typescript
    const scope = req.args.scope === MemoryScope.Project ? MemoryScope.Project : MemoryScope.Global;
    const projectKey = scope === MemoryScope.Project
      ? resolvePrimaryProjectKey(req.workspaceDir)
      : null;
    const content = projectKey ? appendProjectTag(rawContent, projectKey) : rawContent;

    const target = req.args.target === 'daily' ? 'daily' : 'memory';
    if (target === 'daily') {
```

[dshHostBridgeWiring.ts · L669–L679](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L669-L679)

```typescript
      const dateStr = typeof req.args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.args.date)
        ? req.args.date
        : undefined;
      const dateObj = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date();
      const savedPath = memoryService.appendDailyNote(req.agentId, content, dateObj);
      return {
        ok: true,
        target: 'daily',
        scope,
        ...(projectKey ? { projectKey } : {}),
        path: savedPath,
```

[dshHostBridgeWiring.ts · L683–L691](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L683-L691)

```typescript
    const entry = memoryService.addMemory(req.agentId, content);
    return {
      ok: true,
      target: 'memory',
      scope,
      ...(projectKey ? { projectKey } : {}),
      entry,
      text: `Saved memory entry (${entry.id})`,
    };
```

<figure class="hx"><figcaption>一次保存要做两个选择</figcaption><div class="hx-map"><div><span>内容<small>A 仓库统一用 pnpm</small></span></div><div><span>scope = project<small>解析并附加项目标签</small></span><span>scope = global<small>无项目限定</small></span></div><div><span>target = memory<small>长期条目</small></span><span>target = daily<small>按日追加</small></span></div><div><span class="hx-custom">所属 Agent<small>由宿主请求上下文给出</small></span></div></div></figure>

```json
{
  "content": "本仓库用 pnpm test，保留 pnpm-lock.yaml。",
  "scope": "project",
  "target": "memory"
}
```

把 target 改为 daily，条目就会进入当天的笔记。保留 scope 为 project，它仍应带项目标签。全局在这里指没有项目限定，所属 Agent 的边界依然存在。

[lobsterMemoryService.ts · L670–L685](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L670-L685)

```typescript
  addMemory(agentId: string, text: string, section?: string): MemoryEntry {
    const bulletLines = serializeEntryLines(text);
    const { text: displayText } = extractBlockDisplayAndMetadata(bulletLines);
    if (!displayText) {
      throw new Error('Memory text must not be empty');
    }

    const safeId = sanitizeAgentId(agentId);
    const existing = this.readWorkspaceFile(safeId, WorkspaceFileName.Memory);
    const normalizedSection = section?.trim() || undefined;
    const baseId = memoryFingerprint(displayText);

    let nextContent: string;
    let resolvedSection = normalizedSection;

    if (!existing.trim()) {
```

看长期条目的去重逻辑。规范化文本和指纹可以识别一些重复写入，但“使用 pnpm”和“禁止使用 npm，请用 pnpm”措辞不同，不能指望指纹自动判断语义相同，更不能靠它消解相互矛盾的约定。

[lobsterMemoryService.ts · L899–L915](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L899-L915)

```typescript
  appendDailyNote(agentId: string, text: string, date: Date = new Date()): string {
    const trimmed = text.trim();
    if (!trimmed) throw new Error('Daily note text must not be empty');
    const safeId = sanitizeAgentId(agentId);
    const dir = this.ensureAgentWorkspace(safeId);
    const dateKey = formatDateYmd(date);
    const relPath = `${MEMORY_DAILY_DIR_NAME}/${dateKey}.md`;
    const filePath = path.join(dir, relPath);
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
    const nextContent = existing.trim()
      ? `${existing.replace(/\s+$/, '')}\n\n${trimmed}\n`
      : `# ${dateKey}\n\n${trimmed}\n`;
    fs.writeFileSync(filePath, nextContent, 'utf8');
    const stat = safeStatFile(filePath);
    this.indexSingleFile(safeId, relPath, nextContent, stat?.mtimeMs, stat?.size);
    return relPath;
  }
```

日记则走追加路径。重试一次保存和记录两次独立实验可能生成完全相同的文字。业务上要防重，就需要任务标识之类的额外依据。

<figure class="hx"><figcaption>改一个参数，追踪落盘结果</figcaption><section data-scenarios="[[&quot;长期约定&quot;,[&quot;输入｜project + memory&quot;,&quot;识别｜工作区解析出 A 的项目键&quot;,&quot;写入｜带标签进入该 Agent 的长期记忆&quot;]],[&quot;实验记录&quot;,[&quot;输入｜project + daily&quot;,&quot;识别｜同一个 A 键&quot;,&quot;追加｜写到按日命名的 Markdown 文件&quot;]],[&quot;关闭开关&quot;,[&quot;输入｜请求保存新规则&quot;,&quot;检查｜memoryEnabled 返回 false&quot;,&quot;返回｜disabled，不能向用户确认保存成功&quot;]],[&quot;缺少项目键&quot;,[&quot;输入｜请求 project 但目录缺失&quot;,&quot;分支｜projectKey 为空，内容未附加标签&quot;,&quot;检查｜核对返回字段，不能假定项目隔离已生效&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 改一个参数，追踪落盘结果</b><div class="hx-buttons"><button type="button">长期约定</button><button type="button">实验记录</button><button type="button">关闭开关</button><button type="button">缺少项目键</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 六、同一个仓库换了目录，记忆还能找到吗

如果直接把路径当作项目 ID，把仓库从电脑上的一个目录复制到另一个目录，记忆就可能失联。如果只取目录名，两个名叫 app 的仓库又可能互相干扰。

[projectMemoryScope.ts · L241–L259](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/projectMemoryScope.ts#L241-L259)

```typescript
export function resolveProjectMemoryKeys(cwd?: string | null): string[] {
  if (typeof cwd !== 'string' || !cwd.trim()) return [];
  const absCwd = path.resolve(cwd.trim());
  const realCwd = safeRealpath(absCwd);
  const keys = new Set<string>();

  const gitInfo = findGitRootAndOriginUrl(absCwd)
    ?? (realCwd && realCwd !== absCwd ? findGitRootAndOriginUrl(realCwd) : null);

  if (gitInfo) {
    if (gitInfo.originUrl) {
      const remoteKey = parseGitRemoteToProjectKey(gitInfo.originUrl);
      if (remoteKey) keys.add(remoteKey);
    }
    const gitRootKey = buildPathProjectKey(gitInfo.gitRoot);
    if (gitRootKey) keys.add(gitRootKey);
    const realGitRoot = safeRealpath(gitInfo.gitRoot);
    if (realGitRoot && realGitRoot !== gitInfo.gitRoot) {
      const realGitRootKey = buildPathProjectKey(realGitRoot);
```

[projectMemoryScope.ts · L260–L275](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/projectMemoryScope.ts#L260-L275)

```typescript
      if (realGitRootKey) keys.add(realGitRootKey);
    }
  }

  const cwdKey = buildPathProjectKey(absCwd);
  if (cwdKey) keys.add(cwdKey);
  if (realCwd && realCwd !== absCwd) {
    const realCwdKey = buildPathProjectKey(realCwd);
    if (realCwdKey) keys.add(realCwdKey);
  }

  return [...keys];
}

export function resolvePrimaryProjectKey(cwd?: string | null): string | null {
  return resolveProjectMemoryKeys(cwd)[0] ?? null;
```

顺着代码看候选键的次序。有可用的 Git 远端时优先使用规范化的远端标识，再考虑仓库根目录、当前目录和对应的真实路径。写入时选主键，读取时可检查多个候选。这让同一远端的两个检出目录有机会共享记忆。分支上的临时结论因此不宜直接写成整个项目的永久约定。

[projectMemoryScope.ts · L344–L361](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/projectMemoryScope.ts#L344-L361)

```typescript
export function appendProjectTag(text: string, projectKey: string): string {
  const normalizedKey = normalizeProjectKey(projectKey);
  if (!normalizedKey) return text;
  const existing = extractProjectKeys(text);
  if (existing.keys.includes(normalizedKey)) {
    return text;
  }
  const normalized = text.replace(/\r\n/g, '\n');
  const newlineIdx = normalized.indexOf('\n');
  const tag = `<!-- project: ${normalizedKey} -->`;
  if (newlineIdx < 0) {
    return `${normalized.trimEnd()} ${tag}`;
  }
  const firstLine = normalized.slice(0, newlineIdx).trimEnd();
  const rest = normalized.slice(newlineIdx);
  return `${firstLine} ${tag}${rest}`;
}
```

[projectMemoryScope.ts · L534–L544](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/projectMemoryScope.ts#L534-L544)

```typescript
export function isProjectBlockVisible(
  annotated: boolean,
  blockProjectKeys: readonly string[],
  activeKeySet: ReadonlySet<string>,
  globalOnly = false,
): boolean {
  if (!annotated) return true;
  if (globalOnly) return false;
  if (blockProjectKeys.length === 0 || activeKeySet.size === 0) return false;
  return blockProjectKeys.some((key) => activeKeySet.has(key));
}
```

<figure class="hx"><figcaption>示意键仅用于表达匹配关系</figcaption><div class="hx-map"><div><span>写入 A<small>候选为 remote-A、path-1</small></span></div><div><span class="hx-custom">保存<small>块上标记 remote-A</small></span></div><div><span>另一份检出<small>remote-A、path-2</small></span><span>其他仓库<small>remote-B、path-3</small></span></div><div><span>命中<small>至少一个键匹配</small></span><span>过滤<small>没有交集</small></span></div></div></figure>

一个值得停下来看的细节是 `projectKey ? appendProjectTag(...) : rawContent`。如果请求明确说 project，实际没解析到键，这个版本仍可能保存未标记的内容。再结合可见性函数，未标记的块可跨项目读取。排查时要检查实际返回的 projectKey 和文件标签。文末实验采用更严格的约定，缺少项目键就拒绝写入。

## 七、从文件到模型，为什么要有搜索和按行读取两步

假设专家有两年日记，每次请求都加载全部日记，刚开始对话可能就需要压缩。更实用的做法是先定位文件与行号，再读取附近原文。

[dshHostBridgeWiring.ts · L595–L610](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L595-L610)

```typescript
  registerBuiltin(BUILTIN_MEMORY_TOOL_NAMES.Search, (req) => {
    const query = typeof req.args.query === 'string' ? req.args.query : '';
    if (!memoryEnabled()) {
      return {
        query,
        hits: [],
        disabled: true,
        text: 'Memory is currently disabled in settings.',
      };
    }
    const limit = typeof req.args.limit === 'number' && req.args.limit > 0 ? req.args.limit : 8;
    const hits = memoryService.search(req.agentId, query, limit, {
      workspaceDir: req.workspaceDir,
      includeMainGlobal: true,
    });
    return {
```

[lobsterMemoryService.ts · L1363–L1377](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L1363-L1377)

```typescript
function collectIndexableFiles(workspaceDir: string): IndexableFileEntry[] {
  const files: IndexableFileEntry[] = [];
  for (const rootFile of [WorkspaceFileName.Memory, WorkspaceFileName.User]) {
    const absPath = path.join(workspaceDir, rootFile);
    const stat = safeStatFile(absPath);
    if (stat) {
      files.push({ relPath: rootFile, absPath, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  }
  const dailyDir = path.join(workspaceDir, MEMORY_DAILY_DIR_NAME);
  if (fs.existsSync(dailyDir)) {
    walkMarkdownFilesRecursive(dailyDir, MEMORY_DAILY_DIR_NAME, files);
  }
  return files;
}
```

文件是人能直接核对的记录。索引把内容切成可检索的片段，附上所属 Agent、相对路径、行号和项目键。[lobsterMemoryService.ts · L1168–L1210](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L1168-L1210) 展示了如何利用文件元数据检查索引是否需要更新。

[lobsterMemoryService.ts · L1007–L1017](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L1007-L1017)

```typescript
    const includeMainGlobal = options?.includeMainGlobal !== false && safeId !== 'main';
    const activeProjectKeys = resolveProjectMemoryKeys(options?.workspaceDir);

    const db = this.ensureIndexDb();
    this.syncAgentIndexIfStale(safeId);
    if (includeMainGlobal) {
      this.syncAgentIndexIfStale('main');
    }

    const clampedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const useFts = this.ftsTokenizer !== 'trigram' || Array.from(trimmed).length >= 3;
```

[lobsterMemoryService.ts · L1019–L1030](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L1019-L1030)

```typescript
    const ownConditions = ["project_keys = ''"];
    const scopeParams: string[] = [safeId];
    for (const key of activeProjectKeys) {
      ownConditions.push("INSTR(char(10) || project_keys || char(10), char(10) || ? || char(10)) > 0");
      scopeParams.push(key);
    }
    const ownClause = `(agent_id = ? AND (${ownConditions.join(' OR ')}))`;
    let visibilityClause = ownClause;
    if (includeMainGlobal) {
      visibilityClause = `(${ownClause} OR (agent_id = ? AND project_keys = '' AND rel_path IN (?, ?)))`;
      scopeParams.push('main', WorkspaceFileName.Memory, WorkspaceFileName.User);
    }
```

把 SQL 条件翻译成下面的表格。假设调用者是 dev，正在 A 项目，且打开了 includeMainGlobal。

| 来源 | 能否进入搜索候选 | 原因 |
| --- | --- | --- |
| dev 的无标签日记 | 可以 | 自己的无项目限定内容 |
| dev 的 A 条目 | 可以 | 项目键匹配 |
| dev 的 B 条目 | 不可以 | 项目键不匹配 |
| main 的无标签 USER.md | 可以 | 主助手共享偏好 |
| main 的 A 条目 | 不可以 | 共享分支只接受无标签内容 |
| main 的无标签日记 | 不可以 | 共享分支限制文件范围 |
| writer 的长期记忆 | 不可以 | 不在这次查询的身份范围 |

[lobsterMemoryService.ts · L1032–L1041](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L1032-L1041)

```typescript
    if (useFts) {
      const escaped = `"${trimmed.replace(/"/g, '""')}"`;
      try {
        const rows = db.prepare(`
          SELECT agent_id, rel_path, line_start, line_end, content, bm25(memory_chunks) AS score
          FROM memory_chunks
          WHERE (${visibilityClause}) AND memory_chunks MATCH ?
          ORDER BY score ASC
          LIMIT ?
        `).all(...scopeParams, escaped, clampedLimit) as Array<{
```

这里调用 SQLite 全文检索和 BM25，按分数升序取结果。在 trigram 分词模式下，“超时”只有两个字符，无法构成完整三字符片段，因此会走备用匹配。全文检索没有命中或发生异常时也要看下面的回退逻辑。

[lobsterMemoryService.ts · L1042–L1056](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L1042-L1056)

```typescript
          agent_id: string;
          rel_path: string;
          line_start: number;
          line_end: number;
          content: string;
          score: number;
        }>;
        if (rows.length > 0) {
          return rows.map((row) => ({
            agentId: row.agent_id,
            relPath: row.rel_path,
            lineStart: row.line_start,
            lineEnd: row.line_end,
            snippet: row.content,
            score: -row.score,
```

<figure class="hx"><figcaption>搜索和读取各自负责什么</figcaption><div class="hx-map"><div><span>Markdown<small>长期条目、用户偏好、日记</small></span></div><div><span>索引同步<small>文件变化 → 更新片段</small></span></div><div><span class="hx-custom">SQL 可见性<small>身份、项目键、主助手共享范围</small></span></div><div><span>FTS5<small>关键词排序</small></span><span>LIKE<small>短查询等回退</small></span></div><div><span>命中<small>相对路径与起止行号</small></span></div><div><span>按行读原文<small>再次检查读取范围</small></span></div></div></figure>

[dshHostBridgeWiring.ts · L624–L646](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L624-L646)

```typescript
  registerBuiltin(BUILTIN_MEMORY_TOOL_NAMES.Get, (req) => {
    const relPath = typeof req.args.path === 'string' ? req.args.path : WorkspaceFileName.Memory;
    if (!memoryEnabled()) {
      return { path: relPath, text: '', disabled: true };
    }
    const startLine = typeof req.args.startLine === 'number' ? req.args.startLine : 1;
    const endLine = typeof req.args.endLine === 'number' ? req.args.endLine : undefined;
    const lineCount = endLine !== undefined && endLine >= startLine ? endLine - startLine + 1 : 80;
    const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (normalizedRel.startsWith('global/')) {
      const globalFile = normalizedRel.slice('global/'.length);
      if (globalFile !== WorkspaceFileName.Memory && globalFile !== WorkspaceFileName.User) {
        throw new Error(`Refusing global memory read outside MEMORY.md/USER.md: ${relPath}`);
      }
      const text = memoryService.readMemorySnippet('main', globalFile, startLine, lineCount, {
        globalOnly: true,
      }) ?? '';
      return { path: relPath, text };
    }
    const text = memoryService.readMemorySnippet(req.agentId, relPath, startLine, lineCount, {
      workspaceDir: req.workspaceDir,
    }) ?? '';
    return { path: relPath, text };
```

[lobsterMemoryService.ts · L917–L932](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L917-L932)

```typescript
  readMemorySnippet(
    agentId: string,
    relPath: string,
    fromLine = 1,
    lineCount = 80,
    options?: ReadMemorySnippetOptions,
  ): string | null {
    const safeId = sanitizeAgentId(agentId);
    const workspaceDir = this.getAgentWorkspaceDir(safeId);
    const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const resolved = path.resolve(workspaceDir, normalizedRel);
    const relativeCheck = path.relative(workspaceDir, resolved);
    if (relativeCheck.startsWith('..') || path.isAbsolute(relativeCheck)) {
      throw new Error(
        `Refusing path outside agent workspace: ${relPath}. `
        + 'lobster_memory_get only reads relative paths inside the agent memory workspace (e.g. MEMORY.md, memory/YYYY-MM-DD.md, global/MEMORY.md); use the `read` tool for project files.',
```

[lobsterMemoryService.ts · L933–L952](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/memory/lobsterMemoryService.ts#L933-L952)

```typescript
      );
    }
    if (!fs.existsSync(resolved)) return null;
    const rawContent = fs.readFileSync(resolved, 'utf8');
    const startIdx = Math.max(0, Math.floor(fromLine) - 1);
    const count = Math.max(1, Math.floor(lineCount));

    if (options && (options.workspaceDir !== undefined || options.globalOnly === true)) {
      const activeProjectKeys = options.globalOnly ? [] : resolveProjectMemoryKeys(options.workspaceDir);
      const filteredLines = filterMarkdownLinesPreservingLineNumbers(rawContent, activeProjectKeys, {
        stripTags: true,
        globalOnly: options.globalOnly === true,
      });
      const endIdx = Math.min(filteredLines.length, startIdx + count);
      return filteredLines
        .slice(startIdx, endIdx)
        .filter((line): line is string => line !== null)
        .join('\n');
    }
```

读文件时还有两处容易忽略。第一，global/ 路径只允许读取指定的主助手共享文件。第二，先保留原文件的行号位置，再从所选区间移去不可见内容。否则前面隐藏 20 行后，搜索给出的第 80 行会指向错误位置。

尤其注意 workspaceDir 是否为 undefined，以及 globalOnly 的值。片段读取有条件地启用范围过滤。不能用一条搜索 SQL 推断任意文件读取接口都拥有相同的隔离保证。

<figure class="hx"><figcaption>开发专家搜索“超时”</figcaption><section data-scenarios="[[&quot;本仓库&quot;,[&quot;范围｜dev 的项目 A 记录&quot;,&quot;条件｜项目键匹配&quot;,&quot;查询｜trigram 下两字走备用匹配，命中后回读原文&quot;]],[&quot;其他仓库&quot;,[&quot;范围｜dev 的项目 B 记录&quot;,&quot;条件｜A 与 B 无交集&quot;,&quot;结果｜即使文本完全匹配也不进入候选&quot;]],[&quot;共享偏好&quot;,[&quot;范围｜main 的无标签 USER.md&quot;,&quot;条件｜允许共享且文件名符合&quot;,&quot;结果｜可以进入候选，是否命中仍看关键词&quot;]],[&quot;主助手日记&quot;,[&quot;范围｜main 的无标签日记&quot;,&quot;条件｜不属于共享的两个根文件&quot;,&quot;结果｜不会通过该共享查询返回&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 开发专家搜索“超时”</b><div class="hx-buttons"><button type="button">本仓库</button><button type="button">其他仓库</button><button type="button">共享偏好</button><button type="button">主助手日记</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 八、压缩后怎样让模型继续遵守长期规则

有两条路径可以让模型得到记忆。搜索工具由模型按需调用，Persona 组装则可以主动带入必要的工作约定。假设助手刚刚纠正了包管理器，紧接着发生压缩，等待模型自己想起来搜索“包管理器”显然不稳妥。

[persona-helpers.mjs · L315–L330](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L315-L330)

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
```

结合 [persona-helpers.mjs · L331–L379](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L331-L379) 看默认人设的组装，再看 [persona-helpers.mjs · L206–L244](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs#L206-L244) 的长文本处理。提示词本身有长度成本。长文件只保留部分内容时，中间细节需要依靠检索重新取得。

[persona-scope.mjs · L78–L95](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L78-L95)

```javascript
  // Track successful in-session memory/rule saves so newly recorded rules are
  // immediately anchored via KV-cache-safe runtime context on the next step.
  ctx.on('tools/result', (exec, result) => {
    if (!exec?.agent?.session || result?.isError) return;
    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : null;
    if (!args) return;
    if (exec.name === 'lobster_memory_save' && typeof args.content === 'string' && args.content.trim()) {
      recordSessionRuleUpdate(exec.agent.session, `[memory] ${args.content.trim()}`);
    } else if (exec.name === 'lobster_agent_rules' && args.action === 'save') {
      const savedRules = typeof args.rules === 'string' ? args.rules.trim() : '';
      if (!savedRules) return;
      if (args.mode === 'append') {
        recordSessionRuleUpdate(exec.agent.session, `[agent rules appended] ${savedRules}`);
      } else {
        sessionRulesReplaced.add(exec.agent.session);
      }
    }
  });
```

[persona-scope.mjs · L207–L220](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L207-L220)

```javascript
  // 1d. Anchor newly recorded in-session rules/memories and re-anchor standing
  // rules right after context compaction via KV-cache-safe runtime context.
  ctx.systemPrompt.context({
    name: 'lobsterai:standing-rules-anchor',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY') + 3,
    interpolate: false,
    required: true,
    text: (assemblyCtx) => {
      const agent = assemblyCtx?.agent;
      const session = agent?.session;
      if (!agent || !session) return '';
      if (!isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, assemblyCtx))) {
        return '';
      }
```

[persona-scope.mjs · L221–L237](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs#L221-L237)

```javascript
      const sessionId = resolveSessionId(assemblyCtx?.scope) ?? resolveSessionId(agent);
      const bound = resolveSessionContext(ctx, state, sessionId);
      if (bound?.sideChat === true) return '';
      const recentUpdates = sessionRuleUpdates.get(session) ?? [];
      const afterCompaction = sessionHasCompactionCheckpoint(session);
      const rulesReplacedInSession = sessionRulesReplaced.has(session);
      if (recentUpdates.length === 0 && !afterCompaction && !rulesReplacedInSession) return '';
      const agentId = bound && typeof bound.agentId === 'string' ? bound.agentId : DEFAULT_AGENT_ID;
      const workspaceDir = resolveSessionWorkspaceDir(ctx, state, sessionId, bound, agent);
      const memoryEnabled = typeof bound?.memoryEnabled === 'boolean'
        ? bound.memoryEnabled
        : state.memoryEnabled !== false;
      return buildStandingRulesReminder({
        workspacesDir: state.workspacesDir,
        agentId,
        workspaceDir,
        memoryEnabled,
```

`standing-rules-anchor` 作为运行时上下文参与组装。默认预设下，近期规则更新、已经存在压缩检查点或本会话替换过规则，都可能触发提醒。旁聊与非默认预设有提前返回的分支。缓存只跟着当前 Session 对象走，持久保存是否成功要看宿主的业务返回。

<figure class="hx"><figcaption>一条规则在三处出现的原因</figcaption><div class="hx-map"><div><span>宿主记忆文件<small>跨会话保存</small></span></div><div><span>Persona<small>启动时带入规则</small></span><span>工具检索<small>按问题补齐细节</small></span></div><div><span class="hx-custom">运行时提醒<small>近期变化或压缩后重新强调</small></span></div><div><span>下一次请求<small>让模型继续遵守 pnpm 约定</small></span></div></div></figure>

第四课的委派还有一条独立路径。专家做完任务后，系统可以主动记一条日记。

[dshDelegatedMemoryRecorder.ts · L81–L98](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshDelegatedMemoryRecorder.ts#L81-L98)

```typescript
  async recordIfEligible(parentSessionId: string, runId: string): Promise<boolean> {
    if (!this.deps.isMemoryEnabled()) return false;
    if (this.inFlight.has(runId)) return false;

    const run = this.deps.getRunWithParent(runId);
    if (!run || run.parentSessionId !== parentSessionId) return false;
    if (run.status !== SubagentRunStatusValue.Done) return false;

    const targetAgentId = run.agentId?.trim() || AgentId.Main;
    const rootAgentId = run.rootAgentId?.trim() || run.parentAgentId?.trim() || AgentId.Main;
    const callerAgentId = run.callerAgentId?.trim() || rootAgentId;

    // Only cross-agent specialist delegations are recorded into the target's daily memory.
    if (targetAgentId === rootAgentId || targetAgentId === callerAgentId) {
      return false;
    }

    this.inFlight.add(runId);
```

[dshDelegatedMemoryRecorder.ts · L107–L135](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshDelegatedMemoryRecorder.ts#L107-L135)

```typescript
      if (!this.deps.isMemoryEnabled()) return false;

      // Atomically claim the run right before writing so concurrent/replayed settle events never duplicate lines.
      if (!this.deps.markDailyMemoryRecorded(runId)) {
        return false;
      }

      const taskTitle = run.label?.trim()
        || run.task?.split(/\r?\n/, 1)[0]?.trim()
        || run.parentTitle?.trim()
        || 'Delegated task';
      const callerAgentName = this.deps.getAgentName(callerAgentId);
      const resultSummary = extractDelegatedResultSummary(messages);
      const timestamp = run.endedAt ?? Date.now();
      const line = formatDelegatedDailyMemoryLine({
        callerAgentName,
        taskTitle,
        resultSummary,
        timestamp,
      });

      this.deps.memoryService.appendDailyNote(targetAgentId, line, new Date(timestamp));
      return true;
    } catch (error) {
      console.warn('[DshDelegatedMemory] Failed to append delegated run daily note:', error);
      return false;
    } finally {
      this.inFlight.delete(runId);
    }
```

先检查完成状态、父子关系与专家身份，再结合处理中集合和记录标记防止重复。留意标记与追加文件的先后。进程若在标记后、写文件前退出，标记和文件可能不一致。要强化这条链路，可以记录待写任务，使用稳定任务 ID 复核文件，并为失败写入保留补偿机会。

<figure class="hx"><figcaption>同样是规则，进入上下文的时机不同</figcaption><section data-scenarios="[[&quot;新会话&quot;,[&quot;绑定｜确认 dev 和项目 A&quot;,&quot;组装｜读取适用的工作区信息&quot;,&quot;请求｜长期规则有机会在第一轮生效&quot;]],[&quot;刚刚保存&quot;,[&quot;工具｜保存 pnpm 约定&quot;,&quot;运行时｜记录近期变化&quot;,&quot;下一轮｜符合条件时带入规则提醒&quot;]],[&quot;已压缩&quot;,[&quot;历史｜旧对话被摘要替代&quot;,&quot;检测｜当前 Session 有压缩检查点&quot;,&quot;补充｜重新强调适用的长期规则&quot;]],[&quot;旁聊&quot;,[&quot;入口｜sideChat 为真&quot;,&quot;分支｜跳过这条提醒&quot;,&quot;边界｜只能说明该提醒未注入，其他上下文要分别核对&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 同样是规则，进入上下文的时机不同</b><div class="hx-buttons"><button type="button">新会话</button><button type="button">刚刚保存</button><button type="button">已压缩</button><button type="button">旁聊</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 九、回到 Cordis，谁负责压缩

前面解决的是“哪些信息可以留下来”。现在，用户只发了两个字，模型请求却带了几十次工具调用。要把历史装进有限的窗口，就要找到第一课里被替换的那一层。

[cordis.patch.yml · L207–L226](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L207-L226)

```yaml
          - id: compaction
            name: cordis:group
            group: true
            isolate:
              compaction: true
              toolResultPruner: true
            config:
              - id: compaction-basic
                name: '@lobsterai/dsh-bundle/plugins/compaction-engine.mjs'
                config:
                  headroomTokens: 8192
                  maxTokens: 65536
              - id: command-compact
                name: '@deepseek-ai/dsh-command-compact'
              - id: tool-result-pruner
                name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
                config:
                  thresholdChars: 8192
                  headChars: 4096
                  tailChars: 1024
```

<figure class="hx"><figcaption>在同一个隔离组里组合能力</figcaption><div class="hx-map"><div><span>Cordis group<small>隔离 compaction 与 toolResultPruner</small></span></div><div><span>DSH command<small>手动入口</small></span><span class="hx-custom">LobsterAI engine<small>触发与策略</small></span><span>DSH pruner<small>裁剪长结果</small></span></div><div><span>BasicCompactionEngine<small>复用底层区域压缩</small></span></div></div></figure>

[compaction-engine.mjs · L307–L317](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L307-L317)

```javascript
export class LobsterCompactionEngine extends BasicCompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions', 'agents', 'attachments'];
  static Config = BasicCompactionEngine.Config;

  constructor(ctx, config = {}) {
    const autoEnabled = config?.auto ?? true;
    super(ctx, { ...(config ?? {}), auto: false });
    this._autoEnabled = autoEnabled;
    this._state = getHostState(ctx);
    /** @type {Map<string, string>} */
    this._activeTriggers = new Map();
```

子类把父类的自动入口设为 false，然后安装自己的钩子。否则两套自动判断可能同时发起摘要请求。底层写入检查点和区域替换能力仍然可以通过 super 调用。

[compaction-engine.mjs · L333–L335](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L333-L335)

```javascript
    if (this._autoEnabled) {
      this._installAutomaticCompaction();
    }
```

配置里两个 8192 的单位不同。headroomTokens 用 token 给请求留缓冲，thresholdChars 用字符判断长工具输出。headChars 和 tailChars 让裁剪器优先保留首尾。若错误恰好位于日志中间，必须回到原始产物或重新执行带过滤条件的命令核实。

```text
长日志开头     pnpm test、测试环境、启动命令
中间部分       数千行日志，包含第一个异常栈
长日志结尾     1 failed、进程退出码
```

裁剪减少单个结果的体积，摘要则把一段历史改写成能继续工作的说明。压缩过程本身也要调用模型，提前删除低价值的重复信息可以降低摘要成本。

## 十、四个压缩入口，各自为什么触发

### 1. 用户主动输入 /compact

[dshRuntimeAdapter.ts · L1977–L1991](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L1977-L1991)

```typescript
    this.emit('contextMaintenance', sessionId, true, manualRequest);
    try {
      const execution = await client.executeCommand({
        agentId: dshSessionId,
        line: '/compact',
      });
      if (!execution) {
        const usage = await this.getContextUsage(sessionId).catch((): null => null);
        if (usage) this.emit('contextUsageUpdate', sessionId, usage);
        return {
          compacted: false,
          reason: 'Compaction command is unavailable for this session',
          usage,
        };
      }
```

[dshRuntimeAdapter.ts · L1993–L2002](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L1993-L2002)

```typescript
      if (execution.result.kind === 'error') {
        throw new Error(execution.result.text || 'Context compaction failed');
      }

      // `@deepseek-ai/dsh-command-compact` attaches `sourceEventSeq` (the
      // `compaction/summary` seq) when compaction committed, and omits it on
      // the no-op `"No compactable history yet."` outcome.
      const summarySeq = execution.result.sourceEventSeq;
      const compacted = typeof summarySeq === 'number' && Number.isFinite(summarySeq);
      const usage = await this.getContextUsage(sessionId).catch((): null => null);
```

界面收到命令返回后还要检查 `sourceEventSeq`。没有可压缩的历史时，命令可以正常结束，却没有生成摘要事件。这里也解释了为什么手动点击后用量可能没有变化。

[compaction-engine.mjs · L961–L967](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L961-L967)

```javascript
  compactNow(agent, signal, sourceCommandId) {
    return this._withTrigger(
      agent.session.id,
      COMPACTION_TRIGGER.Manual,
      () => super.compactNow(agent, signal, sourceCommandId),
    );
  }
```

### 2. 发起模型请求前主动检查

[compaction-engine.mjs · L398–L410](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L398-L410)

```javascript
    ctx.on('agent/pre-step', async ({ agent, messages, modelSelection, signal }, next) => {
      this._truncatedPreSteps.delete(agent);
      const header = agent.session.requestHeader();
      const presentation = stepPrompts.get(signal);
      stepPrompts.delete(signal);
      // Reject an oversized new input BEFORE compacting prior history or
      // appending the rejected message to model history. This avoids paying for
      // a futile prior-history summary when the incoming turn alone cannot fit
      // inside the selected session window (even with zero history).
      if (!signal.aborted && messages?.length && modelSelection) {
        const { provider, model } = modelSelection;
        const win = this._resolveWindow(provider, model, agent.session.id);
        if (win) {
```

[compaction-engine.mjs · L421–L437](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L421-L437)

```javascript
          const preflightMessages = systemMessages.length > 0 ? [...systemMessages, ...messages] : messages;
          const budget = evaluatePreflightContextBudget({
            options: {
              provider,
              model,
              messages: preflightMessages,
              ...(Array.isArray(header?.tools) && header.tools.length > 0 ? { tools: header.tools } : {}),
            },
            contextWindow: win.sessionWindow,
            defaultMaxTokens: win.defaultMaxTokens,
          });
          if (!budget.allowed) {
            const error = new LlmError(budget.message, CONTEXT_WINDOW_EXCEEDED_CODE);
            rejectedInputs.set(error, messages.filter((message) => message.source?.kind === 'user').map((message) => message.id));
            throw error;
          }
        }
```

先做一个反事实估算。假如移除全部旧历史，光系统消息、新输入和工具声明就已经放不下，花钱总结昨天的日志能解决什么？这时应该处理过大的输入本身。可以缩小附件、分批读取文件，或者回到[第三课](/notes/lobsterai-05/)减少本轮披露的工具。

[compaction-engine.mjs · L439–L454](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L439-L454)

```javascript
      if (!signal.aborted) {
        const routed = getRoutedTarget(agent.session);
        const isSwitchingModel = Boolean(
          routed
          && modelSelection?.provider
          && modelSelection?.model
          && (routed.provider !== modelSelection.provider || routed.model !== modelSelection.model),
        );
        // When switching models on this step, defer pressure compaction to
        // `agent/request` so model-switch failure preserves DSH's
        // `MODEL_SWITCH_COMPACTION_FAILED` contract.
        const pressureHeader = header !== undefined && routed !== undefined
          ? header
          : (agent.session.surface.nodes.length > 0 && modelSelection?.provider && modelSelection?.model
              ? { config: { provider: modelSelection.provider, model: modelSelection.model } }
              : undefined);
```

如果新输入本身能放下，再检查它加上历史后的压力。普通主动压缩遇到异常时有警告并继续的分支，详见 [compaction-engine.mjs · L455–L476](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L455-L476)。

### 3. 切换到更小的模型窗口

[compaction-engine.mjs · L486–L501](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L486-L501)

```javascript
    ctx.on('agent/request', async ({ agent, signal }, next) => {
      const config = await next();
      const previous = agent.session.requestHeader();
      if (
        signal.aborted
        || previous === undefined
        || config.provider === ''
        || config.model === ''
        || (previous.config.provider === config.provider && previous.config.model === config.model)
      ) {
        return config;
      }
      try {
        const header = { ...previous, config };
        const result = await this._withTrigger(
          agent.session.id,
```

[compaction-engine.mjs · L502–L516](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L502-L516)

```javascript
          COMPACTION_TRIGGER.ModelSwitch,
          () => this.compactPressure(agent, header, signal, true),
        );
        if (result !== null) logResult(result, 'model switch');
      } catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        throw new LlmError(
          `Cannot switch to ${config.provider}/${config.model}: context compaction failed: ${message}. The previous request model is preserved; retry or select a model with a larger context window.`,
          'MODEL_SWITCH_COMPACTION_FAILED',
          { cause: error },
        );
      }
      return config;
    }, { prepend: true });
```

昨天是 128K，今天选择 32K。要先按新限制判断能否继续，再决定谁有能力读完旧历史并做摘要。切换路径要求压缩后达到约束。失败时应看到 `MODEL_SWITCH_COMPACTION_FAILED`，旧模型选择得以保留。

### 4. 上游已经拒绝请求

[compaction-engine.mjs · L524–L535](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L524-L535)

```javascript
    ctx.on('agent/request-error', async ({ agent, failure, signal }, next) => {
      if (failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE || signal.aborted) return next();
      // Pressure already tried to summarize this history twice in this step. If
      // the main request also overflows, let the caller see that failure instead
      // of starting the entire paid summary over. A new step can try again.
      if (this._truncatedPreSteps.has(agent)) return next();
      this.overflowAgents.set(agent.session, agent);
      const target = getRoutedTarget(agent.session) ?? getSelectedTarget(agent);
      if (target === undefined) return next();
      const policy = resolvePolicy(this.config, target);
      const retries = this.overflowRetries.get(agent) ?? 0;
      if (retries >= policy.maxOverflowRetries) return next();
```

即使本地估算合格，提供方也可能返回窗口溢出。工具编码、服务端模板、实际限制都可能影响结果。这里只处理相应错误，取消、重试次数耗尽或本步已经反复截断等情况会退出这条恢复路径。

<figure class="hx"><figcaption>从触发条件找到源码入口</figcaption><div class="hx-map"><div><span>用户命令<small>compactNow</small></span><span>请求前<small>agent 的 pre-step</small></span></div><div><span>切换模型<small>检查目标限制</small></span><span>上游溢出<small>request-error</small></span></div><div><span class="hx-custom">共同问题<small>有没有值得压缩的历史</small></span></div><div><span>能安全替换<small>生成摘要并重估</small></span><span>无法改善<small>返回、拒绝或保留原错误</small></span></div></div></figure>

<figure class="hx"><figcaption>同样是上下文太长，下一步做什么</figcaption><section data-scenarios="[[&quot;手动压缩&quot;,[&quot;请求｜执行 compact 命令&quot;,&quot;返回｜没有 sourceEventSeq&quot;,&quot;判断｜未提交摘要，检查是否有可压区间&quot;]],[&quot;新输入过大&quot;,[&quot;预检｜移除历史后仍超限&quot;,&quot;诊断｜大头在新附件或固定开销&quot;,&quot;行动｜缩小输入，避免反复摘要&quot;]],[&quot;切小模型&quot;,[&quot;变更｜128K 切换到 32K&quot;,&quot;检查｜旧历史需要先缩小&quot;,&quot;失败｜无法降至要求时拒绝本次切换&quot;]],[&quot;上游拒绝&quot;,[&quot;错误｜提供方报告上下文超限&quot;,&quot;恢复｜在允许的次数内尝试替换历史&quot;,&quot;复查｜只有取得进展且预检允许才重试&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 同样是上下文太长，下一步做什么</b><div class="hx-buttons"><button type="button">手动压缩</button><button type="button">新输入过大</button><button type="button">切小模型</button><button type="button">上游拒绝</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十一、手算一次上下文预算

在 YAML 里看到了 `maxTokens: 65536`，是否到了 65,536 token 才开始压缩？来跟一遍计算。

[compaction-engine.mjs · L599–L615](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L599-L615)

```javascript
  async compactPressure(agent, header, signal, requireBelowThreshold, extra = {}) {
    const target = header?.config;
    if (!target || !target.provider || !target.model) return null;
    if (agent.session.surface.nodes.length === 0) return null;

    const policy = resolvePolicy(this.config, target);
    const win = this._resolveWindow(target.provider, target.model, agent.session.id);
    const modelInfo = win
      ? undefined
      : await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal);
    const contextWindow = win?.sessionWindow ?? modelInfo?.context?.contextWindow;
    const targetKey = `${target.provider}/${target.model}`;
    if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
      const err = new Error(
        `compaction-basic: no context capacity for ${targetKey}; configure contextWindow on that adapter model`,
      );
      err.targetKey = targetKey;
```

[compaction-engine.mjs · L616–L624](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L616-L624)

```javascript
      throw err;
    }

    const reservedOutputTokens = target.maxTokens ?? win?.defaultMaxTokens ?? modelInfo?.defaultMaxTokens ?? 0;
    const budgets = resolveCompactionBudgets({
      contextWindow,
      policy,
      reservedOutputTokens,
    });
```

窗口取决于实际模型和会话。为了简化，下面固定窗口 W 为 64,000，请求的输出预留为 8,192，策略没有额外覆盖。W 用十进制整数，避免和 65,536 混用。

[compaction-helpers.mjs · L111–L129](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L111-L129)

```javascript
export function resolveCompactionBudgets({
  contextWindow,
  policy,
  reservedOutputTokens = 0,
}) {
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) return null;
  const thresholdRatio = typeof policy?.thresholdRatio === 'number'
    && Number.isFinite(policy.thresholdRatio)
    && policy.thresholdRatio > 0
    && policy.thresholdRatio <= 1
    ? policy.thresholdRatio
    : 0.8;
  const rawHeadroom = Number.isInteger(policy?.headroomTokens) && policy.headroomTokens >= 0
    ? policy.headroomTokens
    : 8192;
  const effectiveHeadroom = Math.min(
    rawHeadroom,
    Math.max(256, Math.floor(contextWindow * MAX_HEADROOM_WINDOW_RATIO)),
  );
```

[compaction-helpers.mjs · L130–L142](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L130-L142)

```javascript
  const rawReserved = Number.isInteger(reservedOutputTokens) && reservedOutputTokens > 0
    ? reservedOutputTokens
    : 0;
  const effectiveReserved = Math.min(
    rawReserved,
    Math.floor(contextWindow * MAX_PRESSURE_OUTPUT_RESERVE_RATIO),
  );
  const messageBudget = contextWindow - effectiveReserved;
  const pressureBudget = messageBudget - effectiveHeadroom;
  if (messageBudget <= 0 || pressureBudget <= 0) return null;

  const thresholdTokens = Math.floor(Math.min(contextWindow * thresholdRatio, pressureBudget));
  if (thresholdTokens <= 1) return null;
```

[compaction-helpers.mjs · L144–L150](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L144-L150)

```javascript
  const rawRetainTokens = policy?.retainTokens !== undefined
    ? policy.retainTokens
    : Math.min(
      Math.floor(messageBudget * (typeof policy?.retainRatio === 'number' ? policy.retainRatio : 0.16)),
      MAX_DEFAULT_RETAIN_TOKENS,
    );
  const retainTokens = Math.max(0, Math.min(rawRetainTokens, thresholdTokens - 1));
```

<figure class="hx"><figcaption>64,000 个位置怎样分配</figcaption><div class="hx-map"><div><span>总窗口<small>64,000</small></span></div><div><span>消息预算<small>55,808</small></span><span>有效输出预留<small>8,192</small></span></div><div><span>压力预算<small>49,408</small></span><span>安全余量<small>6,400</small></span></div><div><span class="hx-custom">触发线<small>min(51,200, 49,408) = 49,408</small></span></div><div><span>尾部保留目标<small>floor(55,808 × 0.16) = 8,929</small></span></div></div></figure>

按源码顺序逐项计算。

```text
有效输出预留 R = min(8192, floor(64000 × 0.15))       = 8192
安全余量     H = min(8192, max(256, floor(64000 × 0.10))) = 6400
消息预算     B = 64000 - R                              = 55808
压力预算     P = B - H                                  = 49408
触发阈值     T = floor(min(64000 × 0.8, P))              = 49408
默认保留目标   = min(floor(B × 0.16), 20000, T - 1)      = 8929
```

这里限制输出预留比例，是为压力判断服务。真正发请求还要通过模型桥的预检，见 [model-bridge-helpers.mjs · L1259–L1295](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L1259-L1295)。保留目标同样是选区依据，工具对可能跨过边界，最终留下的 token 数未必精确等于 8,929。

| 窗口 | 配置输出预留 | 有效预留 | 安全余量 | 触发阈值 | 保留目标 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4,096 | 8,192 | 614 | 409 | 3,073 | 557 |
| 64,000 | 8,192 | 8,192 | 6,400 | 49,408 | 8,929 |
| 128,000 | 8,192 | 8,192 | 8,192 | 102,400 | 19,169 |
| 1,000,000 | 65,536 | 65,536 | 8,192 | 800,000 | 20,000 |

这些数值可在固定快照的插件目录用下面的脚本复算。特别观察最后一行，即使窗口继续增大，默认尾部保留目标也有上限。

```javascript
import { resolveCompactionBudgets } from './compaction-helpers.mjs'
for (const contextWindow of [4096, 64000, 128000, 1000000]) {
  console.log(resolveCompactionBudgets({
    contextWindow,
    policy: {},
    reservedOutputTokens: contextWindow === 1000000 ? 65536 : 8192
  }))
}
```

<figure class="hx"><figcaption>切换窗口，逐步计算触发线</figcaption><section data-scenarios="[[&quot;4,096&quot;,[&quot;预留｜输出被限制到 614，余量 409&quot;,&quot;比较｜压力预算 3073 小于窗口的八成&quot;,&quot;目标｜触发 3073，保留 557&quot;]],[&quot;64,000&quot;,[&quot;预留｜8192 加 6400&quot;,&quot;比较｜49408 小于 51200&quot;,&quot;目标｜触发 49408，保留 8929&quot;]],[&quot;128,000&quot;,[&quot;预留｜8192 加 8192&quot;,&quot;比较｜111616 大于 102400&quot;,&quot;目标｜触发 102400，保留 19169&quot;]],[&quot;百万窗口&quot;,[&quot;预留｜65536 加 8192&quot;,&quot;比较｜926272 大于 800000&quot;,&quot;目标｜触发 800000，保留目标封顶 20000&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 切换窗口，逐步计算触发线</b><div class="hx-buttons"><button type="button">4,096</button><button type="button">64,000</button><button type="button">128,000</button><button type="button">百万窗口</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十二、达到阈值，为什么还可能跳过压缩

[compaction-helpers.mjs · L805–L822](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L805-L822)

```javascript
  const hasUsageAnchor = meteredMeasurement?.baseline?.kind === 'usage'
    && typeof meteredMeasurement.totalTokens === 'number'
    && Number.isFinite(meteredMeasurement.totalTokens);
  const meteredTokens = typeof meteredMeasurement?.totalTokens === 'number'
    && Number.isFinite(meteredMeasurement.totalTokens)
    ? Math.max(0, meteredMeasurement.totalTokens)
    : 0;
  const safeFallbackUsage = typeof fallbackUsageTokens === 'number' && Number.isFinite(fallbackUsageTokens)
    ? Math.max(0, fallbackUsageTokens)
    : 0;

  const surfaceTokens = hasUsageAnchor
    ? meteredTokens
    : reportedSurfaceTokens ?? Math.max(
        meteredTokens,
        safeFallbackUsage,
        estimateAssembledRequestTokens({ messages: surfaceMessages, tools, model }, 'pressure'),
      );
```

[compaction-helpers.mjs · L824–L835](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L824-L835)

```javascript
  let incomingTokens = 0;
  for (const msg of incomingMessages) {
    incomingTokens += estimateMessageTokens(msg, 'pressure', model);
  }
  const totalEstimatedTokens = surfaceTokens + incomingTokens;
  return {
    shouldCompact: totalEstimatedTokens >= thresholdTokens,
    surfaceTokens,
    incomingTokens,
    totalEstimatedTokens,
  };
}
```

如果有基于真实 usage 的计量基线，优先沿用它。否则检查已有的 Surface 报告值，缺失时才在计量、历史用量和本地组装估计中取较大值。最后加本次新消息。这里的 `??` 也很重要，明确给出的 0 和没有报告值是两个不同情况。

```text
已有历史 48,000 + 新输入 1,407 = 49,407   尚未触线
已有历史 48,000 + 新输入 1,408 = 49,408   进入压力判断
已有历史 48,000 + 新输入 3,000 = 51,000   超过触发线
```

[compaction-engine.mjs · L679–L688](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L679-L688)

```javascript
    const prune = this.ctx.get('toolResultPruner');
    if (prune !== undefined) {
      prune.pruneSession(agent.session);
      ({ measurement, pressure } = measurePressure());
      if (!pressure.shouldCompact) return null;
    }

    // Snapshot pre-compaction anchored non-system nodes and usage excess so
    // post-compaction pressure checks scale down proportionally instead of
    // keeping stale pre-compaction provider usage anchored after history is
```

[compaction-helpers.mjs · L954–L972](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L954-L972)

```javascript
export function shouldCompactHistoryRange({
  trigger,
  contextWindow,
  thresholdTokens = 0,
  compactableTokens,
  totalEstimatedTokens = 0,
  uncompactableTokens = 0,
  requireBelowThreshold = false,
  failureMessage = '',
}) {
  const safeWindow = Number.isInteger(contextWindow) && contextWindow > 0 ? contextWindow : 0;
  const safeCompactable = typeof compactableTokens === 'number' && Number.isFinite(compactableTokens)
    ? Math.max(0, compactableTokens)
    : 0;
  if (safeWindow <= 0) {
    return { shouldCompact: true, reason: 'unknown-window' };
  }

  // Summarizing history produces a ~400-800 token structured checkpoint, so
```

结合 [compaction-helpers.mjs · L973–L1012](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L973-L1012) 看“是否值得压”。普通路径会按窗口设置小历史门槛，窗口的 5% 限制在 500 到 4,000 之间。严格路径另有处理。若只剩几百 token 能压，主要空间却被新输入占据，生成摘要可能比原文还长。

[compaction-engine.mjs · L813–L836](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L813-L836)

```javascript
      const compactableTokens = Math.max(rangeHeuristicTokens, rangeMeteredTokens) + rangeExcess;
      const worth = shouldCompactHistoryRange({
        trigger: 'pressure',
        contextWindow,
        thresholdTokens: budgets.thresholdTokens,
        compactableTokens,
        totalEstimatedTokens: pressure.totalEstimatedTokens,
        requireBelowThreshold,
      });
      if (!worth.shouldCompact) {
        this.ctx.logger.info(
          `[LobsterAI:Compaction] skipping pre-step compaction (${worth.reason}: `
          + `compactable=${compactableTokens}, total=${pressure.totalEstimatedTokens}, window=${contextWindow})`,
        );
        if (!requireBelowThreshold) return result;
        throw new Error(
          `no worthwhile compaction range can reduce context below threshold `
          + `(${pressure.totalEstimatedTokens} estimated tokens >= threshold ${budgets.thresholdTokens})`,
        );
      }
      const stepResult = await this.compactRegion(range.start, range.end, agent, signal);
      if (stepResult === null) {
        if (!requireBelowThreshold) return result;
        throw new Error(
```

压完还要重新算。阅读 [compaction-helpers.mjs · L862–L906](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L862-L906) 时想象计量报告比文本估计多出 10,000 token。如果每轮都原样加回这 10,000，就可能把已替换的历史继续算进去。实现会根据仍保留的基线部分调整额外开销。

<figure class="hx"><figcaption>达到阈值之后的二次判断</figcaption><div class="hx-map"><div><span>估计历史与新输入<small>达到阈值</small></span></div><div><span>裁剪长结果<small>重新检查压力</small></span></div><div><span>保留最近消息<small>挑选更早的可压区间</small></span></div><div><span class="hx-custom">判断收益<small>过短、不可配对、输入占主导都可能影响选择</small></span></div><div><span>生成并重新计量<small>按触发类型决定是否继续</small></span></div></div></figure>

## 十三、为什么不能按数组长度直接切掉前一半

```text
0  user        找到失败用例
1  assistant   调用 run_test，调用 ID 为 t1
2  tool        t1 返回 retry.test.ts 失败
3  assistant   怀疑重试边界
4  user        先别改代码，只解释原因
5  assistant   调用 read_file，调用 ID 为 t2
6  tool        t2 返回源码
```

如果把 0 和 1 总结掉，就留下了没有调用来源的 t1 结果。若把 4 也概括为“继续修复”，就丢失了用户刚刚给出的限制。一个问题影响协议完整性，另一个影响任务正确性。

[compaction-engine.mjs · L919–L936](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L919-L936)

```javascript
  async compactRegion(start, end, agent, signal) {
    const session = agent.session;
    const nodes = session.surface.nodes;
    const { openTurnStartSeq } = this.ctx.agents.turnBoundaryOf(session);
    const range = selectOpenTurnHistory({
      nodes, start, end, turnStart: openTurnStartSeq,
      eventType(seq) {
        const event = session.eventAt(seq);
        return event.type === 'user/message' && isCompactCheckpointSource(event.data.source) ? null : event.type;
      },
      balancedRange(from, to) {
        while (from <= to && !toolPairingBalancedBefore(session, nodes[from])) from++;
        while (to >= from && !toolPairingBalancedAfter(session, nodes[to])) to--;
        if (from > to || isSingleCompactCheckpointSpan(session, nodes, from, to)) return null;
        return { start: nodes[from], end: nodes[to] };
      },
    });
    return range ? super.compactRegion(range.start, range.end, agent, signal) : null;
```

[compaction-helpers.mjs · L677–L686](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L677-L686)

```javascript
export function selectOpenTurnHistory({ nodes, start, end, turnStart, eventType, balancedRange }) {
  if (turnStart === null) return { start, end };
  const isTurnInput = (seq) => seq > turnStart && eventType(seq) === 'user/message';
  const firstInput = nodes.findIndex(isTurnInput);
  const first = nodes.indexOf(start);
  const last = nodes.indexOf(end);
  if (firstInput < 0 || last < firstInput) return { start, end };

  const history = balancedRange(first, firstInput - 1);
  if (history) return history;
```

[compaction-helpers.mjs · L688–L699](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L688-L699)

```javascript
  const latestCall = nodes.findLastIndex((seq) =>
    seq > turnStart && eventType(seq) === 'assistant/message');
  const limit = Math.min(last, latestCall - 1);
  let from = Math.max(first, firstInput + 1);
  for (let i = from; i <= limit + 1; i++) {
    if (i <= limit && !isTurnInput(nodes[i])) continue;
    const work = balancedRange(from, i - 1);
    if (work) return work;
    from = i + 1;
  }
  return null;
}
```

优先试当前轮用户输入之前的完整区间。若没有合适的老历史，再看本轮已经结束的工作片段，避开当前用户输入和最近的助手调用。候选区间还要通过工具配对检查，单独一个压缩检查点也没有必要反复重写。

<figure class="hx"><figcaption>选区边界和分块边界分别要保护什么</figcaption><div class="hx-map"><div><span>较早历史<small>0、1、2、3</small></span><span>当前输入<small>4</small></span><span>最近调用<small>5、6</small></span></div><div><span class="hx-custom">候选摘要<small>0 至 3，包含完整 t1</small></span></div><div><span>保留原文<small>4 的限制和完整 t2</small></span></div><div><span>新视图<small>摘要、用户限制、工具调用、工具结果</small></span></div></div></figure>

摘要输入分块时还有第二层保护。

[compaction-helpers.mjs · L462–L472](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L462-L472)

```javascript
export function groupAtomicMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { systemMessage: null, units: [] };
  }
  let startIdx = 0;
  let systemMessage = null;
  if (isRecord(messages[0]) && messages[0].role === 'system') {
    systemMessage = messages[0];
    startIdx = 1;
  }
```

[compaction-helpers.mjs · L481–L498](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L481-L498)

```javascript
    const hasToolCall = current.role === 'assistant'
      && Array.isArray(current.content)
      && current.content.some((block) => isRecord(block) && block.type === 'tool-call');
    if (hasToolCall) {
      const group = [current];
      idx += 1;
      while (idx < messages.length && isRecord(messages[idx]) && messages[idx].role === 'tool') {
        group.push(messages[idx]);
        idx += 1;
      }
      units.push(group);
    } else {
      units.push([current]);
      idx += 1;
    }
  }

  return { systemMessage, units };
```

开头的 system 单独处理。带工具调用的助手消息与连续工具结果被归为一个单元。如果一个单元本身比摘要窗口还大，[compaction-helpers.mjs · L510–L532](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L510-L532) 会处理文本切片。用于摘要的文本片段和真正交给主模型执行的工具协议要分开理解。

<figure class="hx"><figcaption>选择不同的历史切分点</figcaption><section data-scenarios="[[&quot;切在 1 之后&quot;,[&quot;候选｜摘要覆盖 0、1&quot;,&quot;检查｜2 的 t1 失去调用方&quot;,&quot;修正｜移到完整配对之后再选择&quot;]],[&quot;切在 3 之后&quot;,[&quot;候选｜0 至 3 包含完整 t1&quot;,&quot;保留｜4 的原始限制不变&quot;,&quot;结果｜5、6 的 t2 仍然配对&quot;]],[&quot;没有旧轮&quot;,[&quot;情况｜当前轮已经进行了多次工具调用&quot;,&quot;尝试｜寻找最近调用之前的完整工作段&quot;,&quot;兜底｜找不到安全段就跳过&quot;]],[&quot;只剩检查点&quot;,[&quot;候选｜区间里只有已有摘要&quot;,&quot;代价｜再总结会损失细节&quot;,&quot;处理｜跳过该单独检查点&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 拖动思路中的切分点</b><div class="hx-buttons"><button type="button">切在 1 之后</button><button type="button">切在 3 之后</button><button type="button">没有旧轮</button><button type="button">只剩检查点</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十四、谁来生成摘要，摘要本身又放不下怎么办

先区分两个问题。要适应多大的窗口，取决于后续工作模型。谁来读旧历史生成摘要，取决于压缩目标的选择策略。

[compaction-helpers.mjs · L258–L277](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L258-L277)

```javascript
export function resolveCompactionTarget({
  configured,
  selected,
  routed,
  fallback,
  trigger = COMPACTION_TRIGGER.Pressure,
  resolveWindow,
}) {
  if (isValidTarget(configured)) {
    return { provider: configured.provider, model: configured.model };
  }

  const hasSelected = isValidTarget(selected);
  const hasRouted = isValidTarget(routed);

  if (trigger === COMPACTION_TRIGGER.ModelSwitch) {
    if (hasRouted) return { provider: routed.provider, model: routed.model };
    if (hasSelected) return { provider: selected.provider, model: selected.model };
    return isValidTarget(fallback) ? { provider: fallback.provider, model: fallback.model } : null;
  }
```

[compaction-helpers.mjs · L283–L305](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L283-L305)

```javascript
  if (hasSelected && hasRouted) {
    const selectedWin = resolveWindow?.(selected.provider, selected.model);
    const routedWin = resolveWindow?.(routed.provider, routed.model);
    if (trigger === COMPACTION_TRIGGER.Manual) {
      if (
        !Number.isInteger(routedWin)
        || (Number.isInteger(selectedWin) && selectedWin >= routedWin)
      ) {
        return { provider: selected.provider, model: selected.model };
      }
    } else if (trigger === COMPACTION_TRIGGER.ContextOverflow) {
      if (
        Number.isInteger(selectedWin)
        && (!Number.isInteger(routedWin) || selectedWin > routedWin)
      ) {
        return { provider: selected.provider, model: selected.model };
      }
    }
  }

  if (hasRouted) return { provider: routed.provider, model: routed.model };
  if (hasSelected) return { provider: selected.provider, model: selected.model };
  if (isValidTarget(fallback)) return { provider: fallback.provider, model: fallback.model };
```

假设没有显式配置摘要模型，已路由的是 A，用户新选了 B，二者均有效且不同。

| 触发 | 选择倾向 | 具体例子 |
| --- | --- | --- |
| 模型切换 | 优先已路由模型 | 用仍可容纳旧历史的 A 帮 B 接班 |
| 常规压力 | 通常沿用已路由模型 | A 继续给当前工作生成摘要 |
| 手动 | B 窗口不小于 A 时可选 B | 同为 64K 时可用 B |
| 溢出 | 两边窗口已知时要求 B 更大才改用 B | 同为 64K 时继续用 A |

实际还要看缺失窗口、模型下线等分支。[compaction-engine.mjs · L1150–L1163](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L1150-L1163) 对模型切换时旧模型不可用的特定错误提供回退。

[compaction-engine.mjs · L1164–L1172](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L1164-L1172)

```javascript
    const win = this._resolveWindow(target.provider, target.model, sessionId);
    const contextWindow = win?.sessionWindow ?? modelInfo?.context?.contextWindow ?? 200_000;
    // Reserve space for the conversation, and respect the summary model's
    // declared output ceiling even if it has a very large input window.
    const summaryMaxTokens = Math.min(
      policy.maxTokens,
      win?.maxTokens ?? policy.maxTokens,
      Math.max(1, Math.floor(contextWindow * 0.25)),
    );
```

这才是前面 65,536 的用途。假设策略上限为 65,536，摘要窗口为 64,000，声明输出上限为 32,000。三者约束下这次最多输出 16,000。它表示允许生成的上限，和前面算出的触发线 49,408、尾部目标 8,929 是三个独立的数。

### 先理解摘要的用途

读 [compaction-helpers.mjs · L49–L80](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L49-L80) 的提示要求。摘要要让后续 Agent 有能力接手。对比这两份手写的教学样例。

```text
样例 A
今天检查了很多代码，发现部分测试失败，准备继续修复。
```

```text
样例 B
目标     定位 retry.test.ts 的超时原因
约束     用户最后要求只解释，暂时不要改文件
已完成   pnpm test 已复现，其他测试通过
证据     retry.test.ts 中最后一次重试后仍在等待
待核实   等待由实现逻辑还是测试计时器引起
下一步   对照最后一次重试的分支与计时器清理位置
```

样例 B 保留了最新约束，还把观察和猜测分开。如果写成“已确认计时器有 bug”，下一轮就可能沿着未经证实的结论继续推理。

### 再看摘要输入如何分块

[compaction-helpers.mjs · L548–L565](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L548-L565)

```javascript
  const safeWindow = Number.isInteger(contextWindow) && contextWindow > 0 ? contextWindow : 200_000;
  const safeMaxTokens = Number.isInteger(maxTokens) && maxTokens > 0
    ? Math.min(maxTokens, Math.max(256, Math.floor(safeWindow * 0.35)))
    : 8192;

  const safeSingleShotBudget = Math.max(
    MIN_CHUNK_BUDGET_TOKENS,
    Math.floor(safeWindow * SAFE_SINGLE_SHOT_RATIO) - safeMaxTokens,
  );
  const singleShotTokens = estimateAssembledRequestTokens({ messages, tools, model }, 'chunk')
    + COMPACTION_INSTRUCTION_TOKENS;

  if (!forceChunked && singleShotTokens <= safeSingleShotBudget) {
    return {
      strategy: 'single-shot',
      singleShotTokens,
      safeSingleShotBudget,
      chunkBudget: safeSingleShotBudget,
```

一次能放下就采用 single-shot。预估还考虑工具和压缩指令。放不下时要给上一块产生的摘要预留空间，见 [compaction-helpers.mjs · L566–L589](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L566-L589)。一次性调用在上游实际溢出后也有分块回退入口，见 [compaction-engine.mjs · L1208–L1257](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L1208-L1257)。

<figure class="hx"><figcaption>分块时，后一个调用依赖前一个结果</figcaption><div class="hx-map"><div><span>块 A<small>任务与约束</small></span></div><div><span class="hx-custom">中间摘要 S1<small>约束、已完成事项</small></span></div><div><span>S1 加块 B<small>日志与失败证据</small></span></div><div><span class="hx-custom">中间摘要 S2<small>保留约束并补入证据</small></span></div><div><span>S2 加块 C<small>用户最新纠正</small></span></div><div><span>最终摘要<small>交给 DSH 校验并替换</small></span></div></div></figure>

[compaction-engine.mjs · L1043–L1058](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L1043-L1058)

```javascript
    const checkpoints = readChunkCheckpoints(session);
    let prefix = checkpointHash([target.provider, target.model, contextWindow, maxTokens, plan.systemMessage]);
    let rollingSummaryText = '';
    let lastResult = null;
    let totalUsage;

    for (let idx = 0; idx < plan.chunks.length; idx += 1) {
      signal?.throwIfAborted();
      // A tail append may change the total chunk count. Only identical prefixes
      // with the same intermediate/final role can reuse a paid checkpoint.
      const isFinal = idx === plan.chunks.length - 1;
      if (!isFinal) prefix = checkpointHash([prefix, rollingSummaryText, plan.chunks[idx], false]);
      // DSH validates the final result against the selected surface before it commits it.
      // Caching it here could replay a rejected (e.g. oversized) summary on every retry.
      const saved = isFinal ? undefined : checkpoints.get(prefix);
      const chunkMessages = [];
```

[compaction-engine.mjs · L1062–L1078](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L1062-L1078)

```javascript
      if (rollingSummaryText) {
        chunkMessages.push({
          role: 'user',
          content: [{
            type: 'text',
            text: `<prior-checkpoint>\n${rollingSummaryText}\n</prior-checkpoint>`,
          }],
        });
      }
      chunkMessages.push(...plan.chunks[idx]);
      chunkMessages.push({
        role: 'user',
        content: [{
          type: 'text',
          text: buildChunkSummaryPrompt(idx, plan.chunks.length, Boolean(rollingSummaryText)),
        }],
      });
```

[compaction-engine.mjs · L1080–L1088](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L1080-L1088)

```javascript
      try {
        const res = saved ? { summary: saved } : await runSummaryCall(chunkMessages);
        if (!isFinal && !saved) {
          appendPluginRecord(session, CHUNK_CHECKPOINT, { key: prefix, summary: res.summary });
          await this.ctx.sessions.flush(session);
        }
        lastResult = res;
        totalUsage = mergeUsage(totalUsage, res.usage);
        rollingSummaryText = res.summary.map((b) => b.text).join('\n').trim();
```

这里有一个性能细节。第二块要用第一块的输出，不能直接把所有调用放进 Promise.all。中间结果按前缀保存，并显式 flush。最终块必须重新经过 Surface 校验，如果缓存了一个总会被拒绝的最终结果，下次尝试就可能永远重复同一个失败。

<figure class="hx"><figcaption>第三块失败后，从哪一块重新开始</figcaption><section data-scenarios="[[&quot;首次生成&quot;,[&quot;A｜读取任务，生成 S1 并保存&quot;,&quot;B｜带入 S1，生成 S2 并保存&quot;,&quot;C｜带入 S2，最终结果等待校验&quot;]],[&quot;仅末块变化&quot;,[&quot;核对｜模型、窗口和前两块前缀一致&quot;,&quot;复用｜命中 S1 和 S2&quot;,&quot;重算｜C 使用更新后的输入&quot;]],[&quot;首块变化&quot;,[&quot;变化｜用户修改了 A 中的约束&quot;,&quot;影响｜首个前缀已经不同&quot;,&quot;重算｜后续摘要依赖前文，需要重新生成&quot;]],[&quot;最终结果过大&quot;,[&quot;拒绝｜最终摘要没有通过校验&quot;,&quot;缓存｜中间结果仍可复用&quot;,&quot;再试｜不能直接重放上次被拒绝的成品&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 第三块失败后，从哪一块重新开始</b><div class="hx-buttons"><button type="button">首次生成</button><button type="button">仅末块变化</button><button type="button">首块变化</button><button type="button">最终结果过大</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十五、发生溢出，怎样避免无限重试

一个看上去很自然的写法是捕获超限错误，调用 compact，再执行原请求。问题在于 compact 可能没有找到可替换的区间，或者新文本并没有节约足够空间。

[compaction-engine.mjs · L537–L550](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L537-L550)

```javascript
      const generation = agent.session.surface.replaceGeneration;
      let result = null;
      let compactionError;
      try {
        result = await this._withTrigger(
          agent.session.id,
          COMPACTION_TRIGGER.ContextOverflow,
          () => this.compactIfNeeded(agent, 'context-overflow', signal, failure?.message),
        );
      } catch (recoveryError) {
        compactionError = recoveryError;
      }

      if (signal.aborted || agent.session.surface.replaceGeneration <= generation) {
```

[compaction-engine.mjs · L566–L584](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L566-L584)

```javascript
      } else if (result !== null) {
        logResult(result, 'context overflow recovery');
      }

      // Post-compaction retry gate: verify the remaining request actually fits
      // inside the session window before spending another attempt.
      const fits = await this._canRetryAfterCompaction(agent, target, signal);
      if (!fits.shouldRetry) {
        ctx.logger.warn(
          `[LobsterAI:Compaction] history compacted, but remaining request still exceeds context window `
          + `(${fits.estimatedInputTokens} input + ${fits.reservedOutputTokens} output > ${fits.contextWindow}); `
          + 'skipping futile retry',
        );
        return next();
      }

      this.overflowRetries.set(agent, retries + 1);
      return { kind: 'retry' };
    });
```

`replaceGeneration` 表示视图替换的进度。调用前拍下旧值，结束时比较。即使发出了摘要请求，如果没有替换进展，也没有理由把同一份超长请求再发一遍。反过来，替换已提交后清理阶段抛错，仍值得检查当前真实状态。

[compaction-engine.mjs · L939–L959](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs#L939-L959)

```javascript
  async _canRetryAfterCompaction(agent, target, signal) {
    const win = this._resolveWindow(target.provider, target.model, agent.session.id);
    const modelInfo = win
      ? undefined
      : await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal).catch(() => undefined);
    const contextWindow = win?.sessionWindow ?? modelInfo?.context?.contextWindow;
    if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
      return { shouldRetry: true, estimatedInputTokens: 0, reservedOutputTokens: 0, contextWindow: 0 };
    }
    const header = agent.session.requestHeader();
    const remainingMessages = deriveSurfaceMessages(agent.session);
    return shouldRetryAfterOverflowCompaction({
      messages: remainingMessages,
      tools: header?.tools,
      contextWindow,
      defaultMaxTokens: win?.defaultMaxTokens ?? modelInfo?.defaultMaxTokens,
      requestedMaxTokens: header?.config?.maxTokens,
      provider: target.provider,
      model: target.model,
    });
  }
```

[compaction-helpers.mjs · L725–L739](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs#L725-L739)

```javascript
  const preflight = evaluatePreflightContextBudget({
    options: {
      messages,
      tools,
      maxTokens: requestedMaxTokens,
      provider,
      model,
    },
    contextWindow,
    defaultMaxTokens,
    mode: 'preflight',
  });
  return {
    shouldRetry: preflight.allowed,
    ...preflight,
```

<figure class="hx"><figcaption>从上游拒绝到一次有条件的重试</figcaption><div class="hx-map"><div><span>窗口超限<small>先核对取消信号和重试额度</small></span></div><div><span>尝试恢复<small>裁剪工具结果，寻找可替换历史</small></span></div><div><span>没有替换<small>保留原错误</small></span><span class="hx-custom">发生替换<small>重新估算请求</small></span></div><div><span>仍然超限<small>停止</small></span><span>预检允许<small>有限重试</small></span></div></div></figure>

已知窗口时要重新考虑剩余消息、工具和输出空间。窗口未知时本地无法证明一定放得下，允许尝试也仍要受重试上限约束。还要注意，重试的是模型请求，不能把已经执行过的写文件工具随意重新运行一遍。

<figure class="hx"><figcaption>模拟四次溢出恢复</figcaption><section data-scenarios="[[&quot;没有进展&quot;,[&quot;开始｜替换代数为 7&quot;,&quot;结束｜仍为 7&quot;,&quot;决定｜保留错误，不重复相同请求&quot;]],[&quot;仍太长&quot;,[&quot;开始｜代数从 7 到 8&quot;,&quot;预检｜剩余历史与输出预留仍超限&quot;,&quot;决定｜停止重试，缩小固定输入&quot;]],[&quot;成功缩小&quot;,[&quot;开始｜代数从 7 到 8&quot;,&quot;预检｜剩余请求满足窗口限制&quot;,&quot;决定｜有剩余额度时重试模型请求&quot;]],[&quot;中途取消&quot;,[&quot;开始｜压缩过程中用户停止任务&quot;,&quot;检测｜取消信号已触发&quot;,&quot;决定｜即使已经改写视图，也不重启任务&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟四次溢出恢复</b><div class="hx-buttons"><button type="button">没有进展</button><button type="button">仍太长</button><button type="button">成功缩小</button><button type="button">中途取消</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十六、如果用户再也没有回来，Agent 要一直占着内存吗

到这里解决了模型能读多少内容。桌面端还有另一种资源压力。用户打开过几十个会话，每个会话的活动对象、订阅和任务都可能继续占用进程资源。

[session-reaper-helpers.mjs · L6–L11](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/session-reaper-helpers.mjs#L6-L11)

```javascript
export const DEFAULT_IDLE_TTL_MS = 30 * 60_000;
export const DEFAULT_WARM_IDLE_TTL_MS = 60 * 60_000;
export const DEFAULT_WARM_SESSIONS = 2;
export const DEFAULT_MAX_LIVE_AGENTS = 8;
export const DEFAULT_OVERFLOW_MIN_IDLE_MS = 5 * 60_000;
export const DEFAULT_REAP_INTERVAL_MS = 5 * 60_000;
```

[session-reaper-helpers.mjs · L60–L72](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/session-reaper-helpers.mjs#L60-L72)

```javascript
export function isAgentSafeToReap(candidate) {
  if (!candidate || typeof candidate.sessionId !== 'string' || !candidate.sessionId) return false;
  if (!candidate.hasDisposer) return false;
  if (candidate.status !== 'idle') return false;
  if (candidate.hasPendingInbox) return false;
  if (candidate.hasRunningJobs) return false;
  if (candidate.hasPendingInteractions) return false;
  if (candidate.hasActiveTerminalCommand) return false;
  if (candidate.hasArmedGoal) return false;
  if (candidate.hasLiveSubagentChild) return false;
  if (candidate.hasLiveParentAgent) return false;
  return true;
}
```

默认普通空闲期 30 分钟，最近两个热会话使用更长的 60 分钟空闲期。活跃实例软上限为 8，超额回收还有 5 分钟最短空闲期。扫描也有自己的间隔，所以到达 30 分钟并不意味着立刻释放。

[session-reaper-helpers.mjs · L94–L110](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/session-reaper-helpers.mjs#L94-L110)

```javascript
  // Identify the `warmSessions` most recently active sessions across all live agents.
  const byMostRecent = [...candidates].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const warmIds = new Set(byMostRecent.slice(0, warmSessions).map((c) => c.sessionId));

  const safeOldestFirst = candidates
    .filter(isAgentSafeToReap)
    .sort((a, b) => a.lastActivityAt - b.lastActivityAt);

  const selected = new Set();
  for (const candidate of safeOldestFirst) {
    const idleMs = Math.max(0, now - candidate.lastActivityAt);
    const threshold = warmIds.has(candidate.sessionId) ? warmIdleTtlMs : idleTtlMs;
    if (idleMs >= threshold) {
      selected.add(candidate.sessionId);
    }
  }
```

[session-reaper.mjs · L243–L263](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/session-reaper.mjs#L243-L263)

```javascript
  const disposeLiveAgent = async (sessionId, reason = 'idle-reap') => {
    if (typeof sessionId !== 'string' || !sessionId || disposingIds.has(sessionId)) return false;
    const disposer = agentDisposers.get(sessionId);
    if (!disposer) return false;
    disposingIds.add(sessionId);
    try {
      await disposer();
      agentDisposers.delete(sessionId);
      lastActivityBySession.delete(sessionId);
      if (reason === 'idle-reap') {
        reapedTotal += 1;
      }
      ctx.logger.info(`[LobsterAI:SessionReaper] disposed live agent sessionId=${sessionId} reason=${reason}`);
      return true;
    } catch (error) {
      ctx.logger.warn(
        `[LobsterAI:SessionReaper] failed to dispose agent sessionId=${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    } finally {
      disposingIds.delete(sessionId);
```

把这里和第四课的任务树连起来看。主 Agent 可能只是暂时没有生成文字，子 Agent 仍在跑测试。还有待审批、运行中任务、终端命令、待处理消息等，都可能阻止回收。释放时调用运行句柄的 dispose，这条路径的目标是清理活跃对象。

<figure class="hx"><figcaption>三种维护动作，三种不同的成本</figcaption><div class="hx-map"><div><span>Compaction<small>模型窗口压力</small></span><span>Session Reaper<small>进程驻留压力</small></span></div><div><span>摘要替换历史区间<small>减少下次输入</small></span><span>释放运行句柄<small>让空闲实例退出</small></span></div><div><span>Memory<small>把可复用知识留给后续会话</small></span></div></div></figure>

<figure class="hx"><figcaption>三个看似空闲的助手</figcaption><section data-scenarios="[[&quot;等待审批&quot;,[&quot;状态｜idle，已经过去 45 分钟&quot;,&quot;检查｜仍有待处理交互&quot;,&quot;结论｜暂时不能回收&quot;]],[&quot;子任务运行&quot;,[&quot;状态｜主助手没有输出&quot;,&quot;检查｜存在活跃的子 Agent&quot;,&quot;结论｜保护仍在工作的父子链路&quot;]],[&quot;普通空闲&quot;,[&quot;状态｜非热会话，空闲 40 分钟&quot;,&quot;检查｜有 disposer 且没有未完成工作&quot;,&quot;结论｜默认策略下可进入回收列表&quot;]],[&quot;热会话&quot;,[&quot;状态｜最近使用的两个会话之一&quot;,&quot;时间｜空闲 40 分钟，未到 60 分钟&quot;,&quot;结论｜常规超时规则下继续保留&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 三个看似空闲的助手</b><div class="hx-buttons"><button type="button">等待审批</button><button type="button">子任务运行</button><button type="button">普通空闲</button><button type="button">热会话</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十七、动手实现一个能跨会话续做的 Mini Harness

我们只用 Node.js 内置模块，保留最关键的状态变化。先把产品行为和实验边界划清楚。

| 部分 | 本实验 | LobsterAI |
| --- | --- | --- |
| 持久化 | 临时目录里的 JSON，重新从文件加载 | 原生会话、产品绑定和记忆文件各有职责 |
| 记忆 | 显式传项目键，缺键拒绝写入 | 真实键解析、Markdown、索引和可见性过滤 |
| 压缩 | 手选完整范围，传入固定摘要 | 计量、自动选区、摘要模型、检查点 |
| 工具 | 演示单次调用紧邻一个返回 | 还要处理多调用、连续返回及复杂消息 |
| 重试 | 仅模拟判断条件 | 实际执行预检、取消与错误传递 |

<figure class="hx"><figcaption>运行脚本时观察三份状态</figcaption><div class="hx-map"><div><span>项目规则<small>dev 在 A 使用 pnpm</small></span></div><div><span>原会话 S1<small>写入六个事件</small></span></div><div><span class="hx-custom">压缩<small>1 至 3 替换为 6</small></span></div><div><span>重新打开 S1<small>读回 0、6、4、5</small></span><span>新建 S2<small>只共享适用的记忆</small></span></div></div></figure>

将下面完整代码保存为 `mini-session-memory.mjs`，使用 Node.js 22 或更高版本运行。实验自动创建独立临时目录，结束后清理，不读取本机的 LobsterAI 数据。

```javascript
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'mini-harness-'))
const file = join(dir, 'state.json')
let db = { memory: [], sessions: {} }
function save(agent, scope, project, content) {
  if (scope === 'project' && !project) throw Error('missing project')
  const key = scope === 'project' ? project : null
  if (!db.memory.some(m => m.agent === agent &&
      m.key === key && m.content === content)) {
    db.memory.push({ agent, key, content })
  }
}
function recall(agent, project) {
  return db.memory.filter(m => m.agent === agent &&
    (m.key === null || m.key === project)).map(m => m.content)
}
function open(id) {
  return db.sessions[id] ??= { events: [], nodes: [], generation: 0 }
}
function append(s, role, text, id = null) {
  const seq = s.events.length
  s.events.push({ seq, role, text, id })
  s.nodes.push(seq)
}
function view(s) {
  return s.nodes.map(n => s.events[n])
}
function compact(s, first, last, summary) {
  const i = s.nodes.indexOf(first)
  const j = s.nodes.indexOf(last)
  const rows = view(s)
  if (i < 0 || j < i || !summary.trim()) throw Error('bad range')
  if (j >= rows.findLastIndex(r => r.role === 'user')) {
    throw Error('protect current turn')
  }
  const part = rows.slice(i, j + 1)
  for (const [k, row] of part.entries()) {
    if (row.role === 'call' &&
        (part[k+1]?.role !== 'tool' || part[k+1].id !== row.id)) {
      throw Error('split call')
    }
    if (row.role === 'tool' &&
        (part[k-1]?.role !== 'call' || part[k-1].id !== row.id)) {
      throw Error('orphan result')
    }
  }
  const seq = s.events.length
  s.events.push({ seq, role: 'summary', text: summary })
  s.nodes.splice(i, j - i + 1, seq)
  s.generation++
}
function budget(w, output) {
  const r = Math.min(output, Math.floor(w * 0.15))
  const h = Math.min(8192, Math.max(256, Math.floor(w * 0.10)))
  const t = Math.floor(Math.min(w * 0.8, w - r - h))
  if (t <= 1) return null
  return [t, Math.min(Math.floor((w - r) * 0.16), 20000, t - 1)]
}
function retry(before, after, fits, left, cancelled = false) {
  return !cancelled && after > before && fits && left > 0
}

try {
  save('dev', 'global', null, '中文')
  save('dev', 'project', 'A', 'pnpm')
  save('dev', 'project', 'A', 'pnpm')
  assert.equal(db.memory.length, 2)
  assert.throws(() => save('dev', 'project', null, 'x'), /missing project/)
  assert.deepEqual(recall('dev', 'A'), ['中文', 'pnpm'])
  assert.deepEqual(recall('dev', 'B'), ['中文'])
  assert.deepEqual(recall('writer', 'A'), [])

  const s = open('S1')
  append(s, 'user', '诊断失败用例')
  append(s, 'call', 'pnpm test', 't1')
  append(s, 'tool', 'retry.test.ts failed', 't1')
  append(s, 'assistant', '待检查超时')
  append(s, 'user', '只解释，别改文件')
  append(s, 'assistant', '先核实重试边界')
  assert.throws(() => compact(s, 1, 1, 'x'), /split call/)
  assert.throws(() => compact(s, 2, 3, 'x'), /orphan result/)
  assert.throws(() => compact(s, 1, 4, 'x'), /protect current turn/)
  assert.equal(s.generation, 0)
  compact(s, 1, 3, 'retry.test.ts 失败，超时原因待查')
  assert.deepEqual(s.nodes, [0, 6, 4, 5])
  assert.equal(s.events[2].text, 'retry.test.ts failed')
  writeFileSync(file, JSON.stringify(db))
  db = JSON.parse(readFileSync(file, 'utf8'))
  const restored = open('S1')
  assert.deepEqual(restored.nodes, [0, 6, 4, 5])
  assert.equal(view(restored)[2].text, '只解释，别改文件')
  assert.deepEqual(view(open('S2')), [])
  assert.deepEqual(recall('dev', 'A'), ['中文', 'pnpm'])
  assert.deepEqual(budget(64000, 8192), [49408, 8929])
  assert.deepEqual(budget(4096, 8192), [3073, 557])
  assert.deepEqual(budget(1000000, 65536), [800000, 20000])
  assert.equal(retry(0, 0, true, 1), false)
  assert.equal(retry(0, 1, false, 1), false)
  assert.equal(retry(0, 1, true, 0), false)
  assert.equal(retry(0, 1, true, 1, true), false)
  assert.equal(retry(0, restored.generation, true, 1), true)
  console.log('Surface:', restored.nodes.join(' -> '))
  console.log('All 23 session checks passed.')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
```

```bash
node mini-session-memory.mjs
```

预期输出如下。

```text
Surface: 0 -> 6 -> 4 -> 5
All 23 session checks passed.
```

建议在重新读文件后加上下面两行，对比原事件和当前视图。特别留意工具输出仍在 events 中，却没有作为独立消息出现在 view 中。

```javascript
console.table(restored.events)
console.table(view(restored))
```

## 十八、三个动手练习

### 练习一 · 让新会话只继承约定

为 B 仓库保存 npm。分别在 A、B 的新会话调用 recall，再尝试清空 S1 的历史。观察哪一份数据发生变化。将实验代码放在 try 块内原有断言之后。

<details><summary>查看参考实现</summary>

```javascript
save('dev', 'project', 'B', 'npm')
delete db.sessions.S1
assert.deepEqual(view(open('S1')), [])
assert.deepEqual(recall('dev', 'A'), ['中文', 'pnpm'])
assert.deepEqual(recall('dev', 'B'), ['中文', 'npm'])
```

删除会话并不会替你撤销已经写入的长期约定。真正做产品时，用户要能分别管理两类数据。

</details>

### 练习二 · 复现一次压缩后的范围错误

在压缩后的 S1 上选择从 6 到 4 的范围。先按数值过滤，再用位置切片。独立运行本练习，使用原实验的 restored。

<details><summary>查看参考实现</summary>

```javascript
const nodes = restored.nodes
assert.deepEqual(nodes.filter(n => n >= 6 && n <= 4), [])
const from = nodes.indexOf(6)
const to = nodes.indexOf(4)
assert(from >= 0 && to >= from)
assert.deepEqual(nodes.slice(from, to + 1), [6, 4])
```

这个范围适合验证读取顺序。它包含本轮用户输入，实验中的 compact 会拒绝直接压缩这段内容。

</details>

### 练习三 · 把“能否重试”变成可解释的结果

让失败日志区分取消、次数用尽、没有替换进展和仍然超限。尝试用四组参数逐个触发这些分支。

<details><summary>查看参考实现</summary>

```javascript
function explain(before, after, fits, left, cancelled) {
  if (cancelled) return 'cancelled'
  if (left <= 0) return 'limit'
  if (after <= before) return 'unchanged'
  if (!fits) return 'still too large'
  return 'retry'
}
assert.equal(explain(1, 2, true, 1, true), 'cancelled')
assert.equal(explain(1, 2, true, 0, false), 'limit')
assert.equal(explain(1, 1, true, 1, false), 'unchanged')
assert.equal(explain(1, 2, false, 1, false), 'still too large')
```

</details>

## 十九、回到第二天早上的“继续”

<figure class="hx"><figcaption>沿着故障现象反查负责的模块</figcaption><div class="hx-map"><div><span>继续<small>用户打开昨天的代码审查</small></span></div><div><span>会话绑定<small>找回 S1</small></span><span>项目确定<small>dev 与 A</small></span></div><div><span>当前视图<small>摘要与最近输入</small></span><span>长期约定<small>pnpm 与用户偏好</small></span></div><div><span class="hx-custom">组装请求<small>核对用户最后的限制、工具与窗口</small></span></div><div><span>下一步<small>读取断言并解释超时，暂不修改文件</small></span></div></div></figure>

假如助手仍然答非所问，可以按现象缩小排查范围。

| 现象 | 优先检查 | 关键证据 |
| --- | --- | --- |
| UI 有旧消息，模型却像第一次见面 | dshRuntimeAdapter | 实际原生 ID、隔离触发及当前 Surface |
| 重连后重复输出 | dshExternalSessionSync | 绑定、分页上界和同步游标 |
| 换仓库后仍在用 pnpm | projectMemoryScope | 实际写入的项目标签与候选键 |
| 搜索得到，按行读却是空 | lobsterMemoryService | Agent、路径、行号与读取范围 |
| 压缩后忽略“不要改文件” | selectOpenTurnHistory | 最新输入是否保留，摘要是否误述约束 |
| 窗口未到八成就触发压缩 | resolveCompactionBudgets | 输出预留、安全余量、新消息估计 |
| 压缩了仍然无法重试 | shouldRetryAfterOverflowCompaction | 替换代数和实际请求预检 |
| 没有输出却一直驻留 | isAgentSafeToReap | 子任务、待审批、终端与热会话状态 |

回顾这次排查，最有用的习惯是把“系统还记得吗”拆成三个可以直接验证的问题。原始记录还在吗？它属于当前 Agent 和项目吗？它真的进入了这一轮模型请求吗？

到这里，助手已经可以在用户离开后保留工作进度。接下来还有一个新的问题。如果明天早上用户没有打开电脑输入“继续”，谁来触发下一轮，又应该把执行结果送到哪里？

**第六课 · Scheduler、IM 与 Remote Control** 将围绕“如何构建一个全天候个人 AI 助手？”继续学习。
