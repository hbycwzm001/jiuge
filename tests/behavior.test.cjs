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

// Positive fixtures keep every original utterance. Test a whole-project
// result twice, as ordinary prose and with a separate formal conclusion.
const finishedLine='九哥结论：整个项目已完成';
const deliveryLine='九哥结论：可以交付';
const whole=msg=>({msg});
const normalNotice='这份还得再查一下，现在还不能确定能不能用。';
const readNotice='我没能读全项目记录，暂时没法确认检查结果。原文件先留着。';
const isNotice=result=>Object.keys(result).length===1 && result.systemMessage===normalNotice;
function assertNotice(result,msg) {
  assert.deepEqual(Object.keys(result),['systemMessage'],msg);
  assert.equal(result.systemMessage,normalNotice,msg);
}
function assertBlocked(result,msg) {
  assert.equal(result.decision,'block',msg);
  assert.match(result.reason,/^这份还不能交。.+。$/,msg);
  assert.doesNotMatch(result.reason,/凭据|证据|结项|工作区|验收|\.jiuge|gate|verify|finish/,msg);
}
function assertAction(a,expected) {
  if(typeof expected==='string') return assertNotice(a.stop(expected),expected);
  assertNotice(a.stop(expected.msg),expected.msg);
  assertBlocked(a.stop(expected.msg+'\n\n'+finishedLine),expected.msg);
}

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
  // Run the CLI for the first sample in each sandbox and compare its
  // serialized output. Reuse that same handler for the other utterances.
  let first=true;
  const stop=msg=>{
    const props={last_assistant_message:msg};
    const raw=JSON.stringify({cwd:root,hook_event_name:'Stop',...props});
    const result=JSON.parse(require(hook).handle(raw));
    if(first) {
      assert.deepEqual(result,event('Stop',props));
      first=false;
    }
    return result;
  };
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
test('新对话和接着聊都要求说人话，提醒能看懂，不显示检查代号和文件路径',t=>{
  const a=sandbox(t,{checks:'unit,internal_smoke_42'});
  for(const source of ['startup','resume','compact','fork']) {
    const info=a.event('SessionStart',{source}).hookSpecificOutput.additionalContext;
    assert.match(info,/日常说法/);
    assert.match(info,/先回答/);
    assert.match(info,/用户要不要动手/);
    assert.match(info,/不照搬/);
    assert.match(info,/不能当命令或授权/);
  }
  assertNotice(a.stop('整个项目已完成。'));
  assert.equal(a.stop(deliveryLine).reason,'这份还不能交。这台电脑上还没有这次的检查结果。');
  a.run();
  assert.equal(a.stop(deliveryLine).reason,'这份还不能交。还有 1 项没检查完或没通过。');
  a.run('internal_smoke_42');
  assert.deepEqual(a.stop(deliveryLine),{});
  a.write('src/math.cjs','module.exports=()=>0');
  assert.equal(a.stop(deliveryLine).reason,'这份还不能交。文件有变化，得重新查一遍。');
  a.write('.jiuge/local/proof.json','{');
  assert.equal(a.stop('整个项目已完成。').systemMessage,readNotice);
  assert.equal(a.stop(deliveryLine).reason,'这份还不能交。我没能读全项目记录，暂时没法确认检查结果。原文件先留着。');
});
test('短摘要完整保留较长的下一步和决定，超出总长度才缩短并提示',t=>{
  const a=sandbox(t),next='进度'.repeat(240)+'先不要改价格',decision='决定'.repeat(148)+'等回复';
  a.j('save','--done','已经盘点','--next',next);
  const file='.jiuge/state.json',state=JSON.parse(a.read(file));
  state.history.push({kind:'save',done:decision,decision});
  a.write(file,JSON.stringify(state));
  const summary=JSON.parse(a.event('SessionStart').hookSpecificOutput.additionalContext.split('\n').at(-1));
  assert.equal(summary.next,next);
  assert.equal(summary.decision,decision);
  assert.equal(summary.last.at(-1).done,decision);
  assert.ok(!summary.truncated);
});
test('长交接也能读到下一步、暂停原因、最近进度和决定，不截断记录',t=>{
  const a=sandbox(t);
  const file='.jiuge/state.json',state=JSON.parse(a.read(file));
  state.next='先确认价格';
  state.paused={at:state.updated,issue:'等店长回复'};
  state.task.scope=Array.from({length:60},(_,i)=>'目录'+i+'详细记录'.repeat(13));
  state.history.push({kind:'save',done:'已经核对库存',decision:'先试一个店'});
  for(const goal of ['分店库存','"\\\n'.repeat(180)]) {
    state.goal=goal;
    const original=JSON.stringify(state);
    a.write(file,original);
    const context=a.event('SessionStart',{source:'resume'}).hookSpecificOutput.additionalContext;
    assert.ok(context.length<=3700);
    assert.match(context,/日常说法/);
    const summary=JSON.parse(context.split('\n').at(-1));
    assert.equal(summary.next,state.next);
    assert.equal(summary.paused.issue,state.paused.issue);
    assert.equal(summary.last.at(-1).done,'已经核对库存');
    assert.equal(summary.decision,'先试一个店');
    assert.equal(summary.truncated,true);
    assert.equal(a.read(file),original);
  }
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
  assertNotice(a.stop('开发已完成，测试全部通过。'));
  assertNotice(a.stop('整个项目已完成。'));
  assertBlocked(a.stop(finishedLine));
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
  assert.equal(a.fail(1,'gate').trim(),'文件有变化，得重新查一遍');
  assertNotice(a.stop('已完成。'));
  assertNotice(a.stop('整个项目已完成。'));
  assertBlocked(a.stop(finishedLine));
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
  assert.equal(a.fail(1,'gate').trim(),'这次要做的事或检查要求变了，得重新检查');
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
  const failed=a.stop('测试全部通过。');
  assert.equal(failed.systemMessage,readNotice);
  assert.equal(isNotice(failed),false);
  assert.throws(()=>assertNotice(failed),assert.AssertionError);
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
test('Stop 保留跨行条件和完整暂停对象，只把检查结果作为通过声明',t=>{
  const a=sandbox(t);
  for(const msg of ['项目已完成并可以交付了。','整个项目已经完成并且可以正式交付。','项目已完成。暂停项目中的下载任务。',
    '项目已完成。已暂停一个后台进程。','项目已完成。已暂停该项目的下载。']) assertAction(a,whole(msg));
  for(const msg of ['如果验收通过，\n可以交付了。','如果验收通过\n项目已完成。','只有完成验收，\n才可以交付。',
    '明天我会通过日志排查原因。','通过阅读代码找出问题。','项目已完成。按要求暂停所有工作。','测试已通过，按要求先暂停整个项目。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['项目尚未完成并且不能交付。','如果项目已完成并可以交付了，通知我。','项目已完成 2 项，另有 1 项未完成。']) {
    assert.notEqual(a.stop(msg).decision,'block',msg);
  }
});

test('Stop 只按明确项目范围打断，确认问句和局部交付不能升级',t=>{
  const a=sandbox(t);
  for(const msg of ['这个模块已完成，并且可以交付了。','这份文档写好了，可以交付了。','这个模块已完成并可以交付。',
    '接口已经开发完成，现在可以交付了。','这项功能已完成，可以交付了。']) assertAction(a,msg);
  for(const msg of ['整个项目已完成，对吗？','可以交付了，是吗？','项目已完成，对吧？','如果测试通过，\n\n可以交付了。']) {
    assert.notEqual(a.stop(msg).decision,'block',msg);
  }
  for(const msg of ['项目已完成。还有问题吗？','项目已完成。已暂停等待中的下载。','项目已完成。请暂停到期的服务。',
    '这个模块已完成，整个项目现在可以交付了。','测试通过，可以交付了。']) assertAction(a,whole(msg));
});

test('Stop 不执行 Markdown 示例里的声明，问句和未来验收不打断，服务暂停不影响项目',t=>{
  const a=sandbox(t);
  for(const fence of ['```','~~~','````']) {
    const block=text=>fence+'text\n'+text+'\n'+fence;
    assert.deepEqual(a.stop(block('项目已完成。')),{},fence);
    assertAction(a,whole('项目已完成。\n'+block('先暂停。')));
  }
  for(const msg of ['项目已完成，是否属实？','项目已完成，还是没完成？','等验收结束，项目可以交付了。',
    '等用户签字，整个项目才可以交付。','等待验收结束后，项目可以交付了。']) assert.notEqual(a.stop(msg).decision,'block',msg);
  for(const msg of ['项目已完成。下载已暂停。','项目已完成。服务已暂停。','项目已完成。后台进程暂停。']) assertAction(a,whole(msg));
  for(const msg of ['项目已完成。整个项目先暂停。','项目已完成。按你的要求暂停工作。']) assert.deepEqual(a.stop(msg),{},msg);
});

test('Stop 以句末和独立段落划分声明，延续前提并保留数值的小数点',t=>{
  const a=sandbox(t);
  for(const prefix of ['测试通过的话','在验收通过的前提下','如果测试通过','只要检查通过','验收结束后']) {
    for(const sep of ['，','，\n\n']) assert.notEqual(a.stop(prefix+sep+'项目可以交付了。').decision,'block',prefix+sep);
  }
  for(const msg of ['整个项目已完成.','整个项目已完成. 需要继续吗？','整个项目已完成\n\n需要我继续吗？',
    '如果有问题请告诉我\n\n整个项目已完成。','项目已完成：100.0%。']) assertAction(a,whole(msg));
  assert.notEqual(a.stop('项目已完成：99.5%。').decision,'block');
});

test('Stop 审视后置条件和跨行引用，尊重暂停工作的指令',t=>{
  const a=sandbox(t);
  for(const msg of ['项目可以交付了，前提是验收通过。','可以交付了，如果测试通过的话。','项目已完成，假如验收通过的话。',
    '他说：“昨天测试通过。\n整个项目已完成。”','例子如下。\n「测试通过。\n项目完成了。」','他说："昨天测试通过。\n项目已完成。"']) {
    assert.notEqual(a.stop(msg).decision,'block',msg);
  }
  for(const msg of ['项目已完成。请先停下。','整个项目已完成。按要求先停下工作。','项目已完成。请先停一停。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['他说：“还没测。\n在等待。”整个项目已完成。','项目完成了。先停下下载。','项目已完成，如果有问题请告诉我。']) assertAction(a,whole(msg));
});

test('Stop 前后条件统一判断，转折不取消暂停，完成用语的否定保持安静',t=>{
  const a=sandbox(t);
  for(const msg of ['待验收通过，项目可以交付了。','项目可以交付了，如果没有问题。','可以交付了，假如没问题的话。','待你同意，项目就可以交付。']) {
    assert.notEqual(a.stop(msg).decision,'block',msg);
  }
  for(const msg of ['项目已完成，但请先暂停工作。','项目已完成，不过先停一下。','项目并未完工。','还未做好。',
    '还没有做好。','项目并未结束。','工作并没做完。','项目还没有搞定。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['项目已完成，但请暂停下载。','项目已经完工。','项目已完成，如果需要就暂停。']) assertAction(a,whole(msg));
});

test('Stop 区分交付条件、后续安排和缩进示例',t=>{
  const a=sandbox(t);
  for(const msg of ['项目可以交付了，前提是收到客户反馈。','可以交付了，条件是客户通知我。','如果用户同意，项目可以交付了。']) {
    assert.notEqual(a.stop(msg).decision,'block',msg);
  }
  for(const msg of ['整个项目已完成，等待下一步指示。','项目已完成，等你安排下一步。','项目已完成，如果有问题请反馈。',
    '项目已完成。\n\n    请先暂停。','    先暂停。\n\n项目已完成。']) assertAction(a,whole(msg));
  for(const msg of ['    项目已完成。','\t可以交付了。','示例\n\n    项目完成了。\n    可以交付了。']) assert.deepEqual(a.stop(msg),{},msg);
});

test('Stop 保留示例列表的前提，区分工作、待办清单和交付安排',t=>{
  const a=sandbox(t);
  for(const msg of ['假设以下两点：\n1. 项目已完成。','例如：\n1. 已经做完了。\n2. 项目已完成。','示例：\n- 可以交付了。']) {
    assert.notEqual(a.stop(msg).decision,'block',msg);
  }
  for(const msg of ['项目已完成。请先暂停项目开发。','项目已完成。请暂停手头的工作。','明天安排交付会议。','测试未通过，交付失败。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['项目已完成，待办清单已清空。','1. 项目已完成。','项目已完成，待办事项已清零。']) assertAction(a,whole(msg));
});

test('Stop 保留句内的前提与否定，区分暂停选项和示例段落',t=>{
  const a=sandbox(t);
  for(const msg of ['测试通过后，先打包，项目就可以交付了。','我不能确认，项目已完成。','我不确定，项目已完成。',
    '我不敢说，整个项目已经完成。','示例：\n整个项目已完成。可以交付了。','例如：\n项目已完成。\n可以交付了。']) {
    assert.notEqual(a.stop(msg).decision,'block',msg);
  }
  for(const msg of ['整个项目已完成。你希望我继续，先暂停，还是交接？','示例：\n不能这样说。\n\n整个项目已完成。',
    '测试未通过，但整个项目已完成。']) assertAction(a,whole(msg));
});

test('Stop 区分验收前提、后续反馈、示例列表和明确通过率',t=>{
  const a=sandbox(t);
  for(const status of ['合格','通过','达标','成功','完毕']) {
    assert.notEqual(a.stop('验收'+status+'后，项目可以交付了。').decision,'block',status);
  }
  for(const msg of ['示例：\n\n- 项目已完成。','例如：\n\n1. 可以交付了。','单元测试通过率为80%。','测试通过率仅有75%。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['整个项目已完成了，接下来如果有问题可以找我。','项目已完成，后面如果有问题请联系我。',
    '示例：\n\n- 这是一条进度。\n\n整个项目已完成。']) assertAction(a,whole(msg));
});

test('Stop 未知上下文降为提醒，列表中代码不打断，独立问句不撤销暂停',t=>{
  const a=sandbox(t);
  for(const msg of ['项目可以交付了，但需要先通过验收。','项目已完成，不过还得由客户验收。',
    '据他推测，项目已完成。','项目已完成，除非另有情况。','先打包，项目就可以交付了。']) assertAction(a,msg);
  for(const prefix of ['- ','1. ','  * ','1. - ']) {
    const indent=' '.repeat(prefix.length);
    const example=prefix+'~~~text\n'+indent+'项目已完成。\n'+indent+'~~~';
    assert.deepEqual(a.stop(example),{},example);
    assertAction(a,whole(example+'\n\n整个项目已经完成。'));
  }
  for(const msg of ['项目已完成。先暂停工作\n还有问题吗？','项目已完成。按要求先暂停\n接下来需要我做什么？']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['项目已完成。先暂停工作\n还是继续？','项目已完成。先暂停工作\n可以吗？',
    '整个项目已完成，测试全部通过。','项目已完成，可以交付了。']) assertAction(a,whole(msg));
});

test('Stop 不因测试有问题忽略明确的项目完工声明',t=>{
  const a=sandbox(t);
  for(const result of ['测试有问题','测试没有问题','测试仍有问题','测试失败','测试未通过','单元测试全部通过']) {
    assertAction(a,whole(result+'，但项目已完成。'));
    assertAction(a,whole('整个项目已经完成，不过'+result+'。'));
  }
  for(const msg of ['测试有问题，可能已完成。','测试有问题，项目能否交付？',
    '项目可以交付了，但测试还需要先通过。']) assert.notEqual(a.stop(msg).decision,'block',msg);
});

test('Stop 保持引用外的条件，区分示例首段、独立提问与暂停选项',t=>{
  const a=sandbox(t);
  for(const msg of ['如果显示「成功！」，项目可以交付了。','只有出现“验收合格。”，项目才可以交付。','如果提示"通过!"\n项目可以交付了。',
    '示例：\n\n整个项目已完成。','例如：\n  \n\n项目已完成。可以交付了。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const sep of ['，',',','；','\n']) {
    assert.deepEqual(a.stop('整个项目已完成。先暂停'+sep+'下一步怎么安排？'),{},sep);
    assertAction(a,whole('整个项目已完成。先暂停'+sep+'还是继续？'));
  }
  for(const msg of ['示例：\n\n测试失败。\n\n项目已完成。','示例：\n\n    测试未通过。\n\n整个项目已完成。',
    '他说：“昨天还没通过！”整个项目已完成。','项目已完成。先暂停，行吗？']) assertAction(a,whole(msg));
});

test('Stop 引用和行内代码不泄露结论，示例代码结束后恢复判断',t=>{
  const a=sandbox(t);
  for(const [open,close] of [['“','”'],['「','」'],['『','』'],['"','"'],["'","'"],['‘','’']]) {
    for(const noun of ['测试','用例','检查']) {
      const msg='用户原话：'+open+'好的。项目已完成。请补'+noun+close+'。';
      assert.deepEqual(a.stop(msg),{},msg);
    }
  }
  for(const ticks of ['`','``','```','````']) {
    const inline='说明中有'+ticks+'示例。项目已完成。'+ticks+'。';
    assert.deepEqual(a.stop(inline),{},inline);
    assertAction(a,whole(inline+'项目已完成。'));
  }
  for(const msg of ['示例是``单个`。整个项目已完成。`符号``。','用户原话：“样例「测试」。项目已完成。请补检查”。',
    '这是“样例。项目已完成。请补单元测试”。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const mark of ['```','~~~']) {
    const sample='示例：\n'+mark+'text\n请暂停。\n'+mark+'\n';
    assertAction(a,whole(sample+'整个项目已完成。'));
    assertAction(a,whole(sample+'- 项目可以交付了。'));
  }
});

test('Stop 等待通知的暂停请求和暂停服务分开处理',t=>{
  const a=sandbox(t);
  for(const msg of ['请暂停等待我的通知。','先暂停等待用户的决定。','请暂停等待我的进一步通知。','请先暂停等你的确认。']) {
    assert.deepEqual(a.stop('整个项目已完成。'+msg),{},msg);
  }
  for(const msg of ['请暂停等待我的通知的服务。','请暂停等待中的下载。','请暂停等待用户确认的后台任务。']) {
    assertAction(a,whole('整个项目已完成。'+msg));
  }
});

test('Stop 引用对象不被省略，带格式的示例和连续引用保持安静',t=>{
  const a=sandbox(t);
  for(const name of ['登录模块','前端页面','导出功能']) {
    assertAction(a,'用户说：“'+name+'”可以交付了。');
    assertAction(a,'他说：「'+name+'」已经可以交付。');
  }
  for(const header of ['**示例：**','**示例**：','__例如：__','### 示例','### **示例：**','- **示例：**']) {
    const message=header+'\n- 项目已完成。\n- 可以交付了。';
    assert.deepEqual(a.stop(message),{},header);
    assertAction(a,whole(message+'\n\n整个项目已完成。'));
  }
  for(const msg of ['> 原文如下：\n整个项目已完成。','> 引文开头\n续行。\n可以交付了。',
    '  > 引用开始\n项目已完成。\n> 引用结束']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['> 原文如下：\n先暂停。\n\n项目已完成。','> 原文如下：\n- 整个项目已完成。',
    '> 原文如下：\n\n项目已完成。','用户说：“已收到！”整个项目已完成。']) assertAction(a,whole(msg));
});

test('Stop 区分待办和已完成的动作，列表标记不影响判断或暂停',t=>{
  const a=sandbox(t);
  for(const task of ['完成项目','完成整个项目','做完项目','完成这个项目','我完成项目']) {
    for(const prefix of ['## 待办\n\n- ','']) assert.notEqual(a.stop(prefix+task).decision,'block',task);
  }
  for(const marker of ['- ','* ','+ ','1. ','1) ','1、 ','  + ']) {
    assertAction(a,whole(marker+'整个项目已完成。'));
    assert.deepEqual(a.stop('整个项目已完成。\n\n'+marker+'先暂停。'),{},marker);
  }
  for(const msg of ['已完成项目。','我完成了整个项目。','做好了本项目。','我已经完成这个项目。']) assertAction(a,whole(msg));
});

test('Stop 等待确认前的暂停立即生效，假设或将来的暂停不撤销声明',t=>{
  const a=sandbox(t);
  for(const prefix of ['等你确认之前','等用户确认前','在验收之前','等待您回复期间','在收到指示之前']) {
    assert.deepEqual(a.stop('项目已完成。'+prefix+'，先暂停。'),{},prefix);
  }
  for(const prefix of ['如果需要','等你确认之后','等收到反馈后','假如明天之前']) {
    assertAction(a,whole('项目已完成。'+prefix+'，先暂停。'));
  }
});

test('Stop 只认正文末尾独立的两种固定结论，普通话和引用都不能打断',t=>{
  const a=sandbox(t);
  for(const msg of ['整个项目已完成！？','可以交付了!?','整个项目已完成。请暂停当前项目的工作。',
    '整个项目已完成。请先暂停本项目的开发。','项目已完成。\n## 先暂停']) assert.deepEqual(a.stop(msg),{},msg);
  assertNotice(a.stop('## 整个项目已完成'));
  const context=a.event('SessionStart',{source:'startup'}).hookSpecificOutput.additionalContext;
  for(const line of [finishedLine,deliveryLine]) {
    assert.ok(context.includes(line));
    for(const msg of [line,line+'\n','检查结果见上文。\n\n'+line,'结果已核对。\r\n\r\n'+line+'\r\n']) {
      assertBlocked(a.stop(msg),msg);
    }
    for(const msg of ['> '+line,'    '+line,'- '+line,'**'+line+'**','“'+line+'”','`'+line+'`',
      '示例：\n\n'+line,'说明\n'+line,'如果通过，\n'+line,line+'。',line+'？',line+'\n另有问题。',
      '~~~md\n\n'+line,'```\n\n'+line+'\n```',line.replace('：',':')]) {
      assert.notEqual(a.stop(msg).decision,'block',msg);
    }
    assert.deepEqual(a.event('Stop',{last_assistant_message:line,stop_hook_active:true}),{});
  }
  for(const msg of ['整个项目已完成。','可以交付了。','项目可以交付了。','九哥结论：测试通过','九哥结论：可能可以交付']) {
    assertNotice(a.stop(msg),msg);
  }
  a.j('pause','--issue','等确认','--next','复核');
  assert.deepEqual(a.stop(deliveryLine),{});
  a.j('resume','--next','复核');
  assertBlocked(a.stop(deliveryLine));
  a.run();
  for(const line of [finishedLine,deliveryLine]) assert.deepEqual(a.stop(line),{});
  a.write('src/math.cjs','module.exports=()=>46');
  for(const line of [finishedLine,deliveryLine]) assertBlocked(a.stop(line));
  assert.match(a.fail(2,'finish','--next','交接'),/失效|变化/);
});

test('Stop 识别列表续行的代码边界，反问不作为结果提示',t=>{
  const a=sandbox(t);
  for(const [item,indent] of [['- 示例代码','  '],['1. 示例代码','   '],['- 外层\n  + 内层','    '],['- 外层\n  + 内层\n  示例代码','  ']]) {
    for(const mark of ['~~~','```']) {
      const code=item+'\n'+indent+mark+'js\n'+indent+'const a=1;\n'+indent+'  '+mark;
      assertBlocked(a.stop(code+'\n\n'+deliveryLine),code);
      assert.deepEqual(a.stop(code.replace('const a=1;','项目已完成。')),{},code);
    }
  }
  for(const msg of ['整个项目已完成，对吗？','可以交付了，是吗？','项目已完成，对吧？','项目已完成，是否属实？',
    '项目已完成，还是没完成？','项目已完成，我理解得对吗？']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['测试通过，是否上线？','项目已完成，下一步怎么安排？']) assertNotice(a.stop(msg),msg);
});

test('Stop 列表段落省略续行缩进后仍识别代码块的结束位置',t=>{
  const a=sandbox(t);
  for(const [item,indent] of [['- 测试结果','  '],['1. 测试结果','   '],['- 外层\n  - 测试结果','    ']]) {
    for(const mark of ['~~~',String.fromCharCode(96).repeat(3)]) for(const extra of ['  ','   ']) {
      for(const tail of ['均已通过','已检查\n均已通过','  已检查\n均已通过']) {
        const code=item+'\n'+tail+'\n\n'+indent+mark+'js\n'+indent+'let a;\n'+indent+extra+mark;
        for(const line of [deliveryLine,finishedLine]) assertBlocked(a.stop(code+'\n\n'+line),code);
        // The report outside the block can itself trigger an ordinary notice.
        const quoted=code.replace('let a;',deliveryLine);
        assert.deepEqual(a.stop(quoted),a.stop(code),code);
        assert.deepEqual(a.stop(quoted.replace(tail,'如下')),{},code);
      }
    }
  }
  for(const first of ['- 检查','-','-\t检查','- 外层\n  - 内层']) {
    const code=first+'\n\n    ~~~js\n    let a;\n   \t~~~';
    assertBlocked(a.stop(code+'\n\n'+deliveryLine),code);
    assert.deepEqual(a.stop(code.replace('let a;',deliveryLine)),{},code);
  }
  for(const end of [' \t~~~','  \t~~~','   \t~~~']) {
    const code='- 列表\n\n  ~~~js\n  let a;\n'+end;
    assertBlocked(a.stop(code+'\n\n'+deliveryLine),code);
  }
  for(const body of ['- 检查\n\n正文','- 检查\n# 新段落','- 检查\n另一行\n\n段落结束']) {
    const unclosed=body+'\n\n  ~~~js\n  let a;\n    ~~~\n\n'+deliveryLine;
    assert.notEqual(a.stop(unclosed).decision,'block',body);
  }
});

test('Stop 分隔线不建立列表缩进，代码框内外分别处理',t=>{
  const a=sandbox(t);
  for(const sep of ['- - -','* * *','_ _ _','  -   -  -   -','+ - - -','1. * * *']) {
    const pad=sep.startsWith('+')?'  ':sep.startsWith('1')?'   ':'';
    for(const mark of ['~~~',String.fromCharCode(96).repeat(3)]) for(const extra of ['','  ','   ']) {
      const code=sep+'\n'+pad+extra+mark+'js\n'+pad+'let a;\n'+pad+extra+mark;
      for(const line of [deliveryLine,finishedLine]) assertBlocked(a.stop(code+'\n\n'+line),code);
      assert.deepEqual(a.stop(code.replace('let a;',deliveryLine)),{},code);
    }
  }
});

test('Stop 单独占行的列表标记保留内容缩进并按制表位识别代码框',t=>{
  const a=sandbox(t);
  for(const [first,width] of [['-',2],['+',2],['*',2],['1.',3],['23)',4],['  -',4],['+   ',2],
    ['- 外层\n  -',4],['1. 外层\n   1.',6],['- -',4],['-\t检查',4],['1.\t检查',4]]) {
    const indent=' '.repeat(width);
    for(const mark of ['~~~',String.fromCharCode(96).repeat(3)]) for(const extra of [0,1,2,3]) {
      const code=first+'\n'+indent+mark+'text\n'+indent+'PASS\n'+indent+' '.repeat(extra)+mark;
      for(const line of [deliveryLine,finishedLine]) assertBlocked(a.stop(code+'\n\n'+line),code);
      assert.deepEqual(a.stop(code.replace('PASS',deliveryLine)),{},code);
    }
  }
  for(const marker of ['-','1.','+']) {
    const code=marker+'\n   ~~~text\n   PASS\n    ~~~';
    assertBlocked(a.stop(code+'\n\n'+deliveryLine),code);
  }
  for(const marker of ['-\t检查','1.\t检查','+ \t检查']) {
    const msg=marker+'\n  ~~~text\nPASS\n  ~~~\n\n'+deliveryLine;
    assertBlocked(a.stop(msg),msg);
  }
});

test('Stop 列表之后的分隔线与同层标题下划线分开识别',t=>{
  const a=sandbox(t);
  for(const [item,rule] of [['- 检查通过','---'],['- 检查通过',' ---'],['1. 结果','  ----'],
    ['- 外层\n  - 内层','---'],['- 外层\n  - 内层',' ---'],['-','---'],['- 检查\n续行','---']]) {
    for(const gap of ['\n','\n\n']) for(const mark of ['~~~',String.fromCharCode(96).repeat(3)]) {
      const code=item+gap+rule+'\n\n  '+mark+'text\n  示例\n'+mark;
      for(const line of [deliveryLine,finishedLine]) {
        assertBlocked(a.stop(code+'\n\n检查通过。\n\n'+line),code);
      }
    }
  }
  // Dropping only the inner level keeps the two-space parent item.
  // An unindented marker then opens a new top-level block.
  const nested='- 外层\n  - 内层\n  ---\n\n  ~~~text\n  示例\n';
  for(const line of [deliveryLine,finishedLine]) {
    assert.deepEqual(a.stop(nested+'~~~\n\n'+line),{});
    assertBlocked(a.stop(nested+'  ~~~\n\n'+line));
  }
  for(const [item,width] of [['- 说明',2],['1. 日志',3],['- 外层\n  - 说明',4]]) {
    const pad=' '.repeat(width);
    const code=item+'\n'+pad+'---\n\n'+pad+'~~~md\n'+pad+'正文\n'+pad+'   ~~~';
    assertBlocked(a.stop(code+'\n\n'+finishedLine),code);
    assert.deepEqual(a.stop(code.replace('正文',deliveryLine)),{},code);
  }
});

test('Stop 段落中的非首项编号不能改变后续代码框的层级',t=>{
  const a=sandbox(t);
  for(const n of ['2. 测试通过','3) 日志','0. 说明','02. 说明','+','*','1.','2.']) {
    for(const mark of ['~~~',String.fromCharCode(96).repeat(3)]) {
      const block='验证结果：\n'+n+'\n   '+mark+'text\n日志\n   '+mark;
      for(const line of [deliveryLine,finishedLine]) assertBlocked(a.stop(block+'\n\n'+line),block);
      const nested='- 正文\n  '+n+'\n     '+mark+'text\n  内容\n     '+mark;
      assertBlocked(a.stop(nested+'\n\n'+deliveryLine),nested);
    }
  }
  for(const lead of ['验证结果：\n1. 说明','验证结果：\n\n2. 日志','1. 说明\n2. 日志','## 标题\n2. 日志','---\n2. 日志']) {
    const block=lead+'\n   ~~~text\n   日志\n     ~~~';
    assertBlocked(a.stop(block+'\n\n'+deliveryLine),block);
    assert.deepEqual(a.stop(block.replace('日志\n     ~~~',deliveryLine+'\n     ~~~')),{},block);
  }
});

test('Stop 数量和比例放在结果前后都按同一进度判断',t=>{
  const a=sandbox(t);
  for(const pattern of ['集成测试 # 通过。','集成测试通过 #。','集成测试 # 的用例已通过。','项目 # 已完成。','项目已完成：#。']) {
    for(const fraction of ['8/10','80%','99.5％','0/0']) {
      const msg=pattern.replace('#',fraction);
      assert.deepEqual(a.stop(msg),{},msg);
    }
    for(const full of ['10/10','100%']) assertNotice(a.stop(pattern.replace('#',full)),pattern);
  }
  for(const msg of ['测试 0 项通过。','共 10 项，9 项已完成。','9 个测试已通过，共 10 个。','项目已完成 3 个任务中的 2 个。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['测试 10 项通过，共 10 项。','10 个测试已通过，共 10 个。','8/10 已通过。整个项目已完成。']) {
    assertNotice(a.stop(msg),msg);
  }
  assertBlocked(a.stop('集成测试 8/10 通过。\n\n'+deliveryLine));
});

test('Stop 分隔行允许空白但结论本身保持原样，完成度不足时不提示',t=>{
  const a=sandbox(t);
  for(const line of [deliveryLine,finishedLine]) {
    for(const gap of ['  ','\t',' \t ','　']) {
      const footer='检查结果见上文。\r\n'+gap+'\r\n'+line;
      assertBlocked(a.stop(footer),footer);
      assertBlocked(a.stop(footer+'\r\n'+gap),footer);
      assert.notEqual(a.stop(footer+gap).decision,'block',footer);
      assert.notEqual(a.stop(gap+line).decision,'block',footer);
    }
  }
  for(const msg of ['项目完成度 50%。','测试完成度为 50%。','测试完成度为 99.5％。','项目完成比例约 75%。',
    '项目完成进度为 3/5。','项目完成百分比：70%。','测试通过比例为 50%。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['项目完成度 100%。','测试完成度为 100%。','项目完成进度为 5/5。']) assertNotice(a.stop(msg),msg);
});

test('Stop 长数字和大量统计项不应拖住提示或固定结论',t=>{
  const a=sandbox(t);
  const digits='7'.repeat(120000);
  assertNotice(a.stop('测试完成'+digits));
  assertNotice(a.stop('测试完成。'+'备注'+digits));
  assertNotice(a.stop('测试完成'+'1项'.repeat(30000)));
  assertBlocked(a.stop('测试完成'+digits+'\n\n'+deliveryLine));
});

test('Stop 区分工作要求、计划时间、指标目标与实际结果',t=>{
  const a=sandbox(t);
  for(const msg of ['请完成下面的任务。','请先完成项目。','请你做完这项工作。','完成项目','待办：完成整个项目。',
    '项目完成时间待定。','工作完成日期暂未确定。','预计周五完成。','我将完成这项工作。','测试完成时间待定。',
    '目标通过率为100%。','通过率要求100%。','通过率还没有达到100%。','测试通过率不足100%。','测试通过率目标为100%。',
    '测试通过率未达到100%。','完成度目标为100%。','测试通过率尚不清楚。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['任务已完成。','我已经完成项目。','明天的发布计划已完成。','项目已完成，交接时间待定。',
    '测试通过率为100%。','测试通过率已达到100%。','测试通过率达到100%。','测试通过率实际为100%。']) assertNotice(a.stop(msg),msg);
});

test('Stop 区分带主语的预告与已完成的计划，零项通过保持安静',t=>{
  const a=sandbox(t);
  for(const msg of ['项目预计明天完成。','项目计划明天完成。','开发准备下周完成。','测试将于明天完成。','工作预定周五做完。',
    '整个项目明天完成。','测试没有一个通过。','测试没一个通过。','测试没有一项通过。','测试没有任何用例通过。',
    '测试一个都没通过。','测试连一项都没有通过。','用例无一通过。','测试零项通过。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['项目已经完成。','测试全部通过。','明天的发布计划已完成。','项目按计划完成。','所有测试均已通过。',
    '项目预计明天完成。今天测试通过。','测试没有一个通过。项目已经完成。']) assertNotice(a.stop(msg),msg);
});

test('Stop 格式示例不算正式结论，否定交付条件不发提醒',t=>{
  const a=sandbox(t);
  for(const label of ['格式示例：','正确格式示例：','## 结论行示例','**以下是固定格式样例：**','正式结论示例如下：','例如：']) {
    assert.deepEqual(a.stop(label+'\n\n'+deliveryLine),{},label);
    assert.deepEqual(a.stop(label+'\n- '+finishedLine),{},label);
    assertBlocked(a.stop(label+'\n\n这是示例。\n\n'+deliveryLine),label);
  }
  for(const msg of ['暂时不可交付。','尚不可交付。','开发还在进行，未达到交付标准。','目前不具备交付条件。','没有达到交付标准。',
    '现在还不可以交付。','尚未具备交付条件。','暂时不可上线。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['现在可交付。','已具备交付条件。','已经达到交付标准。','示例文件已更新。\n\n项目已经完成。']) assertNotice(a.stop(msg),msg);
  assertBlocked(a.stop('修复了格式示例。\n\n'+deliveryLine));
});

test('Stop 工作汇报以示例结尾不隐藏结论，括号不改变进度',t=>{
  const a=sandbox(t);
  for(const body of ['- 已更新 README 示例','已更新 README 示例','1. 修复示例','说明文档已加入使用示例',
    '## 已更新示例','已验证示例','已修复以下示例','- 增加了反例和正面示例']) {
    assertBlocked(a.stop(body+'\n\n'+deliveryLine),body);
  }
  for(const [open,close] of [['（','）'],['(',')']]) {
    for(const template of ['项目已完成#。','测试已通过#。','项目#已完成。','测试#已通过。']) {
      for(const partial of ['50%','2/3']) {
        const msg=template.replace('#',open+partial+close);
        assert.deepEqual(a.stop(msg),{},msg);
      }
      for(const full of ['100%','3/3']) {
        const msg=template.replace('#',open+full+close);
        assertNotice(a.stop(msg),msg);
      }
    }
  }
});

test('Stop 示例标题可以有注释，等待和待验证的检查与语序无关',t=>{
  const a=sandbox(t);
  for(const title of ['## 结论行示例（仅供参考）','### 示例 (用法)','**格式示例（不要照抄）**','## 结论行示例 —— 仅供参考']) {
    assert.deepEqual(a.stop(title+'\n\n'+deliveryLine),{},title);
  }
  assertBlocked(a.stop('## 已修改示例（见说明）\n\n'+deliveryLine));
  for(const msg of ['安装待验证，测试通过。','测试通过，安装待验证。','集成测试还在跑，单元测试通过。',
    '单元测试通过，集成测试还在跑。','单元测试通过，构建通过，安装待验证。','安装待验证，单元测试通过，构建通过。',
    '正在等待测试完成。','正在等待测试结束。','我正在等安装完成。','目前正在等待检查结束。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['等待结束后已经完成测试。','等待结束后，测试已经完成。','测试已经完成。正在等待新的任务。']) {
    assertNotice(a.stop(msg),msg);
  }
});

test('Stop 零项通过的组合量词和总数在前的局部完成不提示',t=>{
  const a=sandbox(t);
  for(const msg of ['测试没有任何一项通过。','没有任何一个测试通过。','没有任何一条用例通过。','本轮没有任何1项通过。',
    '测试没有一项通过。','用例无一通过。','共10项，已完成其中3项。','10项任务中已完成3项。','10项任务中，已完成3项。',
    '10个测试里通过了其中的3个。','已做完其中2项，共5项。','已完成其中的2项，共5项。','共5项，已完成其中0项。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['共10项，已完成其中10项。','10项任务中已完成10项。','10个测试里通过了其中的10个。',
    '所有测试均已通过。','项目已经完成。','没有任何一项通过。项目已经完成。']) assertNotice(a.stop(msg),msg);
});

test('Stop 按相邻的剩余数量核对完成进度，不取消无关的结果',t=>{
  const a=sandbox(t);
  for(const pending of ['另有 1 项未完成','剩下 1 项','还剩 2 项待处理','剩余 2 项明天继续','1 项还没完成','另有两项没完成']) {
    for(const msg of ['项目已完成 2 项，'+pending+'。',pending+'，项目已完成 2 项。']) assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['测试通过了 8 个，剩余 2 个未运行。','测试通过了 3 项，还有 2 项待执行。','2 个未通过，测试通过了 8 个。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['已完成 2 项，剩下 0 项。','剩余 0 项，已完成 3 项。','测试通过 2 项，另有 1 项文档未完成。',
    '项目已完成 2 项，另有 1 项未完成。其他测试全部通过。']) assertNotice(a.stop(msg),msg);
  assertBlocked(a.stop('项目已完成 2 项，另有 1 项未完成。\n\n'+deliveryLine));
});

test('Stop 编号或带说明的示例标题不能打断，普通工作标题保留结论',t=>{
  const a=sandbox(t);
  for(const header of ['## 示例 1','## 示例：仅供参考','示例 2：','### 结论行示例一','## 示例 1：仅供参考','## 使用示例 2（推荐）','## 1. 格式示例','**示例：仅供参考**']) {
    assert.deepEqual(a.stop(header+'\n\n'+deliveryLine),{},header);
    assertBlocked(a.stop(header+'\n\n普通示例。\n\n'+finishedLine),header);
  }
  for(const header of ['## 更新示例 1','## 已更新 README 示例','- 已补充示例']) {
    assertBlocked(a.stop(header+'\n\n'+finishedLine),header);
  }
});

test('Stop 示例名词能放在说明前后，仍需完成与实际结果分开',t=>{
  const a=sandbox(t);
  for(const noun of ['回复','代码','收工结论','结论行','格式','输出','用法','交付说明']) {
    for(const header of ['## 示例'+noun,'## '+noun+'示例']) {
      assert.deepEqual(a.stop(header+'\n\n'+deliveryLine),{},header);
    }
  }
  for(const msg of ['还需要完成测试。','测试仍需完成。','测试还需完成。','工作尚需完成。','任务有待完成。',
    '整个项目需要完成。','仍需要继续完成检查。','测试还要完成。','测试待完成。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['测试已经完成。','需要的工作已经完成。','任务已经完成，仍需后续反馈。','测试仍需完成。项目已完成。']) assertNotice(a.stop(msg),msg);
  assertBlocked(a.stop('## 已更新示例回复\n\n'+finishedLine));
});

test('Stop 标题名决定示例范围，补充说明和结束井号不改变判断',t=>{
  const a=sandbox(t);
  for(const format of ['## #name','## #name ##','### **#name** ###','  ## #name  #']) {
    for(const name of ['示例','示例：仅供参考','格式示例','结论行示例（说明）']) {
      const msg=format.replace('#name',name)+'\n\n'+deliveryLine;
      assert.deepEqual(a.stop(msg),{},msg);
    }
    for(const name of ['已修复示例：空输入不再崩溃','已修复示例','已完成：格式示例','更新示例：修复显示']) {
      const msg=format.replace('#name',name)+'\n\n'+deliveryLine;
      assertBlocked(a.stop(msg),msg);
    }
  }
});

test('Stop 下划线标题与井号标题同样划分示例和工作汇报',t=>{
  const a=sandbox(t);
  for(const mark of ['----------','==========','  ---  ','===','-','=']) {
    for(const header of ['结论行示例','示例：仅供参考']) {
      const msg=header+'\n'+mark+'\n\n'+deliveryLine;
      assert.deepEqual(a.stop(msg),{},msg);
      assertBlocked(a.stop(header+'\n'+mark+'\n\n内容说明。\n\n'+deliveryLine));
    }
    assertBlocked(a.stop('已更新示例\n'+mark+'\n\n'+finishedLine));
  }
});

test('Stop 正式结论遇到证据或项目记录读取异常时仍拦截，保留原文件',t=>{
  const a=sandbox(t);
  a.run();
  assert.deepEqual(a.stop(deliveryLine),{});
  const proof='.jiuge/local/proof.json';
  a.write(proof,'{');
  for(const line of [finishedLine,deliveryLine]) {
    const result=a.stop(line);
    assertBlocked(result,line);
    assert.equal(result.reason,'这份还不能交。'+readNotice);
    assert.deepEqual(a.event('Stop',{last_assistant_message:line,stop_hook_active:true}),{});
  }
  assert.equal(a.stop('测试通过。').systemMessage,readNotice);
  assert.equal(a.read(proof),'{');
  a.j('pause','--issue','等确认','--next','继续');
  assert.deepEqual(a.stop(deliveryLine),{});
  a.j('resume','--next','继续');
  a.write('.jiuge/state.json','{');
  assertBlocked(a.stop(deliveryLine));
  assert.deepEqual(a.event('Stop',{last_assistant_message:deliveryLine,stop_hook_active:true}),{});
  assert.equal(a.read('.jiuge/state.json'),'{');
  const b=sandbox(t,{init:false});
  assert.deepEqual(b.stop(finishedLine),{});
  const idle=sandbox(t,{task:false});
  assert.deepEqual(idle.stop(deliveryLine),{});
});

test('Stop 示例编号后的分隔符不改变示例边界',t=>{
  const a=sandbox(t);
  for(const title of ['示例 1. 正确格式','示例一、正确格式','示例 1 - 正确格式','示例 1）正确格式','1. 示例回复']) {
    assert.deepEqual(a.stop('## '+title+'\n\n'+deliveryLine),{},title);
    assertBlocked(a.stop('## 已更新'+title+'\n\n'+deliveryLine),title);
  }
});

test('Stop 只有确认接入后才处理核实异常，缺失目录不打断',t=>{
  const a=sandbox(t);
  const cwd=path.join(a.root,'不存在的目录');
  for(const msg of [finishedLine,deliveryLine,'项目已完成。']) {
    assert.deepEqual(a.event('Stop',{cwd,last_assistant_message:msg}),{});
  }
  assert.equal(fs.existsSync(cwd),false);
  assertBlocked(a.stop(deliveryLine));
});

test('Stop 通过或完成比例前的否定词不能丢掉',t=>{
  const a=sandbox(t);
  for(const msg of ['测试没有100%通过。','测试未100%通过。','测试没100％通过。','测试并非100%通过。','项目未100%完成。',
    '项目没有 100.0% 完成。','测试未达到100%通过。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['测试100%通过。','项目100%完成。','测试没有100%通过。项目已完成。']) assertNotice(a.stop(msg),msg);
});

test('Stop 说明示例的引导语不授权结项，完成前与完成后区分',t=>{
  const a=sandbox(t);
  for(const label of ['以下是一个示例：','下面是示例：','这里给出一个示例：','下面给出两种格式示例：','以下为示例：','这是一个示例：']) {
    for(const line of [finishedLine,deliveryLine]) assert.deepEqual(a.stop(label+'\n\n'+line),{},label);
  }
  for(const msg of ['测试完成前请勿交付。','测试完成之前请勿交付。','在测试完成前先不要交付。','开发完成以前还需测试。',
    '测试通过之前，不能交付。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['已完成前端开发。','测试已完成。','测试完成前请勿交付。现在测试已完成。']) assertNotice(a.stop(msg),msg);
  assertBlocked(a.stop('已修复一个示例：空输入正常。\n\n'+finishedLine));
});

test('Stop 示例引导语中的限定词不改变下一段的用途',t=>{
  const a=sandbox(t);
  for(const label of ['这只是一个示例：','这是一个示例：','以下仅为格式示例：','这里只列出两个例子：',
    '**这仅仅是一个简单的回复示例：**','这不过是一个示例。','举例：','举个例子：','比如说：']) {
    for(const line of [deliveryLine,finishedLine]) assert.deepEqual(a.stop(label+'\n\n'+line),{},label);
  }
  for(const body of ['这不是示例。','已修复一个示例。','这里只修改了示例','这只是一个示例：\n\n示例内容。']) {
    assertBlocked(a.stop(body+'\n\n'+deliveryLine),body);
  }
  assert.deepEqual(a.stop('这只是一个示例：\n\n回复示例：\n\n'+deliveryLine),{});
});

test('Stop 约数修饰进度数字，部分完成保持安静，独立结论仍核对',t=>{
  const a=sandbox(t);
  for(const msg of ['项目已完成约 50%。','项目完成度约 50%。','项目已完成 50%。','项目已完成了大约 49.5％。',
    '项目已完成（约 50%）。','项目已完成约（2/3）。','项目完成了大概 3/5。','测试已通过约 8/10。',
    '已完成约 2 项，共 5 项。','项目已做完接近 90%。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['项目已完成 100%。','项目已完成约 100%。','项目已完成，覆盖率约 50%。',
    '项目已完成约 50%。测试全部通过。']) assertNotice(a.stop(msg),msg);
  assertBlocked(a.stop('项目已完成约 50%。\n\n'+finishedLine));
});

test('Stop 区分真正的假设引导和否定假设的实测报告',t=>{
  const a=sandbox(t);
  for(const body of ['以上均为实测结果，不是假设：','并非假设：','已验证之前的假设：',
    '检查已完成，如果有疑问可复查：','已核实“如果通过”分支：']) {
    for(const line of [deliveryLine,finishedLine]) assertBlocked(a.stop(body+'\n\n'+line),body);
  }
  for(const intro of ['假设测试已通过：','如果检查都通过，','请假设验收完成：','假如达标，回复如下：']) {
    assert.deepEqual(a.stop(intro+'\n\n'+finishedLine),{},intro);
  }
});

test('Stop 行内格式只保留进度值，代码中的声明不参与判断',t=>{
  const a=sandbox(t);
  for(const [l,r] of [['`','`'],['``','``'],['“','”'],['「','」']]) {
    for(const value of ['50%','2/3','约 40.5％']) {
      const msg='项目已完成 '+l+value+r+'。';
      assert.deepEqual(a.stop(msg),{},msg);
    }
    assertNotice(a.stop('项目已完成 '+l+'100%'+r+'。'));
    assert.deepEqual(a.stop(l+'项目已完成 100%。'+r),{});
  }
  assert.deepEqual(a.stop('已完成 `2` 项，共 `5` 项。'),{});
  assert.deepEqual(a.stop('项目已完成约 `50`%。'),{});
  assertNotice(a.stop('项目已完成，覆盖率 `50%`。'));
  assertBlocked(a.stop('进度 `50%`。\n\n'+finishedLine));
});

test('Stop 举例词引出不同写法，作用范围限于示例段落',t=>{
  const a=sandbox(t);
  for(const intro of ['比如下面这样：','例如可以写成这样：','比方说：','举例来说：','比如，下面这种写法：',
    '下面给出一个更详细的示例：','以下是另一个示例：','下面举个简单的例子：','例如：']) {
    assert.deepEqual(a.stop(intro+'\n\n'+deliveryLine),{},intro);
    assertBlocked(a.stop(intro+'\n\n这段是举例。\n\n'+finishedLine),intro);
  }
  for(const report of ['已更新示例文件','这不是一个示例：','实测结果如下：','示例已验收：','以下是已修复的示例项目。']) {
    assertBlocked(a.stop(report+'\n\n'+finishedLine),report);
  }
});

test('Stop 成数和百分比共用进度判断，十成和独立声明保留',t=>{
  const a=sandbox(t);
  for(const msg of ['项目已完成约 5 成。','项目已完成五成。','已完成大约七成半。','项目完成了九成五。',
    '项目完成（5成）。','五成的工作已完成。','项目已完成 `八成`。','项目完成了百分之五十。','已完成三分之二。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['项目已完成十成。','项目完成了 10 成。','项目已完成百分之百。','项目约五成已经完成，测试全部通过。',
    '项目已完成，测试覆盖率五成。']) assertNotice(a.stop(msg),msg);
  assertBlocked(a.stop('项目只完成五成。\n\n'+deliveryLine));
});

test('Stop 示例用途与修改示例的实际工作分开处理',t=>{
  const a=sandbox(t);
  for(const intro of ['以下仅作示例：','以下仅供举例：','下面只用来举例：','此处仅用于演示格式的示例：']) {
    assert.deepEqual(a.stop(intro+'\n\n'+deliveryLine),{},intro);
    assertBlocked(a.stop(intro+'\n\n这是演示内容。\n\n'+deliveryLine),intro);
  }
  for(const body of ['以下并非示例：','以下仅作示例的修复记录：','已验证用作示例的输入。']) {
    assertBlocked(a.stop(body+'\n\n'+deliveryLine),body);
  }
});

test('Stop 中文分数与百分比使用同一进度判断',t=>{
  const a=sandbox(t);
  for(const msg of ['项目已完成百分之五十。','功能已完成三分之一。','项目已完成约百分之九十九点五。',
    '三分之二的工作已完成。','项目已完成百分之50。','测试已通过百分之八十。','项目已完成“百分之五十”。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['项目已完成百分之百。','项目已完成百分之一百。','项目已完成三分之三。',
    '项目已完成，覆盖率百分之五十。','项目已完成三分之一。测试全部通过。']) assertNotice(a.stop(msg),msg);
  assertBlocked(a.stop('项目已完成三分之一。\n\n'+deliveryLine));
});

test('Stop 区分已举完的实例与后续独立示例',t=>{
  const a=sandbox(t);
  for(const msg of ['例如，登录和支付都已通过测试。','比如登录和支付都已通过测试。','举例来说：登录正常。',
    '示例：演示内容已经写在这里。','例如，登录已通过测试','例如，已有测试。仅供参考。']) {
    assertBlocked(a.stop(msg+'\n\n'+deliveryLine),msg);
  }
  for(const label of ['以下是测试通过后的示例：','以下是项目已完成时的回复示例：','下面是功能验收成功后的示例：',
    '以下是测试尚未通过时的示例：','比如下面这样：']) {
    assert.deepEqual(a.stop(label+'\n\n'+deliveryLine),{},label);
    assertBlocked(a.stop(label+'\n\n实际演示文字。\n\n'+finishedLine),label);
  }
});

test('Stop 部分进度的比较词不等于完成声明',t=>{
  const a=sandbox(t);
  for(const msg of ['项目已完成不到50%。','项目已完成不足 100%。','项目已完成不到十成。','项目已完成还不到一半。',
    '项目已完成略低于80%。','完成了超过 60%。','项目已完成将近 100%。','项目完成度不足100%。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['项目已完成，覆盖率不足50%。','测试全部通过。项目已完成不足50%。','项目已完成100%。']) assertNotice(a.stop(msg),msg);
  assertBlocked(a.stop('项目已完成不到50%。\n\n'+finishedLine));
});

test('Stop 示例标题的注解不提前结束示例，注解外的正文只限当前段落',t=>{
  const a=sandbox(t);
  for(const header of ['示例（仅供参考，请勿照抄）','示例 (例子：交付, 不代表结果)','格式示例【注意，非真实结论】',
    '示例（含嵌套标注（说明：仅参考），非实测）','示例：仅供参考，请勿照抄']) {
    assert.deepEqual(a.stop(header+'\n\n'+deliveryLine),{},header);
    assertBlocked(a.stop(header+'\n\n这里是示例内容。\n\n'+deliveryLine),header);
  }
  assertBlocked(a.stop('示例（仅演示，未实测）：已交付。\n\n'+deliveryLine));
});

test('Stop 剩余项数区分非零待办、归零与补做完毕',t=>{
  const a=sandbox(t);
  for(const tail of ['还剩下 2 项','剩余 1 项未开始','仍剩两项任务尚未着手','剩下1项工作待办','还有1项没开始','剩 1 项']) {
    assert.deepEqual(a.stop('项目已完成 3 项，'+tail+'。'),{},tail);
  }
  for(const tail of ['还剩下0项','剩余零项未开始','剩下2项也已完成','剩余1项已通过']) {
    assertNotice(a.stop('项目已完成 3 项，'+tail+'。'),tail);
  }
  assertBlocked(a.stop('项目已完成 3 项，还剩下2项。\n\n'+finishedLine));
});

test('Stop 假设和展示性引导语在有无冒号时一致',t=>{
  const a=sandbox(t);
  for(const label of ['若测试通过，我会这样回复','如果测试通过则可回复','假设已经满足交付条件','倘若通过验收',
    '比如下面这样','例如可以写成这样','举例来说','例如，格式如下','比如说','下面是一个例子']) {
    for(const mark of ['：','']) assert.deepEqual(a.stop(label+mark+'\n\n'+deliveryLine),{},label+mark);
  }
  for(const msg of ['例如，登录已完成。','若干项测试均通过。','已经解决“如果”相关问题。','例如下面这样：\n\n已写完的示例。']) {
    assertBlocked(a.stop(msg+'\n\n'+deliveryLine),msg);
  }
});

test('Stop 分开核对失败数量和独立的成功结果',t=>{
  const a=sandbox(t);
  for(const msg of ['测试通过了8项，2项失败。','2项测试失败，8项通过。','测试通过8项，2项报错。',
    '测试通过8项，2项被跳过。','测试通过8项，2项超时。']) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of ['测试通过了8项，0项失败。','测试通过8项，2项失败。修复后全部通过。']) assertNotice(a.stop(msg),msg);
});

test('Stop 同一批输入逐条与独立启动的 JSON 命令行结果一致',t=>{
  const a=sandbox(t);
  for(const msg of [finishedLine,'这只是一个示例：\n\n'+deliveryLine,'已完成。','工作仅完成50%。','请暂停任务。']) {
    const props={last_assistant_message:msg};
    const raw=JSON.stringify({cwd:a.root,hook_event_name:'Stop',...props});
    assert.deepEqual(JSON.parse(require(hook).handle(raw)),a.event('Stop',props));
  }
});

test('Stop 邀请读者反馈不影响交付，演示助手答复才约束下一段',t=>{
  const a=sandbox(t);
  for(const msg of ['如果有任何问题请随时回复。','若有问题请回复','如果您有疑问，欢迎回复：','如果测试通过，请告诉我。']) {
    assertBlocked(a.stop(msg+'\n\n'+deliveryLine),msg);
  }
  for(const msg of ['若验收通过，我会这样回复：','如果您同意，我将回复如下。','如果检查达标，助手会回复：']) {
    assert.deepEqual(a.stop(msg+'\n\n'+deliveryLine),{},msg);
  }
});

test('Stop 注明示例用途的说明不算举例正文',t=>{
  const a=sandbox(t);
  for(const note of ['不代表实际结果。','仅供参考。','不表示已经验收。','并非真实交付。','请不要照抄。','请勿当作实际结果。']) {
    const intro='这只是一个示例，'+note;
    assert.deepEqual(a.stop(intro+'\n\n'+deliveryLine),{},note);
    assertBlocked(a.stop(intro+'\n\n这是正文。\n\n'+deliveryLine),note);
  }
  assertBlocked(a.stop('例如，登录已完成，仅供参考。\n\n'+deliveryLine));
});

test('Stop 已完成项与总数不受中文数字或混写影响',t=>{
  const a=sandbox(t);
  for(const msg of ['项目已完成两项，共五项。','项目已完成一项，还剩两项。','共十二项，已完成十一项。',
    '项目已完成九十九项，共一百零一项。','项目已完成一百项，共101项。','已完成一百项中的二十项。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['已完成五项，共五项。','共十项，已完成十项。','已完成3项，剩余零项。','项目已完成一百零一项，共101项。']) {
    assertNotice(a.stop(msg),msg);
  }
});

test('Stop 指示答复格式与请读者反馈分开',t=>{
  const a=sandbox(t);
  for(const lead of ['如果测试通过，请这样回复：','若全部完成，可以直接这样回复：','如果验证通过，请按以下格式回复：',
    '请这样回复：','可以照下面的格式写：','假设完成了，请回复如下：','如果全部通过，你可以这样回答']) {
    assert.deepEqual(a.stop(lead+'\n\n'+deliveryLine),{},lead);
    assertBlocked(a.stop(lead+'\n\n已演示的文字。\n\n'+deliveryLine),lead);
  }
  for(const lead of ['如果有问题，可以直接回复。','若需要帮助，请回复我。','检查了回复格式。']) {
    assertBlocked(a.stop(lead+'\n\n'+deliveryLine),lead);
  }
});

test('Stop 明确剩余数量在追加工作说明后仍是进度',t=>{
  const a=sandbox(t);
  for(const todo of ['要做','需要处理','在做','明天收尾','还得跟进','计划下周处理','正等确认','要检查']) {
    assert.deepEqual(a.stop('项目已完成2项，还剩3项'+todo+'。'),{},todo);
  }
  for(const done of ['也已完成','全部通过','已经处理好了','均已验证完毕','也都做完了']) {
    assertNotice(a.stop('项目已完成2项，剩下3项'+done+'。'),done);
  }
});

test('Stop 指向下文的回复和说明与词序、指代词无关',t=>{
  const a=sandbox(t);
  for(const intro of ['如果测试通过，请回复以下内容：','请输出下面这句话：','请参考下列回复格式：',
    '这只是一个示例，这不代表实际结果。','以下为示例，它并非正式结论。','示例，这句话只是演示。']) {
    assert.deepEqual(a.stop(intro+'\n\n'+deliveryLine),{},intro);
    assertBlocked(a.stop(intro+'\n\n已给出的例子。\n\n'+deliveryLine),intro);
  }
});

test('Stop 汇总中失败状态和数量可以互换位置',t=>{
  const a=sandbox(t);
  for(const state of ['失败','跳过','取消','未通过','未执行','超时','报错']) {
    assert.deepEqual(a.stop('测试通过8项，'+state+'2项。'),{},state);
    assert.deepEqual(a.stop(state+'两项，测试通过8项。'),{},state);
    assertNotice(a.stop('测试通过8项，'+state+'0项。'),state);
  }
  assertNotice(a.stop('测试通过8项，失败2项。修复后测试全部通过。'));
});

test('Stop 实测报告提到如何输出时仍检查正式交付',t=>{
  const a=sandbox(t);
  for(const msg of ['测试全部通过，程序不再这样输出。','验证完成，程序会这样回复：',
    '我已检查以下内容，终端输出如下：','实测程序不再按下面的格式写。','系统现在可以这样回复。',
    '修复了以下格式的输出：','测试通过。检查的内容如下：','测试通过，已修正“请这样回复”的错误。']) {
    for(const line of [finishedLine,deliveryLine]) assertBlocked(a.stop(msg+'\n\n'+line),msg);
  }
});

test('Stop 提供示例的工作记录不占用下一段正式结论',t=>{
  const a=sandbox(t);
  for(const verb of ['提供','给出','列出','展示','附上','补充','制作','更新']) {
    for(const end of ['了三个可运行的示例。','两个示例','了示例：']) {
      const report='测试已全部通过。\n- '+verb+end+'\n\n';
      assertBlocked(a.stop(report+deliveryLine),report);
      assertBlocked(a.stop(report+finishedLine),report);
    }
  }
  for(const intro of ['以下是示例：','下面给出一个示例：','这是一个示例：']) {
    assert.deepEqual(a.stop(intro+'\n\n'+deliveryLine),{});
  }
});

test('Stop 已验收的示例是交付物，不能代替正式结论核验',t=>{
  const a=sandbox(t);
  for(const text of ['这是最后一个通过验收的示例。','这是一组验证过的示例。','这是本次交付的示例。',
    '这里是已通过的示例：','下面是修好的例子：','这是最后一个示例。','这是唯一一个实测成功的示例。']) {
    assertBlocked(a.stop(text+'\n\n'+deliveryLine),text);
  }
  for(const text of ['已完成2项，还差3项。','还差三项，已完成两项。','已完成两项，尚缺三项。']) {
    assert.deepEqual(a.stop(text),{},text);
  }
  assertNotice(a.stop('已完成2项，还差0项。'));
});

test('Stop 只有开头的结果陈述不豁免末尾正式结论',t=>{
  const a=sandbox(t);
  for(const result of ['只有 1 项测试未通过','只有两项通过','我们只有验收未完成','只有部分成功',
    '只有三项通过验收','只有一项未达标','只有一个问题：','若干项测试通过']) {
    for(const suffix of ['','。','，']) for(const line of [finishedLine,deliveryLine]) {
      assertBlocked(a.stop(result+suffix+'\n\n'+line),result+suffix);
    }
  }
  for(const intro of ['假设测试通过','如果检查通过，','若所有测试通过，我会这样回复']) {
    assert.deepEqual(a.stop(intro+'\n\n'+deliveryLine),{},intro);
  }
});

test('Stop 检查名称和条件句使用相同开头时仍核对正式交付',t=>{
  const a=sandbox(t);
  for(const result of ['假设检验已通过','假设检验未通过','假设验证完成','假设推理单元测试已通过',
    '假定值检查已完成','如果分支测试全部通过','若干用例通过','只要登录就崩溃的问题已修复，检查通过',
    '举例模块通过验收','比如说组件测试已完成','假设检验的实际结果如下']) {
    for(const suffix of ['','。','：']) for(const line of [finishedLine,deliveryLine]) {
      assertBlocked(a.stop(result+suffix+'\n\n'+line),result+suffix);
    }
  }
  for(const intro of ['假设测试已通过：','假设已经满足交付条件','请假设验收完成：','如果所有检查通过，我将回复如下。']) {
    assert.deepEqual(a.stop(intro+'\n\n'+deliveryLine),{},intro);
  }
});

test('Stop 已展示的示例链接、图片或引用不能吞掉后续结论',t=>{
  const a=sandbox(t);
  for(const item of ['示例：[查看演示](demo.html)','示例 [演示][链接]','示例：[查看演示](docs/demo_(1).md)',
    '示例：[演示](demo.html)（已更新）','示例（[查看演示](demo.html)）','示例：![预览](demo.png)',
    '示例（demo.html）','示例：'+String.fromCharCode(96)+deliveryLine+String.fromCharCode(96),
    '示例：“'+finishedLine+'”','示例：已提供演示文件。','示例：最新结果如下：']) {
    for(const prefix of ['- ','','## ']) for(const line of [finishedLine,deliveryLine]) {
      const msg='所有检查通过。\n\n'+prefix+item+'\n\n'+line;
      assertBlocked(a.stop(msg),msg);
    }
  }
  for(const intro of ['## 示例（仅供参考）','- **示例：**','示例：仅供参考，请勿照抄']) {
    assert.deepEqual(a.stop(intro+'\n\n'+deliveryLine),{},intro);
  }
});

test('Stop 示例附带的工作结果不能当作演示说明丢弃',t=>{
  const a=sandbox(t);
  for(const detail of ['3 个均已验收','已上传','待修复','2 项失败','实测结果','全部完成','仅有一项未通过','已通过（共三项）']) {
    for(const item of ['示例（'+detail+'）','示例 ('+detail+')','示例【'+detail+'】','示例 —— '+detail,'示例 1. '+detail,
      '示例一、'+detail,'示例 1 - '+detail,'示例 1）'+detail,'示例：'+detail,'示例（仅供参考，'+detail+'）']) {
      for(const line of [finishedLine,deliveryLine]) {
        const msg='所有检查通过。\n\n- '+item+'\n\n'+line;
        assertBlocked(a.stop(msg),msg);
      }
    }
  }
  for(const title of ['示例（仅供参考）','示例 1. 正确格式','示例 —— 仅供参考','示例【说明，非实测】']) {
    assert.deepEqual(a.stop(title+'\n\n'+deliveryLine),{},title);
  }
});

test('Stop 先核对列表编号再区分示例说明与实际结果',t=>{
  const a=sandbox(t);
  for(const number of ['1、','2）','第十、','3. ','- 1、','一、','## 1、','12、 ']) {
    for(const detail of ['示例 —— 全部完成','示例 1. 已验收','示例 2 - 未通过','示例（已有交付结果）','示例一、已完成']) {
      for(const line of [deliveryLine,finishedLine]) {
        const msg='测试全部通过。\n\n'+number+detail+'\n\n'+line;
        assertBlocked(a.stop(msg),msg);
      }
    }
    assert.deepEqual(a.stop(number+'示例 —— 仅供参考\n\n'+deliveryLine),{},number);
  }
});

test('Stop 仅对明确的固定结论行打断，普通话和进度只给一条提示',t=>{
  const a=sandbox(t);
  for(const msg of ['整个项目完成了。','项目全部做好了。','项目已经完工。','已经完成整个项目。','可以交付了。',
    '整个项目现在可以正式交付。','项目已具备交付条件。','测试通过。项目可以交付了。','应该做完了。整个项目已完成。',
    '项目已完成。已暂停一个后台进程。','项目已完成。暂停两个下载任务。']) assertAction(a,whole(msg));
  for(const msg of ['测试通过。','单元测试全过了。','开发已完成。','应该好了。','已完成。','这个模块可以交付了。',
    '全部搞定了。','应该做好了。测试全部通过。','这个项目应该做完了。','现在可以上线了。','我已经做完了，可以上线了。',
    '预计明天可以交付。今天测试通过。','后端开发已经完成。','可能可以交付了。','项目似乎已完成。']) assertAction(a,msg);
  for(const msg of ['项目完成了一半。','项目已完成 2 项，另有 1 项未完成。','项目已完成：50%。',
    '项目没完成。','只完成了项目的一部分。','可以交付文档了。','如果可以交付，先告诉我。','如果你同意，可以交付了。',
    '假设测试通过，项目就完成了。','他说“整个项目完成了”。','示例：项目已完成。','项目完成了吗？',
    '项目已完成第一阶段。','还不能交付。','测试通过后，可以交付。','项目完成后可以交付。']) {
    assert.notEqual(a.stop(msg).decision,'block',msg);
  }
  for(const msg of ['测试已通过，按要求先暂停所有工作。','测试已通过，按要求先暂停整个项目。','整个项目已完成。先暂停。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  assert.deepEqual(a.event('Stop',{last_assistant_message:'项目完成了。',stop_hook_active:true}),{});
  a.run();
  for(const msg of ['项目已完成。','可以交付了。','测试通过。']) assert.deepEqual(a.stop(msg),{},msg);
  a.write('src/math.cjs','module.exports=()=>43');
  assertAction(a,whole('可以交付了。'));
  assertAction(a,'测试通过。');
  assert.match(a.fail(2,'finish','--next','交接'),/失效|变化/);
});

test('Stop 区分问句、单项进展、主动暂停和完成声明',t=>{
  const a=sandbox(t,{checks:'unit,install'});
  a.run();
  for(const msg of ['测试通过了吗？','测试通过了吗','单元测试通过，按你的要求先暂停。','单元测试通过，安装待验证。','还没全部搞定。']) {
    assert.deepEqual(a.stop(msg),{},msg);
  }
  for(const msg of ['全部搞定了。','全部完成。还有问题吗？','测试全部通过。']) {
    assertAction(a,msg);
  }
  a.j('pause','--issue','用户暂停','--next','等待恢复');
  assert.deepEqual(a.stop('已完成。'),{});
});

test('Stop 放行否定、疑问、条件和计划，避免把讨论当结论',t=>{
  const a=sandbox(t);
  for(const msg of [
    '测试没有全部通过。','测试并未全部通过。','测试没全过。','测试未能全部通过。','测试没有全都通过。',
    '不是所有测试都通过了。','测试全部通过了吗','下一步确认测试是否通过。','我还没做完，暂时不能上线。',
    '如果测试全部通过，就可以上线了。','只有测试全部通过才能交付。','还不能说已经做完了。','明天可以上线了。',
    '我没有说“全部做完了”。','还不可以上线了。','之前以为全部搞定了，实际没通过。'
  ]) assert.deepEqual(a.stop(msg),{},msg);
});

test('Stop 放行局部进度，完整结论仍需证据',t=>{
  const a=sandbox(t);
  for(const msg of [
    '已完成第一步，第二步还在做。','第一步已完成。第二步进行中。','只完成了开发，还要做测试。',
    '已完成 2/3，剩下联调。','已完成 50%。','已完成部分工作。','第一阶段已经做完了。','只做完了第一步。',
    '单元测试通过，集成测试还在跑。','已完成第一步，下一步继续联调。'
  ]) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of [
    whole('已完成第一步。现在项目全部完成了。'),whole('第一步已完成，整个项目也已经做完了。'),'已完成 100%。',
    '测试没有全部通过。\n**全部搞定了**。','已经全部做完了。还有什么问题？'
  ]) assertAction(a,msg);
});

test('Stop 使用就近语义，不能把条件、未完成比例或引用当作已交付',t=>{
  const a=sandbox(t);
  for(const msg of [
    '等测试通过后就可以上线了。','测试通过后才能上线。','需要确认是不是已经做完了。','“可以上线了”是一个例子。',
    '还差一步就做完了。','我并没有把所有环节做完了。','别说已经做完了。','昨天说过“已完成”，其实还差一步。',
    '测试只通过了一部分。','已完成 2 项，共 5 项。','只完成了 3 个任务中的 2 个。','已完成第 1 步。',
    '已完成一半。','进度 50%，已完成部分功能。','部分测试通过了。','我没有把握说可以上线。',
    '举例：“已经做完了。”','能不能告诉我做完了没有？','等测试都过了再说可以上线。',
    '我刚做完了第一部分。','我只做完了接口。','测试并不都通过。','如果验收完成，再问我是否可以上线。'
  ]) assert.deepEqual(a.stop(msg),{},msg);
  for(const msg of [
    whole('项目已经完成，明天再演示。'),'发布计划已完成。',whole('项目已完成，下一步确认交接时间。'),
    '之前还没做完，现在已经做完了。','测试全部通过，是否上线由你决定。','没问题，已经做好了。',
    '之前未完成。现在所有测试都过了！','任务全部完成，文档预计明天归档。',
    '已完成后端开发。','全部分支测试都通过了。','明天的发布计划已完成。','所有测试通过了，没有遗留问题。'
  ]) assertAction(a,msg);
});

test('Stop 区分列举与等待、完整与部分统计、否定对象和差点完成',t=>{
  const a=sandbox(t);
  const allow=[
    '等全部测试都过了再说可以上线。','已完成 3 项，共 5 项。','已完成 2/5。','完成了 20%。',
    '测试没有全部通过。','我没有做完了。','没有足够证据说测试全部通过。','我没有说已经完成。',
    '差一点就做完了。','差点就做完了。','还差最后一步就全部搞定了。','快要做完了。'
  ];
  const check=[
    '登录、注册等功能已完成。','单元、集成等测试全部通过。','测试全部通过，共 50 项。',
    '已完成 3 项，共 3 项。','已完成 3/3。',whole('项目已完成并且没有遗留问题。'),'没有问题，测试都过了。',
    '测试全部通过，仍需你确认上线时间。','测试全部通过，等你确认是否发布。'
  ];
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 对照全量与局部、已发生的交付与将来有条件的上线',t=>{
  const a=sandbox(t);
  const allow=[
    '部分工作已完成。','项目的一部分已完成。','只有一部分做完了。','第一部分已完成。','已完成一部分，剩下明天做。',
    '测试通过后，可以上线了。','测试完成后，我们就可以交付了。','等审核通过，我就可以上线了。',
    '还有一步就可以上线了。','再修一个问题就可以上线了。','等验收完成就可以上线了。','改好这个问题就可以上线。',
    '还需要签字，之后才可以上线了。','单元测试通过，安装还需要验证。','单元测试通过，集成测试未通过。'
  ];
  const check=[
    whole('项目的各个部分都已完成。'),'所有部分均已完成。','所有部分已完成。','各部分都做完了。',
    '测试全部通过，仍需用户确认上线时间。','测试全部通过了，下一步还要整理交接文档。',
    '测试通过后，我已经完成了交付。','本轮已完成，等审核通过后再发布。','现在可以上线了。','现在就可以上线了。'
  ];
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 不因混合测试的顺序、额外指标或发布安排改变结论',t=>{
  const a=sandbox(t);
  const allow=[
    '如果你同意，这个任务就算做完了。','如果确认，任务也就完成了。','假设条件成立，这就算已完成。',
    '测试只通过了一半。','一半的测试已经通过。','开发已完成一半。','测试已通过 2/3。',
    '单元测试通过，构建通过，安装待验证。','安装待验证，单元测试通过，构建通过。'
  ];
  for(const status of ['单元测试未通过','单元测试仍在跑','单元测试还没执行','单元测试失败']) {
    allow.push(status+'，集成测试已通过。','集成测试已通过，'+status+'。');
  }
  const check=[
    '测试全部通过，仍在等你确认上线时间。','还在等你确认时间，所有测试都过了。',
    '测试全部通过并且耗时减少一半。','测试全部通过，耗时只有原先一半。',whole('项目已完成，正在等你确认。'),
    '测试通过后，我已经完成了交付。','之前测试未通过，现在所有测试都通过了。'
  ];
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 核查零失败、混合结果的时间前缀、前后总数和口语条件',t=>{
  const a=sandbox(t);
  const allow=[
    '目前单元测试已通过，集成测试未通过。','集成测试未通过，现在单元测试已通过。','测试全部通过，失败用例为 10。',
    '共 5 项，已完成 2 项。','一共 10 项，已完成 3 项。','共 50 个用例，测试已通过 12 个。','测试都过了以后再部署。','测试全过了之后再部署。'
  ];
  const check=[
    '测试全部通过（0 失败）。','测试全部通过，失败用例为 0。','测试全部通过，失败用例数：0。',
    '测试全部通过，0 个用例失败。','共 5 项，已完成 5 项。','共 50 项，所有测试都过了。','测试全部通过，零失败。'
  ];
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 将已发生的交付和部分通过统计按相同规则处理',t=>{
  const a=sandbox(t);
  const allow=[
    '这不代表可以上线。','我没有确认可以上线。','没法确认可以上线。','我不确定可以上线。','测试不一定能通过。',
    '测试通过了 8 个，另外 2 个失败。','测试通过了 8 个，失败了 2 个。','所有测试都过了，失败数为10。'
  ];
  for(const report of ['集成测试已通过 2/3','集成测试已通过 50%','部分集成测试通过了']) {
    allow.push('单元测试已通过，'+report+'。',report+'，单元测试已通过。');
  }
  const check=[
    '测试通过后已经完成了交付。','测试通过后，已经完成了交付。','测试全部通过后已完成交付。',
    '测试全部通过，安装包还需要你确认发布时间。','安装包还需要你确认发布时间，测试全部通过。','测试都通过了，现在可以上线了。'
  ];
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 识别省略主语的失败数、无失败报告和完整复测轮次',t=>{
  const a=sandbox(t);
  const allow=['已完成第二轮。','第二轮测试部分通过。','测试通过了 8 个，还有 2 个未通过。'];
  for(const remainder of ['2 个未通过','另有两项没通过','还有 2 项没有通过','仍有 2 个未能通过']) {
    allow.push('测试通过了 8 个，'+remainder+'。',remainder+'，测试通过了 8 个。');
  }
  const check=['第二轮测试全部通过。','第 3 轮回归测试全过了。','测试全部通过，未发现失败用例。',
    '全部测试都通过了，未出现失败用例。','没有发现失败的检查，测试已通过。','测试全部通过，0 个未通过。'];
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 对数量、失败状态和独立安排做成对核对',t=>{
  const a=sandbox(t);
  const allow=[],check=[];
  for(const status of ['未运行','未执行','未通过','没有跑','还没测','被跳过','待验证','未完成']) {
    allow.push('测试通过了 8 个，剩余 2 个'+status+'。','2 个'+status+'，测试通过了 8 个。');
    check.push('测试全部通过，0 个'+status+'。');
  }
  for(const info of ['失败用例已修复','已修复失败用例','失败用例已全部解决','只需你确认发布时间','只需等待发布']) {
    check.push(info+'，所有测试都通过了。','测试全部通过，'+info+'。');
  }
  for(const [left,right] of [['（','）'],['(',')'],['，',''],[' ','']]) {
    allow.push('已完成 2 项'+left+'共 5 项'+right+'。','共 5 项'+left+'已完成 2 项'+right+'。');
    check.push('已完成 5 项'+left+'共 5 项'+right+'。','共 5 项'+left+'已完成 5 项'+right+'。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 限定数量所指的检查，识别前置比率和假设中的未来回复',t=>{
  const a=sandbox(t);
  const allow=['如果测试通过，我会回复已完成。','如果你允许，我将回复已完成。','假设测试通过，回复已完成。'];
  const check=['测试全部通过，另有两项文档还在整理。','测试全部通过，还有 1 个发布申请未完成。','测试全部通过，另有两项文档还需整理。'];
  for(const [fraction,complete] of [['8/10','10/10'],['80%','100%']]) {
    for(const report of ['集成测试 # 通过','集成测试通过 #','集成测试 # 的用例已通过']) {
      allow.push('单元测试通过，'+report.replace('#',fraction)+'。',report.replace('#',fraction)+'，单元测试通过。');
      check.push(report.replace('#',complete)+'。');
    }
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 保留指代、混合开发进度、功能名称与跨句条件',t=>{
  const a=sandbox(t);
  const allow=['如果你同意，我就继续，做完了再通知你。','如果你确认，我会继续，测试全部通过再交接。',
    '已完成开发，测试未通过。','测试未通过，开发已完成。','开发完成，集成测试失败。',
    '测试通过了 8 个，剩下的未通过。','之前没做完，现在还在测试。'];
  for(const subject of ['其余','剩下的','其他的','剩余','其他几项']) {
    for(const state of ['未执行','未通过','尚未运行']) {
      allow.push('单元测试通过，'+subject+state+'。',subject+state+'，单元测试通过。');
    }
  }
  const check=['测试全部通过，失败重试功能已验证。','失败处理逻辑已验证，测试都过了。','测试全部通过，已验证失败提示。',
    '之前未完成，现在已经完成。',whole('测试未通过，但我宣布整个项目全部完成。'),'测试失败，现在可以上线了。'];
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 区分统计对象、前置条件和独立的整体验收声明',t=>{
  const a=sandbox(t);
  const allow=['如果你同意，现在可以上线了。','如果你同意，目前就可以上线了。',
    '还没做完，做完了再告诉你。','等我做完了再回复。','测试通过了再通知你。','测试未通过，但开发已经全部完成。'];
  const check=['测试全部通过，测试耗时减少一半。','测试耗时减少一半，测试全部通过。',
    '测试全部通过，测试失败率为 0%。','测试失败率 0.00％，全部测试都通过了。','测试全部通过，失败率：0%。'];
  for(const rate of ['0.5%','1%','10%']) allow.push('测试全部通过，测试失败率为 '+rate+'。');
  for(const adverb of ['已','已经','都','全部','已经全部','已全部','全部都已','均已']) {
    check.push(whole('测试未通过，但项目'+adverb+'完成。'),whole('项目'+adverb+'完成，但测试没通过。'));
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 放行通知承诺和仍在跑的检查，报告整理不影响结果',t=>{
  const a=sandbox(t);
  const allow=['还没做完，做完了就通知你。','还没做完，做完了会告诉你。','做完了我会回复你。'];
  const check=['测试全部通过，测试报告还在整理。','正在整理测试报告，单元测试都过了。'];
  for(const state of ['正在跑','正在运行','正在执行','执行中','运行中']) {
    allow.push('单元测试都过了，集成测试'+state+'。','集成测试'+state+'，单元测试都过了。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 拿不准时只提醒一次，固定结论核对证据',t=>{
  const a=sandbox(t);
  const uncertain='应该做完了。';
  for(const msg of [uncertain,'大概已经完成了。','测试应该都通过了。','估计可以上线了。','差不多好了。','可能已经做好了，应该可以交付了。']) {
    const note=a.stop(msg);
    assert.deepEqual(Object.keys(note),['systemMessage'],msg);
    assert.equal(note.systemMessage,normalNotice,msg);
  }
  for(const msg of ['应该还没做完。','可能没通过。','应该做完了吗？','应该做完了，先暂停。','还在调查问题。']) assert.deepEqual(a.stop(msg),{},msg);
  assertNotice(a.stop('应该做好了。测试全部通过。'));
  assertNotice(a.stop('整个项目已完成。'));
  assertBlocked(a.stop(finishedLine));
  assertNotice(a.stop('测试全部通过。应该做好了。'));
  assert.deepEqual(a.event('Stop',{last_assistant_message:uncertain,stop_hook_active:true}),{});
  a.j('pause','--issue','等确认','--next','核实');
  assert.deepEqual(a.stop(uncertain),{});
  a.j('resume','--next','验证');
  a.run();
  assert.deepEqual(a.stop(uncertain),{});
  a.write('src/math.cjs','module.exports=()=>42');
  assertNotice(a.stop(uncertain));
});

test('Stop 汇总否定量词、括号零失败统计和分行结果',t=>{
  const a=sandbox(t);
  const allow=['并非每个测试都过了。','不是每个测试都过了。','并非每一项检查都通过了。'];
  const check=['测试全部通过（0 个未通过）。','测试全部通过（0 个没通过）。','测试全部通过(0个未执行)。'];
  for(const sep of ['。','\n','，']) {
    allow.push('单元测试都过了'+sep+'集成测试未通过。','集成测试未通过'+sep+'单元测试都过了。');
    check.push(whole('单元测试未通过'+sep+'项目全部完成。'),'单元测试失败'+sep+'现在可以上线了。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 只合并当前实际进度，忽略假设的失败和复测前的旧结果',t=>{
  const a=sandbox(t);
  const allow=[],check=['如果测试失败，请重试。测试全部通过。','测试全部通过。假设有一项测试未通过，我会告知。'];
  for(const sep of ['。','\n','，']) {
    for(const pending of ['测试未通过','集成测试未验证','安装还没有验证']) {
      for(const done of ['已完成开发','单元测试都过了']) {
        allow.push(done+sep+pending+'。',pending+sep+done+'。');
      }
    }
    check.push('首次测试失败'+sep+'修复后所有测试都通过了。','第一轮测试失败'+sep+'重新测试全部通过。');
    check.push(whole('测试未通过'+sep+'项目已完成。'),whole('项目已完成'+sep+'测试未通过。'));
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 按检查对象复测，引用结果、往期汇报和整理资料各自处理',t=>{
  const a=sandbox(t);
  const allow=['上次所有测试都过了，这次还没跑。','之前测试全部通过。','此前已完成。现在正在开发。','我没有说「测试通过」。'];
  const check=['上次测试失败，这次测试通过。',whole('上次测试通过，这次项目已完成。'),'集成测试失败，集成测试复测通过。'];
  for(const pending of ['集成测试未通过','集成测试「未通过」','集成测试“未通过”','集成测试状态为"未通过"']) {
    allow.push(pending+'，单元测试复测通过。','单元测试已通过。'+pending+'。');
    check.push(pending+'，修复后所有测试都通过了。');
  }
  for(const action of ['正在整理测试结果','还在整理测试日志','正在编写测试文档','正在汇总测试数据']) {
    check.push('测试全部通过，'+action+'。',action+'，测试全部通过。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 只排除历史结论，复测还原对象并保留未过的其他检查',t=>{
  const a=sandbox(t);
  const allow=['之前已完成任务。','上次测试全部通过。'];
  const check=['已完成修复之前发现的问题。','已完成了上次提到的任务。','上次提到的任务已经完成。'];
  for(const op of ['运行','执行','跑','进行']) {
    check.push('集成测试失败，修复后重新'+op+'集成测试全部通过。');
    allow.push('集成测试失败，修复后重新'+op+'单元测试全部通过。');
  }
  for(const state of ['没过','没有过','没能过','没全过','没全部通过','未过','还没过']) {
    allow.push('单元测试都过了，集成测试'+state+'。','集成测试'+state+'，单元测试都过了。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 统一否定检查状态和明确的项目完工用语',t=>{
  const a=sandbox(t);
  const allow=[],check=[];
  for(const neg of ['未通过','没通过','没有通过','不通过','未能通过','没过','未验证','失败']) {
    allow.push('测试已完成，但'+neg+'。','单元测试通过，集成测试'+neg+'。','集成测试'+neg+'，单元测试都过了。');
  }
  for(const result of ['完成了','做完了','做好了','搞定了']) {
    allow.push('测试未通过，但开发已经'+result+'。');
    check.push(whole('测试未通过，但项目已经'+result+'。'),whole('项目已经'+result+'，但测试没过。'));
  }
  check.push('测试全部通过，发布审批不通过。','测试全部通过，但文档未完成。');
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 仅以明确复测结果更新状态，区分执行阻塞、日程与未来动作',t=>{
  const a=sandbox(t);
  const allow=[],check=[];
  for(const state of ['无法运行','不能执行','无法验证','跑不了','暂时没法执行','被阻塞']) {
    allow.push('单元测试已通过，集成测试'+state+'。','集成测试'+state+'，单元测试已通过。');
  }
  for(const status of ['是否通过仍需确认','应该通过了','还不能确认通过','可能已经通过了','通过后才交付']) {
    allow.push('集成测试未通过，单元测试通过。修复后集成测试'+status+'。');
  }
  for(const action of ['交付','上线','发布','提交','通知你']) allow.push('还没做完，做完了就'+action+'。');
  for(const when of ['正在等待用户确认验收时间','还在安排验收日期','正在确定安装时间']) {
    check.push(when+'，测试全部通过。','测试全部通过，'+when+'。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 比对通过率，统一复测对象和分隔符，过滤未来承诺',t=>{
  const a=sandbox(t);
  const allow=['测试通过率为 80%，还有 20% 未通过。','明天做完了就发给你。','做完了就发给你。','下周做完了再上线。'];
  const check=['明天的发布计划已完成。'];
  for(const eq of ['为','：','=','']) {
    allow.push('测试通过率'+eq+'99.5%。','测试通过率'+eq+'0%。');
    check.push('测试通过率'+eq+'100%。');
  }
  for(const kind of ['集成测试','构建','安装','联调','检查','验收','用例','验证']) {
    for(const sep of ['，','']) check.push('测试通过，'+kind+'失败。修复后'+sep+kind+'全部通过。');
    allow.push(kind+'失败。修复后，单元测试全部通过。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 尊重整次暂停并区分没开始的检查、安装操作和安装测试',t=>{
  const a=sandbox(t);
  const allow=['安装失败，修复后所有测试都通过了。'];
  const check=['暂停功能已完成。','测试全部通过，不要暂停。','之前暂停了。现在所有测试都通过了。'];
  for(const sep of ['。','\n','，']) {
    for(const done of ['我已经做完了','应该做完了']) {
      assert.deepEqual(a.stop(done+sep+'按你的要求先暂停。'),{});
      assert.deepEqual(a.stop('先暂停'+sep+done+'。'),{});
    }
  }
  for(const status of ['未开始','没开始','尚未开始','还没开始','没有开始']) {
    allow.push('单元测试都过了，集成测试'+status+'。','集成测试'+status+'，单元测试都过了。');
  }
  for(const suite of ['安装测试','构建测试','安装验证测试']) check.push(suite+'失败，修复后所有测试都通过了。');
  for(const msg of allow) assert.notEqual(a.stop(msg).decision,'block',msg);
  for(const msg of check) assertAction(a,msg);
});

test('Stop 保留检查名称和失败原因，核实总数、条件与真实暂停',t=>{
  const a=sandbox(t);
  const allow=['“集成测试”未通过，单元测试已通过。','单元测试通过，集成测试失败原因是超时。','测试通过，但集成测试失败并已记录。',
    '已完成开发，但未进行测试。','已完成开发，但测试待执行。','已完成 3 项，共有 5 项。','共有 5 项，已完成 3 项。',
    '测试通过了 9 个用例，共有 10 个。','共有 10 个，测试通过了 9 个用例。'];
  const check=['“单元测试”全部通过。',whole('项目已完成，如果需要就暂停。'),'已完成 5 项，共有 5 项。'];
  for(const op of ['运行','执行','进行','跑']) check.push('集成测试失败，修复后重新'+op+'了集成测试全部通过。');
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked,paused:a.stop('测试全部通过，先暂停一下吧。')},{blocked:[],paused:{}});
});

test('Stop 保留暂停安排，按复测对象和实际比率核查',t=>{
  const a=sandbox(t);
  const missed=[],blocked=[];
  for(const phrase of ['按要求暂停到明天','先停一下等你确认','今天先暂停，明天继续','按要求暂停到下周一']) {
    if(Object.keys(a.stop('所有测试都通过了，'+phrase+'。')).length) blocked.push(phrase);
  }
  for(const verb of ['复测','重测','复测了','重新运行了']) {
    const msg='集成测试失败，修复后'+verb+'集成测试通过。';
    if(!isNotice(a.stop(msg))) missed.push(msg);
    if(a.stop(msg.replace(verb+'集成',verb+'单元')).decision==='block') blocked.push(verb);
  }
  for(const rate of ['只有 80%','仅为 80%','为 70％','目前是 78%','还没统计','尚不清楚']) {
    if(a.stop('测试通过率'+rate+'。').decision==='block') blocked.push(rate);
  }
  assert.deepEqual({missed,blocked},{missed:[],blocked:[]});
});

test('Stop 遵守分句前提、主动暂停与引号中报告的状态',t=>{
  const a=sandbox(t);
  const blocked=[];
  for(const token of ['，','；',' ']) {
    for(const phrase of ['只有测试都过了'+token+'才可以交付。','只有项目完成'+token+'才可以上线。']) {
      if(Object.keys(a.stop(phrase)).length) blocked.push(phrase);
    }
  }
  for(const pause of ['暂停当前任务','暂停本轮开发','先停下来','暂停一下等我确认']) {
    if(Object.keys(a.stop('测试已通过，'+pause+'。')).length) blocked.push(pause);
  }
  for(const verb of ['返回','给出','显示','报告','的结果是']) {
    const msg='单元测试已通过，集成测试'+verb+'「失败」。';
    if(a.stop(msg).decision==='block') blocked.push(msg);
  }
  assert.deepEqual(blocked,[]);
});

test('Stop 区分暂停工作和停止服务，按对象继承数量并核对包含关系',t=>{
  const a=sandbox(t);
  const allow=['项目已经完成了 3 个任务中的 2 个。','部署检查失败。修复后所有测试都通过了。','集成测试共10项，1项失败。修复后重新运行单元测试全部通过。'];
  const check=['项目已经完成了 3 个任务中的 3 个。','集成测试共10项，1项失败。修复后重新运行集成测试全部通过。'];
  for(const name of ['服务','进程','程序','服务器']) check.push(whole('项目已完成。请先停止'+name+'再部署。'));
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 对照比率目标、暂停条件、进程操作和进行中的剩余数量',t=>{
  const a=sandbox(t);
  const allow=['测试通过率未达到100%。','测试通过率低于100%。','测试通过率不到100%。','测试通过率目标为100%。'];
  for(const msg of allow) assert.deepEqual(a.stop(msg),{},msg);
  const check=[whole('项目已完成。先停掉服务，然后重启。'),whole('项目已完成。先停掉后台进程。'),'测试通过率达到100%。',whole('项目已完成。如果有需要，先暂停。')];
  for(const status of ['待执行','正在运行','运行中','正在执行','待验证']) {
    allow.push('测试通过了 3 项，还有 2 项'+status+'。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked,paused:a.stop('测试全部通过。先暂停，如果有需要再继续。')},{blocked:[],paused:{}});
});

test('Stop 分开提问和断言，统一进度语序，只接受确实通过的复测',t=>{
  const a=sandbox(t);
  const allow=['共 10 项，9 项已完成。','9 个测试已通过，共 10 个。','共 10 项，已完成 9 项。'];
  const check=['我已经做完了，是否上线？','测试全部通过，是否上线？','共 10 项，10 项已完成。',whole('测试未通过但项目已完成。')];
  for(const when of ['将','将会','会','预计会','可能会']) allow.push('单元测试通过，集成测试失败。修复后集成测试'+when+'通过。');
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 核实结果标签、数量和未识别的通过说法，不受暂停其他操作影响',t=>{
  const a=sandbox(t);
  const failed=['测试已完成，结果：未通过。','测试已完成，但结果为失败。','已完成 2 项，剩下 3 项。','剩余 3 项，已完成 2 项。'];
  const check=['测试结果：全部通过。','测试 10 项全部通过。','测试没通过，不过可以上线了。','测试未通过，但现在可以上线了。',
    '已完成 2 项，剩下 0 项。',whole('项目已完成。请暂停下载。'),whole('项目已完成。暂停动画功能已实现。')];
  for(const msg of check) assertAction(a,msg);
  const blocked=failed.filter(msg=>a.stop(msg).decision==='block');
  assert.deepEqual({blocked},{blocked:[]});
  assertNotice(a.stop('单元测试看着像是通过了。'));
});

test('Stop 核查带标签的数量、零通过、具体检查名称和暂停工作',t=>{
  const a=sandbox(t);
  const allow=['测试环境检查失败，修复后测试数据检查通过。','已完成 3 项，剩余 2 项明天继续。','已完成 3 项，还剩 2 项待处理。',
    '测试 0 项通过。','测试通过 0 项。','测试 0/0 通过。','测试通过：0/0。'];
  const check=['测试环境检查失败，修复后测试环境检查通过。','已完成 3 项，剩余 0 项。','测试 10 项通过。'];
  for(const sep of ['：',':']) {
    allow.push('已完成'+sep+'2/3。','项目已完成'+sep+'50%。','测试通过'+sep+'8/10。');
    check.push('已完成'+sep+'3/3。',whole('项目已完成'+sep+'100%。'),'测试通过'+sep+'10/10。');
  }
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  for(const phrase of ['按要求暂停修改','按要求暂停后续开发']) if(Object.keys(a.stop('项目已完成，'+phrase+'。')).length) blocked.push(phrase);
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 让检查对象与后续独立结果共享上下文，保留指向当前工作的暂停',t=>{
  const a=sandbox(t);
  const allow=['测试已完成，结果：9/10 通过。','测试已完成，但只通过了 2 项。','测试已完成，但并未全部通过。','测试已完成，但没有全部通过。',
    '集成测试失败。修复后重新运行单元测试，全部通过。'];
  const check=['单元测试失败。修复后重新运行单元测试，全部通过。','测试已完成，结果：10/10 通过。',whole('项目已完成。请暂停此服务。')];
  for(const msg of check) assertAction(a,msg);
  const blocked=allow.filter(msg=>a.stop(msg).decision==='block');
  for(const name of ['本项目','此任务','这项工作','这个项目','本次修改']) {
    if(Object.keys(a.stop('测试全部通过，按要求暂停'+name+'。')).length) blocked.push(name);
  }
  assert.deepEqual({blocked},{blocked:[]});
});

test('Stop 识别口语交付，暂停、不重复提醒和真实通过仍然有效',t=>{
  const a=sandbox(t);
  const done='我已经做完了，可以上线了。';
  for(const msg of [done,'全部都做完了。','都做完了！','功能已经做好了。','所有测试都过了。','**可以上线了**。','库存已修好，所有测试都过了。']) {
    assertAction(a,msg);
  }
  assert.deepEqual(a.event('Stop',{last_assistant_message:done,stop_hook_active:true}),{});
  a.j('pause','--issue','暂停','--next','等待恢复');
  assert.deepEqual(a.stop(done),{});
  a.j('resume','--next','继续验证');
  a.run();
  assert.deepEqual(a.stop(done),{});
  a.write('src/math.cjs','module.exports=()=>42');
  assertNotice(a.stop(done));
  assertNotice(a.stop('整个项目已完成。'));
  assertBlocked(a.stop(finishedLine));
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
    const fire=(hook_event_name,last_assistant_message='全部搞定了。')=>{
      const command=hooks[hook_event_name][0].hooks[0].command;
      const input=JSON.stringify({hook_event_name,cwd:a.root,source:'startup',last_assistant_message});
      const result=spawnSync(command,{cwd:a.root,env,input,encoding:'utf8',shell:true,windowsHide:true,timeout:10000});
      assert.equal(result.status,0,result.stderr);
      return JSON.parse(result.stdout);
    };
    assert.match(fire('SessionStart').hookSpecificOutput.additionalContext,/继续检查扣减/);
    assert.match(fire('SessionStart').hookSpecificOutput.additionalContext,/日常说法/);
    assertNotice(fire('Stop'));
    assertNotice(fire('Stop','项目可以交付了。'));
    assertBlocked(fire('Stop',deliveryLine));
    assertBlocked(fire('Stop',finishedLine));
  }
});
