---
title: "Scheduler、IM 与 Remote Control"
date: "2026-12-25"
description: "从一条工作日测试简报出发，追踪 LobsterAI 的本地调度、DSH 隔离执行、IM 消息路由与审批、远程命令收件箱和断线恢复。"
series: agent
topic: lobsterai-practice
lesson: 6
subtitle: "Scheduled Runs, IM Channels & Remote Control"
tags: [LobsterAI, DeepSeek Harness, Cordis, Scheduler, IM, Remote Control]
draft: false
---

**[本课实战源码](https://github.com/moliq1/MoliDSH/tree/main/LobsterAI/lesson-06/)** · [mini-always-on.mjs](https://github.com/moliq1/MoliDSH/blob/main/LobsterAI/lesson-06/mini-always-on.mjs)

[第五课](/notes/lobsterai-07/)结束时，开发专家已经知道昨天的 retry.test.ts 为什么失败。今天，你在项目群里发了一条消息。

> 每周一到周五早上八点，读取这个项目最新一次测试报告。告诉我哪些用例失败了，把结果发回这个群。只读报告，不改代码。如果没有新报告，写明缺少数据。

第二天 08:05，群里没有消息。打开桌面端却看到一条绿色的“执行成功”。这时该检查模型、定时器，还是群机器人？如果你拿出手机又点了一次执行，会不会发出两份简报？

**第六课的核心问题是，如何构建一个全天候个人 AI 助手？**

这节课沿用前五课的 [LobsterAI 源码快照 87c83fba5bd7](https://github.com/netease-youdao/lobsterai/tree/87c83fba5bd7ee2711b323f5580934651270f7dc)。我们先跟踪一条定时任务从创建到投递的全过程，再回到入口，看群消息如何进入 DSH，最后研究移动端远程命令的执行边界。文末把三条路径缩成一个可以离线运行、模拟断线的 Node.js 实验。

---

## 一、先把“手机上发来一个请求”分成三件事

在桌面端输入“检查测试报告”，通常有一个正在等待回答的用户。改成每天自动执行，就多了一个时间问题。改成群消息，又多了一个收件人问题。手机控制桌面时，还要回答“这条请求是否已经执行过”。

<figure class="hx"><figcaption>三条入口各自携带哪些信息</figcaption><div class="hx-map"><div><span>Scheduler<small>计划、到期点、运行编号</small></span><span>IM<small>平台、机器人、会话、发送人</small></span><span>Remote Control<small>账号、命令、执行许可</small></span></div><div><span class="hx-custom">桌面宿主<small>判断来源、权限和目标，选择具体处理路径</small></span></div><div><span>需要模型的任务<small>创建或继续 DSH 会话</small></span><span>控制操作<small>停止、审批或查询等</small></span></div><div><span>结果<small>运行记录、聊天回复或命令回执</small></span></div></div></figure>

| 用户动作 | 先找哪段代码 | 要追的标识 |
| --- | --- | --- |
| 每天检查一次 | LobsterScheduler | taskId、runId |
| 在项目群追问 | DshImInboundHandler | messageId、queueKey、sessionId |
| 在移动端操作桌面会话 | RemoteBridge | commandId、localSessionId、runId |
| 执行结束后主动发群 | executeDshScheduledTask | channel、accountId、to |

同一部手机可以使用聊天软件，也可以使用移动客户端。两者经过的身份检查和命令协议不同。尤其要避免一个误解，能够在 IM 中提出创建计划，并不意味着带远程控制标记的模型工具也可以创建计划。第十五节会回来看这条边界。

<figure class="hx"><figcaption>从现象选择第一条追踪线索</figcaption><section data-scenarios="[[&quot;没看到运行记录&quot;,[&quot;定位｜找到任务 T1&quot;,&quot;检查｜启用状态、下次到期时间和宿主是否在运行&quot;,&quot;下一步｜查 tick 有没有生成 runId&quot;]],[&quot;执行成功但群里没消息&quot;,[&quot;定位｜找到本次 R1&quot;,&quot;检查｜投递状态、投递错误和目标账号&quot;,&quot;下一步｜先核实是否已送达，避免盲目重跑&quot;]],[&quot;群里重复回答&quot;,[&quot;定位｜对照机器人实例和消息 ID&quot;,&quot;检查｜是否同一事件重复到达，或两次独立触发&quot;,&quot;下一步｜再查队列和会话映射&quot;]],[&quot;手机一直转圈&quot;,[&quot;定位｜找到命令 C1&quot;,&quot;检查｜对照本地收件箱、执行记录与远端回执&quot;,&quot;下一步｜先确认效果，再决定能否重试&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 从现象选择第一条追踪线索</b><div class="hx-buttons"><button type="button">没看到运行记录</button><button type="button">执行成功但群里没消息</button><button type="button">群里重复回答</button><button type="button">手机一直转圈</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 二、从一句自然语言到一条可执行的计划

回忆[第二课](/notes/lobsterai-04/)的 Host Tools。模型负责把目标整理成结构化参数，实际的计划由宿主保存。把开头的消息翻译成一次 `lobster_schedule` 调用，参数可以写成下面这样。示例只展示参数，不会创建真实任务。

```json
{
  "action": "create",
  "name": "项目测试简报",
  "scheduleKind": "cron",
  "cronExpr": "0 8 * * 1-5",
  "tz": "Asia/Shanghai",
  "prompt": "只读当前项目 reports/latest.json。核对报告时间与提交号，列出失败用例。文件不存在或没有新报告时说明原因。禁止改动文件。",
  "deliveryTarget": "current_chat"
}
```

[dshHostBridgeWiring.ts · L344–L363](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L344-L363)

```typescript
function parseScheduleFromArgs(
  args: Record<string, unknown>,
  existingSchedule?: Schedule,
): Schedule {
  const rawKind = typeof args.scheduleKind === 'string'
    ? args.scheduleKind.trim()
    : existingSchedule?.kind;

  if (rawKind === ScheduleKind.Cron) {
    const fallbackCron = existingSchedule?.kind === ScheduleKind.Cron ? existingSchedule : undefined;
    const expr = typeof args.cronExpr === 'string' && args.cronExpr.trim().length > 0
      ? args.cronExpr.trim()
      : (fallbackCron?.expr ?? '');
    if (!expr) {
      throw new Error('scheduleKind="cron" 时必须提供 5 段 cronExpr（如 "0 9 * * *"）');
    }
    const tz = typeof args.tz === 'string' && args.tz.trim().length > 0
      ? args.tz.trim()
      : (fallbackCron?.tz ?? resolveDefaultScheduleTimeZone());
    if (tz) {
```

[dshHostBridgeWiring.ts · L440–L455](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L440-L455)

```typescript
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!name) throw new Error('创建定时任务时必须提供 name');
      if (!prompt) throw new Error('创建定时任务时必须提供 prompt');
      const schedule = parseScheduleFromArgs(args);
      const enabled = typeof args.enabled === 'boolean' ? args.enabled : true;
      const trimmedWorkspaceDir = workspaceDir?.trim();
      const workingDirectory = trimmedWorkspaceDir && isAbsolute(trimmedWorkspaceDir)
        ? trimmedWorkspaceDir
        : undefined;
      const { delivery } = resolveScheduleToolDelivery({
        action: LobsterScheduleAction.Create,
        args,
        resolveActiveIm,
        resolvePopoGroup,
      });
```

[dshHostBridgeWiring.ts · L456–L471](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L456-L471)

```typescript
      const input: ScheduledTaskInput = {
        name,
        description: '',
        enabled,
        schedule,
        sessionTarget: SessionTarget.Isolated,
        wakeMode: WakeMode.Now,
        payload: {
          kind: PayloadKind.AgentTurn,
          message: prompt,
          ...(workingDirectory ? { workingDirectory } : {}),
        },
        delivery: delivery ?? { mode: DeliveryMode.None },
        agentId: agentId || 'main',
      };
      const task = scheduler.createTask(input);
```

注意宿主补上的字段。工作目录来自已有上下文，还要通过绝对路径判断。Agent 取已绑定身份或 main，任务负载是 AgentTurn，目标会话是 Isolated。这里的 Now 是任务配置字段，具体何时到期要继续看 schedule 和调度器。

<figure class="hx"><figcaption>一句话里有三个容易混在一起的参数</figcaption><div class="hx-map"><div><span>时间<small>周一到周五 08:00</small></span><span>工作<small>只读报告并找出失败项</small></span><span>投递<small>当前项目群</small></span></div><div><span>解析表达式与时区<small>schedule</small></span><span>绑定工作区与专家<small>payload、agentId</small></span><span>解析真实收件人<small>delivery</small></span></div><div><span class="hx-custom">保存任务 T1<small>后续每次触发都会产生新的运行编号</small></span></div></div></figure>

有个产品设计细节值得提前处理。“最新”和“新增”含义不同。如果报告文件今天仍指向昨天那次构建，只按文件名读取很容易误报。更严谨的做法是让报告携带构建编号、时间和提交号，明确按日期还是按上次已处理的编号判断。跨次比较还需要持久化上一次编号。这里的报告格式和路径是实验约定。

### 当前聊天怎样变成明早的收件人

[imScheduledDelivery.ts · L45–L62](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imScheduledDelivery.ts#L45-L62)

```typescript
export function buildImOriginScheduleDelivery(
  event: DshImInboundEvent,
  options?: { feishuReplyRoute?: FeishuReplyRoute | null },
): ActiveImScheduleDelivery | undefined {
  const rawPlatform = event.platform.trim().toLowerCase();
  if (!isRetainedImPlatform(rawPlatform)) return undefined;
  const chatId = event.chatId.trim();
  if (!chatId) return undefined;

  const platform: RetainedImPlatformType = rawPlatform;
  const instanceId = inboundBot(event);
  const chatType = event.chatType === ImPeerKind.Group ? ImPeerKind.Group : ImPeerKind.Direct;
  const channel = PlatformRegistry.channelOf(platform);
  const accountId = instanceId !== 'default'
    ? (platform === RetainedImPlatform.Weixin ? legacyWeixinAccountId(instanceId) : instanceId)
    : undefined;

  let to = chatId;
```

[imScheduledDelivery.ts · L155–L164](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imScheduledDelivery.ts#L155-L164)

```typescript
  if (deliveryTarget === LobsterScheduleDeliveryTarget.Desktop) {
    return { delivery: { mode: DeliveryMode.None } };
  }

  if (deliveryTarget === LobsterScheduleDeliveryTarget.CurrentChat) {
    const activeIm = params.resolveActiveIm?.();
    if (!activeIm) {
      throw new Error(t('imScheduleCurrentChatUnavailable'));
    }
    const delivery: ScheduledTaskDelivery = { ...activeIm.delivery };
```

[imScheduledDelivery.ts · L175–L184](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imScheduledDelivery.ts#L175-L184)

```typescript
  if (params.action === 'update') {
    return {};
  }

  const activeIm = params.resolveActiveIm?.();
  if (activeIm) {
    return { delivery: { ...activeIm.delivery }, activeIm };
  }
  return { delivery: { mode: DeliveryMode.None } };
}
```

创建时可以从正在交互的 IM 上下文推断投递目标。显式指定 current_chat 却没有有效聊天时会报错。更新已有任务时，不指定目标会返回空的投递补丁，这样在另一个群修改时间也不会顺便改掉收件人。显式指定 desktop 对应 DeliveryMode.None，仍可以在桌面端保留运行记录。

飞书话题、微信账号和 POPO 群有自己的转换逻辑，见 [imScheduledDelivery.ts · L63–L98](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imScheduledDelivery.ts#L63-L98) 和 [imScheduledDelivery.ts · L135–L153](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imScheduledDelivery.ts#L135-L153)。不能把屏幕上显示的群名直接当成稳定地址。

<figure class="hx"><figcaption>同一句简报请求会发到哪里</figcaption><section data-scenarios="[[&quot;群里创建&quot;,[&quot;创建｜未显式指定目标&quot;,&quot;解析｜存在活跃 IM 路由&quot;,&quot;保存｜把解析出的投递配置带进任务&quot;]],[&quot;桌面创建&quot;,[&quot;创建｜未指定目标且无 IM 来源&quot;,&quot;解析｜没有活动聊天&quot;,&quot;保存｜投递模式为 None&quot;]],[&quot;明确回当前群&quot;,[&quot;创建｜显式要求 current_chat&quot;,&quot;解析｜当前没有有效 IM 路由&quot;,&quot;结果｜报错，避免误选其他聊天&quot;]],[&quot;跨群改时间&quot;,[&quot;原计划｜发往 A 群&quot;,&quot;更新｜在 B 群仅调整时间&quot;,&quot;结果｜没有新的投递补丁，原目标保留&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 同一句简报请求会发到哪里</b><div class="hx-buttons"><button type="button">群里创建</button><button type="button">桌面创建</button><button type="button">明确回当前群</button><button type="button">跨群改时间</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 三、At、Every、Cron 的下一次运行时间

先试着写一个最短的定时助手。

```javascript
setInterval(async () => {
  const report = await readLatestReport()
  await sendToGroup(report)
}, 24 * 60 * 60 * 1000)
```

这段代码从启动时间起每隔 24 小时执行。周末、电脑休眠、进程重启、一次运行超过间隔，都需要额外处理。LobsterAI 把“算出下一个时刻”和“检查是否已经到期”拆开。

[lobsterScheduler.ts · L528–L545](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L528-L545)

```typescript
export function computeNextRunAtMs(schedule: Schedule, nowMs: number): number | null {
  if (schedule.kind === ScheduleKind.At) {
    const targetMs = Date.parse(schedule.at);
    if (!Number.isFinite(targetMs)) return null;
    return targetMs > nowMs ? targetMs : null;
  }
  if (schedule.kind === ScheduleKind.Every) {
    if (!Number.isFinite(schedule.everyMs) || schedule.everyMs <= 0) return null;
    const anchor = typeof schedule.anchorMs === 'number' && Number.isFinite(schedule.anchorMs)
      ? schedule.anchorMs
      : nowMs;
    if (anchor > nowMs) return anchor;
    const elapsed = nowMs - anchor;
    const intervals = Math.floor(elapsed / schedule.everyMs) + 1;
    return anchor + intervals * schedule.everyMs;
  }
  return computeNextCronRunMs(schedule, nowMs);
}
```

| 类型 | 输入 | 下一次如何算 |
| --- | --- | --- |
| At | 带时区的确定时刻 | 严格晚于当前时间才返回 |
| Every | 间隔和可选锚点 | 找到严格晚于当前时间的第一个周期点 |
| Cron | 日历规则与时区 | 按目标时区找下一分钟起的匹配点 |

举例，锚点 08:00，间隔 15 分钟，任务到 08:37 才结束。经过 37 分钟，向下取整得到 2 个完整间隔，再加 1，下一次就是 08:45。

[dshHostBridgeWiring.ts · L378–L387](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L378-L387)

```typescript
    const minutes = args.everyMinutes !== undefined
      ? (typeof args.everyMinutes === 'number' ? args.everyMinutes : Number(args.everyMinutes))
      : fallbackMinutes;
    if (!Number.isFinite(minutes) || minutes < 1) {
      throw new Error('scheduleKind="every" 时 everyMinutes 必须为不小于 1 的数字');
    }
    return {
      kind: ScheduleKind.Every,
      everyMs: Math.round(minutes * 60_000),
    };
```

这里有一个值得用手指跟着读的差别。上面工具分支只返回 everyMs。如果传给计算函数的计划没有 anchorMs，函数用本次计算时刻作为锚点。此时 08:37 再加 15 分钟得到 08:52。调试漂移时先看实际保存的计划。

<figure class="hx"><figcaption>同样间隔十五分钟，结束时间同为 08:37</figcaption><div class="hx-map"><div><span>有锚点<small>08:00、08:15、08:30</small></span><span>无锚点<small>从本次计算时刻开始</small></span></div><div><span>跳过已过去的周期点<small>08:37 落在两个槽之间</small></span><span>加一个完整间隔<small>08:37 加 15 分钟</small></span></div><div><span class="hx-custom">下次 08:45</span><span>下次 08:52</span></div></div></figure>

[lobsterScheduler.ts · L438–L447](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L438-L447)

```typescript
function computeNextCronRunMs(schedule: ScheduleCron, afterMs: number): number | null {
  const parsed = parseCronExpression(schedule.expr);
  // Start on the next whole minute strictly after `afterMs`.
  let candidate = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const maxSearchMs = afterMs + MAX_CRON_SEARCH_MS;

  for (let iter = 0; iter < MAX_CRON_ITERATIONS && candidate <= maxSearchMs; iter += 1) {
    const parts = getZonedDateParts(candidate, schedule.tz);

    if (!parsed.months.has(parts.month)) {
```

[lobsterScheduler.ts · L396–L403](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L396-L403)

```typescript
function cronDayMatches(parsed: ParsedCronFields, day: number, weekday: number): boolean {
  const domMatch = parsed.daysOfMonth.has(day);
  const dowMatch = parsed.daysOfWeek.has(weekday);
  if (parsed.domWildcard && parsed.dowWildcard) return true;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  return domMatch || dowMatch;
}
```

Cron 从严格晚于输入时刻的整分钟开始搜索。`0 8 * * 1-5` 在上海时区周五 08:00:00 再算下一次，会落到周一 08:00。这里的“周一至周五”不包含法定节假日或调休知识。需要交易日或企业工作日时要再查相应日历。

另一个常见陷阱是把 `0 8 1 * 1` 理解成每月第一个周一。这个实现里，日期和星期都受限时采用逻辑或。每月一号以及每个周一都会匹配。若只要首个周一，可以先限定周一，再由任务判断当月日期是否在 1 到 7 之间。

<figure class="hx"><figcaption>手算下一次触发时间</figcaption><section data-scenarios="[[&quot;一次性&quot;,[&quot;输入｜目标 08:00，当前恰好 08:00&quot;,&quot;函数｜严格大于才返回&quot;,&quot;结论｜重算返回 null，已保存到期点另由 tick 判断&quot;]],[&quot;固定锚点&quot;,[&quot;输入｜08:00 起每 15 分钟，现为 08:37&quot;,&quot;计算｜37 除以 15 向下取整再加一&quot;,&quot;结论｜第三个间隔点 08:45&quot;]],[&quot;没有锚点&quot;,[&quot;输入｜08:37 重算，间隔 15 分钟&quot;,&quot;计算｜锚点回退到当前时间&quot;,&quot;结论｜下次 08:52&quot;]],[&quot;周五八点&quot;,[&quot;输入｜上海时区，每周一至周五八点&quot;,&quot;搜索｜从周五 08:01 开始&quot;,&quot;结论｜下一次匹配是周一 08:00&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 手算下一次触发时间</b><div class="hx-buttons"><button type="button">一次性</button><button type="button">固定锚点</button><button type="button">没有锚点</button><button type="button">周五八点</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 四、为什么 tick 里要读两次任务

[lobsterScheduler.ts · L571–L580](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L571-L580)

```typescript
  constructor(options: LobsterSchedulerOptions) {
    super();
    this.db = options.db;
    this.ownership = options.ownership;
    this.executor = options.executor ?? null;
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    this.skipMissedJobs = options.skipMissedJobs ?? true;
    this.ensureSchema();
  }
```

[lobsterScheduler.ts · L638–L647](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L638-L647)

```typescript
  start(): void {
    if (this.timer) return;
    this.reconcileInterruptedRuns();
    if (this.skipMissedJobs) {
      this.reconcileMissedJobs();
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickIntervalMs);
  }
```

默认扫描间隔见 [lobsterScheduler.ts · L137–L142](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L137-L142)，为 15 秒。扫描器在宿主运行时工作。计划里写了 08:00，含义是从这个时间点开始满足到期条件。扫描延迟、前一个任务耗时和系统负载都会影响真正的启动时间。

[lobsterScheduler.ts · L1193–L1206](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L1193-L1206)

```typescript
  async tick(): Promise<string[]> {
    const nowMs = this.now();
    const firedIds: string[] = [];
    for (const candidate of this.listTasks()) {
      if (!candidate.enabled || candidate.state.nextRunAtMs === null || candidate.state.nextRunAtMs > nowMs) continue;
      if (this.runningControllers.has(candidate.id)) continue;
      // Another tick or manual run may have finished while a preceding task was awaited.
      const task = this.getTask(candidate.id);
      if (!task?.enabled || task.state.nextRunAtMs !== candidate.state.nextRunAtMs) continue;
      firedIds.push(task.id);
      await this.startTaskExecution(task, { manual: false }).completion;
    }
    return firedIds;
  }
```

假设 08:00 扫到 A、B 两项。A 执行了 40 秒。这段时间用户在设置页把 B 改到 09:00。旧数组里的 B 仍然写着 08:00。如果循环直接使用第一次读取的候选，用户明明修改了时间，任务却会照旧触发。

<figure class="hx"><figcaption>在一次 await 两侧，任务状态可能已经变化</figcaption><div class="hx-map"><div><span>08:00:00<small>候选 A、B 都到期</small></span></div><div><span>本次扫描<small>等待 A 完成</small></span><span>用户操作<small>把 B 改到 09:00</small></span></div><div><span>08:00:40<small>重新读取 B</small></span></div><div><span class="hx-custom">比较到期点<small>09:00 与候选 08:00 不同，跳过</small></span></div></div></figure>

同一次 tick 中，循环等待当前任务的 completion。外层 setInterval 用 void 发起 tick，下一次扫描可以在上次尚未结束时进入。`runningControllers` 负责拦住同一进程内已经在运行的任务。不能据此断言所有任务全局串行，也不能把内存 Map 当作跨机器锁。

[lobsterScheduler.ts · L1212–L1221](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L1212-L1221)

```typescript
  startRunNow(taskId: string): { runId: string; completion: Promise<ScheduledTaskRun> } {
    const task = this.getTask(taskId);
    if (!task) {
      throw new Error(`Scheduled task "${taskId}" not found`);
    }
    return this.startTaskExecution(task, { manual: true });
  }

  async runNow(taskId: string): Promise<ScheduledTaskRun> {
    return this.startRunNow(taskId).completion;
```

[lobsterScheduler.ts · L1224–L1239](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L1224-L1239)

```typescript
  private startTaskExecution(
    task: ScheduledTask,
    options: { manual: boolean },
  ): { runId: string; completion: Promise<ScheduledTaskRun> } {
    if (this.runningControllers.has(task.id)) {
      throw new Error(`Scheduled task "${task.id}" is already running`);
    }
    const startedMs = this.now();
    const startedIso = new Date(startedMs).toISOString();
    const runId = randomUUID();
    const controller = new AbortController();

    const nextState: TaskState = {
      ...task.state,
      runningAtMs: startedMs,
      lastStatus: TaskStatus.Running,
```

手动入口返回 runId 和 completion。前者允许 UI 立刻显示运行中，后者供需要最终结果的调用者等待。手动与自动共用启动检查。自动扫描看到正在运行会跳过，手动重复发起则可能得到 already running。

<figure class="hx"><figcaption>第二次扫描撞上第一次扫描</figcaption><section data-scenarios="[[&quot;同一任务&quot;,[&quot;扫描一｜A 启动并登记控制器&quot;,&quot;扫描二｜A 仍处于运行中&quot;,&quot;结论｜跳过同一任务&quot;]],[&quot;不同任务&quot;,[&quot;扫描一｜正在等待 A 完成&quot;,&quot;扫描二｜跳过 A 后看到已到期的 B&quot;,&quot;结论｜B 有机会在 A 完成前启动&quot;]],[&quot;用户刚改期&quot;,[&quot;候选｜B 原来应在八点执行&quot;,&quot;复读｜新的到期点变成九点&quot;,&quot;结论｜丢弃过期候选&quot;]],[&quot;手动再点&quot;,[&quot;首次｜T1 已有运行控制器&quot;,&quot;再次｜用户手动启动 T1&quot;,&quot;结论｜启动检查拒绝重复运行&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 第二次扫描撞上第一次扫描</b><div class="hx-buttons"><button type="button">同一任务</button><button type="button">不同任务</button><button type="button">用户刚改期</button><button type="button">手动再点</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 五、一条 Task 为什么要对应多条 Run

[lobsterScheduler.ts · L1241–L1263](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L1241-L1263)

```typescript
    this.db.transaction(() => {
      this.saveTaskState(task.id, nextState);
      this.db
        .prepare(`
          INSERT INTO lobster_scheduled_task_runs (
            id, task_id, session_id, session_key, status, started_at, delivery_channel
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          runId,
          task.id,
          null,
          task.sessionKey,
          TaskStatus.Running,
          startedIso,
          task.delivery.channel ?? null,
        );
      const owner = this.ownership?.remote?.sourceOwner(scheduledAutomationSourceId(task.id)) ?? this.actor;
      this.db.prepare('INSERT INTO scheduled_run_notices(run_id, scope) VALUES (?,?)')
        .run(runId, this.noticeScope(owner));
    })();
    this.runningControllers.set(task.id, controller);
    this.emit('statusUpdate', { taskId: task.id, state: nextState, enabled: task.enabled });
```

任务保存以后要做什么，运行记录保存这次发生了什么。启动事务把任务状态与新运行记录一起写入。此时 session_id 可以为空，因为实际工作会话还未准备完毕。

<figure class="hx"><figcaption>一条计划、三次独立运行</figcaption><div class="hx-map"><div><span>计划 T1<small>每周一至周五八点</small></span></div><div><span>周一 R1<small>执行成功</small></span><span>周二 R2<small>执行成功</small></span><span>周三 R3<small>执行失败</small></span></div><div><span>送达<small>群里有简报</small></span><span class="hx-custom">未送达<small>机器人离线</small></span><span>未请求<small>没有可投递结果</small></span></div></div></figure>

[lobsterScheduler.ts · L1304–L1323](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L1304-L1323)

```typescript
    try {
      if (!this.executor) {
        throw new Error('No scheduler executor configured');
      }
      runResult = await this.executor(task, controller.signal, runId);
      if (runResult.error) {
        status = TaskStatus.Error;
        errorMsg = runResult.error;
      }
    } catch (error) {
      status = TaskStatus.Error;
      errorMsg = error instanceof Error ? error.message : String(error);
    } finally {
      this.runningControllers.delete(task.id);
    }
    if (controller.signal.aborted || runResult.stopped) {
      status = TaskStatus.Stopped;
      errorMsg = null;
      runResult.deliveryStatus ??= RunDeliveryStatus.NotRequested;
    }
```

[lobsterScheduler.ts · L1329–L1339](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L1329-L1339)

```typescript
    const runRecord: ScheduledTaskRun = {
      id: runId, taskId: task.id,
      sessionId: runResult.sessionId ?? null,
      sessionKey: runResult.sessionKey ?? task.sessionKey ?? null,
      status, startedAt: startedIso, finishedAt: finishedIso, durationMs,
      error: errorMsg, summary: runResult.summary ?? null,
      deliveryError: runResult.deliveryError ?? null,
      deliveryStatus: runResult.deliveryStatus ?? (status === TaskStatus.Success && task.delivery.mode !== DeliveryMode.None
        ? RunDeliveryStatus.Delivered : RunDeliveryStatus.NotRequested),
      deliveryChannel: task.delivery.channel ?? null,
    };
```

这里要读两个状态维度。执行器返回 error 或抛错会影响 status。发送失败可以独立记录在 deliveryStatus、deliveryError 中。执行器若省略投递状态，调度器还有默认推断逻辑，所以排查时应当再核实具体执行器的返回值。

[lobsterScheduler.ts · L1341–L1360](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L1341-L1360)

```typescript
    // Scheduled one-shot `at` tasks disable automatically after firing; a manual
    // `runNow` before a future `at` timestamp preserves `enabled` and its future
    // `nextRunAtMs`. Recurring tasks compute the next slot after completion.
    const latestTask = this.readTask(task.id);
    if (!latestTask) return runRecord;
    let keepEnabled = latestTask.enabled;
    let nextRunAtMs: number | null = null;
    if (keepEnabled) {
      if (latestTask.schedule.kind === ScheduleKind.At) {
        if (isManual) {
          const futureRunMs = computeNextRunAtMs(latestTask.schedule, finishedMs);
          keepEnabled = futureRunMs !== null;
          nextRunAtMs = futureRunMs;
        } else {
          keepEnabled = false;
          nextRunAtMs = null;
        }
      } else {
        nextRunAtMs = computeNextRunAtMs(latestTask.schedule, finishedMs);
      }
```

完成后读取最新任务，避免运行期间用户关闭了计划，旧的执行结果又把它打开。一次性计划按时触发后通常关闭。提前手动试跑，如果完成时原定时刻仍在未来，则保留正式安排。

[lobsterScheduler.ts · L1363–L1382](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L1363-L1382)

```typescript
    const deliveryFailed =
      status === TaskStatus.Success && hasRunDeliveryFailure(runRecord, latestTask.delivery);
    const updatedState: TaskState = {
      nextRunAtMs,
      lastRunAtMs: startedMs,
      lastStatus: status,
      lastError: errorMsg,
      lastDurationMs: durationMs,
      runningAtMs: null,
      consecutiveErrors: status === TaskStatus.Error ? latestTask.state.consecutiveErrors + 1 : 0,
      ...(deliveryFailed ? { lastDeliveryFailed: true } : {}),
    };
    const shouldDeleteAfterRun = Boolean(
      latestTask.schedule.kind === ScheduleKind.At
      && !isManual
      && latestTask.schedule.deleteAfterRun === true
      && status === TaskStatus.Success
      && runRecord.deliveryStatus !== RunDeliveryStatus.NotDelivered
      && !runRecord.deliveryError,
    );
```

再看两个容易误读的指标。连续错误只按执行错误累计。今天生成成功但发送失败，错误计数可能回到零，同时出现 lastDeliveryFailed。即使配置了 deleteAfterRun，自动清理也要检查执行状态和投递错误。

<figure class="hx"><figcaption>任务详情页为什么是绿色</figcaption><section data-scenarios="[[&quot;正常&quot;,[&quot;执行｜摘要生成成功&quot;,&quot;发送｜通道调用成功&quot;,&quot;记录｜执行成功，已投递&quot;]],[&quot;机器人离线&quot;,[&quot;执行｜摘要生成成功&quot;,&quot;发送｜通道抛错&quot;,&quot;记录｜执行成功，未投递，另存投递错误&quot;]],[&quot;仅桌面&quot;,[&quot;执行｜摘要生成成功&quot;,&quot;目标｜投递模式为 None&quot;,&quot;记录｜执行成功，未请求投递&quot;]],[&quot;用户停止&quot;,[&quot;执行｜收到中止信号&quot;,&quot;结算｜状态记为 Stopped&quot;,&quot;记录｜检查是否已有副作用，停止不提供回滚&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 任务详情页为什么是绿色</b><div class="hx-buttons"><button type="button">正常</button><button type="button">机器人离线</button><button type="button">仅桌面</button><button type="button">用户停止</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 六、关机、休眠、进程崩溃之后

“全天候”有一个经常被忽略的条件。这里跟踪的是桌面宿主里的本地调度器。电脑关机期间没有这个进程替你执行代码。把规则写进数据库可以在重启时恢复计划，但不能给断电的设备提供算力。

[lobsterScheduler.ts · L671–L691](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L671-L691)

```typescript
  private reconcileInterruptedRuns(): void {
    const closeRuns = this.db.prepare(`
      UPDATE lobster_scheduled_task_runs SET status = ?, finished_at = ?, delivery_status = ?
      WHERE task_id = ? AND status = ?
    `);
    const now = this.now();
    const finishedAt = new Date(now).toISOString();
    this.db.transaction(() => {
      for (const task of this.listTasks()) {
        if (this.runningControllers.has(task.id)) continue;
        closeRuns.run(TaskStatus.Stopped, finishedAt, RunDeliveryStatus.NotRequested, task.id, TaskStatus.Running);
        if (task.state.runningAtMs !== null || task.state.lastStatus === TaskStatus.Running) {
          const nextRunAtMs = task.enabled ? computeNextRunAtMs(task.schedule, now) : null;
          const enabled =
            task.enabled
            && (task.schedule.kind !== ScheduleKind.At || nextRunAtMs !== null);
          const state: TaskState = {
            ...task.state,
            nextRunAtMs: enabled ? nextRunAtMs : null,
            lastRunAtMs: task.state.runningAtMs ?? task.state.lastRunAtMs,
            lastStatus: TaskStatus.Stopped,
```

启动先核对上次未收尾的运行。数据库仍写着 Running，进程里却没有对应控制器时，旧运行会按 Stopped 收尾，再根据任务配置处理后续安排。若昨天已经发过群消息，只是来不及写回结果，Stopped 也无法证明消息没有发出。

[lobsterScheduler.ts · L707–L729](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L707-L729)

```typescript
  reconcileMissedJobs(): number {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    let skipped = 0;
    for (const task of this.listTasks()) {
      if (!task.enabled || this.runningControllers.has(task.id)) continue;
      if (task.state.nextRunAtMs !== null && task.state.nextRunAtMs < nowMs - this.tickIntervalMs) {
        const nextRunAtMs = computeNextRunAtMs(task.schedule, nowMs);
        task.state.nextRunAtMs = nextRunAtMs;
        const keepEnabled =
          task.schedule.kind === ScheduleKind.At ? nextRunAtMs !== null : task.enabled;
        if (keepEnabled !== task.enabled) {
          this.db
            .prepare('UPDATE lobster_scheduled_tasks SET enabled = ?, state_json = ?, updated_at = ? WHERE id = ?')
            .run(keepEnabled ? 1 : 0, JSON.stringify(task.state), nowIso, task.id);
        } else {
          this.saveTaskState(task.id, task.state);
        }
        this.emit('statusUpdate', { taskId: task.id, state: task.state, enabled: keepEnabled });
        skipped += 1;
      }
    }
    return skipped;
```

默认 skipMissedJobs 开启。上面是明确调用 reconcileMissedJobs 时的行为。落后超过一个扫描间隔才进入跳过分支，严格小于号决定了边界。普通 tick 本身只检查是否到期，不能把启动恢复规则无条件套在每一次延迟扫描上。

<figure class="hx"><figcaption>08:00 的计划，08:20 才启动宿主</figcaption><div class="hx-map"><div><span>启动<small>检查上次中断的运行</small></span></div><div><span>曾在跑<small>旧运行按停止收尾</small></span><span>未开始<small>核对已错过的到期点</small></span></div><div><span>一次性已过期<small>没有下一个时刻</small></span><span>重复计划<small>计算未来下一次</small></span></div><div><span class="hx-custom">恢复扫描<small>本路径不会逐条补发离线期间的简报</small></span></div></div></figure>

<figure class="hx"><figcaption>启动时错过了几秒</figcaption><section data-scenarios="[[&quot;迟到十秒&quot;,[&quot;启动｜08:00:10&quot;,&quot;判断｜落后十秒，小于默认间隔&quot;,&quot;结论｜保留候选，后续扫描再判断&quot;]],[&quot;迟到十五秒&quot;,[&quot;启动｜08:00:15&quot;,&quot;判断｜刚好一个间隔，严格小于不成立&quot;,&quot;结论｜这次清理不跳过&quot;]],[&quot;迟到二十分钟&quot;,[&quot;启动｜08:20，周期任务&quot;,&quot;判断｜已超过默认间隔&quot;,&quot;结论｜重算未来时间，不逐条补跑&quot;]],[&quot;中断重启&quot;,[&quot;证据｜旧记录为 Running，控制器已丢失&quot;,&quot;清理｜旧运行记为 Stopped&quot;,&quot;结论｜先核实外部效果，按计划计算未来时刻&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 启动时错过了几秒</b><div class="hx-buttons"><button type="button">迟到十秒</button><button type="button">迟到十五秒</button><button type="button">迟到二十分钟</button><button type="button">中断重启</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 七、到点之后，究竟是谁启动了 Agent

读到这里可能会觉得调度器很长，但它只调用了一个 executor。接下来打开 `dshScheduledTurn.ts`，看看实际执行一次计划需要哪些准备。

[dshScheduledTurn.ts · L262–L279](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L262-L279)

```typescript
  signal.throwIfAborted();
  if (!deps.hostManager.isReady()) {
    await deps.hostManager.start();
  }
  signal.throwIfAborted();

  const store = deps.coworkStore;
  const sourceId = scheduledAutomationSourceId(task.id);
  const agentId = task.agentId || DefaultAgentId;
  const creationOptions = automationSessionOptions(store, sourceId);
  if (store.agentOwnership?.canView(agentId, creationOptions.owner) === false) {
    console.warn(`[DshScheduledTurn] Agent access denied task=${task.id} agent=${agentId} sourceBound=${!!creationOptions.owner}`);
    throw new Error('Scheduled task agent is unavailable');
  }
  const { payload } = task;
  const promptText = payload.kind === PayloadKind.AgentTurn ? payload.message : payload.text;
  const popoGroup = task.delivery.mode === DeliveryMode.Announce && isPopoGroupDelivery(task.delivery.channel, task.delivery.to);
  const imDeliveryInstruction = scheduledImDeliveryInstruction(task.delivery);
```

宿主还没就绪时先启动。检查信号出现了两次，因为等待启动的过程中用户可以取消任务。来源由任务 ID 派生，Agent 还要经过所属账号的可见性检查。一个月前能使用的专家，今天可能已经被移除。

[dshScheduledTurn.ts · L314–L330](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L314-L330)

```typescript
  const sessionId = store.prepareScheduledTaskSession({
    taskId: task.id, agentId, title: `[${t('cronSessionPrefix')}] ${task.name}`, cwd, modelOverride,
  });

  let stopped = false;
  try {
    const turnOptions = prepareAutomationTurn(store, sessionId, sourceId);
    if (turnOptions.localTurnEvidence && store.remote
      && (store.remote.activeDecisionRun(sessionId) || store.remote.get(`inputFence:${sessionId}`))) {
      // startSession rotates the native session. Recover the previous request while
      // its binding is still intact and before appending another user message.
      await store.remote.waitRunRecovery();
      signal.throwIfAborted();
      if (!await deps.reconcileSession?.(sessionId)) throw new Error(t('scheduledPreviousRunUnconfirmed'));
      signal.throwIfAborted();
      turnOptions.checkAccount?.();
    }
```

[dshScheduledTurn.ts · L331–L339](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L331-L339)

```typescript
    stopped = await runScheduledTurn(
      deps.runtimeAdapter,
      sessionId,
      agentId,
      promptText,
      signal,
      { timeoutSeconds, requestId: runId, turnOptions: imDeliveryInstruction
        ? { ...turnOptions, imDeliveryInstruction } : turnOptions },
    );
```

这里有三种不同的“继续”。用户在桌面上继续浏览同一个任务的历史。调度器在同一条计划下增加新的运行。模型这次执行却可以从新的原生会话开始。对应第五课的代码如下。

[dshRuntimeAdapter.ts · L4056–L4059](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4056-L4059)

```typescript
    const isolatedScheduledRun = !params.isContinue && Boolean(session.scheduledTaskId);
    if (isolatedScheduledRun && (this.startingTurns.has(sessionId) || this.activeTurns.has(sessionId))) {
      throw new Error(t('scheduledConversationBusy'));
    }
```

[dshRuntimeAdapter.ts · L4235–L4244](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4235-L4244)

```typescript
      // Scheduled runs share a local transcript, but each trigger starts with an empty model context.
      const existingDshSessionId = isolatedScheduledRun ? null : this.resolveExistingDshSessionId(sessionId);
      let dshSessionId = existingDshSessionId;
      let lazyBridgePrefix = '';
      if (!dshSessionId) {
        const previousClaudeSessionId = session.claudeSessionId;
        const staged = pendingModelBinding(this.store.remote, sessionId, previousClaudeSessionId);
        const requestedAgentPreset = session.dshAgentPreset?.trim();
        const nativeId = staged.read() ?? (await client.createSession({
          cwd: params.workspaceRoot || session.cwd,
```

<figure class="hx"><figcaption>昨天和今天的简报在界面上挨着，模型看到的历史却不同</figcaption><div class="hx-map"><div><span>计划 T1<small>prepareScheduledTaskSession</small></span></div><div><span>产品会话 S1<small>按任务组织展示记录</small></span></div><div><span>昨天 R1<small>原生会话 D1</small></span><span>今天 R2<small>原生会话 D2</small></span></div><div><span class="hx-custom">结果定位<small>按 sessionId 与 runId 找当次摘要</small></span></div></div></figure>

当上次运行还有待确认的远程决策或输入保护标记时，源码先等恢复、检查会话，再切换原生绑定。若先换掉绑定，就可能失去确认上一轮所需的证据。

因此，“把昨天结果附在今天报告里”需要明确的数据来源，例如按构建号读取两份报告。只在提示里写“像昨天一样”，不一定能取回昨天的内容。

### 提交成功和运行完成有什么区别

[dshScheduledTurn.ts · L99–L118](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L99-L118)

```typescript
  const wasStopped = await new Promise<boolean>((resolve, reject) => {
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      runtime.off('complete', complete);
      runtime.off('error', fail);
      runtime.off('sessionStopped', stopped);
      signal.removeEventListener('abort', abort);
    };
    const complete = (id: string) => {
      if (settled || id !== sessionId) return;
      settled = true;
      cleanup();
      resolve(false);
    };
```

[dshScheduledTurn.ts · L119–L141](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L119-L141)

```typescript
    const stopped = (id: string) => {
      if (settled || id !== sessionId) return;
      settled = true;
      cleanup();
      resolve(true);
    };
    const fail = (id: string, message: string) => {
      if (settled || id !== sessionId) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };
    const abort = () => {
      if (settled) return;
      try {
        runtime.stopSession(sessionId);
        stopped(sessionId);
      } catch (error) {
        settled = true;
        cleanup();
        reject(error);
      }
    };
```

[dshScheduledTurn.ts · L143–L166](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L143-L166)

```typescript
    runtime.on('complete', complete);
    runtime.on('error', fail);
    runtime.on('sessionStopped', stopped);
    signal.addEventListener('abort', abort, { once: true });

    if (timeoutMs !== undefined) {
      timeoutHandle = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          runtime.stopSession(sessionId);
        } catch {
          // Best-effort cancellation of timed-out DSH turn.
        }
        reject(new Error(`Scheduled task timed out after ${label}`));
      }, timeoutMs);
    }

    submission = runtime.startSession(sessionId, prompt, { agentId, autoApprove: true, requestId: options?.requestId, ...options?.turnOptions });
    void submission.catch(error => {
      if (settled) return;
      settled = true;
      cleanup();
```

如果把这几段翻译成日常开发语言，可以按以下次序理解。

1. 为这一次等待建立 Promise，同时记录是否已经结束。
2. 先订阅完成、失败、停止，再启动会话。其他会话的事件要忽略。
3. 启动本身失败也要结束等待。若正常启动，则继续等本轮的终态事件。
4. 设置了有效超时时间时，计时器到点会尝试停止运行并拒绝等待。通过 settled 和 cleanup 避免迟来的事件重复结算。

`autoApprove: true` 是这个调用点传给运行时的选项，后面还有 turnOptions 展开。不能由此推断任意工具动作都获准执行。回到[第三课](/notes/lobsterai-05/)，工具披露、身份范围与执行检查仍要逐层看。无人值守的读报告任务，最好只开放读取所需目录的能力，避免把一句“不要改文件”当作权限控制。

<figure class="hx"><figcaption>谁先结束这次等待</figcaption><section data-scenarios="[[&quot;正常完成&quot;,[&quot;提交｜会话已开始，等待终态&quot;,&quot;事件｜收到对应 sessionId 的 complete&quot;,&quot;结束｜清理订阅和计时器&quot;]],[&quot;其他会话先结束&quot;,[&quot;等待｜当前会话 S1&quot;,&quot;事件｜S2 先完成&quot;,&quot;处理｜忽略 S2，继续等待 S1&quot;]],[&quot;超时&quot;,[&quot;计时｜已配置 timeoutSeconds&quot;,&quot;触发｜先标记结束并移除监听，再尝试停止&quot;,&quot;迟到｜后来的完成事件不能把本次改判成功&quot;]],[&quot;主动取消&quot;,[&quot;发起｜用户点击停止&quot;,&quot;传递｜AbortSignal 通知执行器&quot;,&quot;结算｜按停止处理，已经发生的外部操作另行核实&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 谁先结束这次等待</b><div class="hx-buttons"><button type="button">正常完成</button><button type="button">其他会话先结束</button><button type="button">超时</button><button type="button">主动取消</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 八、08:05 的谜底，模型写完了，消息还没到

[dshScheduledTurn.ts · L354–L365](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L354-L365)

```typescript
  const summary = store.getScheduledRunSummary(sessionId, runId);

  let deliveryStatus: RunDeliveryStatus = RunDeliveryStatus.NotRequested;
  let deliveryError: string | null = null;
  if (
    task.delivery.mode === DeliveryMode.Announce
    && task.delivery.channel
    && task.delivery.to
    && deps.channelsBundleDir
    && deps.channelsBridge
  ) {
    try {
```

[dshScheduledTurn.ts · L366–L381](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L366-L381)

```typescript
      const platform = PlatformRegistry.platformOfChannel(task.delivery.channel) ?? task.delivery.channel;
      if (!canUseAutomationSource(store, imAutomationSourceId(platform, task.delivery.accountId))) throw new Error('Delivery channel belongs to another account');
      const text = summary || `[${task.name}] Completed.`;
      const message = popoGroup ? scheduledPopoMessage(task.delivery, promptText, text) : { text };
      await deps.channelsBridge.sendProactiveMessage({
        platform: task.delivery.channel,
        instanceId: task.delivery.accountId,
        chatId: task.delivery.to,
        ...message,
        workspaceRoot: cwd,
      });
      deliveryStatus = RunDeliveryStatus.Delivered;
    } catch (error) {
      deliveryStatus = RunDeliveryStatus.NotDelivered;
      deliveryError = error instanceof Error ? error.message : String(error);
    }
```

生成结束先用 sessionId 和 runId 找这一轮摘要。Announce 还需要渠道、目标、通道包与桥接对象。条件满足后再次检查目标通道属于哪个账号。没有摘要时，这里还有一条 Completed 的兜底文字。群里出现“完成”不能证明报告内容完整。

[dshChannelsBridge.ts · L242–L260](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshChannelsBridge.ts#L242-L260)

```typescript
  async sendProactiveMessage(params: {
    platform: string;
    instanceId?: string;
    chatId: string;
    text: string;
    replyContext?: Record<string, unknown>;
    workspaceRoot?: string;
    replyFooter?: string;
    finishText?: (text: string) => Promise<boolean>;
  }): Promise<Record<string, unknown>> {
    const rawPlatform = params.platform.trim().toLowerCase();
    const resolvedPlatform = PlatformRegistry.platformOfChannel(rawPlatform) ?? rawPlatform;
    if (!isRetainedImPlatform(resolvedPlatform)) {
      throw new Error(`Platform "${params.platform}" is retired and no longer supported`);
    }
    const route = resolvedPlatform === RetainedImPlatform.Feishu ? parseFeishuReplyRoute(params.chatId) : null;
    if (route && !route.replyToMessageId) {
      throw new Error('Feishu topic delivery needs a message from the target topic');
    }
```

举一个具体故障，飞书话题地址虽然能够解析，但缺少用来回复的消息标识。桥接层会抛出错误，上层捕获后写入 NotDelivered 和 deliveryError。模型生成的内容仍然可以保留。

<figure class="hx"><figcaption>T1 的运行记录怎样解释群里没有消息</figcaption><div class="hx-map"><div><span>R1<small>执行器取得当次摘要</small></span></div><div><span>None<small>无需外发</small></span><span>Announce<small>通道主动投递</small></span><span>Webhook<small>发出 HTTP 请求</small></span></div><div><span class="hx-custom">记录执行状态<small>任务本身是否成功</small></span></div><div><span>另记投递结果<small>是否请求、通道是否返回成功、错误原因</small></span></div></div></figure>

[dshScheduledTurn.ts · L382–L407](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L382-L407)

```typescript
  } else if (task.delivery.mode === DeliveryMode.Webhook) {
    try {
      await deliverScheduledTaskWebhook(
        task.delivery.to,
        {
          taskId: task.id,
          taskName: task.name,
          sessionId,
          summary,
          text: summary || `[${task.name}] Completed.`,
          completedAt: new Date().toISOString(),
        },
        { timeoutMs: deps.webhookTimeoutMs, signal },
      );
      deliveryStatus = RunDeliveryStatus.Delivered;
    } catch (error) {
      deliveryStatus = RunDeliveryStatus.NotDelivered;
      deliveryError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    sessionId,
    summary,
    deliveryStatus,
    deliveryError,
```

[dshScheduledTurn.ts · L222–L237](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L222-L237)

```typescript
  try {
    const response = await fetch(parsed.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'LobsterAI-Scheduler/1.0',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      const snippet = bodyText.trim().slice(0, MAX_WEBHOOK_ERROR_SNIPPET);
      throw new Error(
        `Webhook returned HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`,
      );
```

Webhook 路径检查 HTTP 响应。接收端已经完成处理，响应却在网络中丢失，也可能在发送端表现为失败。通道调用返回成功同样不代表群成员已经阅读消息。**排查缺报时先找原始结果和接收端证据，再决定是否需要重发或重新计算。**

下面的记录是为便于阅读做的示意，省略其他字段。

```json
{
  "taskId": "T1",
  "runId": "R1",
  "status": "Success",
  "summary": "retry.test.ts 失败，构建 184",
  "deliveryStatus": "NotDelivered",
  "deliveryError": "Feishu topic delivery needs a message from the target topic"
}
```

<figure class="hx"><figcaption>根据证据决定下一步</figcaption><section data-scenarios="[[&quot;内容正确，地址失效&quot;,[&quot;证据｜有本轮摘要，渠道返回目标错误&quot;,&quot;处理｜核对并修复话题路由&quot;,&quot;下一步｜确认未送达后优先复用原结果&quot;]],[&quot;内容缺失&quot;,[&quot;证据｜群里只有 Completed&quot;,&quot;检查｜核对 runId、模型输出和摘要提取&quot;,&quot;下一步｜确认报告是否生成，避免只排查网络&quot;]],[&quot;网络超时&quot;,[&quot;证据｜接收端可能已经处理&quot;,&quot;检查｜对照接收日志或业务编号&quot;,&quot;下一步｜不能确认时保留未知，避免自动重复发送&quot;]],[&quot;没有请求投递&quot;,[&quot;证据｜投递状态为 NotRequested&quot;,&quot;检查｜目标模式、组件就绪状态以及任务是否停止&quot;,&quot;下一步｜先查有没有进入发送分支&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 根据证据决定下一步</b><div class="hx-buttons"><button type="button">内容正确，地址失效</button><button type="button">内容缺失</button><button type="button">网络超时</button><button type="button">没有请求投递</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 九、回到第一课，IM 为什么也能做成一个 Bundle

[第一课](/notes/lobsterai-02/)里我们看过 Cordis 如何组合插件。现在打开另外一个包的补丁文件。

[cordis.patch.yml · L1–L7](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-channels/cordis.patch.yml#L1-L7)

```yaml
# LobsterAI IM Channels Bundle (@lobsterai/dsh-channels)
# Layered ctx.channels service supporting the retained IM platforms:
# Feishu/Lark, Weixin, DingTalk, WeCom, QQ, Telegram, Discord, POPO.

- insert:
    - id: lobster-channels-service
      name: './plugins/channels-service.mjs'
```

[channels-service.mjs · L45–L57](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-channels/plugins/channels-service.mjs#L45-L57)

```javascript
export function apply(ctx) {
  const manager = new ChannelManager({
    ctx,
    bridgeNotify: notifyElectronBridge,
  });

  // Cordis can remount this service without restarting the host. Ask Electron for
  // its current enabled instances again, including ownership and auth filtering.
  let superseded = false;
  let pending = Promise.resolve();
  const shutdown = () => {
    superseded = true;
    // An in-flight sync can itself be waiting for a driver that needs aborting.
```

[channels-service.mjs · L69–L86](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-channels/plugins/channels-service.mjs#L69-L86)

```javascript
  ctx.connection.fetch.register({
    path: CHANNELS_ROUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: 'Request body must be valid JSON' }, 400);
      }

      const action = body && typeof body === 'object' ? body.action : undefined;
      const payload = body && typeof body === 'object' ? body.payload : undefined;

      try {
        switch (action) {
          case 'listStatus':
```

[channels-service.mjs · L126–L140](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-channels/plugins/channels-service.mjs#L126-L140)

```javascript
          case 'send': {
            const p = payload && typeof payload === 'object' ? payload : {};
            // An online bot can receive commands while another is still connecting.
            if (!superseded && !manager.isConnected(p.platform, p.instanceId)) await ready;
            const result = await manager.send({
              platform: p.platform,
              instanceId: p.instanceId,
              chatId: p.chatId,
              text: p.text,
              file: p.file,
              replyContext: p.replyContext,
            });
            return jsonResponse({ ok: true, result });
          }
```

[channels-service.mjs · L175–L177](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-channels/plugins/channels-service.mjs#L175-L177)

```javascript
  });

  ctx.effect(() => shutdown, 'lobster-channels-service cleanup');
```

把这里和前面的 sendProactiveMessage 放在一起。宿主负责知道应该对哪个账号、哪段会话发消息。通道服务处理实例状态、发送动作和平台差异。注册服务时也登记关闭操作，这就接上了 Cordis 的资源回收机制。

<figure class="hx"><figcaption>同一组通道有两个方向</figcaption><div class="hx-map"><div><span>聊天平台<small>用户发来消息</small></span><span>桌面任务<small>需要主动通知</small></span></div><div><span>入站<small>平台事件进入宿主</small></span><span>出站<small>桥接层提交发送动作</small></span></div><div><span>DshImInboundHandler<small>去重、路由、排队</small></span><span>Channels Service<small>查找实例、调用驱动</small></span></div><div><span class="hx-custom">区分主动通知和原消息回复<small>两者需要的上下文可能不同</small></span></div></div></figure>

### 机器人收到了，是否就该交给模型

以 Telegram 和 Discord 使用的严格策略辅助函数为例。各平台有自己的接入逻辑，下面的默认值不应推广到所有驱动。

[access-policy.mjs · L64–L80](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-channels/plugins/drivers/access-policy.mjs#L64-L80)

```javascript
export function isStrictDirectMessageAllowed(config, senderId, prefixPattern) {
  const policy = String(config?.dmPolicy || StrictAccessPolicy.Allowlist).trim().toLowerCase();
  const allowFrom = Array.isArray(config?.allowFrom) ? config.allowFrom : [];

  if (policy === StrictAccessPolicy.Disabled) {
    return false;
  }
  if (policy === StrictAccessPolicy.Open) {
    const hasRules = allowFrom.some((entry) => normalizeAllowlistEntry(entry, prefixPattern) !== '');
    if (!hasRules) return true;
    return matchesStrictAllowlist(allowFrom, [senderId], prefixPattern);
  }
  if (policy === StrictAccessPolicy.Allowlist || policy === StrictAccessPolicy.Pairing) {
    return matchesStrictAllowlist(allowFrom, [senderId], prefixPattern);
  }
  return false;
}
```

[access-policy.mjs · L96–L109](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-channels/plugins/drivers/access-policy.mjs#L96-L109)

```javascript
export function isStrictGroupMessageAllowed(config, options) {
  const policy = String(config?.groupPolicy || StrictAccessPolicy.Allowlist).trim().toLowerCase();
  if (policy === StrictAccessPolicy.Disabled) {
    return false;
  }

  const groupAllowFrom = Array.isArray(config?.groupAllowFrom) ? config.groupAllowFrom : [];
  if (policy === StrictAccessPolicy.Allowlist) {
    if (!matchesStrictAllowlist(groupAllowFrom, options.groupCandidates, options.groupPrefixPattern)) {
      return false;
    }
  } else if (policy !== StrictAccessPolicy.Open) {
    return false;
  }
```

[access-policy.mjs · L111–L122](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-channels/plugins/drivers/access-policy.mjs#L111-L122)

```javascript
  const scopedAllowFrom = Array.isArray(options.groupConfig?.allowFrom)
    ? options.groupConfig.allowFrom
    : [];
  const hasScopedRules = scopedAllowFrom.some(
    (entry) => normalizeAllowlistEntry(entry, options.senderPrefixPattern) !== '',
  );
  if (hasScopedRules && !matchesStrictAllowlist(scopedAllowFrom, [options.senderId], options.senderPrefixPattern)) {
    return false;
  }

  return true;
}
```

私聊的 open 模式如果仍配置了有效 allowFrom，就继续按名单匹配。群聊先看群本身是否允许，再看该群有没有单独限制发送者。把群放进白名单和把群里所有人设为管理员是两件事。

<figure class="hx"><figcaption>一条消息能否通过严格策略</figcaption><section data-scenarios="[[&quot;私聊默认&quot;,[&quot;策略｜未指定 dmPolicy&quot;,&quot;来源｜发送者不在允许名单&quot;,&quot;结果｜这条策略不放行&quot;]],[&quot;开放但有名单&quot;,[&quot;策略｜open，同时配置有效名单&quot;,&quot;来源｜发送者不在名单&quot;,&quot;结果｜仍需匹配，不能进入&quot;]],[&quot;群已允许&quot;,[&quot;群检查｜目标群通过群名单&quot;,&quot;成员检查｜群内另有名单且此人不匹配&quot;,&quot;结果｜拒绝这条消息&quot;]],[&quot;群和成员均匹配&quot;,[&quot;群检查｜群符合要求&quot;,&quot;成员检查｜发送者也符合要求&quot;,&quot;结果｜通过这一层，后面还有宿主与命令检查&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 一条消息能否通过严格策略</b><div class="hx-buttons"><button type="button">私聊默认</button><button type="button">开放但有名单</button><button type="button">群已允许</button><button type="button">群和成员均匹配</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十、同一个群里，两个人同时问问题会怎样

先找 `DshImInboundHandler`。读这一段请记住两个键，去重键回答“这条消息来过吗”，队列键回答“这条消息和谁排在一起”。

[dshImInboundHandler.ts · L485–L506](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L485-L506)

```typescript
    const event: QueuedImEvent = { ...inbound, desktopOwner };
    const platform = event.platform.trim().toLowerCase();
    const instanceId = inboundBot(event);
    const agentId = event.agentId?.trim() || 'main';

    const sourceId = imAutomationSourceId(platform, instanceId);
    if (!canUseAutomationSource(this.deps.coworkStore, sourceId)) {
      console.warn(`[DshImInbound] Source access denied platform=${platform} agent=${agentId}`);
      return Promise.resolve();
    }
    if (event.messageId) {
      const dedupeKey = `${platform}:${instanceId}:${event.messageId}`;
      if (this.seenMessageIds.has(dedupeKey)) {
        return Promise.resolve();
      }
      this.seenMessageIds.add(dedupeKey);
      while (this.seenMessageIds.size > MAX_SEEN_MESSAGE_IDS) {
        const oldest = this.seenMessageIds.values().next().value;
        if (oldest === undefined) break;
        this.seenMessageIds.delete(oldest);
      }
    }
```

来源访问检查在前面。有 messageId 时，按平台、机器人实例和消息编号构造去重键。[dshImInboundHandler.ts · L179–L182](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L179-L182) 给出的上限是 512，超过后淘汰最早项。没有 ID 时跳过这一层。这个有界内存集合可以吸收近期的重复事件，进程重启后还要另看持久化机制。

[dshImInboundHandler.ts · L508–L512](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L508-L512)

```typescript
    const identity = resolveImQueueIdentity(event, this.deps.imStore);
    if (!identity) return Promise.resolve();
    const { queueKey } = identity;

    const parsedCommand = parseInboundSlashCommand(event);
```

[imConversationRoute.ts · L220–L240](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imConversationRoute.ts#L220-L240)

```typescript
export function resolveImQueueIdentity(
  event: ImConversationRouteEvent,
  imStore: Pick<ImRouteIMStorePort, 'resolveQQGroupPeer'>,
): ResolvedImQueueIdentity | null {
  const platform = event.platform.trim().toLowerCase();
  if (!isRetainedImPlatform(platform)) return null;
  const instanceId = inboundBot(event);
  const agentId = event.agentId?.trim() || 'main';
  const thread = readFeishuThread(event);
  const groupId = groupConversationId(event);
  const unionId = event.replyContext?.unionGroupOpenId;
  const queueGroupId = platform === RetainedImPlatform.QQ && groupId
    ? imStore.resolveQQGroupPeer(
        buildMappingPlatform(platform, instanceId),
        groupId,
        typeof unionId === 'string' ? unionId.trim() : undefined,
      )
    : groupId;
  const conversationId = thread
    ? buildFeishuTopicConversationId(event.chatId, thread.rootMessageId || thread.threadId)
    : queueGroupId ?? event.chatId.trim();
```

[imConversationRoute.ts · L241–L256](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imConversationRoute.ts#L241-L256)

```typescript
  const queueKey = JSON.stringify([
    platform,
    sharedGroupId(event, groupId, !!thread) ? null : instanceId,
    conversationId,
    agentId,
  ]);
  return {
    platform,
    instanceId,
    agentId,
    thread,
    groupId,
    conversationId,
    queueKey,
  };
}
```

[imConversationRoute.ts · L211–L218](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imConversationRoute.ts#L211-L218)

```typescript
export function sharedGroupId(
  event: Pick<ImConversationRouteEvent, 'platform' | 'replyContext'>,
  groupId: string | null,
  threaded: boolean,
): string | null {
  if (threaded || (event.platform === RetainedImPlatform.DingTalk && event.replyContext?.useGroupSession === false)) return null;
  return groupId;
}
```

先看一个普通共享群的简化结果，再看飞书话题。下面的会话字符串用来表示身份关系，真实格式以路由构造函数为准。

```javascript
const shared = ["feishu", null, "group-A", "dev"]
const topic1 = ["feishu", "bot-1", "group-A:topic-1", "dev"]
const topic2 = ["feishu", "bot-1", "group-A:topic-2", "dev"]
```

共享群可以在队列键的实例位置使用 null。话题会保留实例，并通过根消息或话题 ID 区别讨论。QQ 还有群身份归一化，钉钉显式关闭群会话也会影响共享判断。不要简单把 senderId 拼进所有队列键，否则同一场群讨论会被拆散。

<figure class="hx"><figcaption>对照四种标识</figcaption><div class="hx-map"><div><span>messageId<small>平台消息去重</small></span><span>queueKey<small>调度正在到达的消息</small></span></div><div><span>会话路由<small>从当前事件解析已保存映射</small></span></div><div><span>sessionId<small>决定续聊还是新建</small></span><span>replyContext<small>确定当前怎样回复</small></span></div></div></figure>

[dshImInboundHandler.ts · L222–L225](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L222-L225)

```typescript
function sameGroupTurn(first: DshImInboundEvent, next: DshImInboundEvent): boolean {
  return first === next || Boolean(first.senderId && first.senderId === next.senderId
    && inboundBot(first) === inboundBot(next));
}
```

[dshImInboundHandler.ts · L653–L677](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L653-L677)

```typescript
    state.pendingEvents.push(event);
    if (state.firstPendingAt === null) {
      state.firstPendingAt = Date.now();
    }

    const activeRun = state.activeRun;
    if (activeRun && sameDesktopAccount(event.desktopOwner, activeRun.events[0].desktopOwner)) {
      // Interrupt the in-flight turn immediately so rapid multi-image bursts or
      // follow-up corrections don't wait for the stale reply to finish.
      const isIncomingNewBarrier = this.isNewSessionBarrier(event);
      const canInterrupt = isIncomingNewBarrier
        || event.chatType !== ImPeerKind.Group
        || state.pendingEvents.every(pending => sameGroupTurn(activeRun.events[0], pending));
      if (!activeRun.isNewSessionBarrier && !this.isNewSessionBarrier(activeRun.events[0]) && canInterrupt && options.interruptActiveRun && !state.activeRun.interrupted) {
        state.activeRun.interrupted = true;
        if (isIncomingNewBarrier) {
          state.activeRun.discardOnStop = true;
        }
        if (state.activeRun.sessionId) {
          console.log(
            `[DshImInbound] Interrupting active turn platform=${event.platform} session=${state.activeRun.sessionId} due to new inbound message`,
          );
          void this.requestStopSession(state.activeRun.sessionId);
        }
      }
```

假设小林发来“看下所有用例”，随后补一句“只看失败的”。旧回答还没生成完时，允许中断的分支会请求停止旧会话。若第二句话来自同群的小周，共享队列并不表示两句话是同一个人的连续修正。这里还要验证发送人和机器人，并考虑新会话命令、桌面账号及中断标记。

[dshImInboundHandler.ts · L726–L744](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L726-L744)

```typescript
  private async drainConversation(queueKey: string): Promise<void> {
    const state = this.conversations.get(queueKey);
    if (!state || state.activeRun) return;
    if (state.pendingEvents.length === 0) {
      this.settleIfIdle(queueKey, state);
      return;
    }

    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }

    // Each turn has one requester, addressed bot and reply context.
    const first = state.pendingEvents[0];
    const nextTurn = state.pendingEvents.findIndex((event, index) => index > 0 && (
      !sameDesktopAccount(first.desktopOwner, event.desktopOwner)
      || this.isNewSessionBarrier(first) || this.isNewSessionBarrier(event)
      || (first.chatType === ImPeerKind.Group && !sameGroupTurn(first, event))
```

[dshImInboundHandler.ts · L1322–L1340](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L1322-L1340)

```typescript
        imPlatform: options.platform,
        ...(options.imDeliveryInstruction ? { imDeliveryInstruction: options.imDeliveryInstruction } : {}),
        ...(options.imSessionTitle ? { imSessionTitle: options.imSessionTitle } : {}),
        ...(options.imageAttachments?.length ? { imageAttachments: options.imageAttachments } : {}),
        ...(options.localMediaAttachments?.length ? { localMediaAttachments: options.localMediaAttachments } : {}),
        ...(options.userMessageContent !== undefined ? { userMessageContent: options.userMessageContent } : {}),
      };
      const startPromise = options.isExistingSession
        ? this.deps.runtime.continueSession(sessionId, prompt, mediaOptions)
        : this.deps.runtime.startSession(sessionId, prompt, {
            agentId: options.agentId,
            workspaceRoot: options.cwd,
            ...mediaOptions,
          });

      void startPromise.catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        finish({ kind: 'error', error: msg });
      });
```

队列准备好一批消息后，[dshImInboundHandler.ts · L864–L881](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L864-L881) 再解析会话路由。已存在的会话调用 continueSession，新会话调用 startSession。最后还要把结果送回正确的聊天，见 [dshImInboundHandler.ts · L1237–L1252](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L1237-L1252)。

<figure class="hx"><figcaption>消息进入哪条队列</figcaption><section data-scenarios="[[&quot;重复推送&quot;,[&quot;收到｜同平台、同实例、同 messageId&quot;,&quot;去重｜近期集合里已存在&quot;,&quot;结果｜不再次启动模型&quot;]],[&quot;同人纠正&quot;,[&quot;收到｜同一个人通过同一机器人补充限制&quot;,&quot;队列｜满足中断条件，标记旧轮已被打断&quot;,&quot;下一步｜请求停止旧轮，后续再处理等待消息&quot;]],[&quot;另一人发言&quot;,[&quot;收到｜同群不同发送人&quot;,&quot;检查｜普通消息不满足同一群轮判断&quot;,&quot;结果｜不凭同群身份打断上一位用户&quot;]],[&quot;两个话题&quot;,[&quot;收到｜同群的两个飞书根消息&quot;,&quot;解析｜话题会话标识不同&quot;,&quot;结果｜进入不同队列&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 消息进入哪条队列</b><div class="hx-buttons"><button type="button">重复推送</button><button type="button">同人纠正</button><button type="button">另一人发言</button><button type="button">两个话题</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十一、为什么“同意”不能当成一条普通聊天

假设开发专家正等待工具许可，用户在群里输入“同意”。如果消息照普通追问处理，可能触发上一节的中断逻辑，把正在等审批的任务停掉。若无条件把“同意”当作批准，旁人的回复又可能操作别人的任务。

[dshImInboundHandler.ts · L1119–L1130](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L1119-L1130)

```typescript
    run.dispatchedToRuntime = true;
    this.approvalRelay?.registerActiveRoute({
      sessionId,
      queueKey,
      platform,
      instanceId,
      chatId,
      chatType: latestEvent.chatType ?? 'direct',
      canAccess: canResumeClaim,
      requesterSenderId: latestEvent.senderId,
      replyContext: run.latestReplyContext,
    });
```

[dshImInboundHandler.ts · L537–L557](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/dshImInboundHandler.ts#L537-L557)

```typescript
    // If an approval request is currently awaiting confirmation for this IM
    // conversation, intercept the reply instead of interrupting the active turn.
    const activeRun = this.conversations.get(queueKey)?.activeRun;
    if (activeRun && sameDesktopAccount(desktopOwner, activeRun.events[0].desktopOwner)
      && inboundBot(activeRun.events[0]) === instanceId && this.approvalRelay?.hasPendingApproval(queueKey)) {
      return this.approvalRelay.tryHandleInboundReply(queueKey, {
        text: event.text,
        senderId: event.senderId,
        chatType: event.chatType,
        replyContext: event.replyContext,
        onReplyContextUpdated: (updated) => {
          activeRun.latestReplyContext = updated;
        },
      }).then((result) => {
        if (result.handled) {
          return;
        }
        return this.enqueueConversationEvent(queueKey, event, {
          interruptActiveRun: !result.ignoredUnauthorizedSender,
        });
      });
```

把活动会话、队列、机器人、发起者和回复上下文关联起来。当存在待审批请求时，在进入普通队列前先让审批中继检查消息。

[imApprovalRelay.ts · L340–L359](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imApprovalRelay.ts#L340-L359)

```typescript
  async tryHandleInboundReply(
    queueKey: string,
    event: ImApprovalInboundCandidate,
  ): Promise<ImApprovalReplyHandleResult> {
    const pending = this.pendingByQueue.get(queueKey);
    if (!pending) {
      return { handled: false };
    }

    if (pending.route.canAccess?.() === false) return { handled: true };

    // In group chats, only the user who triggered the active turn may approve/deny it.
    if (
      pending.route.chatType === 'group'
      && pending.route.requesterSenderId
      && event.senderId
      && pending.route.requesterSenderId !== event.senderId
    ) {
      return { handled: false, ignoredUnauthorizedSender: true };
    }
```

这里要仔细读每个条件。群聊中，原请求人和这条消息的发送者 ID 都有值且不同，才进入这个不匹配分支。不能只读注释就宣称缺失身份时一定拒绝。文末实验采用更严格的规则，缺少发送者 ID 也拒绝审批。

[imApprovalRelay.ts · L162–L174](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imApprovalRelay.ts#L162-L174)

```typescript
export function parseImApprovalReply(text: string): ImApprovalDecision | null {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^[[\](（【\s]+/, '')
    .replace(/[.!?。！？~～\]）)】\s]+$/, '')
    .replace(/\s+/g, ' ');
  if (!normalized) return null;
  if (ALLOW_ONCE_REPLIES.has(normalized)) return ImApprovalDecision.AllowOnce;
  if (ALLOW_SESSION_REPLIES.has(normalized)) return ImApprovalDecision.AllowSession;
  if (DENY_REPLIES.has(normalized)) return ImApprovalDecision.Deny;
  return null;
}
```

[imApprovalRelay.ts · L214–L222](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imApprovalRelay.ts#L214-L222)

```typescript
function canAllowImApprovalForSession(request: PermissionRequest): boolean {
  const input = request.toolInput;
  const sandbox = readNonEmptyString(input?.sandboxPermissions) || readNonEmptyString(input?.sandbox_permissions);
  return canAllowApprovalForSession(
    readNonEmptyString(input?.approvalScopeKey),
    input?.dangerLevel,
    isSandboxApproval(sandbox, readNonEmptyString(input?.reason)),
  );
}
```

归一化以后按固定回复集合识别，允许一次、允许本会话和拒绝有不同含义。会话级授权还要看审批范围、危险级别和沙箱条件。不能只凭一句“以后都允许”就永久改变策略。

[imApprovalRelay.ts · L386–L401](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imApprovalRelay.ts#L386-L401)

```typescript
    this.resolvedInternally.add(pending.requestId);

    // Send the acknowledgement BEFORE resuming the turn so the IM user never sees
    // the final assistant response arrive ahead of the approval confirmation ack.
    const ackText = decision === ImApprovalDecision.AllowSession
      ? t('imApprovalAllowedSessionAck')
      : decision === ImApprovalDecision.AllowOnce
        ? t('imApprovalAllowedOnceAck')
        : t('imApprovalDeniedAck');
    await this.sendReplySafe(pending.route, ackText);

    if (pending.route.canAccess?.() === false) decision = ImApprovalDecision.Deny;
    const permissionResult = this.buildPermissionResult(pending.request, decision);
    try {
      await this.deps.runtime.respondToPermission(pending.requestId, permissionResult);
    } catch (error) {
```

[imApprovalRelay.ts · L463–L478](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imApprovalRelay.ts#L463-L478)

```typescript
    const seconds = Math.max(1, Math.round(this.timeoutMs / 1000));
    const timer = setTimeout(() => {
      const current = this.pendingByRequestId.get(request.requestId);
      if (!current) return;
      this.removePending(current);
      this.resolvedInternally.add(request.requestId);
      void Promise.resolve(
        this.deps.runtime.respondToPermission(request.requestId, {
          behavior: 'deny',
          message: t('imApprovalTimedOutForModel', { seconds }),
        }),
      ).catch((error) => {
        console.warn('[ImApprovalRelay] Failed to deny timed-out approval:', error);
      });
      void this.sendReplySafe(current.route, t('imApprovalTimedOutNotice'));
    }, this.timeoutMs);
```

默认超时是 300,000 毫秒，即五分钟，见 [imApprovalRelay.ts · L14–L22](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imApprovalRelay.ts#L14-L22)。桌面先处理时还要清除待审批状态，见 [imApprovalRelay.ts · L498–L525](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imApprovalRelay.ts#L498-L525)。注意中继回复和真正提交决定的顺序，聊天里先出现确认文字不一定代表运行时已经成功接受决定。

<figure class="hx"><figcaption>审批是一条返回原请求的控制路径</figcaption><div class="hx-map"><div><span>工具请求 P1<small>暂停等待</small></span></div><div><span>桌面处理</span><span>原聊天回复</span><span>计时器超时</span></div><div><span class="hx-custom">按 requestId 找回待处理项<small>检查是否仍有效</small></span></div><div><span>允许一次或有条件的会话授权</span><span>拒绝或清理已解决请求</span></div><div><span>恢复原任务<small>普通聊天消息仍走自己的队列</small></span></div></div></figure>

<figure class="hx"><figcaption>谁可以处理这次审批</figcaption><section data-scenarios="[[&quot;发起者回复&quot;,[&quot;关联｜同队列、同机器人、有待处理许可&quot;,&quot;身份｜群请求人与回复者一致&quot;,&quot;决定｜识别一次允许，提交前复查访问权&quot;]],[&quot;旁人回复&quot;,[&quot;关联｜群里有待审批请求&quot;,&quot;身份｜双方 ID 都存在且不同&quot;,&quot;结果｜不作为批准，普通入队时避免打断原轮&quot;]],[&quot;桌面已处理&quot;,[&quot;事件｜桌面先解决了 P1&quot;,&quot;清理｜撤销等待并清理计时器&quot;,&quot;迟到｜群里的回复无法再次批准同一个 P1&quot;]],[&quot;无人回应&quot;,[&quot;等待｜达到默认五分钟&quot;,&quot;检查｜P1 仍在待处理表内&quot;,&quot;结果｜向运行时提交拒绝，并通知聊天&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 谁可以处理这次审批</b><div class="hx-buttons"><button type="button">发起者回复</button><button type="button">旁人回复</button><button type="button">桌面已处理</button><button type="button">无人回应</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 斜杠命令和工具审批也要分开

[imCommandRouter.ts · L125–L143](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imCommandRouter.ts#L125-L143)

```typescript
export function resolveEffectiveCommandPolicy(
  policy: ImCommandPolicyConfig | undefined,
  platform: string,
  instanceId: string,
): { allow: ImCommandAllowPolicy; admins: string[] } {
  const globalAllow = policy?.allow === ImCommandAllowPolicy.Admins
    ? ImCommandAllowPolicy.Admins
    : ImCommandAllowPolicy.All;
  const globalAdmins = Array.isArray(policy?.admins) ? policy.admins : [];
  const instanceKey = `${platform.trim().toLowerCase()}:${instanceId.trim() || 'default'}`;
  const override = policy?.perInstance?.[instanceKey];
  if (!override) {
    return { allow: globalAllow, admins: globalAdmins };
  }
  return {
    allow: override.allow ?? globalAllow,
    admins: Array.isArray(override.admins) ? override.admins : globalAdmins,
  };
}
```

[imCommandRouter.ts · L247–L273](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imCommandRouter.ts#L247-L273)

```typescript
  isCommandAuthorized(
    event: ImCommandEvent,
    parsed: ParsedImSlashCommand,
    activeRequesterSenderId?: string,
  ): boolean {
    if (isReadOnlyImSlashCommand(parsed)) {
      return true;
    }
    const platform = event.platform.trim().toLowerCase();
    const instanceId = inboundBot(event);
    const policy = this.deps.imStore.getIMSettings?.()?.commandPolicy;
    const effective = resolveEffectiveCommandPolicy(policy, platform, instanceId);
    if (effective.allow !== ImCommandAllowPolicy.Admins) {
      return true;
    }
    if (isSenderInAdminList(effective.admins, platform, instanceId, event.senderId)) {
      return true;
    }
    if (
      parsed.command === ImSlashCommand.Stop
      && activeRequesterSenderId?.trim()
      && event.senderId?.trim() === activeRequesterSenderId.trim()
    ) {
      return true;
    }
    return false;
  }
```

实例级命令策略可以覆盖全局设置。只读命令在这个授权函数中直接返回 true。仅管理员模式下，活动请求人还有一个窄范围例外，可以停止自己的当前请求。命令入口之前的来源检查仍然存在。命令收据相关处理见 [imCommandRouter.ts · L275–L299](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/im/imCommandRouter.ts#L275-L299)，它解决的是操作命令的重复投递问题。

## 十二、移动端 Remote Control 如何把命令交到桌面

现在你离开电脑，从移动端给已有的开发会话发一句“解释刚才那个失败用例”。这次我们沿着远程控制协议读代码。源码起点是 `buildMobileRemoteBridge`。

[mobileRemoteControl.ts · L223–L231](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/mobileRemoteControl.ts#L223-L231)

```typescript
      onStateChange: deps.changed,
      runSessionTransaction: operation => getCoworkStore().runSessionTransaction(operation),
      verifyPreparation: (command, owner, workspace, check) => commands.verifyPreparation(command, owner, workspace, check),
      prepare: (command, owner, workspace) => commands.prepare(command, owner, workspace),
      execute: (entry, stillPermitted) => commands.execute(entry, stillPermitted),
      supportsCommand: deps.supportsCommand,
      supportsQuestions: deps.supportsQuestions,
      reconcileQuestion: entry => commands.reconcileQuestion(entry),
      supportsDualApproval: () => deps.supportsCommand(RemoteCommandKind.ApprovalResponse),
```

这里把验证、准备、真正执行分别交给命令服务。可以把 RemoteBridge 理解成负责接收、记录、应答的组件，SessionCommandService 负责把命令对应到具体会话动作。

<figure class="hx"><figcaption>从移动端提交到桌面执行</figcaption><div class="hx-map"><div><span>移动端操作<small>对已有会话追加消息</small></span></div><div><span>远端命令记录<small>commandId、目标会话、状态版本</small></span></div><div><span class="hx-custom">桌面 RemoteBridge<small>领取、准入、写入本地收件箱</small></span></div><div><span>SessionCommandService<small>验证会话、账号和工作区</small></span></div><div><span>执行回执<small>命令是否应用</small></span><span>后续运行<small>模型和工具产生工作结果</small></span></div></div></figure>

[remoteBridge.ts · L4070–L4079](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4070-L4079)

```typescript
  private async claim(): Promise<boolean> {
    const generation = this.generation, epoch = this.accountGeneration, target = this.targetId, registration = this.registration;
    const owner = this.owner, route = this.deps.getApiBaseUrl();
    const current = (): boolean => !this.stopped && !this.shuttingDown && !this.syncPaused() && epoch === this.accountGeneration && target === this.targetId
      && route === this.deps.getApiBaseUrl() && generation === this.generation && registration === this.registration && sameOwner(owner, this.deps.getOwner());
    if (this.shuttingDown || !generation || this.syncPaused() || !this.deps.store.areControlsAdmitted()
      || !Object.keys(CommandCapability).some(type => this.commandAvailable(type))) return false;
    const result = await this.api(`/devices/${this.registration!.deviceId}/commands/claim`, 'POST', { connectionGeneration: generation, limit: 10 });
    const items = (Array.isArray(result) ? result : result.items || []).slice(0, 10);
    await this.commandBatch(items, async envelope => {
```

桌面端在这个路径上向服务领取命令。请求携带连接代次，每批最多取十条。先把当前账号、设备目标、注册状态和服务地址保存下来，再用 current 判断异步返回时这些条件还是否成立。

[remoteBridge.ts · L3975–L3995](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L3975-L3995)

```typescript
  private commandCapabilityAvailable(command: RemoteCommand): boolean {
    if (!this.commandAvailable(command.type)) return false;
    if (command.type === RemoteCommandKind.CreateSession) {
      const payload = command.request?.payload;
      // A prepared v2 default input also carries the resolved main agent and its version.
      const selectsAgent = command.request?.inputSchemaVersion === 2
        ? payload?.resolvedInput?.agentId !== AgentId.Main
        : payload?.agentId !== undefined || payload?.expectedAgentVersion !== undefined;
      if (selectsAgent && !this.agentCapabilities.includes(RemoteCapability.AgentSelection)) return false;
    }
    return true;
  }
  private commandAdmitted(command: RemoteCommand, localSessionId?: string | null): boolean {
    const store = this.deps.store;
    if (this.disablingLocally || this.shuttingDown || !this.commandAvailable(command.type) || !store.areControlsAdmitted()) return false;
    if (!localSessionId && !this.commandCapabilityAvailable(command)) return false;
    const boundSessionId = command.sessionId ? store.localSessionId(command.sessionId) : null;
    if (command.type === RemoteCommandKind.SetPermissionPreset && !boundSessionId) return false;
    if (boundSessionId && store.isRunIsolated(boundSessionId) || localSessionId && store.isRunIsolated(localSessionId)) return false;
    return (!boundSessionId || store.isTaskAdmitted(boundSessionId)) && (!localSessionId || store.isTaskAdmitted(localSessionId));
  }
```

远程开关只是入口条件之一。命令能力、设备是否关闭同步、当前会话是否隔离以及任务是否允许受控都影响准入。远程选择特定 Agent 还要看设备是否声明支持相应能力。

[remoteBridge.ts · L4019–L4023](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4019-L4023)

```typescript
  private commandTaskKey(envelope: any): string {
    const command = { ...envelope?.command, ...envelope };
    return stableJson([this.accountGeneration, this.targetId, this.deps.getApiBaseUrl(),
      command.sessionId || command.request?.payload?.sessionId || command.commandId || 'invalid']);
  }
```

[remoteBridge.ts · L4030–L4048](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4030-L4048)

```typescript
  /** Two distinct tasks progress per batch; claim and recovery serialize the same task. */
  private async commandBatch(items: any[], apply: (envelope: any) => Promise<void>, recovery = false): Promise<void> {
    const epoch = this.accountGeneration, generation = this.generation, route = this.deps.getApiBaseUrl();
    const current = (): boolean => !this.stopped && epoch === this.accountGeneration && generation === this.generation
      && route === this.deps.getApiBaseUrl() && !this.syncPaused();
    const groups = new Map<string, any[]>();
    for (const item of items) {
      const key = this.commandTaskKey(item);
      const group = groups.get(key) || []; group.push(item); groups.set(key, group);
    }
    const queued = [...groups.entries()]; let offset = 0; let failed = false; let failure: unknown;
    const worker = async (): Promise<void> => {
      while (!failed && current() && offset < queued.length) {
        const [key, group] = queued[offset++];
        const previous = this.commandTasks.get(key);
        const work = (previous || Promise.resolve()).catch((): void => undefined).then(async () => {
          for (const item of group) {
            if (failed || !current()) return;
            if (recovery && (this.commandTaskRetryAt.get(key) || 0) > Date.now()) continue;
```

[remoteBridge.ts · L4061–L4068](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4061-L4068)

```typescript
        });
        this.commandTasks.set(key, work);
        try { await work; }
        finally { if (this.commandTasks.get(key) === work) this.commandTasks.delete(key); }
      }
    };
    await Promise.all([worker(), worker()]);
    if (failed) throw failure;
```

这个队列和 IM 的队列有什么共同点？两边都需要保证相关操作按顺序处理。但这里的分组考虑账号代次、目标、服务地址与会话标识，缺少会话标识时再看命令编号。两个 worker 可以让不同组向前推进，同一组通过前一个 Promise 串起来。

<figure class="hx"><figcaption>远程命令为什么先分组</figcaption><section data-scenarios="[[&quot;同一会话&quot;,[&quot;入站｜先修改设置，再发送问题&quot;,&quot;分组｜两条命令映射到同一个任务键&quot;,&quot;执行｜后一个等待前一个结束&quot;]],[&quot;两个会话&quot;,[&quot;入站｜S1 与 S2 各有请求&quot;,&quot;分组｜生成不同的任务键&quot;,&quot;执行｜两个 worker 可以分别推进&quot;]],[&quot;中途换账号&quot;,[&quot;起点｜A 账号发起领取&quot;,&quot;变化｜等待时切换到 B&quot;,&quot;检查｜旧代次失效，不能按 B 的权限继续&quot;]],[&quot;设备能力不足&quot;,[&quot;请求｜移动端指定某个专家&quot;,&quot;检查｜桌面没有对应选择能力&quot;,&quot;结果｜不直接交给执行器，继续按协议分类&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 远程命令为什么先分组</b><div class="hx-buttons"><button type="button">同一会话</button><button type="button">两个会话</button><button type="button">中途换账号</button><button type="button">设备能力不足</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十三、为什么要先写收件箱，再调用 Agent

网络重试时，同一条命令可能再次来到桌面。假如每收到一次都直接 startSession，用户只点了一下，桌面却可能运行两次。源码先用 commandId 查已有记录。

[remoteBridge.ts · L4081–L4086](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4081-L4086)

```typescript
      const command: RemoteCommand = { ...envelope.command, ...envelope };
      delete (command as any).command;
      if (!current()) return;
      const existing = this.readInbox(command.commandId);
      if (existing) { this.commandTelemetry(existing).emit(RemoteBridgeTelemetry.CommandDuplicate, { phase: 'prepared', persistOutcome: 'committed' }); remoteDiagnosticLog('desktop.command.duplicate', { commandId: command.commandId, runId: command.runId }); return; } // Reconciliation alone may authorize another attempt.
      if (!this.commandAdmitted(command)) {
```

[remoteBridge.ts · L4115–L4124](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4115-L4124)

```typescript
        const verified = this.deps.verifyPreparation ? await this.deps.verifyPreparation(command, this.owner!, workspace, check) : check;
        if (!current() || this.readInbox(command.commandId)) return;
        entry = this.deps.runSessionTransaction(() => {
          verified();
          const prepared = this.deps.prepare(command, this.owner!, workspace);
          this.deps.store.bindRemote(prepared.localSessionId, prepared.remoteSessionId, this.registration!.deviceId);
          const value: InboxEntry = { ...(this.targetId ? { targetId: this.targetId } : {}), command, owner: this.owner!, ...prepared, state: 'prepared', result: null };
          this.deps.store.put(this.inboxKey(value), value);
          return value;
        });
```

准备阶段在事务里创建或定位本地会话、绑定远端会话、保存 prepared 条目。验证过程中也可能发生并发变化，于是等待结束后还要再次检查当前目标和收件箱。

[remoteBridge.ts · L4154–L4160](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4154-L4160)

```typescript
  private async ack(entry: InboxEntry, status: string): Promise<any> {
    if (!this.isEntryCurrent(entry)) throw new Error('Command belongs to another synchronization target');
    return this.api(`/commands/${entry.command.commandId}/ack`, 'POST', { ...this.transport(),
      claimId: entry.command.claimId, claimToken: entry.command.claimToken, expectedStatusVersion: entry.command.statusVersion,
      status, sessionId: entry.remoteSessionId, runId: entry.runId,
      result: status === 'applied' ? entry.result : null, error: status === 'rejected' ? entry.result : null });
  }
```

[remoteBridge.ts · L4167–L4179](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4167-L4179)

```typescript
    if (entry.state !== 'prepared' || this.syncPaused() || generation !== this.generation
      || !entry.localSessionId || !this.commandAdmitted(entry.command, entry.localSessionId)) return;
    const receipt = await this.ack(entry, 'received');
    entry.command = { ...entry.command, ...receipt };
    if (receipt.status !== 'received') {
      entry.state = receipt.status === 'applied' ? 'applied' : ['rejected', 'expired'].includes(receipt.status) ? 'rejected' : 'unknown';
      entry.result = receipt.result || receipt.error || null;
      this.deps.store.put(this.inboxKey(entry), entry); this.commandReceipt(entry, receipt, receipt, telemetry); return;
    }
    this.deps.store.put(this.inboxKey(entry), entry);
    this.commandReceipt(entry, receipt, receipt, telemetry);
    if (!this.commandAdmitted(entry.command, entry.localSessionId) || this.syncPaused() || accountGeneration !== this.accountGeneration || this.generation !== generation || !sameOwner(entry.owner, this.deps.getOwner())
      || Date.now() + 1000 >= Date.parse(entry.command.claimUntil || '') || Date.now() >= Date.parse(entry.command.expiresAt)) return;
```

received 是协议回执。对端返回的状态可能已经是 applied、rejected 或 expired，此时要根据已有结果收尾。返回 received 后也仍需核对账号、连接代次和剩余许可时间。

<figure class="hx"><figcaption>先把服务端回执和本地状态分两行读</figcaption><div class="hx-map"><div><span>本地 prepared<small>准备已经落盘</small></span></div><div><span>服务端 received<small>已确认领取</small></span></div><div><span class="hx-custom">本地 executing<small>调用执行器前先提交记录</small></span></div><div><span>applied<small>操作已应用</small></span><span>rejected<small>明确拒绝</small></span><span>unknown<small>证据不足</small></span></div><div><span>上报或对账<small>核对双方记录</small></span></div></div></figure>

[remoteBridge.ts · L4180–L4194](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4180-L4194)

```typescript
    // COMMIT before invoking any runner. A crash from this point is unknown, never auto-replayed.
    const commitExecuting = (): void => { entry.state = 'executing'; this.deps.store.put(this.inboxKey(entry), entry); };
    if (this.deps.security) await this.deps.security.commit(entry.command.commandId, {
      owner: entry.owner, commandId: entry.command.commandId, requestHash: entry.command.requestHash,
      sessionId: entry.localSessionId, runId: entry.runId, phase: 'executing', inboxKey: this.inboxKey(entry),
    }, commitExecuting);
    else commitExecuting();
    // Disk finalization may outlive a claim, switch, disable or remove. Never execute on the old permit.
    if (!this.commandAdmitted(entry.command, entry.localSessionId) || this.syncPaused() || accountGeneration !== this.accountGeneration || this.generation !== generation || !sameOwner(entry.owner, this.deps.getOwner())
      || !this.settings().enabled || Date.now() + 250 >= Date.parse(entry.command.claimUntil || '') || Date.now() >= Date.parse(entry.command.expiresAt)) return;
    try { entry.result = await this.deps.execute(entry, () => accountGeneration === this.accountGeneration && this.generation === generation
      && route === this.deps.getApiBaseUrl() && this.isEntryCurrent(entry)
      && this.commandAdmitted(entry.command, entry.localSessionId)
      && sameOwner(entry.owner, this.deps.getOwner()) && this.settings().enabled && !this.syncPaused()
      && Date.now() + 250 < Date.parse(entry.command.claimUntil || '') && Date.now() < Date.parse(entry.command.expiresAt)); entry.state = 'applied'; }
```

先写 executing，再执行。落盘也可能耗时，因此写完后要再检查。源码在两处分别留了 1,000 毫秒和 250 毫秒的许可余量。它们是两处执行前的检查条件，不能当作 Agent 的运行超时时长。

[sessionCommandService.ts · L1069–L1087](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/sessionCommandService.ts#L1069-L1087)

```typescript
  async execute(entry: InboxEntry, stillPermitted: () => boolean = () => false): Promise<any> {
    if (!entry.localSessionId || !sameOwner(entry.owner, this.getOwner())) throw new Error('Account changed');
    this.store.remote.assertActor(entry.localSessionId, entry.owner);
    const localId = entry.localSessionId;
    const request = entry.command.request;
    const preparedInput = this.preparedInput(entry.command, entry.owner);
    const payload = preparedInput ? preparedInput.resolvedInput : request.payload;
    const session = this.store.getSession(localId, 0);
    const startsRun = ['create_session', 'send_message'].includes(entry.command.type);
    const binding = this.store.remote.get<{ agentId: string; version: string | null; cwd: string; workspaceId: string | null }>(`agentExecution:${entry.command.commandId}`);
    const explicit = entry.command.type === 'create_session' && payload.agentId !== undefined;
    const fixedAgentId = session?.agentId || AgentId.Main;
    const fixedCwd = session?.cwd;
    const assertBinding = (): void => {
      if (!startsRun) return;
      if (preparedInput) this.input!.preparations.validate(preparedInput, entry.owner, preparedInput.deviceId, true);
      if (!session || !sameOwner(this.store.remote.owner(localId), entry.owner)) throw remoteAgentFailure('NOT_SELECTABLE');
      const current = this.store.getSession(localId, 0);
      if (!current || (current.agentId || AgentId.Main) !== fixedAgentId || current.cwd !== fixedCwd) throw remoteAgentFailure('BINDING_MISMATCH');
```

[sessionCommandService.ts · L1195–L1200](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/sessionCommandService.ts#L1195-L1200)

```typescript
          if (!sameInputTarget() || !stillPermitted()) throw new RemoteInputError(RemoteInputReason.Expired);
          assertRemoteExecutionPermit();
          const submitted = entry.command.type === 'create_session'
            ? await this.startHandler!({ ...options, cwd: fixedCwd, agentId: fixedAgentId })
            : await this.continueHandler!({ ...options, sessionId: localId });
          return submitted;
```

进入命令服务以后还要确认账号、Agent、工作区和执行许可。这里可以看到 create_session 与 send_message 分别走启动和继续路径。**命令已经应用、模型已经回答、外部消息已经送达是三个独立的判断。** 手机收到 applied 后要继续看运行状态，才能知道开发专家是否已经给出结论。

[remoteBridge.ts · L4195–L4210](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4195-L4210)

```typescript
    catch (error) {
      entry.state = error instanceof RemoteAgentError || error instanceof RemoteInputError ? 'rejected' : 'unknown';
      entry.result = error instanceof RemoteInputError ? remoteError(47019, error.reason,
        error.reason === 'EXECUTION_FAILED' ? t('remoteExecutionFailed') : error.reason)
        : error instanceof RemoteAgentError ? { ...remoteError(error.code, error.reason, error.message), reasonDetail: error.reasonDetail } : null;
      if (error instanceof RemoteApprovalError) this.mergeApprovalOutcome(entry, error.outcome);
      if (error instanceof RemoteQuestionError) this.mergeQuestionOutcome(entry, error.outcome);
    }
    this.deps.store.transaction(() => {
      if (['create_session', 'send_message'].includes(entry.command.type) && entry.state === 'rejected' && entry.localSessionId && entry.runId
        && this.deps.store.run(entry.localSessionId)?.runId === entry.runId
        && this.deps.store.get<boolean>(`runPublished:${entry.runId}`) === false) this.deps.store.updateRun(entry.localSessionId, 'failed');
      this.deps.store.put(this.inboxKey(entry), entry);
    });
    if (accountGeneration !== this.accountGeneration || !this.isEntryCurrent(entry)) return;
    if (entry.state === 'applied' || entry.state === 'rejected') { const result = await this.ack(entry, entry.state); entry.command = { ...entry.command, ...result }; this.deps.store.put(this.inboxKey(entry), entry); this.commandReceipt(entry, result, result, telemetry); }
```

<figure class="hx"><figcaption>在不同位置拔掉网线</figcaption><section data-scenarios="[[&quot;刚写 prepared&quot;,[&quot;本地｜收件箱里有准备记录&quot;,&quot;缺失｜没有实际执行的证据&quot;,&quot;恢复｜满足完整历史等条件时再申请执行许可&quot;]],[&quot;刚写 executing&quot;,[&quot;本地｜已经越过准备阶段&quot;,&quot;不确定｜可能尚未调用，也可能已执行但未写结果&quot;,&quot;恢复｜保留不确定性，避免直接重放&quot;]],[&quot;执行后回执丢失&quot;,[&quot;本地｜applied 和结果已存&quot;,&quot;远端｜可能仍显示之前的状态&quot;,&quot;恢复｜提交已有结果进行对账&quot;]],[&quot;重复送达&quot;,[&quot;入站｜同一 commandId 再次出现&quot;,&quot;检查｜收件箱已有记录&quot;,&quot;结果｜普通领取分支跳过，由对账逻辑判断后续&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 在不同位置拔掉网线</b><div class="hx-buttons"><button type="button">刚写 prepared</button><button type="button">刚写 executing</button><button type="button">执行后回执丢失</button><button type="button">重复送达</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十四、断线恢复，为什么 unknown 是必要的状态

把刚才最难的一种情况画出来。假设执行器的工作是把一条新消息提交给 Agent。

<figure class="hx"><figcaption>崩溃点只差一步，恢复时却可能看到相同的磁盘记录</figcaption><div class="hx-map"><div><span>先提交 executing</span></div><div><span>路径 A<small>调用执行器前退出</small></span><span>路径 B<small>消息已提交，结果写回前退出</small></span></div><div><span class="hx-custom">重新启动<small>两边看到的收件箱都是 executing</small></span></div><div><span>直接重放<small>B 可能重复执行</small></span><span>直接判成功<small>A 可能漏掉请求</small></span></div><div><span>先对账<small>寻找更多证据</small></span></div></div></figure>

[remoteBridge.ts · L4454–L4456](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4454-L4456)

```typescript
        const observedExecution = entry.state === 'applied' ? 'applied' : entry.state === 'rejected' ? 'not_applied'
          : this.commandAdmitted(entry.command, entry.localSessionId) && !['approval_response', RemoteQuestion.Command].includes(entry.command.type) && entry.state === 'prepared' && this.deps.store.hasCompleteExecutionHistory()
            && (!entry.runId || this.deps.store.get<boolean>(`runPublished:${entry.runId}`) !== true) ? 'not_started' : 'unknown';
```

这一小段三元表达式值得展开为一张表。

| 本地证据 | observedExecution |
| --- | --- |
| 已保存 applied | applied |
| 已保存 rejected | not_applied |
| prepared、准入有效、历史完整、运行未发布，且不属于特殊回复 | not_started |
| 其他情况 | unknown |

[remoteBridge.ts · L4466–L4474](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4466-L4474)

```typescript
        const reconciled = await this.api(`/commands/${command.commandId}/reconcile`, 'POST', { ...this.transport(),
          expectedStatusVersion: command.statusVersion, claimId: entry.command.claimId, ...(entry.command.claimToken ? { claimToken: entry.command.claimToken } : {}),
          sessionId: entry.remoteSessionId, runId: entry.runId, observedExecution, result: entry.state === 'applied' ? entry.result : null,
          error: entry.state === 'rejected' ? entry.result : null,
          localEvidence: observedExecution === 'not_started' ? { databaseHealthy: this.deps.store.hasCompleteExecutionHistory(), historyComplete: this.deps.store.hasCompleteExecutionHistory(), inboxPersisted: true, executionNeverStarted: true } : null, requestExecutionPermit: observedExecution === 'not_started' && !!this.generation });
        if (!current()) return;
        entry.command = { ...entry.command, ...reconciled.command };
        if (['applied', 'rejected', 'expired'].includes(entry.command.status)) {
          entry.state = entry.command.status === 'applied' ? 'applied' : 'rejected';
```

[remoteBridge.ts · L4489–L4495](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/remote/remoteBridge.ts#L4489-L4495)

```typescript
        }
        this.deps.store.put(this.inboxKey(entry), entry);
        this.commandReceipt(entry, reconciled.command, reconciled, telemetry);
        if (this.commandAdmitted(entry.command, entry.localSessionId) && !['approval_response', RemoteQuestion.Command].includes(entry.command.type) && reconciled.executionPermit && this.generation && !['applied', 'rejected', 'expired'].includes(entry.command.status)) {
          if (entry.preparationError) { entry.state = 'rejected'; entry.result = entry.preparationError; this.deps.store.put(this.inboxKey(entry), entry); }
          await this.applyEntry(entry, this.generation);
        }
```

只有判断为 not_started 并且存在连接代次时，这段代码才申请执行许可。得到新的许可后还要检查准入和终态，审批回复与提问回复另有处理。这里最好记住一句话，**重复收到请求，只能证明通信又发生了一次，不能证明上次执行没有发生。**

再联系[第四课](/notes/lobsterai-06/)的父子任务。桌面停止了主任务，是否所有专家都已经退出？

[remote-turn.mjs · L1008–L1019](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/remote-turn.mjs#L1008-L1019)

```javascript
export async function remoteTurnOperation(ctx, payload, cancel, desktopStop = false) {
  const result = await readRemoteTurn(ctx, payload, cancel, desktopStop);
  if (result._childDiscardSeq === undefined) return result;
  // The parent journal records removal, not child inactivity. Recheck even
  // on cache hits and after a lost reply, once the reader has been closed.
  const { _childDiscardSeq, ...evidence } = result;
  if (evidence.hasActiveRun !== false) return { status: UNKNOWN, hasActiveRun: true };
  const proof = await confirmDesktopChildren(ctx, {
    sessionId: payload.sessionId, requestId: payload.requestId, confirmChildren: { turn: evidence.turn },
  }, false, inspectRemoteTurn, analyzeSessionEventsIdle, inspectChildJournal, _childDiscardSeq);
  return proof.childDiscardConfirmed ? { ...evidence, childDiscardConfirmed: true } : { status: UNKNOWN, hasActiveRun: true };
}
```

主会话记录里移除了子项，还不足以证明子任务空闲。这个分支会再检查子任务证据，不能确认时保留 unknown 和活跃可能性。对任务树而言，“父任务列表里看不到它”和“它已经停止”需要不同的证据。

<figure class="hx"><figcaption>选择一份本地证据进行对账</figcaption><section data-scenarios="[[&quot;准备且完整&quot;,[&quot;证据｜普通命令 prepared，历史完整且没有发布运行&quot;,&quot;观察｜满足其他条件时报告 not_started&quot;,&quot;下一步｜重新请求许可，等待对端确认&quot;]],[&quot;历史有缺口&quot;,[&quot;证据｜只有 prepared，但不能证明历史完整&quot;,&quot;观察｜报告 unknown&quot;,&quot;下一步｜不靠缺失的记录推断从未执行&quot;]],[&quot;已经应用&quot;,[&quot;证据｜本地保存 applied 和结果&quot;,&quot;观察｜向对端提供已有结果&quot;,&quot;下一步｜同步状态，避免再执行&quot;]],[&quot;子任务未确认&quot;,[&quot;证据｜父记录已移除子项&quot;,&quot;检查｜缺少子任务停止证明&quot;,&quot;下一步｜保留仍可能活跃的判断&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 选择一份本地证据进行对账</b><div class="hx-buttons"><button type="button">准备且完整</button><button type="button">历史有缺口</button><button type="button">已经应用</button><button type="button">子任务未确认</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十五、回到第三课，远程会话到底可以调用哪些工具

开头说用户可以在 IM 中提出创建测试简报。那从移动端控制桌面会话时，可以让模型直接创建同样的计划吗？要根据请求实际经过的路径回答。

[remote-tool-scope.mjs · L1–L9](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/remote-tool-scope.mjs#L1-L9)

```javascript
// Session discovery and native subagent controllers remain local-only.
// Unified `subagent` is permitted in remote sessions ONLY when authorized
// collaborator agents exist and execution targets an explicit specialist `agent_id`.
const localOnly = new Set([
  'workflow', 'subagent_fork', 'list_agents', 'wait_agent', 'send_message', 'interrupt_agent',
  'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
  'session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read',
  'lobster_agent_rules', 'lobster_skill_install', 'create_goal', 'get_goal', 'update_goal', 'exit_plan_mode', 'list_subagent_models',
]);
```

[remote-tool-scope.mjs · L27–L32](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/remote-tool-scope.mjs#L27-L32)

```javascript
export function remoteToolDenied(bound, toolName, args, browserInApp) {
  return Array.isArray(bound?.remoteAllowedAgentIds) && (localOnly.has(toolName)
    || (toolName === 'subagent' && isRemoteSubagentDenied(bound, args))
    || (toolName?.startsWith('mcp__lobster-browser__') && browserInApp !== true)
    || (toolName === 'lobster_schedule' && args !== undefined && args?.action !== 'list'));
}
```

远程工具检查以 remoteAllowedAgentIds 是否为数组识别这里的受限上下文。会话追踪、原生子任务控制等能力列在 localOnly 里。浏览器工具还要看是否为应用内路径。调度工具在有实际参数时检查 action。

[dshHostBridgeWiring.ts · L694–L710](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L694-L710)

```typescript
  registerBuiltin(BUILTIN_SCHEDULE_TOOL_NAME, (req) => {
    if (!scheduler) {
      throw new Error('当前环境未启用 LobsterScheduler 定时任务服务');
    }
    if (req.remoteRequestId && (req.args.action !== LobsterScheduleAction.List || !req.coworkSessionId || !scheduler.withSessionAccess)) {
      throw new Error(t('remoteScheduleReadOnly'));
    }
    const execute = () => executeLobsterScheduleTool(
      scheduler,
      req.args,
      req.agentId,
      req.workspaceDir,
      group => req.coworkSessionId ? options.resolvePopoScheduleGroup?.(req.coworkSessionId, group) : undefined,
      () => req.coworkSessionId ? options.resolveActiveImScheduleDelivery?.(req.coworkSessionId) : undefined,
    );
    const result = scheduler.withSessionAccess ? scheduler.withSessionAccess(req.coworkSessionId, execute) : execute();
    if (result.mutated) {
```

宿主再次检查带 remoteRequestId 的调用。只有 list、已绑定产品会话、并且调度器支持 withSessionAccess，才可以继续走这条远程工具路径。

[lobsterScheduler.ts · L736–L747](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L736-L747)

```typescript
  /** Host tools run with the calling Cowork session's authority, including anonymous legacy turns. */
  withSessionAccess<T>(sessionId: string | undefined, operation: () => T): T {
    const remote = this.ownership?.remote;
    if (!remote) return operation();
    if (sessionId) {
      if (!this.db.prepare('SELECT 1 FROM cowork_sessions WHERE id = ?').get(sessionId)) throw new Error('Session is unavailable');
      remote.assertActor(sessionId, this.ownership?.remoteCreationOwner?.() ?? null);
    }
    const previous = this.toolContext;
    this.toolContext = { sessionId, actor: sessionId ? remote.owner(sessionId) : null };
    try { return operation(); } finally { this.toolContext = previous; }
  }
```

<figure class="hx"><figcaption>同一项工具能力经过两处检查</figcaption><div class="hx-map"><div><span>发起调用<small>lobster_schedule</small></span></div><div><span>运行时<small>远程范围是否允许该动作</small></span></div><div><span class="hx-custom">宿主桥接<small>远程请求是否只读并有可验证的会话</small></span></div><div><span>调度器<small>在调用者范围内读取任务</small></span></div><div><span>返回<small>对当前身份可见的结果</small></span></div></div></figure>

这条结论限于上述远程模型工具路径。不能从这里推断移动端所有独立的计划管理功能都只读，也不能把普通 IM 来源一概当成远程控制命令。

[remote-tool-scope.mjs · L11–L25](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/remote-tool-scope.mjs#L11-L25)

```javascript
function isRemoteSubagentDenied(bound, args) {
  if (!Array.isArray(bound?.remoteAllowedAgentIds) || bound.remoteAllowedAgentIds.length === 0) {
    return true;
  }
  const currentAgentId = typeof bound?.agentId === 'string' ? bound.agentId.trim() : '';
  const hasRemoteSpecialist = bound.remoteAllowedAgentIds.some(
    (id) => typeof id === 'string' && id.trim().length > 0 && (!currentAgentId || id.trim() !== currentAgentId),
  );
  if (!hasRemoteSpecialist) return true;
  if (args === undefined) return false;
  const rawId = typeof args?.agent_id === 'string' ? args.agent_id.trim() : '';
  if (!rawId || rawId.toLowerCase() === 'self') return true;
  if (currentAgentId && rawId === currentAgentId) return true;
  return false;
}
```

再看 subagent。必须有潜在的协作对象，执行时还要排除缺省目标、self 和当前 Agent。这里并没有把每一个具体目标与授权数组逐项比对。通过这个函数只表明本层没有拒绝，最终委派还要结合第四课的协作者选择与权限检查。

<figure class="hx"><figcaption>工具可见后还要检查什么</figcaption><section data-scenarios="[[&quot;远程查看计划&quot;,[&quot;参数｜list&quot;,&quot;宿主｜有产品会话，调度器支持会话范围检查&quot;,&quot;结果｜继续查询该身份可见的任务&quot;]],[&quot;远程创建计划&quot;,[&quot;参数｜create&quot;,&quot;运行时｜有远程范围时拒绝该动作&quot;,&quot;宿主｜带远程请求标记也会触发只读限制&quot;]],[&quot;远程委派自己&quot;,[&quot;参数｜目标 self&quot;,&quot;检查｜即使存在其他专家也要排除自己&quot;,&quot;结果｜这次委派被阻止&quot;]],[&quot;指定专家&quot;,[&quot;参数｜显式指定不同专家&quot;,&quot;范围｜本层未拒绝不等于已授权&quot;,&quot;后续｜再核实实际可协作目标&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 工具可见后还要检查什么</b><div class="hx-buttons"><button type="button">远程查看计划</button><button type="button">远程创建计划</button><button type="button">远程委派自己</button><button type="button">指定专家</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 十六、把六节课放回同一个产品

<figure class="hx"><figcaption>从项目群发出需求，到第二天得到可核对的简报</figcaption><div class="hx-map"><div><span>群消息<small>平台校验、身份、去重和排队</small></span></div><div><span>第一课<small>Cordis 组装服务</small></span><span>第二课<small>模型桥与宿主工具</small></span></div><div><span>第三课<small>工具披露与权限</small></span><span>第四课<small>专家身份与工作区</small></span></div><div><span>第五课<small>会话、记忆和上下文</small></span></div><div><span class="hx-custom">第六课<small>到点启动一次运行，独立跟踪执行与投递</small></span></div><div><span>用户追问<small>IM 路由继续会话</small></span><span>移动端操作<small>命令确认与恢复</small></span></div></div></figure>

回顾最初的问题。周一 08:05，没有收到项目简报。现在可以按证据把问题逐层缩小。

| 先看什么 | 能回答什么 | 下一步 |
| --- | --- | --- |
| 任务启用状态和 nextRunAtMs | 是否真的安排在今天八点 | 检查时区、休眠与错过策略 |
| taskId 下的 runId | 是否已进入启动事务 | 检查运行控制器和启动异常 |
| sessionId 及当次摘要 | 模型是否读到正确报告 | 对照工作区、构建号和原生会话 |
| deliveryStatus 与 deliveryError | 是否请求发送，通道如何响应 | 检查目标、机器人和接收端日志 |
| messageId 与 queueKey | 追问有没有进入正确会话 | 检查机器人、话题和审批分支 |
| commandId 与收件箱状态 | 移动端操作是否已经应用 | 对照运行证据、账号代次和执行许可 |

接下来用代码制造这些故障。你可以控制时间、断线位置和通道返回值，不需要真的等到明天八点。

## 十七、动手实现一个可断线的 Mini Assistant

先做一个最小闭环。用虚拟时钟推进一次到期扫描，用内存数组代表群聊，用临时文件保存远程命令。这样即使在同一个进程里，我们也可以丢掉内存中的命令对象，从磁盘重新读取。

<figure class="hx"><figcaption>实验里的三个观测点</figcaption><div class="hx-map"><div><span>虚拟时钟<small>把时间推进到 08:00</small></span></div><div><span>任务执行器<small>生成固定简报</small></span><span>模拟群聊<small>可开关投递失败</small></span></div><div><span>运行记录<small>执行和投递分开断言</small></span></div><div><span>文件收件箱<small>模拟执行前后丢失回执</small></span></div><div><span class="hx-custom">恢复<small>按证据返回已有结果或暂停</small></span></div></div></figure>

实验只实现固定锚点的 Every，时间单位使用分钟。任务、队列和投递只在内存里，只有远程命令写入临时文件。它限定单进程顺序操作，模拟授权和故障位置，省略数据库事务、网络协议、Cron 解析、真实模型与平台登录。缺失发送人时采用更严格的拒绝策略。实际部署需要另外处理持久化、并发与身份验证。

将下面完整代码保存为 `mini-always-on.mjs`。使用 Node.js 22 或更高版本运行，不需要安装依赖，也不会创建真实计划或发送消息。

```javascript
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'mini-assistant-'))
const file = join(dir, 'inbox.json')
const read = () => JSON.parse(readFileSync(file, 'utf8'))
const save = data => writeFileSync(file, JSON.stringify(data))
const group = []
const seen = new Set()
const running = new Set()
const runs = []
let effects = 0

function next(anchor, interval, now) {
  if (interval <= 0) throw Error('invalid interval')
  if (now < anchor) return anchor
  return anchor + (Math.floor((now - anchor) / interval) + 1) * interval
}

async function tick(task, clock, generate, deliver) {
  if (!task.enabled || clock.now < task.due || running.has(task.id)) return null
  running.add(task.id)
  const run = { taskId: task.id, id: 'R' + (runs.length + 1),
    status: 'running', delivery: 'not_requested' }
  runs.push(run)
  try {
    run.summary = await generate(run.id)
    run.status = 'success'
    if (task.chat) {
      try {
        await deliver(task.chat, run.summary)
        run.delivery = 'delivered'
      } catch (err) {
        run.delivery = 'not_delivered'
        run.deliveryError = err.message
      }
    }
  } catch (err) {
    run.status = 'error'
    run.error = err.message
  } finally {
    task.due = next(task.anchor, task.interval, clock.now)
    running.delete(task.id)
  }
  return run
}

function inbound(e) {
  const key = JSON.stringify([e.platform, e.bot, e.messageId])
  if (e.messageId && seen.has(key)) return null
  if (e.messageId) seen.add(key)
  return JSON.stringify([e.platform, e.bot, e.chat, e.topic, e.agent])
}
function approval(p, event, now) {
  if (p.done) return 'closed'
  if (now >= p.deadline) {
    p.done = true
    return 'deny'
  }
  if (!event.sender || event.sender !== p.sender || event.route !== p.route)
    return 'ignore'
  if (!['同意', '拒绝'].includes(event.text)) return 'ignore'
  p.done = true
  return event.text === '同意' ? 'allow_once' : 'deny'
}

// 演示先持久记录再调用。只使用实验内部生成的命令编号。
function receive(id, crash = '') {
  const db = read()
  if (Object.hasOwn(db, id)) return db[id].state
  db[id] = { state: 'prepared' }
  save(db)
  if (crash === 'prepared') return 'offline'
  return execute(id, crash)
}
function execute(id, crash) {
  const db = read()
  if (db[id]?.state !== 'prepared') throw Error('bad state')
  db[id].state = 'executing'
  save(db)
  if (crash === 'before') return 'offline'
  effects++ // 模拟向桌面提交一次消息
  if (crash === 'after') return 'offline'
  db[id] = { state: 'applied', result: 'submitted' }
  save(db)
  return 'applied'
}
function reconcile(id, completeHistory, newPermit) {
  const row = read()[id]
  if (row?.state === 'applied') return row.result
  if (row?.state !== 'prepared' || !completeHistory) return 'unknown'
  if (!newPermit) return 'wait'
  return execute(id)
}

try {
  save({})
  const task = { id: 'T1', due: 480, anchor: 480, interval: 15,
    enabled: true, chat: 'G1' }
  const clock = { now: 479 }
  const report = () => '构建 184，retry.test.ts 失败'
  const send = (chat, text) => group.push({ chat, text })
  assert.equal(next(480, 15, 517), 525)
  assert.equal(next(480, 15, 480), 495)
  assert.throws(() => next(480, 0, 480), /invalid/)
  assert.equal(await tick(task, clock, report, send), null)
  clock.now = 480
  let release
  const wait = new Promise(resolve => { release = resolve })
  const first = tick(task, clock, () => wait, send)
  assert.equal(await tick(task, clock, report, send), null)
  clock.now = 517
  release(report())
  const r1 = await first
  assert.equal(r1.delivery, 'delivered')
  assert.equal(task.due, 525)
  assert.equal(group.length, 1)

  clock.now = 525
  const r2 = await tick(task, clock, report, () => { throw Error('offline') })
  assert.equal(r2.status, 'success')
  assert.equal(r2.delivery, 'not_delivered')
  assert.equal(r2.deliveryError, 'offline')
  assert.equal(group.length, 1)
  clock.now = 540
  const r3 = await tick(task, clock, () => { throw Error('no data') }, send)
  assert.equal(r3.status, 'error')
  assert.equal(r3.delivery, 'not_requested')
  assert.equal(running.size, 0)

  const msg = { platform: 'feishu', bot: 'b1', chat: 'G1', topic: 't1',
    agent: 'dev', messageId: 'm1', sender: 'lin' }
  const route = inbound(msg)
  assert.equal(inbound(msg), null)
  assert.notEqual(inbound({ ...msg, bot: 'b2' }), route)
  assert.notEqual(inbound({ ...msg, messageId: 'm2', topic: 't2' }), route)
  const p = { route, sender: 'lin', deadline: 550 }
  const yes = { route, sender: 'lin', text: '同意' }
  assert.equal(approval(p, { ...yes, sender: 'zhou' }, 541), 'ignore')
  assert.equal(approval(p, { ...yes, sender: '' }, 541), 'ignore')
  assert.equal(approval(p, yes, 542), 'allow_once')
  assert.equal(approval(p, yes, 543), 'closed')
  assert.equal(approval({ ...p, done: false }, yes, 550), 'deny')

  assert.equal(receive('C1', 'prepared'), 'offline')
  assert.equal(reconcile('C1', false, true), 'unknown')
  assert.equal(reconcile('C1', true, false), 'wait')
  assert.equal(reconcile('C1', true, true), 'applied')
  assert.equal(receive('C1'), 'applied')
  assert.equal(reconcile('C1', true, true), 'submitted')
  assert.equal(effects, 1)
  receive('C2', 'before')
  assert.equal(reconcile('C2', true, true), 'unknown')
  assert.equal(effects, 1)
  receive('C3', 'after')
  assert.equal(reconcile('C3', true, true), 'unknown')
  assert.equal(effects, 2)
  assert.equal(read().C2.state, read().C3.state)
  console.table(runs)
  console.log('All 35 assistant checks passed.')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
```

```bash
node mini-always-on.mjs
```

运行后会看到三条记录和一行检查结果。

| 运行 | status | delivery | 群里新增消息 |
| --- | --- | --- | ---: |
| R1 | success | delivered | 1 |
| R2 | success | not_delivered | 0 |
| R3 | error | not_requested | 0 |

```text
All 35 assistant checks passed.
```

读代码时可以先停在 `release(report())`。第一次 tick 正在等一份尚未生成的报告。此时第二次 tick 已经进入函数，看到 running 里的 T1 就会返回 null。这比在测试里等待真实的 37 分钟更容易稳定复现。

然后看 C2 和 C3。两条命令在磁盘上都停留在 executing，effects 却只增加了一次。我们能看到 effects，是因为实验让测试代码站在执行器旁边观察。真实恢复进程可能只能看到磁盘，这正是它不能随意重试的原因。

## 十八、三个动手练习

以下代码可以分别放在 try 块末尾、输出检查结果之前。每次从原始脚本开始，避免前一个练习改变后一个练习的状态。

### 练习一 · 证明关闭的任务不会启动

让时钟前进到下次到期时刻，关闭任务。验证没有新运行，也没有新群消息。

<details><summary>查看参考实现</summary>

```javascript
clock.now = task.due
task.enabled = false
assert.equal(await tick(task, clock, report, send), null)
assert.equal(runs.length, 3)
assert.equal(group.length, 1)
```

进一步思考，如果用户是在任务已经进入 generate 后关闭计划，是否要同时停止当前运行？真实系统有独立的停止路径，见 [lobsterScheduler.ts · L873–L894](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/scheduledTask/lobsterScheduler.ts#L873-L894)。

</details>

### 练习二 · 修复投递，不再执行模型

已从接收端确认 R2 没送达，模拟只重发摘要。用运行编号阻止这一次练习中重复点击。不要覆盖原始失败记录。

<details><summary>查看参考实现</summary>

```javascript
const resent = new Set()
function resend(run) {
  if (run.delivery !== 'not_delivered' || resent.has(run.id)) return false
  send('G1', run.summary)
  resent.add(run.id)
  return true
}
assert.equal(resend(r2), true)
assert.equal(resend(r2), false)
assert.equal(group.length, 2)
assert.equal(runs.length, 3)
```

这个 Set 只能覆盖当前进程的顺序点击。要让接收端也能去重，需要双方约定稳定的业务编号。留意真实 Webhook 负载里的 taskId 和 sessionId，见 [dshScheduledTurn.ts · L384–L395](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshScheduledTurn.ts#L384-L395)。这个片段没有直接传出 runId。同一计划重复运行时，仅用 taskId 去重就可能把明天的正常报告也拦掉。

</details>

### 练习三 · 证明两种断线不能用同一种重试策略

模拟启动后又收到 C3。观察普通领取分支是否再次产生副作用，再尝试处理一条根本没有本地证据的命令。

<details><summary>查看参考实现</summary>

```javascript
const before = effects
assert.equal(receive('C3'), 'executing')
assert.equal(reconcile('C3', true, true), 'unknown')
assert.equal(reconcile('missing', true, true), 'unknown')
assert.equal(effects, before)
```

想继续扩展这个实验，可以给模拟接收端增加按业务编号查询结果的接口。再让 C2 和 C3 从相同的本地状态出发，依靠接收端证据得出不同的恢复结论。

</details>

## 十九、结课回顾，怎样读一个基于 DSH 的真实产品

这六课从一个实际问题开始，已有 DeepSeek Harness，做自己的桌面助手还需要写哪些代码？现在可以直接沿着仓库走一遍。

| 回读入口 | 带着什么问题去读 |
| --- | --- |
| [第一课 · DSH 嵌入与 Cordis Bundle](/notes/lobsterai-02/) | 谁决定运行时加载哪些插件，如何替换默认能力？ |
| [第二课 · Model Bridge 与 Host Tools](/notes/lobsterai-04/) | 用户选中的模型和桌面能力怎样接到 Agent Loop？ |
| [第三课 · Tool Disclosure 与 Approval Guard](/notes/lobsterai-05/) | 工具是否可见、能否执行、谁可以批准？ |
| [第四课 · Multi-Agent 与 Persona Scope](/notes/lobsterai-06/) | 当前身份、工作区与子任务由谁绑定？ |
| [第五课 · Memory、Session、Compaction](/notes/lobsterai-07/) | 昨天留下的信息，今天哪些能进入模型？ |
| 第六课 · Scheduler、IM 与 Remote Control | 谁触发下一次运行，结果交给谁，失败后凭什么恢复？ |

最后再做一次设计取舍。如果简报只要求“读取 JSON，列出失败项”，直接解析字段往往就够了。只有在需要关联多次构建、解释错误含义或根据用户追问调查原因时，才值得把对应证据交给 Agent。

对于开头那个项目，我会让普通代码判断文件是否存在、构建号是否变化、报告属于哪个项目。让 Agent 解释失败原因，并明确标出尚未验证的猜测。最后由宿主按照已经绑定的目标投递，分别记录生成结果和发送结果。

这样第二天早上没有收到简报时，我们就能从一条具体的运行记录开始排查，知道是没有触发、没有生成、没有发出，还是已经发出却缺少确认。
