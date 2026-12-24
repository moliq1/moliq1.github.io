const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
class E {
  constructor(value='') { this.value=value; this.children=[]; this.textContent=''; this.style={}; this.dataset={}; this.checked=false; this.attrs={}; this.events={}; this.classList={toggle:(k,v)=>this.attrs[k]=v}; }
  append(...c){this.children.push(...c)}
  replaceChildren(...c){this.children=c}
  addEventListener(n, fn){this.events[n]=fn}
  setAttribute(n,v){this.attrs[n]=v}
  set(v){this.value=v;this.events.change()}
}
function lab(dict, controls=[]) {
  return {querySelector:s=>dict[s],querySelectorAll:s=>controls}
}
const os=new E('darwin'), osOut=new E()
const win=new E('64000'), res=new E('8192'), compOut=new E(), bar=new E(), input=new E(), output=new E(), reserved=new E()
const flags=['disable','replace','tune','extend'].map(key=>{const el=new E();el.dataset.patch=key;el.checked=true;return el})
const patchResult=new E(), yaml=new E()
const document={
  createElement:()=>new E(),
  querySelectorAll(selector){
    if(selector==='figure.hx')return []
    if(selector==='.hx-lobster-os') return [lab({'[data-os]':os,output:osOut})]
    if(selector==='.hx-lobster-compaction')return [lab({'[data-window]':win,'[data-headroom]':res,output:compOut,'.hx-budget':bar,'[data-input]':input,'[data-output]':output,'[data-reserved]':reserved})]
    if(selector==='.hx-lobster-patch') return [lab({'[data-result]':patchResult,'[data-yaml]':yaml},flags)]
    return []
  }
}
vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document})
const vals=e=>e.children.map(row=>row.children[1].textContent)
assert.match(vals(osOut)[1],/false · 启用/)
os.set('win32')
assert.match(vals(osOut)[1],/true · 禁用/)
assert.match(vals(osOut)[2],/false · 启用/)
os.set('linux')
assert.match(vals(osOut)[1],/false · 启用/)
assert.match(vals(osOut)[2],/true · 禁用/)
assert.match(vals(compOut)[0],/39,424 tokens/)
res.set('65536')
assert.match(vals(compOut)[0],/-17,920 tokens/)
assert(compOut.attrs['hx-invalid'])
win.set('128000')
assert.match(vals(compOut)[0],/46,080 tokens/)
assert(!compOut.attrs['hx-invalid'])
assert.match(yaml.textContent,/headroomTokens: 8192/)
assert.match(yaml.textContent,/lobster-approval-guard/)
for(const f of flags){f.checked=false;f.events.change()}
assert.match(yaml.textContent,/未应用 Patch/)
assert.equal(patchResult.children.length,6)
for(const f of flags){f.checked=true;f.events.change()}
assert.equal(patchResult.children.length,8)
assert.match(yaml.textContent,/lobster-web-search-bridge/)
console.log('Three interactive demos tested successfully (mock DOM).')

// Lesson 2: drive both simulated approval outcomes and multiplexed frames.
const approvalRows = Array.from({length:6}, () => {
  const row = new E(), title = new E()
  row.querySelector = selector => selector === 'b' ? title : null
  row.removeAttribute = key => delete row.attrs[key]
  return row
})
const approval = Object.fromEntries(
  ['status','question','outcome','next','allow','deny','reset'].map(key => ['[data-'+key+']',new E()])
)
const muxCells = Array.from({length:6}, () => new E())
const mux = Object.fromEntries(['progress','next','reset'].map(key => ['[data-'+key+']',new E()]))
mux['[data-agent="A"]'] = new E()
mux['[data-agent="B"]'] = new E()
const doc2 = {
  createElement: () => new E(),
  querySelectorAll(selector) {
    if(selector === '.hx-lobster-approval') return [lab(approval, approvalRows)]
    if(selector === '.hx-lobster-mux') return [lab(mux, muxCells)]
    return []
  }
}
vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document:doc2})
const click = (controls,key) => controls['[data-'+key+']'].events.click()
assert.equal(approval['[data-status]'].textContent,'等待执行')
for(const decision of ['allow','deny']){
  click(approval,'reset')
  for(let i=0;i<3;i++) click(approval,'next')
  assert.equal(approval['[data-status]'].textContent,'等待用户')
  assert.equal(approval['[data-question]'].hidden,false)
  assert.equal(approval['[data-next]'].hidden,true)
  click(approval,'next')
  assert.equal(approval['[data-status]'].textContent,'等待用户','must wait for a decision')
  click(approval,decision)
  assert.equal(approval['[data-question]'].hidden,true)
  click(approval,'next')
  assert.equal(approval['[data-status]'].textContent,decision==='allow'?'已执行':'已拒绝')
  assert.match(approval['[data-outcome]'].textContent,decision==='allow'?/执行成功/:/被拒绝/)
  assert(approvalRows.every(row=>row.dataset.state==='done'))
}
click(approval,'reset')
assert.equal(approval['[data-outcome]'].textContent,'')
assert.equal(approval['[data-question]'].hidden,true)
assert.equal(mux['[data-progress]'].textContent,'已处理 0 / 6 帧')
const received = id => mux['[data-agent="'+id+'"]'].children.map(el=>el.textContent)
click(mux,'next')
assert.deepEqual(received('A'),['读取项目目录'])
assert.deepEqual(received('B'),['等待数据...'])
for(let i=1;i<6;i++) click(mux,'next')
assert.deepEqual(received('A'),['读取项目目录','分析 README','生成项目说明'])
assert.deepEqual(received('B'),['查询财务报表','计算 ROIC','生成研究结果'])
assert(mux['[data-next]'].disabled)
assert.equal(mux['[data-progress]'].textContent,'已处理 6 / 6 帧')
assert(muxCells.every(cell=>cell.dataset.state==='received'))
click(mux,'reset')
assert(!mux['[data-next]'].disabled)
assert.deepEqual(received('A'),['等待数据...'])
assert.deepEqual(received('B'),['等待数据...'])
console.log('Lesson 2 approval and WebSocket Mux demos tested successfully (mock DOM).')
