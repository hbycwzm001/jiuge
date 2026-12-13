'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const plugin=path.resolve(__dirname,'../plugins/jiuge');
const tool=path.join(plugin,'skills/jiuge/scripts/jiuge.cjs');
const hook=path.join(plugin,'hooks/run.cjs');

function sandbox(t,{git=false,init=true,task=true,checks='unit',scope='src'}={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jiuge-试验 项目-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const proc=(exe,args,expected=0,input='')=>{
    const r=spawnSync(exe,args,{cwd:root,encoding:'utf8',input,timeout:15000,windowsHide:true});
    assert.equal(r.status,expected,JSON.stringify({args,stderr:r.stderr,stdout:r.stdout,error:r.error}));
    return r.stdout+r.stderr;
  };
  const j=(...args)=>proc(process.execPath,[tool,...args]);
  const fail=(status,...args)=>proc(process.execPath,[tool,...args],status);
  const write=(file,content)=>fs.writeFileSync(path.join(root,file),content);
  const read=file=>fs.readFileSync(path.join(root,file),'utf8');
  const event=(hook_event_name,props={})=>JSON.parse(proc(process.execPath,[hook],0,JSON.stringify({cwd:root,hook_event_name,...props})));
  const stop=msg=>event('Stop',{last_assistant_message:msg});
  const run=(name='unit',exit=0)=>proc(process.execPath,[tool,'verify','--check',name,'--',process.execPath,'--test','src/math.test.cjs'],exit);
  const start=['task','--title','计算总价','--accept','测试真实断言','--checks',checks,'--scope',scope];
  if(git) proc('git',['init','-q']);
  fs.mkdirSync(path.join(root,'src'));
  write('src/math.cjs','module.exports=(a,b)=>a+b;\n');
  write('src/math.test.cjs',"const add=require('./math.cjs');require('node:test')('相加',()=>require('node:assert/strict').equal(add(2,3),5));\n");
  if(init) {
    j('init','--goal','首个业务流程','--name','九哥样例');
    if(task) j(...start);
  }
  return {root,proc,j,fail,read,write,event,stop,run,start};
}
test('未接入不写入，普通会话钩子没有副作用',t=>{
  const a=sandbox(t,{init:false});
  assert.deepEqual(a.event('SessionStart'),{});
  assert.deepEqual(a.stop('全部完成'),{});
  assert.match(a.j('status'),/尚未接入/);
  assert.deepEqual(fs.readdirSync(a.root),['src']);
});
test('空目录可启动，重复接管不覆盖，保留原有协作规则',t=>{
  const a=sandbox(t,{init:false,git:true});
  a.write('AGENTS.md','既有规则');
  a.j('init','--goal','保持原有行为');
  a.fail(2,'init','--goal','覆盖');
  assert.equal(a.read('AGENTS.md'),'既有规则');
  assert.equal(JSON.parse(a.j('status')).goal,'保持原有行为');
  assert.match(a.fail(1,'gate'),/尚未建立/);
  const bare=fs.mkdtempSync(path.join(os.tmpdir(),'jiuge-new-'));
  t.after(()=>fs.rmSync(bare,{recursive:true,force:true}));
  const r=spawnSync(process.execPath,[tool,'init','--goal','做一个小程序'],{cwd:bare});
  assert.equal(r.status,0);
  assert.deepEqual(fs.readdirSync(bare),['.jiuge']);
});
test('跨进程、子目录与压缩后均能找回决策、阻塞和下一步',t=>{
  const a=sandbox(t,{git:true});
  a.j('save','--done','已复现','--decision','标注虚拟数据','--next','验证一单');
  a.j('pause','--issue','待授权','--next','核实数据来源');
  for(const source of ['startup','compact','resume','fork']) {
    const e=a.event('SessionStart',{source,cwd:path.join(a.root,'src')}).hookSpecificOutput;
    assert.equal(e.hookEventName,'SessionStart');
    assert.match(e.additionalContext,/标注虚拟数据/);
    assert.match(e.additionalContext,/核实数据来源/);
    assert.match(e.additionalContext,/待授权/);
  }
  a.proc('git',['init','-q','src']);
  assert.deepEqual(a.event('SessionStart',{cwd:path.join(a.root,'src')}),{});
});
test('缺证据不能结项，主动中断和未完成汇报不反复阻止',t=>{
  const a=sandbox(t);
  assert.match(a.fail(2,'finish','--next','发布'),/没有/);
  assert.equal(a.stop('开发已完成，测试全部通过。').decision,'block');
  assert.deepEqual(a.stop('尚未完成。检查未通过。'),{});
  assert.deepEqual(a.event('Stop',{last_assistant_message:'已完成',stop_hook_active:true}),{});
  assert.deepEqual(a.event('Interrupt'),{});
});
test('两项测试必须全部通过，换任务后不能复用之前证据',t=>{
  const a=sandbox(t,{checks:'unit,smoke'});
  a.run();
  assert.match(a.fail(1,'gate'),/smoke/);
  a.run('smoke');
  assert.deepEqual(a.stop('测试全部通过'),{});
  a.j('finish','--next','等业务确认');
  assert.ok(JSON.parse(a.j('status')).task.finished);
  a.j(...a.start);
  a.fail(1,'gate');
});
test('Git 暂存文件、未跟踪文件、范围外修改分别触发重新核对',t=>{
  const a=sandbox(t,{git:true});
  a.proc('git',['add','src']);
  a.run();
  a.j('gate');
  a.write('src/new','新增');
  assert.match(a.fail(1,'gate'),/失效/);
  assert.equal(a.stop('已完成。').decision,'block');
  a.run();
  a.write('src/math.cjs','module.exports=()=>0');
  a.fail(1,'gate');
  a.write('unrelated.txt','用户的其他修改');
  assert.match(a.fail(1,'gate'),/范围外/);
  assert.match(a.proc('git',['status','--porcelain','--untracked-files=all']),/state.json/);
  assert.doesNotMatch(a.proc('git',['status','--porcelain','--untracked-files=all']),/proof.json/);
});
test('真实断言失败，即使代码复原上一次通过记录也过期',t=>{
  const a=sandbox(t);
  a.run();
  const prev=a.read('src/math.cjs');
  a.write('src/math.cjs','module.exports=()=>42');
  a.run('unit',1);
  assert.equal(JSON.parse(a.j('status')).localChecks[0].status,'failed');
  a.write('src/math.cjs',prev);
  a.fail(1,'gate');
});
test('拒绝零通过及跳过用例，正常嵌套调用确实执行到断言',t=>{
  const a=sandbox(t);
  a.run();
  assert.equal(JSON.parse(a.j('status')).localChecks[0].counts.pass,1);
  a.write('src/math.test.cjs',"require('node:test').skip('跳过',()=>{})");
  a.run('unit',1);
  assert.equal(JSON.parse(a.j('status')).localChecks[0].status,'incomplete');
  a.fail(1,'gate');
});
test('同版本复测失败立即撤销通过，记录不保存原始参数',t=>{
  const a=sandbox(t);
  a.run();
  a.fail(1,'verify','--check','unit','--',process.execPath,'-e','process.exit(2)','fake-private-argument');
  a.fail(1,'gate');
  assert.doesNotMatch(a.read('.jiuge/local/proof.json'),/fake-private/);
  a.fail(1,'verify','--check','unit','--','non-existing-jiuge-tool-123');
  a.fail(1,'gate');
});
test('测试过程改源码的结果不能用于验收',t=>{
  const a=sandbox(t);
  a.fail(1,'verify','--check','unit','--',process.execPath,'-e',"require('node:fs').writeFileSync('src/new.js','changed')");
  assert.equal(JSON.parse(a.j('status')).localChecks[0].status,'changed');
  a.fail(1,'gate');
});
test('任务范围、取消、验收条件变化和并发锁',t=>{
  const a=sandbox(t);
  a.fail(2,...a.start);
  a.run();
  const data=JSON.parse(a.read('.jiuge/state.json'));
  data.task.accept='改变条件';
  a.write('.jiuge/state.json',JSON.stringify(data));
  assert.match(a.fail(1,'gate'),/验收条件/);
  a.j('cancel','--issue','用户撤销','--next','重新决定');
  assert.equal(JSON.parse(a.j('status')).task,null);
  a.fail(2,...a.start.slice(0,-1),'../other');
  a.write('.jiuge/local/write.lock','正在写');
  a.fail(2,...a.start);
});
test('损坏状态不覆盖，链接目录不写入',t=>{
  const a=sandbox(t);
  a.write('.jiuge/state.json','{');
  a.fail(2,'save','--done','改动','--next','继续');
  assert.equal(a.read('.jiuge/state.json'),'{');
  assert.ok(a.event('SessionStart').systemMessage);
  const b=sandbox(t,{init:false});
  fs.symlinkSync(path.join(a.root,'.jiuge'),path.join(b.root,'.jiuge'),'junction');
  b.fail(2,'init','--goal','覆盖');
  assert.ok(b.event('SessionStart').systemMessage);
});

test('查询版本不能代替测试，旧的成功证据同步失效',t=>{
  const a=sandbox(t);
  a.run();
  a.fail(1,'verify','--check','unit','--','node','--version');
  a.fail(1,'gate');
  a.fail(2,'finish','--next','不得结项');
  a.fail(2,'bind','--check','unit','--','node','--version');
});
test('空测试文件即使被 Node 算作通过，也不算验收证据',t=>{
  const a=sandbox(t);
  a.write('src/math.test.cjs','');
  a.run('unit',1);
  a.fail(1,'gate');
  a.write('src/real.test.cjs',"require('node:test')('正例',()=>require('node:assert/strict').equal(2+3,5))");
  a.fail(1,'verify','--check','unit','--','node','--test','src/math.test.cjs','src/real.test.cjs');
});
test('通用检查须预先绑定，绑定不执行命令，替换命令撤销通过',t=>{
  const a=sandbox(t);
  const args=['--check','unit','--','node','src/check.cjs'];
  a.write('src/check.cjs',"require('node:assert/strict').equal(require('./math.cjs')(2,3),5)");
  a.fail(1,'verify',...args);
  a.write('src/check.cjs',"require('node:fs').writeFileSync('src/marker','run')");
  a.j('bind',...args);
  assert.equal(fs.existsSync(path.join(a.root,'src/marker')),false);
  assert.doesNotMatch(a.read('.jiuge/state.json'),/check\.cjs/);
  a.write('src/check.cjs',"require('node:assert/strict').equal(require('./math.cjs')(2,3),5)");
  a.j('verify',...args);
  a.j('gate');
  a.fail(2,'bind','--check','unit','--','node','src/other.cjs');
  a.run('unit',1);
  a.fail(1,'gate');
});
test('暂停跨进程持续保存，禁止开工、验证和结项，明确恢复后可继续',t=>{
  const a=sandbox(t);
  a.run();
  a.j('pause','--issue','等待用户确认','--next','收到确认后再继续');
  a.fail(2,'finish','--next','不能直接结束');
  a.fail(2,'verify','--check','unit','--','node','--test','src/math.test.cjs');
  a.fail(1,'gate');
  for(let i=0;i<3;i++) a.j('save','--done','补充说明','--next','等确认');
  assert.match(a.event('SessionStart',{source:'compact'}).hookSpecificOutput.additionalContext,/等待用户确认/);
  assert.deepEqual(a.stop('单元测试通过，按你的要求先暂停。'),{});
  a.j('resume','--next','已确认，复核');
  a.j('gate');
  a.j('finish','--next','等业务验收');
  a.fail(2,'resume','--next','重复恢复');
  a.j('pause','--issue','停下','--next','等指示');
  a.fail(2,...a.start);
});
test('Stop 区分问句、单项进展、主动暂停和完成声明',t=>{
  const a=sandbox(t,{checks:'unit,install'});
  a.run();
  for(const msg of ['测试通过了吗？','测试通过了吗','单元测试通过，按你的要求先暂停。','单元测试通过，安装待验证。','还没全部搞定。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['全部搞定了。','全部完成。还有问题吗？','测试全部通过。']) {
    assert.equal(a.stop(msg).decision,'block',msg);
  }
  a.j('pause','--issue','用户暂停','--next','等待恢复');
  assert.deepEqual(a.stop('已完成。'),{});
});

test('Claude Code 市场与 Codex 共用同一个插件，按两端清单分别交接和监督',t=>{
  const a=sandbox(t);
  a.j('save','--done','已核实样例','--next','继续检查扣减');
  const catalog=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../.claude-plugin/marketplace.json'),'utf8'));
  const entry=catalog.plugins.find(p=>p.name==='jiuge');
  assert.equal(path.resolve(__dirname,'..',entry.source),plugin);
  const meta=require(path.join(plugin,'.claude-plugin/plugin.json'));
  assert.equal(meta.name,entry.name);
  assert.equal(meta.version,require(path.join(plugin,'.codex-plugin/plugin.json')).version);
  assert.equal(meta.version,require('../package.json').version);
  const hooks=require(path.join(plugin,'hooks/hooks.json')).hooks;
  for(const variable of ['CLAUDE_PLUGIN_ROOT','PLUGIN_ROOT']) {
    const env={...process.env};
    delete env.CLAUDE_PLUGIN_ROOT;
    delete env.PLUGIN_ROOT;
    env[variable]=plugin;
    const fire=hook_event_name=>{
      const command=hooks[hook_event_name][0].hooks[0].command;
      const input=JSON.stringify({hook_event_name,cwd:a.root,source:'startup',last_assistant_message:'全部搞定了。'});
      const result=spawnSync(command,{cwd:a.root,env,input,encoding:'utf8',shell:true,windowsHide:true,timeout:10000});
      assert.equal(result.status,0,result.stderr);
      return JSON.parse(result.stdout);
    };
    assert.match(fire('SessionStart').hookSpecificOutput.additionalContext,/继续检查扣减/);
    assert.equal(fire('Stop').decision,'block');
  }
});
