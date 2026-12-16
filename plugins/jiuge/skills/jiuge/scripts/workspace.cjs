'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {hostname} = require('node:os');
const {spawnSync} = require('node:child_process');
const {isUtf8} = require('node:buffer');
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
  const body = JSON.stringify(data,null,2) + '\n';
  if (Buffer.byteLength(body)>1024*1024) throw Error('记录超过 1 MB，请先归档历史');
  atomicText(file,body);
}
function atomicText(file,body,commit=fs.renameSync) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp,body,{flag:'wx',mode:0o600});
  try { commit(tmp,file); }
  finally { try { if (exists(tmp)) fs.unlinkSync(tmp); } catch { /* A committed write must not be rolled back over temp cleanup. */ } }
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
function init(root,name,goal,next,product=false) {
  if (exists(dir(root))) throw Error('已存在 .jiuge，拒绝覆盖。请用 status 查看。');
  const parent = findRoot(root);
  if (parent) throw Error('上级已有九哥项目，请切到独立工作区');
  const now = new Date().toISOString();
  const seed = {version:1,name,goal,next,updated:now,task:null,history:[]};
  fs.mkdirSync(dir(root));
  fs.writeFileSync(path.join(dir(root),'.gitignore'),'/local/\n/*.tmp\n',{flag:'wx'});
  if(product) seed.product={};
  atomic(stateFile(root),seed);
  if(product) lock(root,()=>require('./product.cjs').persist(root,state(root)));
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
// Paths are bytes. Never turn invalid input into a different legal
// name by silently inserting the Unicode replacement character.
function decodePaths(bytes) {
  if(!isUtf8(bytes)) throw Error('文件名不是有效的 UTF-8，无法完整核对路径，请先检查文件名');
  return bytes.toString('utf8');
}
// Inspect the selected project even when called from a tool using a
// different index or repository. Leave transport restrictions intact.
function gitEnvironment() {
  const env={...process.env};
  for(const key of Object.keys(env)) {
    if(/^GIT_(?:INDEX_FILE|DIR|WORK_TREE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CONFIG|(?:LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS)$/i.test(key)) delete env[key];
  }
  return env;
}
function git(root,args,input) {
  const paths=args[0]==='ls-files';
  const result = spawnSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',root,...args],
    {input,env:gitEnvironment(),encoding:paths ? 'buffer' : 'utf8',timeout:3500,windowsHide:true,maxBuffer:12*1024*1024});
  if(result.status!==0) return null;
  return paths ? decodePaths(result.stdout) : result.stdout;
}
// With a named lookup Git uses the same string for a missing attribute
// and an actual driver named "unspecified". --all omits missing attributes.
function attributes(root,paths) {
  const result=git(root,['check-attr','-z','--stdin','--all'],paths);
  if(result==null) return null;
  const parts=result.split('\0'), byFile=new Map();
  if(parts.pop()!=='' || parts.length%3!==0) return null;
  for(let i=0;i<parts.length;i+=3) {
    const name=parts[i];
    if(!byFile.has(name)) byFile.set(name,new Map());
    byFile.get(name).set(parts[i+1],parts[i+2]);
  }
  return byFile;
}
// Even read-only git status may invoke a clean/process driver to compare files.
function safeStatus(root) {
  const staged=git(root,['ls-files','--stage','-z','--','.']);
  if(staged==null || /(?:^|\0)160000 /.test(staged)) return null;
  const paths=git(root,['ls-files','--cached','--others','--exclude-standard','-z','--','.']);
  if(paths==null) return null;
  if(paths) {
    const attrs=attributes(root,paths);
    if(!attrs) return null;
    for(const file of attrs.values()) if(file.has('filter')) return null;
  }
  return git(root,['status','--porcelain','--no-renames','--ignore-submodules=all','--untracked-files=normal','--','.']);
}
function gitInfo(root) {
  const top = git(root,['rev-parse','--show-toplevel']);
  if (!top) return hasRepository(root) ? 'Git 状态未核实' : '未关联 Git';
  const branch = git(root,['branch','--show-current'])?.trim() || '未指定分支';
  const commit = git(root,['rev-parse','--short','HEAD'])?.trim() || '无可读提交';
  let status=null,whole=false;
  try {
    whole=fs.realpathSync(top.replace(/\r?\n$/,''))===root;
    status=safeStatus(root);
  } catch { /* A malformed path cannot be inspected safely. */ }
  if(!whole) {
    const local=status==null ? '状态未核实' : status.trim() ? '有未提交改动' : '未发现改动';
    return [branch,commit,'仅核对当前子目录，'+local+'。请在仓库根目录开工核对全仓和交接分支'].join(' · ');
  }
  const changes = status == null ? '工作区状态未核实' : status.trim() ? '有未提交改动' : '工作区干净';
  return [branch,commit,changes].join(' · ');
}

const ignored = p => ['.git','.jiuge','node_modules','.cache'].includes(p.split('/')[0]) ||
  p.split('/').some(x => x === 'node_modules' || x === '.git');
function indexModes(root) {
  const modes=new Map();
  const index=git(root,['ls-files','-t','--stage','-z','--','.']);
  if(index==null) throw Error('无法核对 Git 索引和文件权限');
  for(const entry of index.split('\0').filter(Boolean)) {
    const tab=entry.indexOf('\t');
    const [tag,mode,,stage]=entry.slice(0,tab).split(' ');
    if(tag==='S') throw Error('有文件被标为跳过检出，请在完整工作区核对交接');
    if(stage!=='0') throw Error('存在未解决的合并冲突，请保留现场并先核对');
    modes.set(entry.slice(tab+1),mode);
  }
  return modes;
}
// Bare backups have no .git child and need not end in ".git".
// Only inspect metadata names, without loading another project's config.
function isRepository(dir) {
  const has=name=>!!exists(path.join(dir,name));
  return has('.git') || (has('HEAD') && has('objects') && (has('refs') || has('reftable')));
}
// A project may be several levels below its repository or linked worktree.
// A failed Git query there must not silently enable the plain-folder fallback.
function hasRepository(root) {
  for(let dir=fs.realpathSync(root);;dir=path.dirname(dir)) {
    if(isRepository(dir)) return true;
    if(dir===path.dirname(dir)) return false;
  }
}
// On a case-folding checkout, opening the old name may still succeed.
// Check actual directory entries, including each containing directory.
function diskNames(root,inGit=true) {
  const directories=new Map();
  const repositories=new Map();
  function repositoryAt(dir) {
    if(!repositories.has(dir)) repositories.set(dir,isRepository(dir));
    return repositories.get(dir);
  }
  const setting=process.platform==='win32' ? 'true' : !inGit ? 'false' :
    git(root,['config','--bool','--default','false','--get','core.ignoreCase'])?.trim();
  if(setting!=='true' && setting!=='false') throw Error('无法核对 Git 文件名大小写设置');
  const ignoreCase=setting==='true';
  return (name,onRepository)=>{
    let parent=root;
    const parts=name.replace(/\/$/,'').split('/');
    for(let i=0;i<parts.length;i++) {
      if(!directories.has(parent)) {
        const entries=fs.readdirSync(parent,{withFileTypes:true});
        const exact=new Map(),folded=new Map();
        for(const entry of entries) {
          exact.set(entry.name,entry);
          const key=entry.name.toLowerCase();
          folded.set(key,(folded.get(key)||0)+1);
        }
        directories.set(parent,{exact,folded});
      }
      const {exact,folded}=directories.get(parent);
      const part=parts[i],entry=exact.get(part);
      if(ignoreCase && folded.get(part.toLowerCase())>1)
        throw Error('存在仅大小写不同的磁盘名称，Git 可能漏列文件，请核对 '+name);
      if(!entry) {
        if((ignoreCase && folded.has(part.toLowerCase())) || fs.existsSync(path.join(parent,part)))
          throw Error('磁盘名称与 Git 清单的大小写或拼写不一致，请核对 '+name);
        return;
      }
      // A previously tracked directory can become a repository later.
      // Stop before descending, for both .git files and .git directories.
      if(entry.isDirectory() && !entry.isSymbolicLink() && repositoryAt(path.join(parent,part))) {
        const repository=parts.slice(0,i+1).join('/');
        if(onRepository) return onRepository(repository);
        throw Error('请单独核对独立仓库 '+repository);
      }
      if(i+1===parts.length) return entry;
      if(entry.isSymbolicLink()) throw Error('不读取目录链接下的文件 '+name);
      if(!entry.isDirectory()) return;
      parent=path.join(parent,part);
    }
  };
}
function files(root) {
  const result = git(root,['ls-files','-z','--cached','--others','--exclude-standard','--','.']);
  if (result != null) {
    const names=[...new Set(result.split('\0').filter(x=>x && !ignored(x)))].sort();
    const trust=process.platform==='win32' ? 'false' : git(root,['config','--bool','--default','true','--get','core.fileMode'])?.trim();
    if(trust!=='true' && trust!=='false') throw Error('无法核对 Git 文件权限设置');
    return {names,modes:indexModes(root),trustDisk:trust==='true'};
  }
  if (hasRepository(root)) throw Error('Git 文件清单不可用，无法核实版本');
  const all = [];
  function walk(base) {
    for (const item of fs.readdirSync(path.join(root,base),{withFileTypes:true,encoding:'buffer'})) {
      const rel = base + decodePaths(item.name);
      if (ignored(rel)) continue;
      if (item.isDirectory() && !item.isSymbolicLink()) {
        // Even an empty inner repository must be caught before traversal.
        if(isRepository(path.join(root,rel))) throw Error('请单独核对独立仓库 '+rel);
        walk(rel+'/');
      } else all.push(rel);
    }
  }
  walk('');
  return {names:all.sort()};
}
function normalizeScope(input='',reserved=ignored) {
  const paths = input.split(',').map(x=>x.trim().replaceAll('\\','/').replace(/\/+$/,'')).filter(Boolean);
  if (input && !paths.length) throw Error('修改范围为空');
  for (const p of paths) if (/[:*?]/.test(p) || p.split('/').some(x=>!x || x==='.' || x==='..') || reserved(p)) {
    throw Error('请列出项目内相对路径，不使用通配符或上级目录');
  }
  return [...new Set(paths)];
}
const matchesPath=(paths,rel)=>paths.some(p=>rel===p || rel.startsWith(p+'/'));
// A deterministic digest includes untracked source too. Neither run Git hooks nor follow links.
function snapshot(root,scope=[],onFile,omit) {
  const {names:listed,modes,trustDisk}=files(root);
  // Handoff checks names during exclusion. All complete snapshots use
  // the same checks, including start, gate, verification and release.
  const checkName=omit ? null : diskNames(root,!!modes);
  const entries=omit ? listed.filter(name=>!omit(name)) : listed;
  if(entries.length>20000) throw Error('文件超过 2 万个，未生成验证凭据');
  const full = createHash('sha256'), outside = createHash('sha256'), diskOutside=createHash('sha256');
  const localModes=createHash('sha256'),diskFull=createHash('sha256');
  let bytes=0, count=0;
  for(const rel of entries) {
    if(modes?.get(rel)==='160000') throw Error('存在子模块，暂不支持完整核对');
    if(checkName) checkName(rel);
    const file = path.resolve(root,rel);
    const relative=path.relative(root,file);
    if (path.isAbsolute(relative) || relative==='..' || relative.startsWith('..'+path.sep)) throw Error('文件路径超出项目');
    const item = exists(file);
    if (!item) continue;
    if (!item.isSymbolicLink() && !item.isFile()) throw Error('存在子模块或特殊文件，暂不支持完整核对');
    if ((bytes+=item.size)>128*1024*1024 || item.size>32*1024*1024) throw Error('超出首版核对容量，未生成验证凭据');
    if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('不读取目录链接下的文件');
    const data=item.isSymbolicLink() ? null : fs.readFileSync(file);
    const key = data ? 'file:'+sha(data) : 'link:'+fs.readlinkSync(file);
    // Git carries one executable flag. Hash that same flag on both
    // systems, regardless of whether it came from the index or disk.
    const diskExec=!!(item.mode & 0o100),indexMode=modes?.get(rel);
    const executable=trustDisk || !indexMode ? diskExec : indexMode==='100755';
    if(onFile) onFile(rel,data,item.mode,executable);
    // Reproduce the old scope and finish records in the same read.
    // Local verification always uses the current digest and both modes.
    const external=scope.length && !matchesPath(scope,rel);
    const diskRecord=JSON.stringify([rel,key,item.mode & 0o111])+'\n';
    diskFull.update(diskRecord);
    if(external) diskOutside.update(diskRecord);
    // With core.symlinks=false a link looks like a regular text file.
    // Changing the Git type changes the version even if the bytes match.
    const versionKey=indexMode==='120000' ? 'git-link:'+key : key;
    const record = JSON.stringify([rel,versionKey,executable ? 0o111 : 0])+'\n';
    // Either side can change independently. A local test must account
    // for both even though only one controls the exported file.
    localModes.update(JSON.stringify([rel,item.mode & 0o111,indexMode ?? (diskExec?'100755':'100644')])+'\n');
    count++;
    full.update(record);
    if(external) outside.update(record);
  }
  return {digest:full.digest('hex'),diskDigest:diskFull.digest('hex'),localModes:localModes.digest('hex'),
    outside:outside.digest('hex'),diskOutside:diskOutside.digest('hex'),count};
}
function sameLocalFiles(a,b) {
  return a.digest===b.digest && a.localModes===b.localModes;
}

// Ignore rules do not protect files already in the index. A proof
// transferred by Git must never attest to this machine's checkout.
function checkPrivateIndex(root,required=false) {
  const tracked=git(root,['ls-files','--cached','-z','--',':(icase,literal).jiuge/local']);
  if(tracked==null && (required || hasRepository(root))) throw Error('无法核实本机记录的 Git 跟踪状态');
  if(tracked) throw Error('本机记录已被 Git 跟踪，请先核对 .jiuge/local 并在当前电脑重新验证');
}
// Removing a copied proof from the index does not make it local.
// Keep checkout identity out of shared state and read-only operations.
function checkoutId(root) {
  // Some systems report ctime as birthtime. Creating a proof or
  // removing a lock changes that timestamp, but not the directory ID.
  const ids=[root,local(root)].map(directory=>{
    const {dev,ino}=fs.statSync(directory,{bigint:true});
    return [String(dev),String(ino)];
  });
  return sha(JSON.stringify([hostname(),process.platform,fs.realpathSync(root),ids]));
}
function proof(root) {
  if(!exists(local(root))) return null;
  checkDir(local(root));
  if(!exists(proofFile(root))) return null;
  checkPrivateIndex(root);
  const result=read(proofFile(root));
  return result?.checkout===checkoutId(root) ? result : null;
}
// Exclude task progress and trial feedback, which only exist after approval.
function productBinding({plan,impact,direction,ui,ip,build}) {
  return sha(JSON.stringify({plan,impact,direction,ui,ip,build}));
}
function nearLimit(s) {
  // Reserve room within the existing 1 MiB cap for withdrawal, pause and
  // disabling release, including repeated UTF-8 notes in both state and history.
  return Buffer.byteLength(JSON.stringify(s,null,2))+1>1024*1024-32*1024;
}
function binding(task) {
  const {id,title,accept,checks,scope,outside,outsideVersion,commands,productDigest}=task;
  return sha(JSON.stringify({id,title,accept,checks,scope,outside,outsideVersion,commands,productDigest,evidence:2}));
}
function approvedResult(t,c,r) {
  if(t.productDigest && r.productDigest!==t.productDigest) return false;
  if(r.name!==c || r.status!=='pass' || r.exit!==0 || r.incomplete) return false;
  const expected=t.commands?.find(x=>x.check===c)?.hash;
  if(expected && r.commandHash!==expected) return false;
  if(r.kind==='command') return Boolean(expected);
  const n=r.counts;
  return r.kind==='node-test' && n?.tests>0 && n.tests===n.pass &&
    ['fail','cancelled','skipped','todo'].every(k=>n[k]===0);
}
function gate(root,s=state(root),snap=null) {
  if(s.paused) return {ok:false,reason:'项目已暂停，等你说继续再动手'};
  const t = s.task;
  if(!t) return {ok:false,reason:'尚未建立任务，得先说好这次要做什么、怎样才算做好'};
  if(s.product ? t.productDigest!==productBinding(s.product) : t.productDigest!==undefined)
    return {ok:false,reason:'产品方案或选择变了，请重新确认制作内容和任务'};
  if(s.product && nearLimit(s)) return {ok:false,reason:'项目记录快满了，请先核对并归档历史'};
  if(s.product && (!s.product.build || s.product.taskId!==t.id || s.product.feedback?.result==='changes'))
    return {ok:false,reason:'方案或反馈有变化，之前的检查不能代替新任务'};
  if(s.product) {
    try { require('./product.cjs').checkPreviews(root,s.product); }
    catch { return {ok:false,reason:'预览有变化或无法核对，请先核实用户选定的版本'}; }
  }
  const p = proof(root);
  if(!p || p.task!==t.id) return {ok:false,reason:'这台电脑上还没有这次的检查结果'};
  if(p.binding!==binding(t)) return {ok:false,reason:'这次要做的事或检查要求变了，得重新检查'};
  const cur=snap || snapshot(root,t.scope);
  if(t.outsideVersion!==undefined && t.outsideVersion!==2) return {ok:false,reason:'我没看懂之前的记录，还得确认哪些文件可以改'};
  const outside=t.outsideVersion===2 ? cur.outside : cur.diskOutside;
  if(t.scope.length && t.outside!==outside) return {ok:false,reason:'说好的范围外也有文件变了，得先看看改了什么'};
  if(!sameLocalFiles(cur,p)) return {ok:false,reason:'文件有变化，得重新查一遍'};
  const missing=t.checks.filter(c=>!p.results.some(r=>approvedResult(t,c,r)));
  if(missing.length) return {ok:false,pending:missing.length,reason:'这些检查还没做完或没通过 '+missing.join('、')};
  // Product feedback, formal sign-off and release must all refer to the
  // same finished task. Running the checks again cannot rewrite its terms.
  if(s.product && t.finished) {
    const finish=s.history.findLast(e=>e.kind==='finish' && e.task===t.id);
    if(!finish || finish.at!==t.finished || finish.binding!==p.binding || finish.digestVersion!==2)
      return {ok:false,reason:'要求和结项时的条件不一致，请按新任务重新检查'};
    // The portable digest includes Git's execution flags. Local execution
    // modes may differ across platforms. Acceptance still needs current modes.
    const otherPlatform=finish.platform && finish.platform!==process.platform;
    if(finish.digest!==p.digest || (!otherPlatform && finish.localModes!==p.localModes))
      return {ok:false,reason:'文件和结项时不同，请按新任务检查后再请用户试用'};
  }
  return {ok:true,reason:'说好的检查都通过了，用起来是否合适还要看你的实际体验'};
}

module.exports = {findRoot,init,lock,state,gitInfo,attributes,ignored,decodePaths,gitEnvironment,normalizeScope,matchesPath,snapshot,proof,gate,sha,binding,checkPrivateIndex,
  productBinding,nearLimit,indexModes,diskNames,isRepository,hasRepository,sameLocalFiles,atomic,atomicText,checkDir,read,writeState:(root,data)=>atomic(stateFile(root),data),
  writeProof:(root,data)=>{checkPrivateIndex(root);atomic(proofFile(root),{...data,checkout:checkoutId(root)});}};
