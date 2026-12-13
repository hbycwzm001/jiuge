'use strict';
const {spawnSync}=require('node:child_process');
const {mkdtempSync,writeFileSync,rmSync}=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const plugin=path.resolve(__dirname,'../plugins/jiuge');
const tool=path.join(plugin,'skills/jiuge/scripts/jiuge.cjs');
const tmp=mkdtempSync(path.join(require('node:os').tmpdir(),'jiuge-demo-'));
function exec(args,expect=0,input=''){
  const r=spawnSync(process.execPath,args,{cwd:tmp,encoding:'utf8',timeout:15000,input,windowsHide:true});
  if(r.status!==expect) throw Error(r.error?.message || r.stderr || r.stdout || '运行失败');
  return r.stdout.trim();
}
const j=(...args)=>exec([tool,...args]);
const program=path.join(tmp,'stock.cjs');
const test=['verify','--check','stock','--',process.execPath,'--test','stock.test.cjs'];
try{
  console.log('\n  九哥  /  '+require('../package.json').version+'     本地演示\n  只用临时样例，不更改个人 Codex 设置。\n');
  j('init','--name','一间小店','--goal','卖出商品后准确扣减库存');
  j('task','--title','修正库存扣减','--accept','10 件卖出 3 件剩下 7 件','--checks','stock');
  writeFileSync(program,'module.exports=(stock,sold)=>stock+sold');
  writeFileSync(path.join(tmp,'stock.test.cjs'),"require('node:test')('库存扣减',()=>require('node:assert/strict').equal(require('./stock.cjs')(10,3),7))");
  console.log('  1   小店库存有 10 件，卖出 3 件，应该剩 7 件。');
  exec([tool,...test],1);
  console.log('  2   程序算成了 13 件，实测失败。'+exec([tool,'gate'],1));
  exec([tool,'finish','--next','交接'],2);
  console.log('      九哥拒绝把失败的任务标为完成。');
  j('save','--done','复现库存扣减错误','--next','检查扣减公式');
  const data=JSON.parse(exec([path.join(plugin,'hooks/run.cjs')],0,JSON.stringify({cwd:tmp,hook_event_name:'SessionStart',source:'resume'})));
  const next=JSON.parse(data.hookSpecificOutput.additionalContext.split('\n').at(-1)).next;
  assert.equal(next,'检查扣减公式');
  console.log('  3   换一个进程，模拟新聊天。找回的下一步是「'+next+'」。');
  writeFileSync(program,'module.exports=(stock,sold)=>stock-sold');
  j(...test);
  j('gate');
  console.log('  4   修正后剩 7 件，重测通过。');
  writeFileSync(program,'module.exports=(stock,sold)=>stock-sold+1');
  console.log('  5   再次改动代码。'+exec([tool,'gate'],1)+'。');
  console.log('\n  演示结束。没有安装或启用插件。');
} catch(e){
  process.exitCode=1;
  console.error('演示中止。'+e.message);
} finally { rmSync(tmp,{recursive:true,force:true}); }
