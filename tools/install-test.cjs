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
const env={...process.env,CODEX_HOME:home};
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
// Exercise Git snapshots offline. Only this subprocess tree gets the URL rewrite.
function gitUpgrade(codex) {
  const origin=path.join(tmp,'临时 Git 市场');
  const url='https://example.invalid/jiuge.git';
  const key='url.'+require('node:url').pathToFileURL(origin).href+'.insteadOf';
  Object.assign(env,{GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:key,GIT_CONFIG_VALUE_0:url,
    GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'});
  for(const name of ['.agents/plugins','plugins/jiuge']) {
    fs.cpSync(path.join(repo,name),path.join(origin,name),{recursive:true});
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
  const tool=path.join(plugin,'skills/jiuge/scripts/jiuge.cjs');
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
  assert.equal(run('Stop',{last_assistant_message:'已完成'}).decision,'block');
  console.log('已按安装包清单独立执行两个钩子，未更改信任设置');
  await rpcProbe();
}
main().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
});
