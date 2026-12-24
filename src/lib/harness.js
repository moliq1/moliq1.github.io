(() => {
  for (const lab of document.querySelectorAll('figure.hx')) {
    const root = lab.querySelector('section')
    if (!root) continue
    const output = root.querySelector('output')
    const count = root.querySelector('.hx-count')
    const bar = root.querySelector('.hx-track i')
    function line(title, text) {
      const row = document.createElement('div')
      row.className = 'hx-record'
      const label = document.createElement('b')
      label.textContent = title
      const value = document.createElement('span')
      value.textContent = text
      row.append(label,value)
      output.append(row)
    }
    if (lab.classList.contains('hx-bytes')) {
      const bytes = new TextEncoder().encode('data: 查询中。\n\n')
      const select = root.querySelector('select')
      const read = root.querySelector('[data-read]')
      const all = root.querySelector('[data-all]')
      let pos, decoder, naive, stream
      function show(chunk) {
        output.replaceChildren()
        bar.style.width = (100 * pos / bytes.length) + '%'
        line('已读取',pos + ' / ' + bytes.length + ' 字节')
        line('本段十六进制',Array.from(chunk, b => b.toString(16).padStart(2,'0')).join(' ') || '—')
        line('逐段解码',JSON.stringify(naive))
        line('流式解码',JSON.stringify(stream))
        line('SSE 事件',stream.endsWith('\n\n') ? stream.slice(6,-2) : '等待事件末尾的空行')
        all.disabled = read.disabled = pos === bytes.length
      }
      function reset() {
        pos = 0
        decoder = new TextDecoder()
        naive = stream = ''
        show([])
      }
      function take() {
        const chunk = bytes.slice(pos,pos+Number(select.value))
        pos += chunk.length
        naive += new TextDecoder().decode(chunk)
        stream += decoder.decode(chunk,{stream:pos<bytes.length})
        show(chunk)
      }
      read.onclick = take
      all.onclick = () => { while (pos < bytes.length) take() }
      select.onchange = root.querySelector('[data-restart]').onclick = reset
      reset()
      continue
    }
    if (!root?.dataset.scenarios) continue
    const scenarios = JSON.parse(root.dataset.scenarios)
    const slider = root.querySelector('input')
    if (slider) {
      const render = () => {
        const [windowSize, estimate, kept, dropped, memory, summary, trimmed] = scenarios[Number(slider.value)]
        const limit = windowSize - 600
        count.textContent = '窗口 ' + windowSize
        slider.setAttribute('aria-valuetext',windowSize + ' tokens')
        output.replaceChildren()
        line('可用输入',windowSize + ' − 500 − 100 = ' + limit)
        const blocked = typeof estimate === 'string'
        bar.style.width = (blocked ? 100 : 100 * estimate / limit) + '%'
        if (blocked) {
          line('预算不足','最少需要 416，当前轮无法放入窗口。')
          return
        }
        line('估算输入',estimate + ' / ' + limit)
        line('完整轮次','保留 ' + kept + ' 轮，移出 ' + dropped + ' 轮')
        line('参考资料',summary + ' 条摘要，' + memory + ' 条记忆')
        line('工具结果',trimmed + ' 条截断，仅改变请求副本')
      }
      slider.oninput = render
      root.querySelector('button').onclick = () => { slider.value = '3'; render() }
      render()
      continue
    }
    let path = 0, step = 0
    const buttons = root.querySelectorAll('.hx-buttons button')
    const forward = root.querySelector('[data-forward]')
    const back = root.querySelector('[data-back]')
    const render = () => {
      const steps = scenarios[path][1]
      count.textContent = (step+1) + ' / ' + steps.length
      bar.style.width = (step + 1) * 100 / steps.length + '%'
      buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===path)))
      output.replaceChildren()
      for(const s of steps.slice(0,step+1)) {
        const divider = s.indexOf('｜')
        line(s.slice(0,divider),s.slice(divider+1))
      }
      back.disabled = step === 0
      forward.disabled = step === steps.length - 1
      forward.textContent = forward.disabled ? '已结束' : root.dataset.next
    }
    buttons.forEach((b,i)=>b.onclick=()=>{path=i;step=0;render()})
    back.onclick=()=>{step--;render()}
    forward.onclick=()=>{step++;render()}
    root.querySelector('[data-restart]').onclick=()=>{step=0;render()}
    render()
  }
})()


// LobsterAI lesson 1: focused, local demonstrations (not real DSH execution).
;(() => {
  const fmt = n => n.toLocaleString('en-US')
  function record(label, value) {
    const row = document.createElement('div')
    row.className = 'hx-record'
    const title = document.createElement('b')
    title.textContent = label
    const detail = document.createElement('span')
    detail.textContent = value
    row.append(title, detail)
    return row
  }
  for (const lab of document.querySelectorAll('.hx-lobster-os')) {
    const os = lab.querySelector('[data-os]')
    const output = lab.querySelector('output')
    function render() {
      const win = os.value === 'win32'
      output.replaceChildren(
        record('process.platform', os.value),
        record('tool-bash', 'disabled: ' + win + ' · ' + (win ? '禁用' : '启用')),
        record('tool-pwsh', 'disabled: ' + !win + ' · ' + (win ? '启用' : '禁用'))
      )
    }
    os.addEventListener('change', render)
    render()
  }
  for (const lab of document.querySelectorAll('.hx-lobster-compaction')) {
    const windowSize = lab.querySelector('[data-window]')
    const headroom = lab.querySelector('[data-headroom]')
    const output = lab.querySelector('output')
    const bar = lab.querySelector('.hx-budget')
    function render() {
      const size = Number(windowSize.value)
      const reserved = Number(headroom.value)
      const outputTokens = 16384
      const budget = size - reserved - outputTokens
      output.replaceChildren(
        record('输入预算', fmt(size) + ' − ' + fmt(outputTokens) + ' − ' + fmt(reserved) + ' = ' + fmt(budget) + ' tokens'),
        record('预算状态', budget <= 0 ? '预算无效：输出预留与 Headroom 合计达到或超过上下文容量。' : '预算有效 · 输入预算占窗口 ' + (budget / size * 100).toFixed(1) + '%')
      )
      output.classList.toggle('hx-invalid', budget <= 0)
      const input = Math.max(0, budget)
      const reservedVisible = Math.max(0, size - input - outputTokens)
      const pct = value => (Math.min(size, value) / size * 100) + '%'
      lab.querySelector('[data-input]').style.width = pct(input)
      lab.querySelector('[data-output]').style.width = pct(outputTokens)
      lab.querySelector('[data-reserved]').style.width = pct(reservedVisible)
      bar.setAttribute('aria-label', '输入预算 ' + fmt(budget) + '，输出预留 ' + fmt(outputTokens) + '，Headroom ' + fmt(reserved) + ' tokens')
    }
    windowSize.addEventListener('change', render)
    headroom.addEventListener('change', render)
    render()
  }
  for (const lab of document.querySelectorAll('.hx-lobster-patch')) {
    const controls = [...lab.querySelectorAll('[data-patch]')]
    const result = lab.querySelector('[data-result]')
    const yaml = lab.querySelector('[data-yaml]')
    function render() {
      const { disable, replace, tune, extend } = Object.fromEntries(controls.map(el => [el.dataset.patch, el.checked]))
      const rows = [
        ['agent'], ['session'], ['tool-fs'],
        ['schedule' + (disable ? ' · 禁用' : ''), disable ? 'disabled' : ''],
        [replace ? 'lobster-web-search-bridge · 替换' : 'web-search-deepseek', replace ? 'changed' : ''],
        ['compaction-basic · ' + (tune ? '8,192 tokens · 配置修改' : '65,536 tokens'), tune ? 'changed' : ''],
      ]
      if (extend) rows.push(['lobster-host-tools · 新增', 'added'], ['lobster-approval-guard · 新增', 'added'])
      result.replaceChildren(...rows.map(([text, state]) => {
        const el = document.createElement('li')
        el.textContent = text
        if (state) el.dataset.state = state
        return el
      }))
      const patches = []
      if (disable) patches.push('- id: schedule\n  disabled: true')
      if (replace) patches.push('- id: web-search-deepseek\n  disabled: true\n- id: web-deepseek-api\n  disabled: true')
      if (tune) patches.push('- id: compaction-basic\n  config:\n    headroomTokens: 8192')
      const plugins = []
      if (replace) plugins.push(['lobster-web-search-bridge','web-search-bridge'])
      if (extend) plugins.push(['lobster-host-tools','host-tools'], ['lobster-approval-guard','approval-guard'])
      if (plugins.length) patches.push('- insert:\n' + plugins.map(([id, file]) => "    - id: " + id + "\n      name: './plugins/" + file + ".mjs'").join('\n'))
      yaml.textContent = patches.join('\n\n') || '# 未应用 Patch，保留原始配置。'
    }
    controls.forEach(el => el.addEventListener('change', render))
    render()
  }
})()

// LobsterAI lesson 2: local approval and multiplexing simulations.
;(() => {
  for (const lab of document.querySelectorAll('.hx-lobster-approval')) {
    const rows = [...lab.querySelectorAll('[data-stages] li')]
    const status = lab.querySelector('[data-status]')
    const question = lab.querySelector('[data-question]')
    const outcome = lab.querySelector('[data-outcome]')
    const next = lab.querySelector('[data-next]')
    let stage = 0, decision = ''
    function render() {
      status.textContent = stage === 0 ? '等待执行' : stage === 3 ? '等待用户' :
        stage === 5 ? (decision === 'allow' ? '已执行' : '已拒绝') : '处理中'
      status.dataset.state = stage === 3 ? 'waiting' : stage === 5 ? decision : 'running'
      rows.forEach((row, i) => {
        row.dataset.state = i < stage || stage === 5 ? 'done' : i === stage ? 'current' : 'pending'
        if (i === stage) row.setAttribute('aria-current', 'step')
        else row.removeAttribute('aria-current')
      })
      rows[5].querySelector('b').textContent = decision === 'deny'
        ? '拒绝工具，返回相应结果' : '通过检查后执行工具'
      question.hidden = stage !== 3
      next.hidden = stage === 3 || stage === 5
      next.textContent = stage === 0 ? '开始工具调用' : '执行下一步'
      outcome.textContent = stage === 4
        ? '已记录用户决定：' + (decision === 'allow' ? '允许一次' : '拒绝') + '；准备将结果返回 DSH。'
        : stage === 5
          ? 'Promise 已完成，' + (decision === 'allow' ? '模拟工具执行成功。' : '模拟工具调用被拒绝。')
          : ''
      outcome.dataset.state = stage === 5 ? decision : ''
    }
    function decide(value) {
      if (stage !== 3) return
      decision = value
      stage = 4
      render()
    }
    lab.querySelector('[data-allow]').addEventListener('click', () => decide('allow'))
    lab.querySelector('[data-deny]').addEventListener('click', () => decide('deny'))
    lab.querySelector('[data-reset]').addEventListener('click', () => { stage = 0; decision = ''; render() })
    next.addEventListener('click', () => { if (stage < 5 && stage !== 3) { stage++; render() } })
    render()
  }

  const frames = [
    { streamId: 'A', value: '读取项目目录' },
    { streamId: 'B', value: '查询财务报表' },
    { streamId: 'A', value: '分析 README' },
    { streamId: 'B', value: '计算 ROIC' },
    { streamId: 'B', value: '生成研究结果' },
    { streamId: 'A', value: '生成项目说明' }
  ]
  for (const lab of document.querySelectorAll('.hx-lobster-mux')) {
    const cells = [...lab.querySelectorAll('[data-frames] i')]
    const progress = lab.querySelector('[data-progress]')
    const next = lab.querySelector('[data-next]')
    const activeStreams = new Map(['A', 'B'].map(id => [id, []]))
    let step = 0
    function render() {
      progress.textContent = '已处理 ' + step + ' / ' + frames.length + ' 帧'
      cells.forEach((cell, i) => {
        cell.dataset.stream = i < step ? frames[i].streamId : ''
        cell.dataset.state = i === step ? 'next' : i < step ? 'received' : 'pending'
        cell.setAttribute('aria-label', '第 ' + (i + 1) + ' 帧，Agent ' + frames[i].streamId
          + (i < step ? '，已接收' : i === step ? '，下一帧' : '，待接收'))
      })
      for (const [id, queue] of activeStreams) {
        const list = lab.querySelector('[data-agent="' + id + '"]')
        list.replaceChildren(...(queue.length ? queue : ['等待数据...']).map(value => {
          const item = document.createElement('li')
          item.textContent = value
          return item
        }))
      }
      next.disabled = step === frames.length
      next.textContent = next.disabled ? '全部数据已接收' : '接收下一帧'
    }
    next.addEventListener('click', () => {
      if (step >= frames.length) return
      const frame = frames[step++]
      activeStreams.get(frame.streamId).push(frame.value)
      render()
    })
    lab.querySelector('[data-reset]').addEventListener('click', () => {
      step = 0
      for (const queue of activeStreams.values()) queue.length = 0
      render()
    })
    render()
  }
})()
