'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const plugin=path.resolve(__dirname,'../plugins/jiuge');
const cli=path.join(plugin,'skills/jiuge/scripts/jiuge.cjs');
const record='.jiuge/项目档案.md';
const task=['task','--title','切换地区','--accept','能选云南','--checks','area'];
const plan=['plan','--form','微信小程序','--audience','挑伴手礼的人','--needs','能按地区挑选商品',
  '--journey','首页选地区，到商品页联系商家','--visual','both','--risks','没有商品时提供其他地区','--cost','先用样例，服务费用待核实'];
const direction=['approve','--stage','direction','--note','方向确认，先看样子'];
const build=['approve','--stage','build','--note','按选定方案开始做'];
const preview=(kind,options)=>['preview','--kind',kind,'--options',JSON.stringify(options)];
const pick=(kind,index)=>['choose','--kind',kind,'--pick',String(index),'--note','选定这版'];
function project(t) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'Giuge 项目-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const root=path.join(base,'测试项目'),home=path.join(base,'home');
  fs.mkdirSync(root);fs.mkdirSync(home);
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!(/^(?:GIT_|CODEX_HOME$)/i.test(k))));
  Object.assign(env,{CODEX_HOME:home,XDG_CONFIG_HOME:path.join(base,'xdg'),GIT_CONFIG_GLOBAL:path.join(base,'.missing'),
    GIT_CONFIG_NOSYSTEM:'1',GIT_ATTR_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'file'});
  function exec(args,code=0,bin=process.execPath) {
    const r=spawnSync(bin,args,{cwd:root,encoding:'utf8',env,windowsHide:true,timeout:20000});
    assert.equal(r.status,code,JSON.stringify([args,r.stderr,r.stdout?.slice(0,150)]));
    return (r.stdout+r.stderr).trim();
  }
  const j=(...args)=>exec([cli,...args]),fail=(...args)=>exec([cli,...args],2);
  const json=(...args)=>JSON.parse(j(...args));
  const file=f=>path.join(root,f),read=f=>fs.readFileSync(file(f),'utf8'),write=(f,s)=>fs.writeFileSync(file(f),s);
  const init=()=>j('init','--goal','找到当地好物','--product','yes');
  const git=(...args)=>exec(args,0,'git');
  const hook=()=>JSON.parse(require(path.join(plugin,'hooks/run.cjs')).handle(JSON.stringify({cwd:root,hook_event_name:'SessionStart'}))).hookSpecificOutput.additionalContext;
  return {root,home:env.CODEX_HOME,env,file,read,write,j,fail,json,init,git,hook};
}
test('先看方案，角色和界面分开选，切换对话不等于开工授权',t=>{
  const a=project(t);
  a.write('需求.md','已有记录');
  a.init();
  assert.match(a.read(record),/找到当地好物/);
  assert.match(a.fail(...task),/方案|方向/);
  a.j(...plan);
  assert.match(a.fail(...preview('ui',['a','b'])),/方向/);
  a.j(...direction);
  assert.match(a.fail(...preview('ui',['a'])),/一版|两/);
  assert.match(a.fail(...preview('ui',['a',' a '])),/重复|不同/);
  for(const image of ['杂志风.png','赶集风.png','向导.png','小鸟.png']) a.write(image,image);
  a.j(...preview('ui',['杂志风.png','赶集风.png']));
  a.j(...preview('ip',['向导.png','小鸟.png']));
  a.j(...pick('ip',2));
  assert.match(a.fail(...build),/界面/);
  assert.match(a.fail(...pick('ui',3)),/编号|选项/);
  a.j('save','--done','用户觉得不错，还没选界面','--next','选界面');
  const s=a.json('开工');
  assert.equal(s.product.ip.pick,2);
  assert.equal(s.product.ui.pick,undefined);
  assert.match(a.hook(),/界面/);
  assert.match(a.fail(...task),/界面/);
  a.j(...pick('ui',1));
  assert.match(a.fail(...task),/制作/);
  a.j(...build);
  const chosen=a.json('status').product;
  a.j(...preview('ui',['杂志风.png','赶集风.png']));
  a.j(...pick('ip',2));
  assert.deepEqual(a.json('status').product,chosen);
  a.j(...preview('ui',['蓝色','黑色']));
  assert.equal(a.json('status').product.ip.pick,2);
  assert.match(a.fail(...task),/界面/);
  a.j(...pick('ui',1));
  a.j(...build);
  a.j(...task);
  assert.match(a.read(record),/小鸟.png/);
  assert.match(a.read(record),/切换地区/);
  assert.equal(a.read('需求.md'),'已有记录');
});
test('新需求讲清影响再换方向，复用老项目，保留暂停和用户手写档案',t=>{
  const a=project(t);
  a.j('init','--goal','已有项目');
  assert.ok(!fs.existsSync(a.file(record)));
  a.j(...plan);
  a.j(...direction);
  a.j('pause','--issue','等客户','--next','继续选');
  assert.match(a.fail(...build),/暂停/);
  a.j('resume','--next','看看新方向');
  const changed=plan.map(x=>x==='both'?'ui':x);
  assert.match(a.fail(...changed),/影响|impact/);
  a.j(...changed,'--impact','取消角色，重看首页，保留地区功能');
  assert.match(a.fail(...build),/方向/);
  assert.match(a.read(record),/保留地区功能/);
  a.j(...direction);
  a.j(...preview('ui',['预览图']),'--single','用户明确只看一版');
  a.j(...pick('ui',1));
  a.j(...build);
  const beforeRepeat=a.read('.jiuge/state.json');
  a.j(...preview('ui',['预览图']));
  assert.equal(a.read('.jiuge/state.json'),beforeRepeat);
  assert.match(a.fail(...preview('ui',['另一版'])),/一版/);
  a.write(record,'用户手写的内容');
  const before=a.read('.jiuge/state.json');
  assert.match(a.fail(...task),/档案/);
  assert.equal(a.read(record),'用户手写的内容');
  assert.equal(a.read('.jiuge/state.json'),before);
  fs.unlinkSync(a.file(record));
  a.j('archive');
  assert.match(a.read(record),/预览图/);
});
test('偏好可纠正和删除，仅当前项目当前使用者可见，交接只带项目档案',t=>{
  const a=project(t),b=project(t);
  a.git('init','-q','-b','main');a.init();b.init();
  const prefs=['preference','--person','demo'];
  a.j(...prefs,'--key','style','--value','先讲费用');
  a.j(...prefs,'--key','style','--value','请用买菜打比方');
  assert.deepEqual(a.json(...prefs),{style:'请用买菜打比方'});
  assert.deepEqual(a.json('preference','--person','other'),{});
  assert.deepEqual(b.json(...prefs),{});
  a.j('save','--done','已查项目文件','--next','明确顾客是谁');
  const handoff=a.json('交接');
  assert.ok(handoff.files.includes(record));
  assert.ok(!handoff.files.some(f=>f.includes('.jiuge/local/')));
  const saved=a.json('handoff','--confirm',handoff.digest);
  assert.equal(a.git('show',saved.commit+':'+record),a.read(record).trim());
  for(const text of [a.read(record),a.read('.jiuge/state.json'),a.hook(),a.j('status'),a.j('开工')])
    assert.doesNotMatch(text,/买菜打比方/);
  a.j(...prefs,'--key','style','--forget','yes');
  assert.deepEqual(a.json(...prefs),{});
  a.write('.jiuge/.gitignore','');
  assert.match(a.fail(...prefs,'--key','style','--value','要保留'),/保护|gitignore/);
});
test('检查通过仍需用户亲手试，反馈可以要求修改，过期结果不可当满意',t=>{
  const a=project(t);a.init();
  a.j(...plan.map(x=>x==='both'?'none':x));a.j(...direction);a.j(...build);a.j(...task);
  const ok=['feedback','--result','accepted','--note','顾客亲手试过可以用'];
  assert.match(a.fail(...ok),/检查|试用/);
  a.write('area.test.cjs',"require('node:test')('地区',()=>require('node:assert/strict').equal('云南','云南'));");
  a.j('verify','--check','area','--',process.execPath,'--test','area.test.cjs');
  a.j('finish','--next','请顾客选地区');
  assert.match(a.read(record),/等待.*试用/);
  a.j('release-mode','--set','on');
  assert.match(a.fail('release'),/试用/);
  a.j(...ok);
  assert.equal(a.json('release').published,false);
  assert.match(a.read(record),/顾客亲手试过/);
  a.write('change','x');
  assert.match(a.fail(...ok),/检查|变化/);
  a.j('feedback','--result','changes','--note','顾客找不到入口');
  assert.match(a.read(record),/顾客找不到入口/);
  a.j(...task);
  assert.equal(a.json('status').product.feedback,undefined);
});
test('预览阶段不能冒充正式交付，重新提案后旧任务不能放行',t=>{
  const a=project(t);
  a.init();
  const formal=(message='九哥结论：可以交付')=>JSON.parse(require(path.join(plugin,'hooks/run.cjs')).handle(JSON.stringify({
    cwd:a.root,hook_event_name:'Stop',last_assistant_message:message})));
  a.j('pause','--issue','暂停','--next','等消息');
  assert.deepEqual(formal('先停一下。'),{});
  assert.match(formal('可以正式交付。').systemMessage,/暂停/);
  assert.equal(formal('可以正式交付。').decision,undefined);
  assert.equal(formal().decision,'block');
  a.j('resume','--next','核对方向');
  assert.match(formal('可以正式交付。').systemMessage,/方向/);
  assert.deepEqual(formal('可以交付预览图了。'),{});
  assert.deepEqual(formal('可以交付界面预览了。'),{});
  assert.deepEqual(formal('项目完成了首轮测试。'),{});
  assert.equal(formal().decision,'block');
  assert.match(formal().reason,/方向/);
  a.j(...plan.map(x=>x==='both'?'none':x));a.j(...direction);a.j(...build);a.j(...task);
  assert.match(formal().reason,/检查/);
  assert.doesNotMatch(formal().reason,/亲手试/);
  a.write('ok.test.cjs',"require('node:test')('样例',()=>require('node:assert/strict').ok(true));");
  a.j('verify','--check','area','--',process.execPath,'--test','ok.test.cjs');
  assert.equal(formal().decision,'block');
  assert.doesNotMatch(formal().reason,/亲手试/);
  a.j('finish','--next','试用');
  assert.equal(formal().decision,'block');
  assert.match(formal().reason,/亲手试/);
  assert.deepEqual(formal('测试全部通过。'),{});
  assert.match(formal('整个项目已完成。').systemMessage,/试用/);
  assert.match(formal('已经完成整个项目。').systemMessage,/试用/);
  assert.deepEqual(formal('已经完成整个项目的第一轮测试。'),{});
  assert.equal(formal('可以交付。').decision,undefined);
  assert.match(formal('可以交付。').systemMessage,/试用/);
  for(const msg of ['可以正式交付。','可以直接上线。','已经达到交付标准。']) {
    assert.match(formal(msg).systemMessage,/试用/);
    assert.equal(formal(msg).decision,undefined);
  }
  for(const msg of ['还不能交付。','测试全部通过，还不能交付。','检查已完成。','本项目的单元测试已完成。','项目里的库存页面已做完。'])
    assert.deepEqual(formal(msg),{});
  const tested=a.read('ok.test.cjs');
  a.write('ok.test.cjs',tested+'// 变了');
  assert.match(formal().reason,/变化/);
  assert.doesNotMatch(formal().reason,/亲手试/);
  a.write('ok.test.cjs',tested);
  a.j('feedback','--result','accepted','--note','已试好');
  assert.deepEqual(formal(),{});
  a.j('pause','--issue','有其他安排','--next','等消息');
  assert.equal(formal('九哥结论：整个项目已完成').decision,'block');
  assert.deepEqual(formal('已经暂停，等你说继续。'),{});
  a.j('resume','--next','核对是否有新要求');
  assert.deepEqual(formal(),{});
  a.j(...plan,'--impact','新增页面和角色');
  assert.equal(formal().decision,'block');
  assert.match(formal().reason,/方向/);
  assert.deepEqual(formal('界面预览已经做好了。'),{});
  assert.match(a.fail(...task),/方向/);
});
test('每个安装副本都教助手听懂口误，先给建议，不把示例人物当用户',t=>{
  const a=project(t);a.init();
  const guide=fs.readFileSync(path.join(plugin,'skills/jiuge/SKILL.md'),'utf8');
  for(const text of [guide,a.hook()]) {
    for(const rule of [/语音/,/示例.*名字/,/只问.*一件事/,/逐句/,/五版/,/日常/,/先.*建议/])
      assert.match(text,rule);
  }
});
function approvedProject(t) {
  const a=project(t);a.init();
  a.j(...plan.map(x=>x==='both'?'none':x));a.j(...direction);a.j(...build);a.j(...task);
  a.write('area.test.cjs',"require('node:test')('地区',()=>require('node:assert/strict').equal('云南','云南'));");
  const verify=()=>a.j('verify','--check','area','--',process.execPath,'--test','area.test.cjs');
  const accepted=['feedback','--result','accepted','--note','已试用'];
  const formal=()=>JSON.parse(require(path.join(plugin,'hooks/run.cjs')).handle(JSON.stringify({
    cwd:a.root,hook_event_name:'Stop',last_assistant_message:'九哥结论：可以交付'})));
  verify();a.j('finish','--next','试一试');a.j('release-mode','--set','on');a.j(...accepted);
  assert.deepEqual(formal(),{});
  return {...a,verify,accepted,formal};
}
test('手写档案不能阻止撤回满意反馈，拒绝正式交付和发布',t=>{
  const a=approvedProject(t);
  const edited=a.read(record)+'原稿补充';
  a.write(record,edited);
  assert.match(a.j('feedback','--result','changes','--note','要改地区入口'),/档案/);
  assert.equal(a.read(record),edited);
  assert.equal(a.json('开工').product.feedback.result,'changes');
  assert.equal(a.formal().decision,'block');
  assert.match(a.fail('release'),/反馈|试用/);
  a.j('pause','--issue','暂缓','--next','留待以后');
  a.j('feedback','--result','changes','--note','改为先选商品');
  const paused=a.json('开工');
  assert.equal(paused.paused.issue,'暂缓');
  assert.equal(paused.product.feedback.note,'改为先选商品');
  assert.equal(a.read(record),edited);
});
test('重新检查不能替代按新要求结项和试用',t=>{
  const a=approvedProject(t),s=JSON.parse(a.read('.jiuge/state.json'));
  s.task.accept='新增另一项要求';
  a.write('.jiuge/state.json',JSON.stringify(s));
  a.verify();
  assert.equal(a.formal().decision,'block');
  assert.match(a.fail(...a.accepted),/条件|要求|结项/);
  assert.match(a.fail('release'),/条件|试用|结项/);
});
test('合并记录时换了方案、预览或制作决定，旧的试用结果不再有效',t=>{
  const a=approvedProject(t),stateFile='.jiuge/state.json',original=a.read(stateFile);
  for(const change of [p=>p.plan.needs='改成直接下单',p=>p.ui={options:['新界面'],pick:1},p=>p.build='改了制作范围']) {
    const s=JSON.parse(original);change(s.product);
    a.write(stateFile,JSON.stringify(s));
    const gate=a.json('status').gate;
    assert.equal(gate.ok,false);
    assert.match(gate.reason,/方案/);
    assert.equal(a.formal().decision,'block');
    assert.match(a.fail('release'),/方案/);
  }
  a.write(stateFile,original);
  assert.deepEqual(a.formal(),{});
});
test('记录快满时先留位置给暂停、撤回认可和关闭发布，不能继续交付',t=>{
  const a=approvedProject(t),stateFile='.jiuge/state.json';
  const s=JSON.parse(a.read(stateFile));
  s.history.push({kind:'note',text:''});
  const serialize=()=>JSON.stringify(s,null,2)+'\n';
  const originalDoc=a.read(record);
  s.history.at(-1).text='a'.repeat(1024*1024-32768-64-Buffer.byteLength(serialize()));
  a.write(stateFile,serialize());
  assert.deepEqual(a.formal(),{});
  assert.match(a.fail('save','--done','多写一点'.repeat(50),'--next','明天继续'),/归档|记录/);
  a.j('feedback','--result','changes','--note','重新做'.repeat(200));
  const protectedState=a.read(stateFile);
  assert.match(a.fail('feedback','--result','changes','--note','又要改'.repeat(200)),/归档/);
  assert.equal(a.read(stateFile),protectedState);
  a.j('pause','--issue','等通知','--next','明天继续');
  assert.match(a.fail('pause','--issue','继续暂停','--next','等明天'),/归档/);
  a.j('release-mode','--set','off');
  assert.match(a.fail('release-mode','--set','off'),/归档/);
  const updated=JSON.parse(a.read(stateFile));
  assert.equal(updated.product.feedback.result,'changes');
  assert.equal(updated.paused.issue,'等通知');
  assert.equal(updated.releaseEnabled,false);
  assert.equal(updated.history[s.history.length-1].text,s.history.at(-1).text);
  s.history.at(-1).text+='x'.repeat(32768);
  a.write(stateFile,serialize());
  assert.equal(a.formal().decision,'block');
  assert.match(a.fail('release'),/归档|记录/);
  const guide=fs.readFileSync(path.join(plugin,'skills/jiuge/references/product.md'),'utf8');
  const recovery=guide.replaceAll('\r\n','\n').split('```js\n')[1].split('```')[0];
  for(const length of [21,3]) {
  const original=JSON.parse(serialize());
  original.history.push(...Array.from({length},()=>({kind:'note'})));
  a.write(record,originalDoc);
  a.write(stateFile,JSON.stringify(original));
  const saved=spawnSync(process.execPath,['-',path.dirname(cli)],{input:recovery,encoding:'utf8',cwd:a.root,
    env:a.env,windowsHide:true,timeout:20000});
  assert.equal(saved.status,0,saved.stderr);
  assert.match(saved.stdout.trim(),/^history-[0-9a-f]{64}\.json$/);
  assert.deepEqual(JSON.parse(a.read('.jiuge/local/'+saved.stdout.trim())),original);
  assert.deepEqual(a.formal(),{});
  a.j('save','--done','已保留历史','--next','继续');
  assert.equal(a.json('开工').next,'继续');
  }
});
test('用户补过档案也能暂停并关闭发布，保留手写原文',t=>{
  const a=project(t);a.git('init','-q','-b','main');a.init();
  a.j('release-mode','--set','on');
  const edited=a.read(record)+'\n待补的内容';
  a.write(record,edited);
  assert.match(a.j('pause','--issue','暂缓','--next','等通知'),/档案/);
  assert.equal(a.json('开工').paused.issue,'暂缓');
  assert.match(a.j('release-mode','--set','off'),/档案/);
  assert.equal(a.json('开工').releaseEnabled,false);
  assert.match(a.fail('archive'),/档案/);
  assert.equal(a.read(record),edited);
  a.write('src.js','现场代码');
  assert.match(a.fail('交接'),/档案/);
  const draft=a.json('交接','--draft','yes');
  assert.equal(draft.gate.ok,false);
  assert.ok(draft.excluded.includes(record));
  assert.match(draft.warnings.join(' '),/档案/);
  const saved=a.json('交接','--draft','yes','--confirm',draft.digest);
  assert.equal(a.git('show',saved.commit+':src.js'),'现场代码');
  assert.equal(JSON.parse(a.git('show',saved.commit+':.jiuge/state.json')).paused.issue,'暂缓');
  assert.equal(a.read(record),edited);
  assert.match(a.json('开工').archiveWarning,/档案/);
  const oversized='稿'.repeat(1400000);
  a.write(record,oversized);
  assert.match(a.fail('交接'),/档案/);
  const overflow=a.json('交接','--draft','yes');
  assert.ok(overflow.excluded.includes(record));
  assert.ok(overflow.files.includes('src.js'));
  assert.equal(overflow.gate.ok,false);
  assert.equal(a.read(record),oversized);
});
test('试验使用独立设置，预览只接受名称和项目内位置，交接不带私人路径',t=>{
  const a=project(t);a.init();a.j(...plan);a.j(...direction);
  const old=a.read('.jiuge/state.json'),doc=a.read(record);
  for(const invalid of ['C:\\示例\\私人.png','/other/home.png','\\\\share\\pic','..\\上层.png',
    '设计/../../别处.png','file:///preview.png','~/私人.png','.jiuge/local/私有.png']) {
    assert.match(a.fail(...preview('ui',['按地区逛',invalid])),/项目内/);
  }
  assert.equal(a.read('.jiuge/state.json'),old);
  assert.equal(a.read(record),doc);
  assert.ok(fs.statSync(a.home).isDirectory());
  assert.equal(path.dirname(a.home),path.dirname(a.root));
  assert.notEqual(a.home,a.root);
  assert.notEqual(a.home,process.env.CODEX_HOME);
  fs.symlinkSync(a.home,a.file('外部'),process.platform==='win32'?'junction':'dir');
  assert.match(a.fail(...preview('ui',['按地区逛','外部/示例.png'])),/项目内/);
  assert.match(a.fail(...preview('ui',['按地区逛','设计/页面.html'])),/找不到/);
  assert.match(a.fail(...preview('ui',['按地区逛','丢图.png'])),/找不到/);
  fs.mkdirSync(a.file('设计'));a.write('设计/版本二.png','版本二');
  a.j(...preview('ui',['按地区逛','设计\\版本二.png']));
  assert.deepEqual(a.json('开工').product.ui.options,['按地区逛','设计/版本二.png']);
  fs.mkdirSync(a.file('设计/.git'));
  assert.match(a.fail(...preview('ui',['另一个','设计/版本二.png'])),/独立仓库/);
  assert.match(a.fail(...preview('ip',['形象','角色']),'--assets','["设计/版本二.png"]'),/独立仓库/);
  assert.match(a.json('开工').previewWarning,/预览/);
});
test('档案写不进去时没有半份决定，重试可恢复，暂停照常生效',t=>{
  const a=project(t);a.init();
  const ws=require(path.join(path.dirname(cli),'workspace.cjs'));
  const product=require(path.join(path.dirname(cli),'product.cjs'));
  const prev=a.read(record),before=ws.state(a.root);
  const write=(kind)=>ws.lock(a.root,()=>{
    const s=ws.state(a.root);
    s.next='存档测试';
    if(kind==='pause') s.paused={issue:'暂缓'};
    s.history.push({kind,at:new Date().toISOString(),next:s.next});
    return product.persist(a.root,s,kind==='pause');
  });
  const rename=fs.renameSync;
  const mock=t.mock.method(fs,'renameSync',(src,dst)=>{
    if([src,dst].some(f=>path.resolve(f)===path.resolve(a.file(record)))) throw Error('文件占用');
    return rename(src,dst);
  });
  assert.throws(()=>write('save'),/占用|档案/);
  assert.deepEqual(ws.state(a.root),before);
  assert.equal(a.read(record),prev);
  assert.match(write('pause'),/档案/);
  assert.equal(ws.state(a.root).paused.issue,'暂缓');
  mock.mock.restore();
  a.j('archive');
  assert.match(a.read(record),/暂缓/);
  a.j('resume','--next','恢复');
  assert.match(a.read(record),/恢复/);
});
test('档案被占用读不出来时也能暂停，解除后能继续，仍然保留手写修改',t=>{
  const a=project(t);a.init();
  const ws=require(path.join(path.dirname(cli),'workspace.cjs'));
  const product=require(path.join(path.dirname(cli),'product.cjs'));
  const original=a.read(record),read=fs.readFileSync;
  const mock=t.mock.method(fs,'readFileSync',(src,...args)=>{
    if(path.resolve(src)===path.resolve(a.file(record))) throw Error('无法读取');
    return read(src,...args);
  });
  for(const kind of ['pause','release-mode','pause']) {
    const s=ws.state(a.root);
    if(kind==='pause') s.paused={issue:'等客户回复'};
    else s.releaseEnabled=false;
    s.history.push({kind,at:new Date().toISOString(),issue:s.paused.issue});
    assert.match(ws.lock(a.root,()=>product.persist(a.root,s,true)),/档案/);
  }
  mock.mock.restore();
  assert.equal(a.read(record),original);
  a.write(record,original+'我的补充');
  assert.match(a.fail('archive'),/档案/);
  assert.equal(a.read(record),original+'我的补充');
  a.write(record,original);
  a.j('archive');
  assert.match(a.read(record),/等客户回复/);
  a.j('resume','--next','继续');
  assert.equal(a.json('开工').paused,null);
});
test('补档时再次中断，进度写入前和写入后的状态都能恢复',t=>{
  const a=project(t);a.init();
  const ws=require(path.join(path.dirname(cli),'workspace.cjs'));
  const product=require(path.join(path.dirname(cli),'product.cjs'));
  const receipt='.jiuge/local/archive-write.json',original=a.read(record);
  const s=ws.state(a.root);
  s.paused={issue:'先等一等'};
  const mock=t.mock.method(ws,'atomicText',()=>{throw Error('档案被占用');});
  assert.match(ws.lock(a.root,()=>product.persist(a.root,s,true)),/档案/);
  mock.mock.restore();
  const oldState=a.read('.jiuge/state.json');
  s.next='等确认后继续';
  let staged;
  const stop=t.mock.method(ws,'writeState',()=>{
    staged=a.read(receipt);
    throw Error('模拟中断');
  });
  assert.throws(()=>ws.lock(a.root,()=>product.persist(a.root,s)),/模拟中断/);
  stop.mock.restore();
  for(const state of [oldState,JSON.stringify(s)]) {
    a.write('.jiuge/state.json',state);
    a.write(record,original);
    a.write(receipt,staged);
    a.j('archive');
    assert.equal(product.checkArchive(a.root,ws.state(a.root)),true);
    assert.match(a.read(record),/先等一等/);
  }
});
test('同名预览换了内容，不能沿用原来的选择和制作许可',t=>{
  const a=project(t);a.init();
  a.j(...plan.map(x=>x==='both'?'ui':x));a.j(...direction);
  const options=preview('ui',['画面.png','第二种']);
  a.write('画面.png','原图');
  a.j(...options);a.j(...pick('ui',1));a.j(...build);
  a.j(...options);
  assert.ok(a.json('开工').product.build);
  a.write('画面.png','换了内容');
  assert.match(a.fail(...task),/预览/);
  assert.match(a.fail(...pick('ui',1)),/预览/);
  a.j(...options);
  assert.equal(a.json('开工').product.ui.pick,undefined);
  a.j(...pick('ui',1));a.j(...build);a.j(...task);
  a.write('画面.png','又换了内容');
  assert.match(a.json('status').gate.reason,/预览/);
});
test('写入新档案过程中用户刚存的原稿不能被覆盖',t=>{
  const a=project(t);a.init();
  const ws=require(path.join(path.dirname(cli),'workspace.cjs'));
  const product=require(path.join(path.dirname(cli),'product.cjs'));
  const before=a.read('.jiuge/state.json'),s=ws.state(a.root);
  s.next='新进度';
  const write=fs.writeFileSync;
  const mock=t.mock.method(fs,'writeFileSync',(file,...args)=>{
    const result=write(file,...args);
    if(path.basename(file).startsWith('项目档案.md.')) write(a.file(record),'刚写的原稿');
    return result;
  });
  assert.throws(()=>ws.lock(a.root,()=>product.persist(a.root,s)),/档案/);
  mock.mock.restore();
  assert.equal(a.read(record),'刚写的原稿');
  assert.equal(a.read('.jiuge/state.json'),before);
});
test('同图不能冒充两版，交接核对文件内容和清单，不带走被排除的预览',t=>{
  const a=project(t);a.git('init','-q','-b','main');a.init();a.j(...plan);a.j(...direction);
  a.write('一.png','图片甲');a.write('二.png','图片甲');
  const show=preview('ui',['一.png','二.png']);
  assert.match(a.fail(...show),/重复|相同/);
  a.write('二.png','图片乙');a.j(...show);a.j(...pick('ui',1));
  a.write('.gitignore','一.png\n');
  assert.match(a.fail('交接'),/预览/);
  a.write('.gitignore','');
  assert.match(a.fail('交接','--exclude','二.png'),/预览/);
  a.write('一.png','替换');
  assert.match(a.fail('交接'),/预览/);
  const draft=a.json('交接','--draft','yes');
  assert.equal(draft.gate.ok,false);
  assert.match(draft.warnings.join(' '),/预览.*确认/);
  const copy=a.json('交接','--draft','yes','--confirm',draft.digest);
  assert.equal(a.git('show',copy.commit+':一.png'),'替换');
  assert.match(a.json('开工').previewWarning,/预览/);
  assert.match(a.fail(...pick('ui',1)),/预览/);
  a.write('一.png','图片甲');
  const handoff=a.json('交接');
  for(const name of ['一.png','二.png']) assert.ok(handoff.files.includes(name));
  const commit=a.json('交接','--confirm',handoff.digest).commit;
  assert.equal(a.git('show',commit+':一.png'),'图片甲');
});
test('页面只换行仍可接续，原来的文字名称后来成为文件要重看',t=>{
  const a=project(t);a.git('init','-q','-b','main');a.init();a.j(...plan);a.j(...direction);
  const show=[...preview('ui',['页面.html','手绘']),'--assets','[]'];
  a.write('页面.html','首页\n看好物\n');a.j(...show);a.j(...pick('ui',1));
  a.write('页面.html','首页\r\n看好物\r\n');a.j(...show);
  assert.equal(a.json('开工').product.ui.pick,1);
  assert.ok(a.json('交接').files.includes('页面.html'));
  a.write('手绘','实际文件');
  assert.match(a.fail('交接'),/预览/);
  a.j(...show);assert.equal(a.json('开工').product.ui.pick,undefined);
});
test('只取消角色时允许明确保留原界面，仍须确认新方向和制作，图变了不能保留',t=>{
  const a=project(t);a.init();a.j(...plan);a.j(...direction);
  a.write('首页.png','初稿');
  a.j(...preview('ui',['首页.png','手绘']));a.j(...pick('ui',1));
  a.j(...preview('ip',['问路','送礼']));a.j(...pick('ip',1));a.j(...build);
  const update=[...plan.map(x=>x==='both'?'ui':x),'--impact','去掉角色，界面不变','--keep','ui'];
  a.j(...update);
  const p=a.json('开工').product;
  assert.equal(p.ui.pick,1);assert.ok(!p.ip && !p.build && !p.direction);
  a.j(...direction);a.j(...build);
  a.write('首页.png','换图');
  assert.match(a.fail(...plan,'--impact','加回角色','--keep','ui'),/预览/);
});
test('试用与结项都要对应当时文件的运行权限',t=>{
  const a=approvedProject(t),filename='.jiuge/state.json',s=JSON.parse(a.read(filename));
  const finish=s.history.findLast(e=>e.kind==='finish'),proof=JSON.parse(a.read('.jiuge/local/proof.json'));
  assert.equal(finish.localModes,proof.localModes);
  assert.equal(s.product.feedback.localModes,proof.localModes);
  s.product.feedback.localModes='过期';
  a.write(filename,JSON.stringify(s));
  assert.equal(a.formal().decision,'block');
  s.product.feedback.localModes=proof.localModes;finish.localModes='过期';
  a.write(filename,JSON.stringify(s));
  assert.equal(a.formal().decision,'block');
  assert.match(a.fail('release'),/文件|权限|结项/);
  finish.platform=process.platform==='win32'?'linux':'win32';
  s.product.feedback.localModes='旧系统';
  s.history.findLast(e=>e.kind==='feedback').feedback.localModes='旧系统';
  a.write(filename,JSON.stringify(s));
  a.verify();
  assert.equal(a.formal().decision,'block');
  assert.match(a.fail('release'),/试用/);
  a.j(...a.accepted);
  assert.deepEqual(a.formal(),{});
  assert.equal(a.json('release').published,false);
});
test('能点的预览要登记配套文件，名字拼错或操作变动都要重新核对',t=>{
  const a=project(t);a.git('init','-q','-b','main');a.init();
  a.j(...plan.map(x=>x==='both'?'ui':x));a.j(...direction);
  a.write('Index.html','<script src="app.js"></script>');a.write('app.js','1');
  const entry=preview('ui',['Index.html','手绘']),show=[...entry,'--assets','["app.js"]'];
  assert.match(a.fail(...entry),/配套/);
  assert.match(a.fail(...entry,'--assets','["找不到.js"]'),/配套/);
  if(fs.existsSync(a.file('index.html')))
    assert.match(a.fail(...preview('ui',['index.html','手绘']),'--assets','["app.js"]'),/大小写/);
  a.j(...show);a.j(...pick('ui',1));a.j(...build);
  assert.match(a.fail('交接','--exclude','app.js'),/预览/);
  assert.ok(a.json('交接').files.includes('app.js'));
  a.write('app.js','2');
  assert.match(a.fail(...task),/预览/);
  assert.match(a.fail('交接'),/预览/);
  a.j(...show);assert.equal(a.json('开工').product.ui.pick,undefined);
});
test('改到一半的预览可以带提醒交接，忽略的配图也必须和受测版一致',t=>{
  const a=project(t);a.git('init','-q','-b','main');a.init();
  a.j(...plan.map(x=>x==='both'?'ui':x));a.j(...direction);
  a.write('页面.html','首页');a.write('地区.png','原图');a.write('.gitignore','地区.png\n');
  a.j(...preview('ui',['页面.html','另一个']),'--assets','["地区.png"]');a.j(...pick('ui',1));a.j(...build);a.j(...task);
  a.write('t.cjs',"require('node:test')('示例',()=>{});");
  const verify=['verify','--check','area','--',process.execPath,'--test','t.cjs'];
  a.j(...verify);a.write('地区.png','换图');
  assert.match(a.fail(...verify),/预览/);
  a.write('地区.png','原图');
  assert.match(a.fail('finish','--next','试用'),/未通过|没做完|检查/);
  a.write('页面.html','改到一半');
  a.j('pause','--issue','待讨论','--next','核对预览');
  const planNow=a.json('交接');
  assert.ok(planNow.files.includes('页面.html') && !planNow.files.includes('地区.png'));
  assert.match(planNow.warnings.join(' '),/预览.*确认/);
  const saved=a.json('交接','--confirm',planNow.digest);
  assert.equal(a.git('show',saved.commit+':页面.html'),'改到一半');
  assert.match(a.json('开工').previewWarning,/预览/);
});
test('整组网页资源清单可以超过普通备注长度，文本换行不会把预览作废',t=>{
  const a=project(t);a.init();a.j(...plan);a.j(...direction);
  const files=Array.from({length:26},(_,i)=>'演示用的省份地区样例图片和描述文件第'+i+'张示意图.png');
  files.push('演示.mjs');assert.ok(JSON.stringify(files).length>600);
  for(const f of files) a.write(f,f+'\n');
  a.write('可点.xhtml','页面\n');
  a.j(...preview('ui',['可点.xhtml','手绘']),'--assets',JSON.stringify(files));
  a.write('可点.xhtml','页面\r\n');a.write('演示.mjs','演示.mjs\r\n');
  a.j(...pick('ui',1));assert.equal(a.json('开工').product.ui.pick,1);
  assert.match(a.fail('save','--done','记'.repeat(601),'--next','等通知'),/600/);
});
test('整组预览含配套文件先核对总容量，超限不读取内容',t=>{
  const a=project(t);a.init();a.j(...plan);a.j(...direction);
  const product=require(path.join(path.dirname(cli),'product.cjs'));
  const ws=require(path.join(path.dirname(cli),'workspace.cjs'));
  const files=['a.png','b.png','c.png','d.png','e.png'];
  for(const file of files) a.write(file,file);
  const args={kind:'ui',options:JSON.stringify(files.slice(0,2)),assets:JSON.stringify(files.slice(2))};
  const state=ws.state(a.root),stat=fs.lstatSync,read=fs.readFileSync;
  let reads=0;
  t.mock.method(fs,'lstatSync',(file,...opts)=>{
    const data=stat(file,...opts);
    if(files.includes(path.basename(file))) data.size=30*1024*1024;
    return data;
  });
  t.mock.method(fs,'readFileSync',(file,...opts)=>{
    if(files.includes(path.basename(file))) reads++;
    return read(file,...opts);
  });
  assert.throws(()=>product.record(state,(k,d)=>args[k]??d,{kind:'preview'},a.root),/容量/);
  assert.equal(reads,0);
  const resources=files.slice(2).map(name=>({name,digest:ws.sha(name)}));
  const group=label=>({options:[label],digests:[null],assets:resources.map(e=>({...e}))});
  const p={plan:{visual:'both'},ui:group('首页'),ip:group('向导')};
  product.checkPreviews(a.root,p);
  assert.equal(reads,3);
  p.ip.assets[0].digest='另一版';
  assert.throws(()=>product.checkPreviews(a.root,p),/预览/);
  assert.equal(reads,3);
});
test('入口相同的页面按每版配套内容区分，共用资源只核对一次',t=>{
  const a=project(t);a.init();a.j(...plan);a.j(...direction);
  for(const dir of ['截图甲','截图乙']) {
    fs.mkdirSync(a.file(dir));
    a.write(dir+'/index.html','<script src="script.js"></script>');
    a.write(dir+'/script.js','显示首页');
  }
  a.write('共同.png','共同内容');
  const show=[...preview('ui',['截图甲/index.html','截图乙/index.html']),'--assets',
    JSON.stringify([['共同.png','截图甲/script.js'],['共同.png','截图乙/script.js']])];
  assert.match(a.fail(...show),/相同/);
  a.write('截图乙/script.js','显示地区列表');
  a.j(...show);a.j(...pick('ui',2));
  assert.equal(a.json('开工').product.ui.assets.length,3);
  a.write('截图乙/script.js','改版');
  assert.match(a.fail(...pick('ui',1)),/预览/);
  for(const dir of ['截图甲','截图乙']) {
    a.write(dir+'/index.html','<script src="script.js"></script><script src="click.js"></script>');
    a.write(dir+'/script.js','开场');a.write(dir+'/click.js','切换地区');
  }
  const grouped=[...show.slice(0,-1),JSON.stringify([['截图甲/click.js','截图甲/script.js'],['截图乙/script.js','截图乙/click.js']])];
  assert.match(a.fail(...grouped),/相同/);
  a.write('截图乙/script.js','切换地区');a.write('截图乙/click.js','开场');
  a.j(...grouped);
  assert.equal(a.json('开工').product.ui.pick,undefined);
});
test('预览读取的数据按原样核对，数据行格式改变也要重新展示',t=>{
  const a=project(t);a.init();a.j(...plan);a.j(...direction);
  a.write('数据.txt','一\r\n二');a.write('页面.html','样例');
  a.j(...preview('ui',['页面.html','手绘']),'--assets','["数据.txt"]');
  a.write('数据.txt','一\n二');
  assert.match(a.fail(...pick('ui',1)),/预览/);
});
test('用户一直开着旧档案，稍后写下的内容仍能从本机原稿取回',t=>{
  const a=project(t);a.init();
  const old=fs.openSync(a.file(record),'a');
  try {
    a.j('save','--done','完成沟通','--next','查看草稿');
    fs.writeSync(old,'原来窗口里补充的一句');
  } finally { fs.closeSync(old); }
  assert.ok(fs.readdirSync(a.file('.jiuge/local')).some(name=>name.endsWith('.original') &&
    a.read('.jiuge/local/'+name).includes('原来窗口里补充的一句')));
  assert.match(a.read(record),/查看草稿/);
});
test('本机目录没有保护时不写档案备份，暂停仍然生效',t=>{
  const a=project(t);a.init();
  a.write('.jiuge/.gitignore','');
  const backups=()=>fs.readdirSync(a.file('.jiuge/local')).filter(n=>n.endsWith('.original'));
  const old=backups();
  assert.match(a.fail('save','--done','内容','--next','查看'),/保护|gitignore/);
  a.j('pause','--issue','等回复','--next','待处理');
  assert.equal(a.json('开工').paused.issue,'等回复');
  assert.deepEqual(backups(),old);
  a.write('.jiuge/.gitignore','/local/\n/*.tmp\n');
  a.j('archive');
  assert.match(a.read(record),/等回复/);
});
test('网页要求按原样加载的文件换行改变也需要重新确认',t=>{
  const a=project(t);a.git('init','-q','-b','main');a.init();a.j(...plan);a.j(...direction);
  a.write('页面.html','<script integrity="sha256-样例" src="app.js"></script>');
  a.write('app.js','执行\n');
  const show=[...preview('ui',['页面.html','手绘']),'--assets','["app.js"]'];
  a.j(...show);a.j(...pick('ui',1));
  a.write('app.js','执行\r\n');
  assert.match(a.fail(...pick('ui',1)),/预览/);
  assert.match(a.fail('交接'),/预览/);
  a.j(...show);assert.equal(a.json('开工').product.ui.pick,undefined);
});
