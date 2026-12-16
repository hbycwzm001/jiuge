'use strict';
const {spawnSync,spawn}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const assert=require('node:assert/strict');
const readline=require('node:readline');
const repo=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'jiuge-smoke-'));
const home=path.join(tmp,'隔离 配置');
const project=path.join(tmp,'独立 项目');
fs.mkdirSync(home);
fs.mkdirSync(project);
const clean=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
const env={...clean,CODEX_HOME:home,GIT_CONFIG_GLOBAL:path.join(tmp,'empty'),
  XDG_CONFIG_HOME:path.join(tmp,'xdg'),GIT_ATTR_NOSYSTEM:'1',
  GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'};
const options={env,cwd:project,windowsHide:true,timeout:20000,encoding:'utf8'};
const id='jiuge@jiuge-local';
const version=require('../package.json').version;
function execute(exe,args,more={}) {
  const r=spawnSync(exe,args,{...options,...more});
  if(r.status!==0) throw Error(exe+' '+(r.error?.message||r.stderr||r.status));
  return r.stdout.trim();
}
function rpcProbe() {
  const child=spawn('codex',['app-server'],{cwd:project,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  const lines=readline.createInterface({input:child.stdout});
  const waiting=new Map();
  let seq=0;
  lines.on('line',line=>{
    const data=JSON.parse(line);
    if(!waiting.has(data.id))return;
    const [ok,err]=waiting.get(data.id);
    waiting.delete(data.id);
    if(data.error)err(Error(data.error.message)); else ok(data.result);
  });
  const send=body=>child.stdin.write(JSON.stringify(body)+'\n');
  const call=(method,params)=>new Promise((resolve,reject)=>{
    const id=++seq;
    waiting.set(id,[resolve,reject]);
    send({method,id,params});
  });
  return (async()=>{
    const timer=setTimeout(()=>{for(const [,reject] of waiting.values())reject(Error('Codex 发现检查超时'));child.kill();},15000);
    try {
      await call('initialize',{clientInfo:{name:'jiuge_check',title:'Jiuge Check',version},capabilities:{experimentalApi:true}});
      send({method:'initialized'});
      const skills=await call('skills/list',{cwds:[project],forceReload:true});
      const hooks=await call('hooks/list',{cwds:[project]});
      const found=skills.data[0].skills.find(s=>s.name==='jiuge' || s.name.endsWith(':jiuge'));
      const selected=hooks.data[0].hooks.filter(h=>h.pluginId===id);
      console.log('技能发现',found?.name,found?.enabled,'钩子发现',selected.map(h=>[h.eventName,h.trustStatus]));
      if(!found)console.log(skills.data[0].errors);
      if(selected.length!==2)console.log(hooks.data[0].warnings,hooks.data[0].errors);
      assert.ok(found?.enabled);
      assert.deepEqual(selected.map(h=>h.eventName).sort(),['sessionStart','stop']);
    } finally {
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
    }
  })();
}
// Copy each file separately for Windows hosts using Node 24.14.1.
function copyPackage(source,destination) {
  if(!fs.lstatSync(source).isDirectory()) throw Error('安装样例需使用普通目录 '+source);
  fs.mkdirSync(destination,{recursive:true});
  for(const entry of fs.readdirSync(source,{withFileTypes:true})) {
    const from=path.join(source,entry.name),to=path.join(destination,entry.name);
    if(entry.isDirectory()) copyPackage(from,to);
    else if(entry.isFile()) fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
    else throw Error('安装样例含非普通文件 '+from);
  }
}
// Exercise Git snapshots offline. Only this subprocess tree gets the URL rewrite.
function gitUpgrade(codex) {
  const origin=path.join(tmp,'临时 Git 市场');
  const url='https://example.invalid/jiuge.git';
  const key='url.'+require('node:url').pathToFileURL(origin).href+'.insteadOf';
  Object.assign(env,{GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:key,GIT_CONFIG_VALUE_0:url,
    GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'});
  for(const name of ['.agents/plugins','plugins/jiuge']) {
    copyPackage(path.join(repo,name),path.join(origin,name));
  }
  const git=(...args)=>execute('git',['-C',origin,'-c','core.hooksPath='+path.join(tmp,'no-hooks'),
    '-c','user.name=Fixture','-c','user.email=fixture@localhost','-c','commit.gpgSign=false',...args]);
  const manifest=path.join(origin,'plugins/jiuge/.codex-plugin/plugin.json');
  const source=fs.readFileSync(manifest,'utf8');
  assert.equal(JSON.parse(source).version,version);
  const commit=()=>{git('add','.');git('commit','-qm','isolated test');};
  git('init','-q','-b','main');
  fs.writeFileSync(manifest,JSON.stringify({...JSON.parse(source),version:'0.0.1'}));
  commit();
  assert.equal(codex('marketplace','add',url).marketplaceName,'jiuge-local');
  const prior=codex('add',id);
  assert.equal(prior.version,'0.0.1');
  assert.ok(prior.installedPath.startsWith(home+path.sep));
  fs.writeFileSync(manifest,source);
  commit();
  const upgrade=codex('marketplace','upgrade','jiuge-local');
  assert.deepEqual(upgrade.errors,[]);
  const list=codex('list','--marketplace','jiuge-local');
  const found=list.installed.find(p=>p.pluginId===id && p.enabled);
  assert.equal(found.marketplaceSource.sourceType,'git');
  assert.equal(found.version,version);
  const installedPath=path.join(path.dirname(prior.installedPath),version);
  assert.equal(JSON.parse(fs.readFileSync(path.join(installedPath,'.codex-plugin/plugin.json'))).version,version);
  console.log('Git 隔离安装与升级',prior.version,'→',version);
  return {installedPath,pluginId:found.pluginId,version};
}
async function main() {
  const codex=(...args)=>JSON.parse(execute('codex',['plugin',...args,'--json']));
  console.log(execute('codex',['--version']));
  let install;
  if(process.argv.includes('--git')) install=gitUpgrade(codex);
  else {
    assert.equal(codex('marketplace','add',repo).marketplaceName,'jiuge-local');
    install=codex('add',id);
  }
  assert.equal(install.version,version);
  assert.equal(install.pluginId,id);
  assert.ok(path.resolve(install.installedPath).startsWith(home+path.sep));
  assert.ok(codex('list','--marketplace','jiuge-local').installed.some(x=>x.enabled && x.pluginId===id));
  console.log('本地市场隔离安装',id,install.version);
  const plugin=install.installedPath;
  const manifest=JSON.parse(fs.readFileSync(path.join(plugin,'.codex-plugin/plugin.json'),'utf8'));
  assert.equal(manifest.interface.displayName,'Giuge');
  assert.equal(manifest.interface.logo,'./skills/jiuge/assets/giuge.png');
  assert.equal(manifest.interface.composerIcon,manifest.interface.logo);
  const logo=fs.readFileSync(path.join(plugin,manifest.interface.logo));
  assert.deepEqual(logo,fs.readFileSync(path.join(repo,'plugins/jiuge',manifest.interface.logo)));
  assert.equal(logo.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const size=logo.readUInt32BE(16);
  assert.ok(size>=48 && size<=4096 && logo.length<=5*1024*1024);
  assert.equal(logo.readUInt32BE(20),size);
  const skill=fs.readFileSync(path.join(plugin,'skills/jiuge/agents/openai.yaml'),'utf8');
  assert.match(skill,/display_name: "Giuge"/);
  for(const key of ['icon_small','icon_large']) assert.ok(skill.includes(key+': "./assets/giuge.png"'));
  assert.equal(require('../plugins/jiuge/.claude-plugin/plugin.json').version,version);
  console.log('Giuge 名称和图标与安装前一致');
  const tool=path.join(plugin,'skills/jiuge/scripts/jiuge.cjs');
  const sample=path.join(tmp,'新产品');
  fs.mkdirSync(sample);
  const product=(...args)=>execute(process.execPath,[tool,...args],{cwd:sample});
  product('init','--goal','挑礼物','--product','yes');
  assert.throws(()=>product('task','--title','制作','--checks','demo','--accept','可选地区'),/方向/);
  assert.match(fs.readFileSync(path.join(sample,'.jiuge','项目档案.md'),'utf8'),/挑礼物/);
  assert.ok(fs.existsSync(path.join(plugin,'skills/jiuge/references/product.md')));
  console.log('安装后可建档，方向没确认时不会进入制作');
  execute(process.execPath,[tool,'init','--goal','开发一款门店小程序','--next','明确验收样例']);
  execute(process.execPath,[tool,'task','--title','核对首版','--accept','样例','--checks','demo','--next','明确验收样例']);
  const config=JSON.parse(fs.readFileSync(path.join(plugin,'hooks/hooks.json'),'utf8'));
  function run(name,props={}) {
    const command=config.hooks[name][0].hooks[0].command;
    const input=JSON.stringify({hook_event_name:name,cwd:project,...props});
    const invoke=process.platform==='win32'?['powershell.exe',['-NoProfile','-NonInteractive','-Command',command]]:['sh',['-c',command]];
    return JSON.parse(execute(...invoke,{input,env:{...env,PLUGIN_ROOT:plugin}}));
  }
  assert.match(run('SessionStart',{source:'compact'}).hookSpecificOutput.additionalContext,/明确验收样例/);
  assert.match(run('SessionStart',{source:'resume'}).hookSpecificOutput.additionalContext,/日常说法/);
  const notice=run('Stop',{last_assistant_message:'已完成'});
  assert.deepEqual(Object.keys(notice),['systemMessage']);
  const expectedNotice='这份还得再查一下，现在还不能确定能不能用。';
  assert.equal(notice.systemMessage,expectedNotice);
  for(const msg of ['整个项目已完成。','可以交付了。']) {
    const result=run('Stop',{last_assistant_message:msg});
    assert.deepEqual(Object.keys(result),['systemMessage']);
    assert.equal(result.systemMessage,expectedNotice);
  }
  for(const line of ['九哥结论：整个项目已完成','九哥结论：可以交付']) {
    assert.ok(run('SessionStart',{source:'startup'}).hookSpecificOutput.additionalContext.includes(line));
    assert.equal(run('Stop',{last_assistant_message:line}).decision,'block');
  }
  console.log('已按安装包清单独立执行两个钩子，未更改信任设置');
  await rpcProbe();
  const j=(...args)=>execute(process.execPath,[tool,...args]);
  const remote=path.join(tmp,'隔离交接.git');
  const git=(...args)=>execute('git',['-c','core.hooksPath='+path.join(tmp,'no-hooks'),...args]);
  git('init','--bare','-q','-b','main',remote);
  git('init','-q','-b','main');
  git('remote','add','origin',remote);
  const file='首版.test.cjs';
  fs.writeFileSync(path.join(project,file),"require('node:test')('库存扣减',()=>require('node:assert/strict').equal(10-3,7))");
  const plan=JSON.parse(j('交接'));
  const saved=JSON.parse(j('交接','--confirm',plan.digest));
  const synced=JSON.parse(j('交接','--sync',saved.branch,'--private',remote,'--confirm',plan.digest));
  assert.equal(synced.synced,true);
  const start=JSON.parse(j('开工','--remote',remote));
  assert.equal(start.remote.handoffs[0].commit,saved.commit);
  assert.equal(start.releaseEnabled,false);
  assert.equal(git('show',saved.commit+':'+file),fs.readFileSync(path.join(project,file),'utf8'));
  j('verify','--check','demo','--',process.execPath,'--test',file);
  j('finish','--next','待业务验收');
  assert.throws(()=>j('发布','--',file),/未启用/);
  j('release-mode','--set','on');
  const release=JSON.parse(j('发布','--',file));
  assert.equal(release.published,false);
  assert.deepEqual(fs.readdirSync(release.directory),[file]);
  console.log('安装后开工、交接到临时 Git 仓库和发布文件导出通过，未对外发布');
}
main().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
});
