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
