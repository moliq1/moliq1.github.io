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
