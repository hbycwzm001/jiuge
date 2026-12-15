'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const tool=path.resolve(__dirname,'../plugins/jiuge/skills/jiuge/scripts/jiuge.cjs');

// Only the untouched initial commit is reusable. Copy both repositories
// before any test changes them, with no shared worktree, index or refs.
let seed;
after(()=>{if(seed) fs.rmSync(seed,{recursive:true,force:true,maxRetries:3});});

// Node 24.14.1 on Windows can fail when copying Chinese paths as a tree.
function copyFixture(source,destination) {
  fs.mkdirSync(destination,{recursive:true});
  for(const entry of fs.readdirSync(source,{withFileTypes:true})) {
    const from=path.join(source,entry.name),to=path.join(destination,entry.name);
    if(entry.isDirectory()) copyFixture(from,to);
    else if(entry.isFile()) fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
    else throw Error('测试样例含非普通文件 '+from);
  }
}

function fixture(t,inherited=process.env) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'jiuge-workflow-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const root=path.join(base,'电脑 A'), remote=path.join(base,'私库.git'), other=path.join(base,'电脑 B');
  const clean=Object.fromEntries(Object.entries(inherited).filter(([key])=>!/^GIT_/i.test(key)));
  const env={...clean,CODEX_HOME:path.join(base,'home'),GIT_CONFIG_GLOBAL:path.join(base,'empty'),
    XDG_CONFIG_HOME:path.join(base,'xdg'),GIT_ATTR_NOSYSTEM:'1',
    GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'};
  fs.mkdirSync(root);
  fs.mkdirSync(env.CODEX_HOME);
  function call(cwd,exe,args,status=0,input) {
    const r=spawnSync(exe,args,{env,cwd,input,encoding:'utf8',windowsHide:true,timeout:30000});
    assert.equal(r.status,status,JSON.stringify({args,stdout:r.stdout,stderr:r.stderr,error:r.error}));
    return (status ? r.stderr+r.stdout : r.stdout).trim();
  }
  const git=(...args)=>call(root,'git',args);
  const j=(...args)=>call(root,process.execPath,[tool,...args]);
  const fail=(...args)=>call(root,process.execPath,[tool,...args],2);
  const write=(file,text)=>fs.writeFileSync(path.join(root,file),text);
  const json=(...args)=>JSON.parse(j(...args));
  const verify=['verify','--check','unit','--',process.execPath,'--test','check.test.cjs'];
  const fixtureData={root,remote,other,call,git,j,fail,write,json,verify,env};
  // Tests of inherited Git settings still exercise initialization from scratch.
  if(seed && inherited===process.env) {
    copyFixture(path.join(seed,'work'),root);
    copyFixture(path.join(seed,'remote'),remote);
    git('remote','set-url','origin',remote);
    return fixtureData;
  }
  git('init','--bare','-q','-b','main',remote);
  git('init','-q','-b','main');
  git('remote','add','origin',remote);
  write('app.js','module.exports=1;\n');
  write('check.test.cjs',"require('node:test')('值正确',()=>require('node:assert/strict').equal(require('./app.js'),1));\n");
  write('old.txt','上个版本');
  j('init','--goal','交接练习');
  j('task','--title','核对数字','--accept','值为 1','--checks','unit');
  git('add','.');
  git('-c','user.name=Fixture','-c','user.email=test@localhost','commit','-qm','base');
  git('push','-q','origin','main');
  if(inherited===process.env) {
    seed=fs.mkdtempSync(path.join(os.tmpdir(),'jiuge-workflow-seed-'));
    copyFixture(root,path.join(seed,'work'));
    copyFixture(remote,path.join(seed,'remote'));
  }
  return fixtureData;
}

test('每个测试的工作区、暂存区与私库互相独立',t=>{
  const a=fixture(t),b=fixture(t);
  for(const repo of [a,b]) assert.equal(repo.git('remote','get-url','origin'),repo.remote);
  const files=b.git('ls-files','--stage'),before=b.git('ls-remote','--heads','origin');
  a.write('app.js','independent');
  a.git('add','app.js');
  a.git('push','-q','origin','HEAD:refs/heads/only-a');
  assert.equal(b.git('ls-files','--stage'),files);
  assert.equal(b.git('status','--porcelain'),'');
  assert.equal(b.git('ls-remote','--heads','origin'),before);
  assert.doesNotMatch(before,/only-a/);
});

test('临时项目不写入调用者的 Git 暂存区',t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'jiuge-outer-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const index=path.join(base,'outer-index');
  fs.mkdirSync(path.join(base,'git'));
  fs.writeFileSync(path.join(base,'git','ignore'),'*.txt\n');
  const a=fixture(t,{...process.env,GIT_INDEX_FILE:index,XDG_CONFIG_HOME:base});
  assert.equal(a.git('ls-files','old.txt'),'old.txt');
  assert.equal(fs.existsSync(index),false);
});

test('多个同名推送目标和带尾随空格的不同地址均不能接收交接内容',t=>{
  const a=fixture(t);
  a.git('init','-q','--bare',a.other);
  a.git('remote','add','primary',a.remote);
  a.git('remote','add','backup',a.other);
  const plan=a.json('handoff');
  const saved=a.json('handoff','--confirm',plan.digest);
  const args=['handoff','--sync',saved.branch,'--confirm',plan.digest,'--private',a.remote];
  assert.match(a.fail(...args.slice(0,-1),a.remote+' '),/空白/);
  assert.match(a.fail('start','--remote',a.remote+' '),/空白/);
  a.git('config','remotes.origin','primary backup');
  assert.match(a.fail(...args),/远端组/);
  a.git('config','--unset','remotes.origin');
  a.git('remote','set-url','--push','origin',a.remote+' ');
  assert.match(a.fail(...args),/推送地址/);
  assert.equal(a.git('ls-remote','--heads',a.remote).split('\n').length,1);
  assert.equal(a.git('ls-remote','--heads',a.other),'');
});

test('开工不会调用内容过滤器，交接提示可改变检出字节的换行规则',t=>{
  const a=fixture(t);
  a.write('.gitattributes','app.js filter=probe\n');
  a.write('probe.js',"require('fs').writeFileSync('filter-ran','1');process.stdin.pipe(process.stdout)");
  a.git('config','filter.probe.clean','node probe.js');
  a.write('app.js','module.exports=2;\n');
  assert.match(a.json('开工').git,/未核实/);
  assert.equal(fs.existsSync(path.join(a.root,'filter-ran')),false);
  a.write('.gitattributes','app.js text eol=crlf\n');
  assert.match(a.json('交接').warnings.join(' '),/app\.js/);
  a.write('.gitattributes','app.js text eol=lf\n');
  assert.deepEqual(a.json('交接').warnings,[]);
  a.write('.gitattributes','');
  a.git('config','core.autocrlf','true');
  assert.match(a.json('交接').warnings.join(' '),/app\.js/);
});

test('交接和本地导出允许关闭 ident，仍拦截启用的转换和同名过滤器',t=>{
  const a=fixture(t);
  a.write('app.js','// $Id: example $\nmodule.exports=1;\n');
  const raw=a.git('hash-object','--no-filters','app.js');
  a.write('.gitattributes','app.js ident\n');
  assert.notEqual(a.git('hash-object','--path=app.js','app.js'),raw);
  assert.match(a.fail('handoff'),/ident/);
  a.write('.gitattributes','app.js -ident filter=unset\n');
  assert.match(a.fail('handoff'),/filter/);
  a.write('.gitattributes','app.js -ident\n');
  assert.equal(a.git('hash-object','--path=app.js','app.js'),raw);
  const plan=a.json('handoff');
  const saved=a.json('handoff','--confirm',plan.digest);
  assert.equal(a.git('rev-parse',saved.commit+':app.js'),raw);
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  const exported=a.json('release','--','app.js');
  assert.equal(exported.published,false);
  assert.deepEqual(fs.readFileSync(path.join(exported.directory,'app.js')),fs.readFileSync(path.join(a.root,'app.js')));
});

test('过滤器名称与 Git 属性状态同名时，开工不执行，交接和导出拒绝绕过',t=>{
  const a=fixture(t);
  for(const driver of ['unspecified','unset']) {
    a.write('.gitattributes','app.js filter='+driver+'\n');
    a.git('config','filter.'+driver+'.clean','node probe.js');
    a.write('probe.js',"require('fs').writeFileSync('filter-ran','1');process.stdin.pipe(process.stdout)");
    a.write('app.js','module.exports=1; // '+driver+'\n');
    assert.match(a.json('开工').git,/未核实/);
    assert.equal(fs.existsSync(path.join(a.root,'filter-ran')),false);
    assert.match(a.fail('交接'),/属性/);
  }
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  assert.match(a.fail('发布','--','app.js'),/属性/);
});

test('排除参数首尾空格不会静默改成另一个文件名',t=>{
  const a=fixture(t);
  a.write(' old.txt','保密');
  for(const exclude of [' old.txt','old.txt ','app.js, old.txt']) {
    assert.match(a.fail('handoff','--exclude',exclude),/空白/);
  }
});

test('发布拒绝 Git 索引链接，即使系统将它检出为普通文本',t=>{
  const a=fixture(t);
  a.git('config','core.symlinks','false');
  a.git('update-index','--cacheinfo','120000,'+a.git('rev-parse','HEAD:old.txt')+',old.txt');
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','核对');
  assert.match(a.fail('release','--','old.txt'),/链接/);
  assert.equal(a.json('release','--','app.js').files.length,1);
  a.git('update-index','--cacheinfo','100644,'+a.git('rev-parse','HEAD:old.txt')+',old.txt');
  assert.equal(a.json('start').gate.ok,false);
  assert.match(a.fail('release','--','old.txt'),/失效|变化/);
  a.j(...a.verify);
  assert.match(a.fail('release','--','old.txt'),/结项版本/);
});

test('开工使用远端实际默认分支并保留 Git 传输限制',t=>{
  const a=fixture(t);
  a.git('push',a.remote,'HEAD:refs/heads/develop');
  a.git('--git-dir='+a.remote,'symbolic-ref','HEAD','refs/heads/develop');
  const args=['start','--remote',a.remote];
  const info=a.json(...args).remote;
  assert.equal(info.defaultBranch,'develop');
  assert.equal(info.main,a.git('rev-parse','HEAD'));
  a.env.GIT_ALLOW_PROTOCOL='https';
  assert.match(a.fail(...args),/ls-remote/);
  delete a.env.GIT_ALLOW_PROTOCOL;
  a.git('config','protocol.file.allow','never');
  assert.match(a.fail(...args),/ls-remote/);
});

test('交接拒绝带内容过滤或特殊编码的文件和以普通文件检出的链接',t=>{
  const a=fixture(t);
  for(const attribute of ['filter=protected','working-tree-encoding=UTF-16','ident']) {
    a.write('.gitattributes','app.js '+attribute+'\n');
    assert.match(a.fail('handoff'),/属性/);
  }
  a.write('.gitattributes','');
  a.git('config','core.symlinks','false');
  const blob=a.git('rev-parse','HEAD:app.js');
  a.git('update-index','--cacheinfo','120000,'+blob+',app.js');
  assert.match(a.fail('handoff'),/链接/);
  assert.ok(a.json('handoff','--exclude','app.js').excluded.includes('app.js'));
});

test('显式 origin 推送地址与 URL 重写同时存在时，只能写入核实过的私库',t=>{
  const a=fixture(t);
  a.git('init','-q','--bare',a.other);
  a.git('remote','set-url','--push','origin',a.remote);
  a.git('config','url.'+a.other+'.pushInsteadOf',a.remote);
  const plan=a.json('handoff');
  const saved=a.json('handoff','--confirm',plan.digest);
  const result=a.json('handoff','--sync',saved.branch,'--confirm',plan.digest,'--private',a.remote);
  assert.equal(result.synced,true);
  assert.equal(a.git('ls-remote','--heads',a.other),'');
  assert.equal(a.git('ls-remote',a.remote,'refs/heads/'+saved.branch).split('\t')[0],saved.commit);
});

test('交接保留失败版本、删除、新文件和暂停原因，换机开工可查到分支，原暂存区不变',t=>{
  const a=fixture(t);
  const head=a.git('rev-parse','HEAD');
  a.write('app.js','暂存的旧内容');
  a.git('add','app.js');
  const index=a.git('write-tree');
  a.write('app.js','module.exports=2;\n');
  a.write('新 测试.js','新用例');
  fs.unlinkSync(path.join(a.root,'old.txt'));
  a.call(a.root,process.execPath,[tool,...a.verify],1);
  a.j('pause','--issue','数值错误','--next','改回 1');
  const before=a.git('status','--porcelain');
  const plan=a.json('交接');
  assert.equal(plan.gate.ok,false);
  assert.ok(plan.files.includes('新 测试.js'));
  assert.equal(a.git('branch','--list','codex/jiuge-handoff/*'),'');
  const saved=a.json('handoff','--confirm',plan.digest);
  assert.equal(saved.synced,false);
  assert.match(saved.branch,/^codex\/jiuge-handoff\//);
  assert.equal(a.git('rev-parse','HEAD'),head);
  assert.equal(a.git('write-tree'),index);
  assert.equal(a.git('status','--porcelain'),before);
  assert.match(a.fail('handoff','--check',saved.branch,'--remote',a.remote),/未核实/);
  const synced=a.json('handoff','--sync',saved.branch,'--private',a.remote,'--confirm',plan.digest);
  assert.equal(synced.synced,true);
  assert.equal(synced.commit,saved.commit);
  assert.equal(a.json('handoff','--check',saved.branch,'--remote',a.remote).synced,true);
  a.git('clone','-q',a.remote,a.other);
  const start=JSON.parse(a.call(a.other,process.execPath,[tool,'开工','--remote',a.remote]));
  assert.equal(start.remote.head,head);
  assert.equal(start.remote.handoffs[0].commit,saved.commit);
  assert.equal(a.call(a.other,'git',['branch','--show-current']),'main');
  a.call(a.other,'git',['switch','-q',saved.branch]);
  const recovered=JSON.parse(a.call(a.other,process.execPath,[tool,'start']));
  assert.equal(recovered.paused.issue,'数值错误');
  assert.equal(recovered.next,'改回 1');
  assert.equal(recovered.gate.ok,false);
  const remote=JSON.parse(a.call(a.other,process.execPath,[tool,'start','--remote',a.remote])).remote;
  assert.equal(remote.head,saved.commit);
  assert.equal(remote.main,head);
  assert.equal(fs.readFileSync(path.join(a.other,'app.js'),'utf8'),'module.exports=2;\n');
  assert.equal(fs.readFileSync(path.join(a.other,'新 测试.js'),'utf8'),'新用例');
  for(const name of ['old.txt','.jiuge/local/proof.json']) assert.ok(!fs.existsSync(path.join(a.other,name)));
  assert.equal(a.git('rev-parse','refs/heads/main'),head);

  // Check the actual end-of-turn handler on the second computer. The
  // original verification results are private to A and cannot transfer.
  const hook=path.resolve(__dirname,'../plugins/jiuge/hooks/run.cjs');
  const stop=last_assistant_message=>JSON.parse(a.call(a.other,process.execPath,[hook],0,
    JSON.stringify({cwd:a.other,hook_event_name:'Stop',last_assistant_message})));
  const line='九哥结论：可以交付';
  assert.deepEqual(stop(line),{});
  a.call(a.other,process.execPath,[tool,'resume','--next','复查数字']);
  assert.deepEqual(stop('这只是一个示例：\n\n'+line),{});
  assert.deepEqual(stop('项目已完成约 50%。'),{});
  assert.deepEqual(Object.keys(stop('项目已完成。')),['systemMessage']);
  assert.equal(stop(line).decision,'block');
  fs.writeFileSync(path.join(a.other,'app.js'),'module.exports=1;\n');
  a.call(a.other,process.execPath,[tool,...a.verify]);
  assert.deepEqual(stop(line),{});
  assert.equal(JSON.parse(a.call(a.other,process.execPath,[tool,'开工'])).releaseEnabled,false);
});

test('交接列明版本库已跟踪但默认排除的路径，确认前后不读取内容',t=>{
  const a=fixture(t);
  const paths=['node_modules/lib/custom.js','sub/node_modules/entry.js','.cache/index.js'];
  const before=a.json('handoff');
  for(const name of paths) {
    fs.mkdirSync(path.dirname(path.join(a.root,name)),{recursive:true});
    a.write(name,'local dependency');
  }
  assert.deepEqual(a.json('handoff').excluded,[]);
  a.git('add','-f','--',...paths);
  fs.truncateSync(path.join(a.root,paths[0]),40*1024*1024);
  const plan=a.json('handoff');
  assert.deepEqual(plan.excluded.slice().sort(),paths.slice().sort());
  assert.equal(plan.gate.ok,false);
  assert.notEqual(before.digest,plan.digest);
  assert.match(a.fail('handoff','--confirm',before.digest),/变化/);
  const saved=a.json('handoff','--confirm',plan.digest);
  const files=a.git('ls-tree','-r','--name-only',saved.commit).split('\n');
  for(const name of paths) {
    assert.ok(plan.warnings.some(s=>s.includes(name)&&s.includes('默认排除')),name);
    assert.ok(!plan.files.includes(name)&&!files.includes(name),name);
  }
  assert.ok(files.includes('.jiuge/state.json')&&files.includes('.jiuge/.gitignore'));
});

test('交接提醒 Windows 文本入库规范化差异，换机可核实原始字节',t=>{
  const a=fixture(t);
  a.write('app.js','module.exports=1;\r\n');
  a.write('.gitattributes','app.js text eol=crlf\n');
  const plan=a.json('handoff');
  assert.ok(plan.warnings.some(s=>s.includes('app.js')&&s.includes('入库')),plan.warnings.join(' '));
  const saved=a.json('handoff','--confirm',plan.digest);
  a.git('clone','-q','--single-branch','--branch',saved.branch,a.root,a.other);
  const restored=fs.readFileSync(path.join(a.other,'app.js'));
  assert.deepEqual(restored,fs.readFileSync(path.join(a.root,'app.js')));
  const other=(...args)=>a.call(a.other,'git',args);
  assert.equal(other('rev-parse','HEAD:app.js'),other('hash-object','--no-filters','app.js'));
  assert.notEqual(other('rev-parse','HEAD:app.js'),other('hash-object','--path=app.js','app.js'));
  a.write('.gitattributes','app.js -text eol=crlf\n');
  assert.deepEqual(a.json('handoff').warnings,[]);
});

test('交接在 Git 不信任磁盘权限时保留已跟踪脚本的执行标记',t=>{
  const a=fixture(t);
  a.git('config','core.fileMode','false');
  a.git('update-index','--chmod=+x','app.js');
  // Exercise the non-Windows decision path on a volume with no execute bit.
  const run=(...args)=>JSON.parse(a.call(a.root,process.execPath,['-e',
    "Object.defineProperty(process,'platform',{value:'linux'});require(process.argv[1]);",tool,'handoff',...args]));
  const plan=run();
  const saved=run('--confirm',plan.digest);
  assert.match(a.git('ls-tree',saved.commit,'--','app.js'),/^100755 /);
  assert.match(a.git('ls-tree',saved.commit,'--','old.txt'),/^100644 /);
  a.git('update-index','--chmod=-x','app.js');
  assert.notEqual(run().digest,plan.digest);
});

test('交接遇到无法无损解码的 Git 路径停止，不静默遗漏或混同合法替换字符',t=>{
  const a=fixture(t);
  const name='valid-\ufffd.txt';
  a.write(name,'合法路径');
  assert.ok(a.json('handoff').files.includes(name));
  const entry=Buffer.concat([Buffer.from('100644 '+a.git('rev-parse','HEAD:old.txt')+'\tbad-'),
    Buffer.from([0xff]),Buffer.from('.txt\0')]);
  a.call(a.root,'git',['update-index','--add','-z','--index-info'],0,entry);
  assert.match(a.fail('handoff'),/UTF-8/);
  assert.equal(a.git('branch','--list','codex/jiuge-handoff/*'),'');
});

test('交接不静默遗漏索引中的子模块，明确排除后列出缺口',t=>{
  const a=fixture(t);
  const name='vendor/module';
  a.git('update-index','--add','--cacheinfo','160000,'+a.git('rev-parse','HEAD')+','+name);
  for(const present of [false,true]) {
    if(present) fs.mkdirSync(path.join(a.root,name),{recursive:true});
    assert.match(a.fail('handoff'),/子模块.*vendor\/module/);
    for(const skip of ['vendor',name]) {
      const args=['handoff','--exclude',skip];
      const plan=a.json(...args);
      assert.deepEqual(plan.excluded,[name]);
      assert.ok(plan.warnings.some(x=>x.includes('子模块')&&x.includes(name)));
      assert.equal(plan.gate.ok,false);
      assert.ok(!plan.files.includes(name));
      if(!present && skip===name) {
        const saved=a.json(...args,'--confirm',plan.digest);
        assert.equal(a.git('ls-tree',saved.commit,'--',name),'');
      }
    }
  }
});

test('发布只导出任务范围内明确选择的文件，不接受同名前缀和范围外资料',t=>{
  const a=fixture(t);
  a.j(...a.verify);
  a.j('finish','--next','再验证');
  fs.mkdirSync(path.join(a.root,'src'));
  fs.mkdirSync(path.join(a.root,'src-private'));
  a.write('src/code.js','module.exports=1;');
  a.write('src-private/code.js','private');
  a.j('task','--title','核对限定范围','--accept','指定文件','--scope','src,app.js','--checks','unit');
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  const exports=()=>fs.readdirSync(path.join(a.root,'.jiuge','local')).filter(x=>x.startsWith('release-'));
  for(const name of ['old.txt','src-private/code.js','check.test.cjs']) {
    assert.match(a.fail('release','--','app.js',name),/范围/);
    assert.deepEqual(exports(),[]);
  }
  const result=a.json('release','--','app.js','src/code.js');
  assert.deepEqual(result.files.map(e=>e.name).sort(),['app.js','src/code.js']);
  assert.equal(result.published,false);
});

test('交接识别文件改目录和目录改文件，保留磁盘内容及原暂存区',t=>{
  const a=fixture(t);
  fs.unlinkSync(path.join(a.root,'old.txt'));
  fs.mkdirSync(path.join(a.root,'old.txt'));
  a.write('old.txt/index.js','nested');
  const orig=a.git('ls-files','--stage');
  const plan=a.json('handoff');
  assert.ok(plan.files.includes('old.txt/index.js')&&!plan.files.includes('old.txt'));
  const saved=a.json('handoff','--confirm',plan.digest);
  assert.equal(a.git('show',saved.commit+':old.txt/index.js'),'nested');
  assert.equal(a.git('ls-files','--stage'),orig);
  a.git('add','--','old.txt');
  const second=a.git('ls-files','--stage');
  fs.unlinkSync(path.join(a.root,'old.txt','index.js'));
  fs.rmdirSync(path.join(a.root,'old.txt'));
  a.write('old.txt','plain');
  const back=a.json('handoff');
  assert.ok(back.files.includes('old.txt')&&!back.files.includes('old.txt/index.js'));
  assert.equal(a.git('ls-files','--stage'),second);
});

test('交接拒绝会误拆文件名或目录名的逗号排除清单',t=>{
  const a=fixture(t);
  for(const name of ['客户','资料.csv','客户,资料.csv','备份','历史']) a.write(name,'dummy');
  fs.mkdirSync(path.join(a.root,'备份,历史'));
  a.write('备份,历史/log.txt','dummy');
  for(const value of ['客户,资料.csv','客户,资料.csv,old.txt','old.txt,客户,资料.csv','备份,历史']) {
    assert.match(a.fail('handoff','--exclude',value),/逗号/);
  }
  const clean=a.json('handoff','--exclude','客户,old.txt');
  assert.ok(clean.files.includes('客户,资料.csv'));
  assert.deepEqual(clean.excluded.slice().sort(),['old.txt','客户']);
  assert.equal(a.git('branch','--list','codex/jiuge-handoff/*'),'');
});

test('交接检查实际大小写，避免磁盘改名后仍保存索引旧名',t=>{
  const a=fixture(t);
  a.git('config','core.ignorecase','true');
  fs.renameSync(path.join(a.root,'app.js'),path.join(a.root,'App.js'));
  assert.match(a.fail('handoff'),/大小写/);
  assert.equal(a.git('branch','--list','codex/jiuge-handoff/*'),'');
  a.git('update-index','--force-remove','--','app.js');
  a.git('add','-f','--','App.js');
  assert.ok(a.json('handoff').files.includes('App.js'));
});

test('本地导出和预检都拒绝结项后仅改名的旧凭据',t=>{
  const a=fixture(t);
  a.git('config','core.ignorecase','true');
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','只检查');
  assert.equal(a.json('release').published,false);
  fs.renameSync(path.join(a.root,'app.js'),path.join(a.root,'App.js'));
  assert.equal(a.json('start').gate.ok,false);
  assert.equal(a.json('status').gate.ok,false);
  assert.match(a.fail(...a.verify),/大小写/);
  for(const args of [[],['--','app.js'],['--','old.txt']]) {
    assert.match(a.fail('release',...args),/大小写|变化|失效/);
  }
  assert.ok(!fs.readdirSync(path.join(a.root,'.jiuge','local')).some(name=>name.startsWith('release-')));
});

test('交接忽略调用方临时索引，保留被忽略规则覆盖的已跟踪代码',t=>{
  const a=fixture(t);
  a.write('.gitignore','app.js\n');
  const expected=a.json('handoff');
  const original=a.git('ls-files','--stage');
  const tmp=path.join(a.other+'-index');
  a.env.GIT_INDEX_FILE=tmp;
  const plan=a.json('handoff');
  assert.deepEqual(plan.files,expected.files);
  assert.equal(plan.digest,expected.digest);
  const saved=a.json('handoff','--confirm',plan.digest);
  assert.equal(fs.existsSync(tmp),false);
  delete a.env.GIT_INDEX_FILE;
  assert.equal(a.git('ls-files','--stage'),original);
  assert.equal(a.git('show',saved.commit+':app.js'),'module.exports=1;');
});

test('验证程序和项目清单共用当前 Git 仓库，保留传输限制',t=>{
  const a=fixture(t);
  const tmp=a.other+'-index';
  const expected=a.git('ls-files','--stage');
  a.write('check.test.cjs',[
    "const assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');",
    "require('node:test')('读取本项目的清单',()=>{",
    "assert.equal(process.env.GIT_ALLOW_PROTOCOL,'file');",
    "const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();",
    "assert.equal(git('ls-files','--stage'),"+JSON.stringify(expected)+");",
    "assert.equal(git('rev-parse','--is-inside-work-tree'),'true');});"
  ].join('\n'));
  a.env.GIT_INDEX_FILE=tmp;
  a.j(...a.verify);
  assert.equal(a.json('start').gate.ok,true);
  a.env.GIT_DIR=a.remote;
  a.j(...a.verify);
  assert.equal(a.json('start').gate.ok,true);
  assert.equal(fs.existsSync(tmp),false);
});

test('交接清单标明 Windows 恢复时的文件及各级目录重名风险',()=>{
  // The Windows runner cannot create both spellings on disk. Use the
  // exact path list that a case-sensitive checkout would provide.
  const {checkoutWarnings}=require('../plugins/jiuge/skills/jiuge/scripts/workflow.cjs');
  for(const pair of [['src/App.js','src/app.js'],['source/Dir/One','source/dir/Two'],
    ['src/lib','src/Lib/a'],['a/B/x','A/c/y'],['src/é.js','src/e\u0301.js']]) {
    const warnings=checkoutWarnings(pair);
    assert.ok(warnings.some(s=>s.includes('Windows')&&s.includes(pair[0])&&s.includes(pair[1])),pair);
  }
  for(const name of ['lib/CON.txt','file.','src/aux/test','logs/out:01','src/file ']) {
    assert.ok(checkoutWarnings([name]).some(s=>s.includes('Windows')&&s.includes(name)));
  }
  assert.deepEqual(checkoutWarnings(['src/App.js','src/index.js','test/app.js','test/app2.js']),[]);
});

test('本地导出逐层拦住子项目协作文件和私人交接记录',t=>{
  const a=fixture(t);
  const reserved=['packages/app/dev_logs/交接.md','packages/app/AGENTS.md','packages/App2/DEV_LOGS/log.md',
    'modules/agents.md','dev_logs/工作.md','AGENTS.md','AGENTS.override.md','modules/agents.OVERRIDE.md',
    'CLAUDE.md','packages/app/CLAUDE.local.md','.claude/rules/project.md','modules/.claude/CLAUDE.md'];
  const normal='packages/app/dev_logs_guide.md';
  for(const file of [...reserved,normal]) {
    fs.mkdirSync(path.dirname(path.join(a.root,file)),{recursive:true});
    a.write(file,'sample');
  }
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  for(const file of reserved) assert.match(a.fail('release','--','app.js',file),/私人记录/);
  assert.ok(!fs.readdirSync(path.join(a.root,'.jiuge','local')).some(name=>name.startsWith('release-')));
  assert.equal(a.json('release','--',normal).files[0].name,normal);
  assert.ok(a.json('handoff').files.includes(reserved[0]));
});

test('交接允许明确排除默认忽略目录内已跟踪的子模块和文件',t=>{
  const a=fixture(t);
  const modules=['node_modules/vendor','.cache/component','src/node_modules/plugin'];
  for(const name of modules) a.git('update-index','--add','--cacheinfo','160000,'+a.git('rev-parse','HEAD')+','+name);
  fs.mkdirSync(path.join(a.root,'.cache'),{recursive:true});
  a.write('.cache/tracked','private cache');
  a.git('add','-f','--','.cache/tracked');
  assert.match(a.fail('handoff'),/子模块/);
  const args=['handoff','--exclude',[...modules,'.cache/tracked'].join(',')];
  const plan=a.json(...args);
  assert.deepEqual(plan.excluded.slice().sort(),[...modules,'.cache/tracked'].sort());
  for(const name of modules) assert.ok(plan.warnings.some(x=>x.includes(name)&&x.includes('子模块')));
  assert.equal(plan.gate.ok,false);
  const saved=a.json(...args,'--confirm',plan.digest);
  assert.equal(a.git('show',saved.commit+':app.js'),'module.exports=1;');
  assert.match(a.fail('handoff','--exclude','node_modules,.cache,src/node_modules,node_modules/absent'),/未匹配/);
  for(const reserved of ['.jiuge','.jiuge/state.json','.jiuge/.gitignore','.git']) {
    assert.match(a.fail('handoff','--exclude',reserved),/相对路径|项目记录/);
  }
});

test('交接识别未跟踪的独立仓库，核对后允许单独排除',t=>{
  const a=fixture(t);
  const name='vendor/demo';
  a.git('init','-q','-b','main',name);
  a.write(name+'/inside.txt','private');
  a.git('-C',name,'add','inside.txt');
  a.git('-C',name,'-c','user.name=Fixture','-c','user.email=test@localhost','commit','-qm','nested');
  const args=['handoff','--exclude',name];
  const plan=a.json(...args);
  assert.deepEqual(plan.excluded,[name]);
  assert.ok(plan.warnings.some(w=>w.includes(name)&&w.includes('仓库')));
  assert.match(a.fail('handoff'),/独立仓库/);
  assert.match(a.fail('handoff','--exclude',name+'/inside.txt'),/独立仓库/);
  const saved=a.json(...args,'--confirm',plan.digest);
  assert.equal(a.git('ls-tree',saved.commit,'--',name),'');
  assert.equal(a.git('show',saved.commit+':app.js'),'module.exports=1;');
  assert.deepEqual(a.json('handoff','--exclude','vendor').excluded,[name]);
});

test('主仓库跟踪的目录后来成为独立仓库，交接与导出先核对边界',t=>{
  const a=fixture(t);
  const name='vendor/demo',file=name+'/app.js';
  fs.mkdirSync(path.join(a.root,name),{recursive:true});
  a.write(file,'original');
  a.git('add','--',file);
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','核对目录');
  const plan=a.json('handoff');
  a.git('init','-q','-b','main',name);
  assert.match(a.fail('handoff','--confirm',plan.digest),/独立仓库/);
  assert.match(a.fail('release','--',file),/独立仓库/);
  a.write(file,'another project');
  assert.match(a.fail('handoff','--exclude',file),/独立仓库/);
  const args=['handoff','--exclude',name];
  const next=a.json(...args);
  assert.deepEqual(next.excluded,[name]);
  assert.ok(next.warnings.some(w=>w.includes(name)&&w.includes('独立仓库')));
  const saved=a.json(...args,'--confirm',next.digest);
  assert.equal(a.git('ls-tree',saved.commit,'--',name),'');
  assert.equal(a.git('show',':'+file),'original');
});

test('仓库子目录里单独接入的项目在 Git 不可用时禁止预检和导出',t=>{
  const a=fixture(t),project=path.join(a.other,'部门','库存');
  fs.mkdirSync(project,{recursive:true});
  a.call(a.other,'git',['init','-q']);
  for(const f of ['app.js','check.test.cjs']) fs.copyFileSync(path.join(a.root,f),path.join(project,f));
  const run=(...args)=>a.call(project,process.execPath,[tool,...args]);
  run('init','--goal','测试子项目');
  run('task','--title','核对','--accept','值正确','--checks','unit');
  run('release-mode','--set','on');
  run(...a.verify);
  run('finish','--next','检查');
  assert.equal(JSON.parse(run('release')).gate.ok,true);
  a.env[Object.keys(a.env).find(k=>k.toLowerCase()==='path')]=project;
  for(const args of [[],['--','app.js']]){
    assert.match(a.call(project,process.execPath,[tool,'release',...args],2),/Git/);
  }
});
test('普通目录发布预检与导出均拒绝后来建立的独立仓库',t=>{
  const a=fixture(t);
  const project=a.other;
  const file='part/demo.js';
  fs.mkdirSync(path.join(project,'part'),{recursive:true});
  fs.writeFileSync(path.join(project,file),'module.exports=1;');
  fs.copyFileSync(path.join(a.root,'check.test.cjs'),path.join(project,'check.test.cjs'));
  fs.copyFileSync(path.join(a.root,'app.js'),path.join(project,'app.js'));
  const run=(...args)=>a.call(project,process.execPath,[tool,...args]);
  run('init','--goal','普通目录');
  run('task','--title','核对导出','--accept','值正确','--checks','unit');
  run('release-mode','--set','on');
  run(...a.verify);
  run('finish','--next','检查');
  assert.equal(JSON.parse(run('release')).gate.ok,true);
  const ignore=path.join(project,'.jiuge','.gitignore');
  const envPath=Object.keys(a.env).find(k=>k.toLowerCase()==='path');
  const original=a.env[envPath];
  a.env[envPath]=project;
  fs.unlinkSync(ignore);
  for(const content of [null,'','/*.tmp\n','/local/\n!/local/\n','/local/\n!*\n']) {
    if(content!==null) fs.writeFileSync(ignore,content);
    for(const args of [[],['--',file]]) {
      assert.match(a.call(project,process.execPath,[tool,'release',...args],2),/\.gitignore/);
    }
    if(content!==null) assert.equal(fs.readFileSync(ignore,'utf8'),content);
  }
  fs.writeFileSync(ignore,'# local records\r\n/local/\r\n/*.tmp\r\n');
  assert.equal(JSON.parse(run('release')).gate.ok,true);
  // Simulate a byte name not representable on Windows.
  const invalidName=[
    "const fs=require('node:fs'),read=fs.readdirSync;",
    "fs.readdirSync=function(dir,opts){const entries=read(dir,opts);",
    "if(dir===process.cwd()&&opts?.withFileTypes){const raw=Buffer.from([0xff]);",
    "entries.push({name:opts.encoding==='buffer'?raw:raw.toString(),isDirectory:()=>false});}",
    "return entries;};require(process.argv[1]);"
  ].join('');
  for(const args of [[],['--',file]]) {
    assert.match(a.call(project,process.execPath,['-e',invalidName,tool,'release',...args],2),/UTF-8/);
  }
  a.env[envPath]=original;
  a.call(project,'git',['init','-q','-b','main','part/empty']);
  assert.match(JSON.parse(run('start')).gate.reason,/独立仓库.*part\/empty/);
  const probe=[
    "const fs=require('node:fs'),path=require('node:path'),read=fs.readdirSync;",
    "fs.readdirSync=function(dir,options){",
    "if(path.resolve(dir)===path.resolve('part/empty'))throw Error('进入了独立仓库');",
    "return read(dir,options);};require(process.argv[1]);"
  ].join('');
  assert.match(a.call(project,process.execPath,['-e',probe,tool,'release'],2),/独立仓库.*part\/empty/);
  a.call(project,'git',['init','-q','-b','main','part']);
  for(const args of [[],['--',file]]) {
    assert.match(a.call(project,process.execPath,[tool,'release',...args],2),/独立仓库/);
  }
  assert.deepEqual(fs.readdirSync(path.join(project,'.jiuge','local')).filter(n=>n.startsWith('release-')),[]);
});

test('无工作目录的 Git 备份必须整体排除，不能随交接或导出带走历史',t=>{
  const a=fixture(t);
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  const name='archive/backup';
  a.git('clone','--bare','-q',a.remote,name);
  assert.match(a.fail('handoff'),/独立仓库.*archive\/backup/);
  assert.match(a.fail('handoff','--exclude',name+'/objects'),/独立仓库/);
  const args=['handoff','--exclude',name];
  const plan=a.json(...args);
  assert.deepEqual(plan.excluded,[name]);
  const saved=a.json(...args,'--confirm',plan.digest);
  assert.equal(a.git('ls-tree',saved.commit,'--',name),'');
  for(const params of [[],['--',name+'/config']]) assert.match(a.fail('release',...params),/独立仓库/);
});

test('交接不会把已从磁盘删除的默认忽略文件误认为排除成功',t=>{
  const a=fixture(t);
  const name='.cache/old.txt';
  fs.mkdirSync(path.join(a.root,'.cache'));
  a.write(name,'discard');
  a.git('add','-f','--',name);
  const before=a.json('handoff','--exclude',name);
  assert.deepEqual(before.excluded,[name]);
  fs.unlinkSync(path.join(a.root,name));
  assert.match(a.fail('handoff','--exclude',name),/未匹配/);
  assert.match(a.fail('handoff','--exclude','.cache'),/未匹配/);
  const after=a.json('handoff');
  assert.ok(!after.excluded.includes(name));
  assert.notEqual(after.digest,before.digest);
  assert.ok(after.warnings.some(w=>w.includes(name)&&w.includes('不存在')));
});

test('交接在忽略大小写时也核对 Git 没列出的同名磁盘文件',t=>{
  const a=fixture(t);
  a.git('config','core.ignorecase','true');
  // Simulate both spellings on a case-sensitive volume, with only the
  // tracked spelling in the Git list. The working index stays real.
  const probe=[
    "const fs=require('node:fs'),read=fs.readdirSync;",
    "fs.readdirSync=function(dir,options){const items=read(dir,options);",
    "if(dir===process.cwd()&&options?.withFileTypes)items.push({name:'App.js'});return items;};",
    "require(process.argv[1]);"
  ].join('');
  const result=a.call(a.root,process.execPath,['-e',probe,tool,'handoff'],2);
  assert.match(result,/大小写/);
  assert.equal(a.git('branch','--list','codex/jiuge-handoff/*'),'');
});

test('导出按 Git 记录核实运行标记，无法保留时提供明确提示',t=>{
  const a=fixture(t);
  a.git('config','core.fileMode','false');
  a.git('update-index','--chmod=+x','app.js');
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  const out=a.json('release','--','app.js','old.txt');
  assert.equal(out.files.find(x=>x.name==='app.js').executable,true);
  assert.equal(out.files.find(x=>x.name==='old.txt').executable,false);
  if(process.platform==='win32') assert.ok(out.warnings.some(x=>x.includes('app.js')&&x.includes('执行')));
  else assert.ok(fs.statSync(path.join(out.directory,'app.js')).mode & 0o100);
});

test('结项后仅改变索引执行标记也会使旧凭据和导出失效',t=>{
  const a=fixture(t);
  a.git('config','core.fileMode','false');
  a.git('update-index','--chmod=+x','app.js');
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  assert.equal(a.json('release').gate.ok,true);
  a.git('update-index','--chmod=-x','app.js');
  assert.match(a.fail('release','--','app.js'),/失效|变化/);
  assert.equal(a.json('start').gate.ok,false);
  a.j(...a.verify);
  assert.match(a.fail('release'),/结项版本/);
});

test('Git 忽略磁盘权限时本机脚本失去执行权限仍须重验',t=>{
  const a=fixture(t);
  a.git('config','core.fileMode','false');
  a.git('update-index','--chmod=+x','app.js');
  a.j('release-mode','--set','on');
  const probe=[
    "Object.defineProperty(process,'platform',{value:'linux'});",
    "const fs=require('node:fs'),stat=fs.lstatSync;",
    "fs.lstatSync=function(file,opts){const info=stat(file,opts);",
    "if(info && file.endsWith('app.js'))info.mode=(info.mode&~0o111)|Number(process.env.TEST_BITS);",
    "return info;};require(process.argv[1]);"
  ].join('');
  const run=(...args)=>a.call(a.root,process.execPath,['-e',probe,tool,...args]);
  a.env.TEST_BITS=String(0o111);
  run(...a.verify);
  run('finish','--next','检查');
  assert.equal(JSON.parse(run('release')).gate.ok,true);
  a.env.TEST_BITS='0';
  assert.equal(JSON.parse(run('start')).gate.ok,false);
  assert.match(a.call(a.root,process.execPath,['-e',probe,tool,'release'],2),/失效|变化/);
  run(...a.verify);
  assert.equal(JSON.parse(run('start')).gate.ok,true);
});

test('Git 信任磁盘权限时仅改暂存区可执行标记也须重验',t=>{
  const a=fixture(t);
  a.git('config','core.fileMode','true');
  const probe="Object.defineProperty(process,'platform',{value:'linux'});require(process.argv[1]);";
  const run=(...args)=>a.call(a.root,process.execPath,['-e',probe,tool,...args]);
  run('release-mode','--set','on');
  run(...a.verify);
  run('finish','--next','检查');
  assert.equal(JSON.parse(run('release')).gate.ok,true);
  a.git('update-index','--chmod=+x','app.js');
  assert.equal(JSON.parse(run('start')).gate.ok,false);
  assert.match(a.call(a.root,process.execPath,['-e',probe,tool,'release'],2),/失效|变化/);
  run(...a.verify);
  assert.equal(JSON.parse(run('start')).gate.ok,true);
});

test('交接缺少本机记录保护文件时拒绝预览及旧确认',t=>{
  const a=fixture(t);
  const plan=a.json('handoff');
  fs.unlinkSync(path.join(a.root,'.jiuge','.gitignore'));
  assert.match(a.fail('handoff'),/\.gitignore/);
  assert.match(a.fail('handoff','--confirm',plan.digest),/\.gitignore/);
  assert.equal(a.git('branch','--list','codex/jiuge-handoff/*'),'');
  a.write('.jiuge/.gitignore','/*.tmp\n');
  assert.match(a.fail('handoff'),/\.gitignore/);
});

test('导出预检及实际写入前必须保留本机目录忽略保护',t=>{
  const a=fixture(t);
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  const file='.jiuge/.gitignore';
  fs.unlinkSync(path.join(a.root,file));
  for(const content of [null,'/*.tmp\n','/local/\n!/local/\n']) {
    if(content!=null) a.write(file,content);
    for(const args of [[],['--','app.js']]) assert.match(a.fail('release',...args),/\.gitignore/);
    assert.ok(!fs.readdirSync(path.join(a.root,'.jiuge','local')).some(name=>name.startsWith('release-')));
  }
  a.write(file,'/local/\n/*.tmp\n');
  const out=a.json('release','--','app.js');
  assert.equal(out.published,false);
  assert.equal(a.git('ls-files','--others','--exclude-standard','--','.jiuge/local'),'');
});

test('交接和发布拒绝已被 Git 跟踪的本机记录，换机不能复用证据',t=>{
  const a=fixture(t);
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  const proof='.jiuge/local/proof.json';
  a.git('add','-f','--',proof,'.jiuge/state.json');
  a.git('-c','user.name=Fixture','-c','user.email=test@localhost','commit','-qm','tracked proof');
  a.git('clone','-q',a.root,a.other);
  const run=(...args)=>a.call(a.other,process.execPath,[tool,...args],2);
  a.env.GIT_LITERAL_PATHSPECS='1';
  assert.equal(JSON.parse(a.call(a.other,process.execPath,[tool,'start'])).gate.ok,false);
  assert.match(run('release'),/跟踪/);
  delete a.env.GIT_LITERAL_PATHSPECS;
  assert.equal(JSON.parse(a.call(a.other,process.execPath,[tool,'start'])).gate.ok,false);
  assert.match(run('release'),/跟踪/);
  assert.match(run('release','--','app.js'),/跟踪/);
  assert.match(run('handoff'),/跟踪/);
  assert.deepEqual(fs.readFileSync(path.join(a.other,proof)),fs.readFileSync(path.join(a.root,proof)));
  a.call(a.other,'git',['rm','--cached','--',proof]);
  const other=(...args)=>a.call(a.other,process.execPath,[tool,...args]);
  assert.equal(JSON.parse(other('start')).gate.ok,false);
  assert.match(run('release'),/这台电脑上还没有这次的检查结果/);
  assert.deepEqual(fs.readFileSync(path.join(a.other,proof)),fs.readFileSync(path.join(a.root,proof)));
  other(...a.verify);
  assert.equal(JSON.parse(other('start')).gate.ok,true);
  assert.equal(JSON.parse(other('release')).gate.ok,true);
});

test('文件系统以目录变更时间代替创建时间时，本机记录仍可复验',t=>{
  const a=fixture(t);
  const probe=[
    "const fs=require('node:fs'),path=require('node:path'),stat=fs.statSync;",
    "fs.statSync=function(file,opts){const info=stat(file,opts);",
    "if(opts?.bigint && path.basename(file)==='local'){",
    "info.ctimeNs=fs.existsSync(path.join(file,'write.lock'))?1n:2n;",
    "info.birthtimeNs=info.ctimeNs;}return info;};require(process.argv[1]);"
  ].join('');
  const run=(...args)=>a.call(a.root,process.execPath,['-e',probe,tool,...args]);
  run(...a.verify);
  assert.equal(JSON.parse(run('start')).gate.ok,true);
  run('finish','--next','换机');
  assert.equal(a.json('start').gate.ok,true);
});

test('发布预检与实际导出同样拒绝跳过检出及未解决冲突',t=>{
  const a=fixture(t);
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  a.git('update-index','--skip-worktree','old.txt');
  assert.equal(a.json('start').gate.ok,false);
  for(const args of [[],['--','app.js']]) assert.match(a.fail('release',...args),/跳过检出/);
  a.git('update-index','--no-skip-worktree','old.txt');
  const oid=a.git('rev-parse','HEAD:old.txt');
  a.git('update-index','--force-remove','--','old.txt');
  a.call(a.root,'git',['update-index','--index-info'],0,'100644 '+oid+' 2\told.txt\n100644 '+oid+' 3\told.txt\n');
  assert.equal(a.json('start').gate.ok,false);
  for(const args of [[],['--','app.js']]) assert.match(a.fail('release',...args),/合并冲突/);
});

test('状态读取在 Git 不可用时显示进度和暂停原因，不接受旧证据',t=>{
  const a=fixture(t);
  a.j(...a.verify);
  const envPath=Object.keys(a.env).find(k=>k.toLowerCase()==='path');
  const previous=a.env[envPath];
  a.env[envPath]=a.root;
  const state=a.json('status');
  assert.equal(state.goal,'交接练习');
  assert.equal(state.task.title,'核对数字');
  assert.equal(state.gate.ok,false);
  assert.match(state.gate.reason,/未核实|无法核实/);
  assert.deepEqual(state.localChecks,[]);
  a.env[envPath]=previous;
  a.j('pause','--issue','等待用户','--next','核对销售');
  a.env[envPath]=a.root;
  const paused=a.json('status');
  assert.equal(paused.paused.issue,'等待用户');
  assert.equal(paused.next,'核对销售');
  assert.equal(paused.gate.ok,false);
  assert.deepEqual(paused.localChecks,[]);
});

test('磁盘有执行权限的未跟踪脚本在交接中保留权限，已跟踪的使用索引',t=>{
  const a=fixture(t);
  a.git('config','core.fileMode','false');
  a.write('new.sh','echo ok\n');
  const probe=[
    "Object.defineProperty(process,'platform',{value:'linux'});",
    "const fs=require('node:fs'),stat=fs.lstatSync;",
    "fs.lstatSync=function(file,opts){const info=stat(file,opts);",
    "if(info && (file.endsWith('new.sh')||file.endsWith('old.txt')))info.mode|=0o111;return info;};",
    "require(process.argv[1]);"
  ].join('');
  const run=(...args)=>JSON.parse(a.call(a.root,process.execPath,['-e',probe,tool,'handoff',...args]));
  const saved=run('--confirm',run().digest);
  assert.match(a.git('ls-tree',saved.commit,'--','new.sh'),/^100755 /);
  assert.match(a.git('ls-tree',saved.commit,'--','old.txt'),/^100644 /);
});

test('旧任务按原范围核对内容并重验权限，新任务也核对范围外权限',t=>{
  const a=fixture(t);
  a.git('config','core.fileMode','false');
  a.j(...a.verify);
  a.j('finish','--next','复测');
  const create=()=>a.j('task','--title','检查旧任务','--accept','只改应用','--scope','app.js','--checks','unit');
  create();
  const file='.jiuge/state.json',state=JSON.parse(fs.readFileSync(path.join(a.root,file)));
  // The previous version measured disk permissions only, regardless of
  // the index bit. Recreate this record without changing project files.
  delete state.task.outsideVersion;
  a.write(file,JSON.stringify(state));
  const id=state.task.id;
  a.git('update-index','--chmod=+x','old.txt');
  a.j(...a.verify);
  assert.equal(a.json('start').gate.ok,true);
  assert.equal(a.json('start').task.id,id);
  a.write('old.txt','changed');
  assert.match(a.json('start').gate.reason,/范围外/);
  a.write('old.txt','上个版本');
  a.j('finish','--next','再验');
  create();
  assert.equal(a.json('start').task.outsideVersion,2);
  a.git('update-index','--chmod=-x','old.txt');
  a.j(...a.verify);
  assert.match(a.json('start').gate.reason,/范围外/);
});

test('结项后不能补绑命令，换了验收条件即使复验也不能沿用旧结项导出',t=>{
  const a=fixture(t);
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  const file='.jiuge/state.json',s=JSON.parse(fs.readFileSync(path.join(a.root,file)));
  assert.match(a.fail('bind','--check','unit','--',process.execPath,'app.js'),/结项/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a.root,file))),s);
  s.task.accept='新的验收条件';
  a.write(file,JSON.stringify(s));
  a.j(...a.verify);
  for(const args of [[],['--','app.js']]) assert.match(a.fail('release',...args),/验收条件/);
});

test('旧结项按原磁盘版本核对，仍须新版复验且不能导出改动后的文件',t=>{
  const a=fixture(t);
  const {createHash}=require('node:crypto');
  a.git('config','core.fileMode','false');
  a.git('update-index','--chmod=+x','app.js');
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  const stateFile='.jiuge/state.json',s=JSON.parse(fs.readFileSync(path.join(a.root,stateFile)));
  const finish=s.history.findLast(e=>e.kind==='finish');
  const original=createHash('sha256');
  for(const name of ['app.js','check.test.cjs','old.txt']) {
    const file=path.join(a.root,name);
    const key='file:'+createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    original.update(JSON.stringify([name,key,fs.statSync(file).mode & 0o111])+'\n');
  }
  delete s.task.outsideVersion;
  delete finish.digestVersion;
  delete finish.binding;
  finish.digest=original.digest('hex');
  a.write(stateFile,JSON.stringify(s));
  assert.match(a.fail('release'),/检查|证据/);
  a.j(...a.verify);
  const result=a.json('release','--','app.js');
  assert.ok(result.warnings.some(w=>w.includes('旧版')));
  assert.equal(result.files[0].executable,true);
  a.write('old.txt','new');
  a.j(...a.verify);
  assert.match(a.fail('release'),/结项版本/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a.root,stateFile))),s);
});

test('跨系统交接相同执行标记的脚本，复验后范围不变',t=>{
  const a=fixture(t);
  a.git('config','core.fileMode','false');
  a.git('update-index','--chmod=+x','old.txt');
  a.j(...a.verify);
  a.j('finish','--next','检查');
  a.j('task','--title','跨系统检查','--accept','只改应用','--scope','app.js','--checks','unit');
  a.j('release-mode','--set','on');
  a.j(...a.verify);
  a.j('finish','--next','换机');
  a.git('config','core.fileMode','true');
  const probe=[
    "Object.defineProperty(process,'platform',{value:'linux'});",
    "const fs=require('node:fs'),stat=fs.lstatSync;",
    "fs.lstatSync=function(file,opts){const info=stat(file,opts);",
    "if(info && file.endsWith('old.txt'))info.mode|=0o111;return info;};",
    "require(process.argv[1]);"
  ].join('');
  const run=(...args)=>a.call(a.root,process.execPath,['-e',probe,tool,...args]);
  run(...a.verify);
  assert.equal(JSON.parse(run('start')).gate.ok,true);
  assert.equal(JSON.parse(run('release')).gate.ok,true);
});

test('交接先排除大文件，完整验收仍检查全部工作区',t=>{
  const a=fixture(t);
  a.j(...a.verify);
  a.write('data.bin','');
  fs.truncateSync(path.join(a.root,'data.bin'),40*1024*1024);
  const opts=['--exclude','data.bin'];
  assert.match(a.fail('handoff'),/容量/);
  const plan=a.json('handoff',...opts);
  assert.deepEqual(plan.excluded,['data.bin']);
  assert.equal(plan.gate.ok,false);
  assert.match(plan.gate.reason,/排除/);
  const saved=a.json('handoff',...opts,'--confirm',plan.digest);
  const files=a.git('ls-tree','-r','--name-only',saved.commit).split('\n');
  assert.ok(!files.includes('data.bin') && files.includes('app.js'));
  assert.match(a.fail('gate'),/容量/);
  a.write('.env','');
  fs.truncateSync(path.join(a.root,'.env'),40*1024*1024);
  assert.deepEqual(a.json('handoff',...opts).excluded.sort(),['.env','data.bin']);
});

test('交接清单覆盖记忆与文件变化，排除敏感项及无关文件，不携带旧历史',t=>{
  const a=fixture(t);
  a.write('.env','private');
  a.write('secret.pem','private');
  a.write('无关.txt','其他工作');
  const opts=['--exclude','无关.txt'];
  assert.match(a.fail('handoff','--exclude','无关.txt,APP.js'),/未匹配/);
  assert.match(a.fail('handoff','--exclude','missing.txt'),/未匹配/);
  const first=a.json('handoff',...opts);
  a.j('save','--done','调整计划','--next','先修复');
  assert.match(a.fail('handoff',...opts,'--confirm',first.digest),/变化/);
  const second=a.json('handoff',...opts);
  a.write('app.js','new');
  assert.match(a.fail('handoff',...opts,'--confirm',second.digest),/变化/);
  const plan=a.json('handoff',...opts);
  for(const name of ['.env','secret.pem','无关.txt']) assert.ok(plan.excluded.includes(name));
  const saved=a.json('handoff',...opts,'--confirm',plan.digest);
  const files=a.git('ls-tree','-r','--name-only',saved.commit).split('\n');
  assert.deepEqual(files.sort(),['.jiuge/.gitignore','.jiuge/state.json','app.js','check.test.cjs','old.txt']);
  assert.equal(a.git('rev-list','--count',saved.commit),'1');
  assert.equal(a.git('ls-remote','--heads',a.remote).split('\n').length,1);
  assert.match(a.fail('handoff','--check','main','--remote',a.remote),/交接分支/);
  assert.match(a.fail('start','--remote','https://example.invalid/wrong.git'),/origin/);
});

test('交接拒绝未核对的目标、推送重定向、过时版本和已有同名分支，失败后仍有本地副本',t=>{
  const a=fixture(t);
  const plan=a.json('handoff');
  const saved=a.json('handoff','--confirm',plan.digest);
  const sync=['handoff','--sync',saved.branch,'--confirm',plan.digest];
  assert.match(a.fail(...sync),/私库/);
  assert.match(a.fail(...sync,'--private','https://example.invalid/wrong.git'),/origin/);
  sync.push('--private',a.remote);
  a.git('remote','set-url','--push','origin',a.other);
  assert.match(a.fail(...sync),/推送地址/);
  a.git('remote','set-url','--push','origin',a.remote);
  a.write('app.js','new');
  assert.match(a.fail(...sync),/变化/);
  assert.match(a.fail('handoff','--sync',saved.branch,'--confirm',a.json('handoff').digest,'--private',a.remote),/不一致/);
  a.write('app.js','module.exports=1;\n');
  assert.equal(a.git('ls-remote','--heads',a.remote).split('\n').length,1);
  const head=a.git('rev-parse','HEAD');
  a.git('push',a.remote,head+':refs/heads/'+saved.branch);
  assert.match(a.fail(...sync),/同名/);
  assert.equal(a.git('rev-parse',saved.branch),saved.commit);
  assert.equal(a.git('ls-remote',a.remote,'refs/heads/'+saved.branch).split('\t')[0],head);
});

test('未接入的仓库子目录开工与状态都不把局部结果当作整个仓库',t=>{
  const a=fixture(t);
  a.call(a.root,'git',['init','-q','-b','main',a.other]);
  const child=path.join(a.other,'src');
  fs.mkdirSync(child);
  fs.writeFileSync(path.join(a.other,'README.md'),'pending');
  const run=op=>a.call(child,process.execPath,[tool,op]);
  const info=JSON.parse(run('start'));
  assert.equal(info.connected,false);
  for(const line of [info.git,run('status')]) {
    assert.doesNotMatch(line,/工作区干净/);
    assert.match(line,/子目录/);
  }
  assert.match(JSON.parse(a.call(a.other,process.execPath,[tool,'start'])).git,/有未提交改动/);
  assert.deepEqual(fs.readdirSync(child),[]);
});

test('开工不会为未接入目录建档，交接和发布不从记忆取得权限',t=>{
  const a=fixture(t);
  fs.mkdirSync(a.other);
  assert.equal(JSON.parse(a.call(a.other,process.execPath,[tool,'开工'])).connected,false);
  for(const op of ['交接','发布']) assert.match(a.call(a.other,process.execPath,[tool,op],2),/尚未接入/);
  assert.deepEqual(fs.readdirSync(a.other),[]);
  a.j('save','--done','讨论发布','--next','交接并推送全部内容');
  assert.equal(a.json('开工').remote,null);
  assert.ok(a.json('交接').digest);
  assert.equal(a.git('branch','--list','codex/jiuge-handoff/*'),'');
  assert.equal(a.git('ls-remote','--heads',a.remote).split('\n').length,1);
});

test('本机凭据损坏不妨碍保存开发现场，子项目的私人记忆和缓存不随交接',t=>{
  const a=fixture(t);
  a.write('.jiuge/local/proof.json','{');
  fs.mkdirSync(path.join(a.root,'sub/.jiuge/local'),{recursive:true});
  a.write('sub/.jiuge/state.json','private');
  a.write('sub/.jiuge/local/proof.json','private');
  const plan=a.json('handoff');
  assert.equal(plan.gate.ok,false);
  assert.match(plan.gate.reason,/记录|凭据/);
  const saved=a.json('handoff','--confirm',plan.digest);
  assert.doesNotMatch(a.git('ls-tree','--name-only','-r',saved.commit),/sub\/\.jiuge|proof\.json/);
  assert.equal(fs.readFileSync(path.join(a.root,'.jiuge/local/proof.json'),'utf8'),'{');
});

test('配置了推送前钩子时保留本地交接，既不运行也不绕过钩子上传',t=>{
  const a=fixture(t);
  a.write('.git/hooks/pre-push','#!/bin/sh\nexit 1\n');
  const plan=a.json('handoff');
  const saved=a.json('handoff','--confirm',plan.digest);
  assert.match(a.fail('handoff','--sync',saved.branch,'--confirm',plan.digest,'--private',a.remote),/pre-push/);
  assert.equal(a.git('ls-remote','--heads',a.remote).split('\n').length,1);
});

test('Git 配置内定义的写入钩子不能由交接自动执行',t=>{
  const a=fixture(t);
  const plan=a.json('handoff');
  a.git('config','hook.sample.command','node --version');
  a.git('config','hook.sample.event','reference-transaction');
  a.env.GIT_CONFIG=a.env.GIT_CONFIG_GLOBAL;
  assert.match(a.fail('handoff','--confirm',plan.digest),/reference-transaction/);
  delete a.env.GIT_CONFIG;
  a.git('config','hook.sample.event','pre-push');
  a.env.GIT_CONFIG=a.env.GIT_CONFIG_GLOBAL;
  const saved=a.json('handoff','--confirm',plan.digest);
  assert.match(a.fail('handoff','--sync',saved.branch,'--private',a.remote,'--confirm',plan.digest),/pre-push/);
  assert.equal(a.git('ls-remote','--heads',a.remote).split('\n').length,1);
});

test('缺少标为跳过检出的文件时，不能把不完整的工作区误认成主动删除',t=>{
  const a=fixture(t);
  a.git('update-index','--skip-worktree','old.txt');
  fs.unlinkSync(path.join(a.root,'old.txt'));
  assert.match(a.fail('handoff'),/跳过检出/);
});

test('新旧项目默认关闭发布，开关只影响当前项目，开工交接不依赖发布',t=>{
  const a=fixture(t);
  assert.match(a.fail('发布'),/未启用/);
  assert.equal(a.json('开工').releaseEnabled,false);
  a.j('release-mode','--set','on');
  assert.equal(a.json('开工').releaseEnabled,true);
  const b=fixture(t);
  assert.match(b.fail('release','--','app.js'),/未启用/);
  a.j('release-mode','--set','off');
  assert.match(a.fail('release'),/未启用/);
  assert.match(a.fail('release-mode','--set','maybe'),/on.*off/);
  assert.ok(a.json('交接').files.includes('app.js'));
});

test('发布要求结项且证据仍对应结项文件，只导出明确选定文件，不向远端写入',t=>{
  const a=fixture(t);
  a.j('release-mode','--set','on');
  assert.match(a.fail('发布'),/证据|检查|结项/);
  a.j(...a.verify);
  assert.match(a.fail('release'),/结项/);
  a.j('finish','--next','等待业务确认');
  assert.equal(a.json('发布').published,false);
  a.j('release-mode','--set','off');
  assert.match(a.fail('发布','--','app.js'),/未启用/);
  a.j('release-mode','--set','on');
  a.j('pause','--issue','等确认','--next','先暂停');
  assert.match(a.fail('发布','--','app.js'),/暂停/);
  a.j('resume','--next','检查文件');
  for(const name of ['.jiuge/state.json','../app.js','.git/config','absent.js']) {
    assert.match(a.fail('release','--',name),/文件/);
  }
  const result=a.json('release','--','app.js');
  assert.equal(result.published,false);
  assert.deepEqual(fs.readdirSync(result.directory),['app.js']);
  assert.equal(fs.readFileSync(path.join(result.directory,'app.js'),'utf8'),'module.exports=1;\n');
  a.write('app.js','module.exports=1; // changed\n');
  assert.match(a.fail('release','--','app.js'),/失效|变化/);
  a.j(...a.verify);
  assert.match(a.fail('release'),/结项版本/);
  assert.equal(a.git('ls-remote','--heads',a.remote).split('\n').length,1);
});
