'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash,randomUUID} = require('node:crypto');

const exists = p => fs.lstatSync(p,{throwIfNoEntry:false});
const sha = data => createHash('sha256').update(data).digest('hex');
const dir = root => path.join(root,'.jiuge');
const local = root => path.join(dir(root),'local');
const stateFile = root => path.join(dir(root),'state.json');
const proofFile = root => path.join(local(root),'proof.json');

function checkDir(p) {
  const item = exists(p);
  if (!item?.isDirectory() || item.isSymbolicLink()) throw Error('需使用本项目内的普通目录，拒绝链接或缺失目录 ' + p);
}
function findRoot(cwd) {
  let p = fs.realpathSync(cwd);
  for (;;) {
    if (exists(dir(p))) {
      checkDir(dir(p));
      if (exists(stateFile(p))) return p;
      return null;
    }
    if (exists(path.join(p,'.git')) || path.dirname(p) === p) return null;
    p = path.dirname(p);
  }
}
function read(file) {
  const item = exists(file);
  if (!item?.isFile() || item.isSymbolicLink() || item.size > 1024*1024) throw Error('项目记录不是普通文件或超过 1 MB');
  try { return JSON.parse(fs.readFileSync(file,'utf8')); }
  catch { throw Error('项目记录无法读取，请保留原文件并从历史恢复 ' + path.basename(file)); }
}
function atomic(file,data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  const body = JSON.stringify(data,null,2) + '\n';
  if (Buffer.byteLength(body)>1024*1024) throw Error('记录超过 1 MB，请先归档历史');
  fs.writeFileSync(tmp,body,{flag:'wx',mode:0o600});
  try { fs.renameSync(tmp,file); }
  finally { if (exists(tmp)) fs.unlinkSync(tmp); }
}
function state(root) {
  checkDir(dir(root));
  const s = read(stateFile(root));
  if (s?.version !== 1 || !s.name || !s.goal || !s.next || !Array.isArray(s.history) ||
      (s.task && (!s.task.id || !s.task.checks?.length || !Array.isArray(s.task.checks) ||
      !s.task.checks.every(c => typeof c === 'string' && c.length) || !Array.isArray(s.task.scope)))) {
    throw Error('项目记录缺字段或版本不兼容，未改动原文件');
  }
  // A 0.1.0 pause existed only in history. A later note did not resume work.
  if (!Object.hasOwn(s,'paused')) {
    const last=s.history.findLast(e=>['pause','resume','task','finish','cancel'].includes(e?.kind));
    s.paused=last?.kind==='pause' ? {at:last.at,issue:last.issue} : null;
  }
  return s;
}
function init(root,name,goal,next) {
  if (exists(dir(root))) throw Error('已存在 .jiuge，拒绝覆盖。请用 status 查看。');
  const parent = findRoot(root);
  if (parent) throw Error('上级已有九哥项目，请切到独立工作区');
  const now = new Date().toISOString();
  const seed = {version:1,name,goal,next,updated:now,task:null,history:[]};
  fs.mkdirSync(dir(root));
  fs.writeFileSync(path.join(dir(root),'.gitignore'),'/local/\n/*.tmp\n',{flag:'wx'});
  atomic(stateFile(root),seed);
}
function lock(root,fn) {
  checkDir(dir(root));
  if (!exists(local(root))) fs.mkdirSync(local(root));
  checkDir(local(root));
  const file = path.join(local(root),'write.lock');
  try { fs.writeFileSync(file,String(process.pid),{flag:'wx'}); }
  catch { throw Error('项目正在写入或存在残留锁，请确认没有其他操作再处理 .jiuge/local/write.lock'); }
  try { return fn(); } finally { fs.unlinkSync(file); }
}
function git(root,args) {
  const result = spawnSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',root,...args],
    {encoding:'utf8',timeout:3500,windowsHide:true,maxBuffer:12*1024*1024});
  return result.status === 0 ? result.stdout : null;
}
function gitInfo(root) {
  const top = git(root,['rev-parse','--show-toplevel']);
  if (!top) return exists(path.join(root,'.git')) ? 'Git 状态未核实' : '未关联 Git';
  const branch = git(root,['branch','--show-current'])?.trim() || '未指定分支';
  const commit = git(root,['rev-parse','--short','HEAD'])?.trim() || '无可读提交';
  const status = git(root,['status','--porcelain','--untracked-files=normal','--','.']);
  const changes = status == null ? '工作区状态未知' : status.trim() ? '有未提交改动' : '工作区干净';
  return [branch,commit,changes].join(' · ');
}

const ignored = p => ['.git','.jiuge','node_modules','.cache'].includes(p.split('/')[0]) ||
  p.split('/').some(x => x === 'node_modules' || x === '.git');
function files(root) {
  const result = git(root,['ls-files','-z','--cached','--others','--exclude-standard','--','.']);
  if (result != null) return [...new Set(result.split('\0').filter(x=>x && !ignored(x)))].sort();
  if (exists(path.join(root,'.git'))) throw Error('Git 文件清单不可用，无法核实版本');
  const all = [];
  function walk(base) {
    for (const item of fs.readdirSync(path.join(root,base),{withFileTypes:true})) {
      const rel = base + item.name;
      if (ignored(rel)) continue;
      if (item.isDirectory() && !item.isSymbolicLink()) walk(rel+'/');
      else all.push(rel);
    }
  }
  walk('');
  return all.sort();
}
function normalizeScope(input='') {
  const paths = input.split(',').map(x=>x.trim().replaceAll('\\','/').replace(/\/+$/,'')).filter(Boolean);
  if (input && !paths.length) throw Error('修改范围为空');
  for (const p of paths) if (/[:*?]/.test(p) || p.split('/').some(x=>!x || x==='.' || x==='..') || ignored(p)) {
    throw Error('请列出项目内相对路径，不使用通配符或上级目录');
  }
  return [...new Set(paths)];
}
// A deterministic digest includes untracked source too. Neither run Git hooks nor follow links.
function snapshot(root,scope=[]) {
  const entries = files(root);
  if(entries.length>20000) throw Error('文件超过 2 万个，未生成验证凭据');
  const full = createHash('sha256'), outside = createHash('sha256');
  let bytes=0, count=0;
  for(const rel of entries) {
    const file = path.resolve(root,rel);
    const relative=path.relative(root,file);
    if (path.isAbsolute(relative) || relative==='..' || relative.startsWith('..'+path.sep)) throw Error('文件路径超出项目');
    const item = exists(file);
    if (!item) continue;
    if (!item.isSymbolicLink() && !item.isFile()) throw Error('存在子模块或特殊文件，暂不支持完整核对');
    if ((bytes+=item.size)>128*1024*1024 || item.size>32*1024*1024) throw Error('超出首版核对容量，未生成验证凭据');
    if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('不读取目录链接下的文件');
    const key = item.isSymbolicLink() ? 'link:'+fs.readlinkSync(file) : 'file:'+sha(fs.readFileSync(file));
    const record = JSON.stringify([rel,key,item.mode & 0o111])+'\n';
    count++;
    full.update(record);
    if(scope.length && !scope.some(p=>rel===p || rel.startsWith(p+'/'))) outside.update(record);
  }
  return {digest:full.digest('hex'),outside:outside.digest('hex'),count};
}

function proof(root) {
  if(!exists(local(root))) return null;
  checkDir(local(root));
  if(!exists(proofFile(root))) return null;
  return read(proofFile(root));
}
function binding(task) {
  const {id,title,accept,checks,scope,outside,commands}=task;
  return sha(JSON.stringify({id,title,accept,checks,scope,outside,commands,evidence:2}));
}
function approvedResult(t,c,r) {
  if(r.name!==c || r.status!=='pass' || r.exit!==0 || r.incomplete) return false;
  const expected=t.commands?.find(x=>x.check===c)?.hash;
  if(expected && r.commandHash!==expected) return false;
  if(r.kind==='command') return Boolean(expected);
  const n=r.counts;
  return r.kind==='node-test' && n?.tests>0 && n.tests===n.pass &&
    ['fail','cancelled','skipped','todo'].every(k=>n[k]===0);
}
function gate(root,s=state(root),snap=null) {
  if(s.paused) return {ok:false,reason:'项目已暂停，待用户明确恢复'};
  const t = s.task;
  if(!t) return {ok:false,reason:'尚未建立带验收条件的任务'};
  const p = proof(root);
  if(!p || p.task!==t.id) return {ok:false,reason:'本机没有该任务的测试证据'};
  if(p.binding!==binding(t)) return {ok:false,reason:'任务或验收条件发生变化，请重新检查'};
  const cur=snap || snapshot(root,t.scope);
  if(t.scope.length && t.outside!==cur.outside) return {ok:false,reason:'约定范围外的文件也发生了变化，需核对差异'};
  if(cur.digest!==p.digest) return {ok:false,reason:'工作区已变化，旧结果失效'};
  const missing=t.checks.filter(c=>!p.results.some(r=>approvedResult(t,c,r)));
  if(missing.length) return {ok:false,reason:'未通过或缺少检查项 '+missing.join('、')};
  return {ok:true,reason:'当前文件版本的约定检查通过，业务验收另计'};
}

module.exports = {findRoot,init,lock,state,gitInfo,normalizeScope,snapshot,proof,gate,sha,binding,
  writeState:(root,data)=>atomic(stateFile(root),data),
  writeProof:(root,data)=>atomic(proofFile(root),data)};
