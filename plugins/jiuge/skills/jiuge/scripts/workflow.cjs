'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const ws=require('./workspace.cjs');
const product=require('./product.cjs');

// Only explicit start/check/sync can contact a remote. The host verifies
// visibility, authorizations and project-specific publishing requirements.
const prefix='codex/jiuge-handoff/';
function git(root,args,{input,env={},optional=false}={}) {
  const hooks=args[0]==='rev-parse' ? [] : ['-c','core.hooksPath=/dev/null'];
  const environment={...ws.gitEnvironment(),GIT_TERMINAL_PROMPT:'0',...env};
  const paths=args[0]==='ls-files';
  const r=spawnSync('git',['--no-optional-locks','--no-replace-objects','-c','core.fsmonitor=false',
    ...hooks,...args],{cwd:root,input,encoding:paths ? 'buffer' : 'utf8',windowsHide:true,
    env:environment,timeout:30000,maxBuffer:16*1024*1024});
  if(r.status===0 && paths) return ws.decodePaths(r.stdout);
  if(r.status===0) return r.stdout.replace(/\r?\n$/,'');
  if(args[0]==='config' && args.includes('--get-regexp') && r.status===1 && !r.stderr) return '';
  if(optional) return null;
  // Git error output may include a URL with credentials.
  throw Error('Git '+args[0]+' 失败，结果未核实，请检查目录、权限和连接');
}
function repoRoot(root) {
  const top=git(root,['rev-parse','--show-toplevel'],{optional:true});
  return !!top && fs.realpathSync(top)===root;
}
function refs(text) {
  return text.split('\n').filter(line=>/^[a-f0-9]+\trefs\/heads\//.test(line)).map(line=>{
    const [commit,ref]=line.split('\t');
    return {commit,branch:ref.slice('refs/heads/'.length)};
  }).sort((a,b)=>b.branch.localeCompare(a.branch));
}
function validateRemote(root,url) {
  const origin=git(root,['remote','get-url','--all','origin']);
  if(origin!==url || /[\r\n?#]/.test(url) || !(path.isAbsolute(url) ||
    /^(?:https:\/\/|ssh:\/\/(?:git@)?|git@)[\w.-]+[:/][\w./-]+$/.test(url))) {
    throw Error('请核对 origin 并指定相同的无凭据仓库地址或本地绝对路径');
  }
}
function remoteRefs(root,url) {
  validateRemote(root,url);
  const text=git(root,['ls-remote','--symref','--','origin','HEAD','refs/heads/*']);
  const defaultBranch=text.match(/^ref: refs\/heads\/([^\t]+)\tHEAD$/m)?.[1] || null;
  return {defaultBranch,list:refs(text)};
}
function gateInfo(root,state) {
  try { return ws.gate(root,state); }
  catch(error) { return {ok:false,reason:'未核实本机凭据：'+error.message}; }
}
function start(root,state,remote) {
  const info={root,connected:Boolean(state),git:ws.gitInfo(root),remote:null};
  if(state) Object.assign(info,{name:state.name,goal:state.goal,task:state.task,paused:state.paused,
    product:state.product,step:product.step(state),
    next:state.next,history:state.history.slice(-6),gate:gateInfo(root,state),releaseEnabled:state.releaseEnabled===true});
  if(state?.product) {
    try {
      if(!product.checkArchive(root,state,true)) info.archiveWarning='项目档案缺失或与进度不一致，请先核对手写原稿。';
    } catch { info.archiveWarning='项目档案暂时读不了，请先保留原稿。'; }
    try { product.checkPreviews(root,state.product,['ui','ip'].filter(key=>state.product[key])); }
    catch { info.previewWarning='预览有变化或缺失，之前的确认不能用于当前版本。请先核对。'; }
  }
  if(!repoRoot(root)) {
    if(remote) throw Error('请在 Git 仓库根目录核对远端');
    return info;
  }
  info.branch=git(root,['branch','--show-current']);
  info.head=git(root,['rev-parse','--verify','HEAD'],{optional:true});
  info.handoffs=refs(git(root,['for-each-ref','--format=%(objectname)%09%(refname)','refs/heads/'+prefix]));
  if(remote) {
    const {list,defaultBranch}=remoteRefs(root,remote);
    info.remote={defaultBranch,head:list.find(r=>r.branch===info.branch)?.commit || null,
      main:list.find(r=>r.branch===defaultBranch)?.commit || null,
      handoffs:list.filter(r=>r.branch.startsWith(prefix))};
  }
  return info;
}

// This is a backstop, not a substitute for reviewing the entire file list.
function sensitive(name) {
  if(/(^|\/)\.(?:git|jiuge|cache)(\/|$)/i.test(name) && !['.jiuge/state.json','.jiuge/.gitignore'].includes(name)) return true;
  return name.split('/').some(p=>/^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.gnupg|\.git-credentials|id_(?:rsa|ed25519|ecdsa)|credentials(?:\..*)?|secrets?(?:\..*)?|.*\.(?:key|p12|pem|pfx|log))$/i.test(p)
    && p!=='.env.example');
}
// A raw snapshot would bypass encryption, LFS or an encoding conversion.
// Inspect attributes without invoking repository-defined filters.
function checkAttributes(root,names,lineEndings=new Map()) {
  const warnings=[];
  if(!names.length) return warnings;
  const attrs=ws.attributes(root,names.join('\0')+'\0');
  if(!attrs) throw Error('无法完整核对 Git 文件属性');
  const auto=git(root,['config','--default','false','--get','core.autocrlf']).toLowerCase();
  for(const name of names) {
    const active=attrs.get(name) || new Map();
    for(const key of ['filter','working-tree-encoding','ident']) {
      // Only ident is a boolean. A filter named "unset" can be real.
      if(key==='ident' && active.get(key)!=='set') continue;
      if(active.has(key)) throw Error('文件使用需单独处理的 Git 属性 '+key+'，请核对 '+name);
    }
    const lines=lineEndings.get(name);
    if(!lines || active.get('text')==='unset') continue;
    const eol=active.get('eol');
    // The branch stores the working bytes, not Git's normalized index
    // bytes. Even a checkout with matching CRLF can appear modified.
    if(lines.crlf && (active.get('text')==='set' || active.get('crlf')==='set' || eol==='crlf' || eol==='lf'))
      warnings.push(name+' 按原样保存 CRLF，Git 入库时可能转为 LF，换机后未编辑也可能显示修改，请核对差异');
    if((eol==='crlf' && lines.lf) || (eol==='lf' && lines.crlf))
      warnings.push(name+' 的工作区换行与 eol='+eol+' 不一致，检出后需核对文件字节和任务范围');
    else if(!eol && (active.has('text') || active.has('crlf') || !['false','no','off','0'].includes(auto)))
      warnings.push(name+' 的换行由检出环境决定，换机后需重新核对');
  }
  return warnings;
}
// Both spellings can exist on the source disk. Inspect only the paths
// that will actually travel, including the directory components.
function checkoutWarnings(names) {
  const root=new Map(),warnings=[];
  for(const name of names) {
    let level=root;
    for(const part of name.split('/')) {
      if(/[<>:"|?*\x00-\x1f]|[. ]$|^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])(?:\.|$)/i.test(part)) {
        warnings.push(name+' 含 Windows 不支持的名称，不能保证在该系统上完整恢复');
        break;
      }
      const key=part.normalize('NFC').toUpperCase();
      const prior=level.get(key);
      if(prior && part!==prior.part) {
        warnings.push(prior.name+' 和 '+name+' 的文件或目录名称可能冲突，Windows 上可能无法同时恢复，请在区分大小写的系统中核实');
        break;
      }
      if(!prior) level.set(key,{part,name,children:new Map()});
      level=level.get(key).children;
    }
  }
  return warnings;
}
function checkLocalProtection(root,inGit) {
  const name='.jiuge/.gitignore';
  const rule=fs.lstatSync(path.join(root,name),{throwIfNoEntry:false});
  if(!rule?.isFile() || rule.size>1024*1024) throw Error('请核对项目记录文件 '+name);
  if(!inGit) {
    // Without a repository, Git cannot evaluate this file. Require the
    // literal directory rule after any negation, rather than guessing
    // which custom patterns would apply when a repository is created.
    const body=fs.readFileSync(path.join(root,name),'utf8');
    let protectedLocal=false;
    for(const line of body.replace(/^\uFEFF/,'').split(/\r?\n/)) {
      if(line.startsWith('!')) protectedLocal=false;
      if(/^\/?local\/? *$/.test(line)) protectedLocal=true;
    }
    if(body.includes('\0') || !protectedLocal)
      throw Error('请核对 .jiuge/.gitignore，在取消忽略的规则之后单独写一行 /local/ 保护本机目录');
    return;
  }
  ws.checkPrivateIndex(root,true);
  const local=git(root,['check-ignore','--no-index','-v','-z','--stdin'],{input:'.jiuge/local/\0',optional:true})?.split('\0');
  const prefix=git(root,['rev-parse','--show-prefix']);
  if(local?.[0]!==prefix+name || !local[2] || local[2].startsWith('!'))
    throw Error('请先核对 .jiuge/.gitignore 对本机 local 目录的保护');
}
function protectLocal(root) {
  const inGit=git(root,['rev-parse','--is-inside-work-tree'],{optional:true})==='true';
  if(!inGit && ws.hasRepository(root)) throw Error('Git 状态没查清楚，暂时不能使用本机偏好。');
  checkLocalProtection(root,inGit);
}
function buildPlan(root,exclude,draft) {
  const checkName=ws.diskNames(root);
  const records=['.jiuge/state.json','.jiuge/.gitignore'];
  const state=ws.state(root);
  const previews=new Map(),rawPreviews=new Map();
  const pendingPreviews=[];
  let archivePending=false;
  function previewProblem(reason) {
    if(!draft && !state.paused && (!state.task || state.task.finished))
      throw Error(reason+'。若要保留未定稿的现场，用 --draft yes 重新核对交接清单。');
    pendingPreviews.push(reason+'。只保存进度，当前预览需要重新核对，不能沿用旧确认。');
  }
  if(state.product) {
    if(product.checkArchive(root,state,draft)) records.push(product.file);
    else if(draft) archivePending=true;
    else throw Error('缺项目档案，请先用 archive 补齐');
    // Selection and build checks use the complete sets, including alternatives.
    // Match only files already in the handoff. Never force-add ignored files.
    for(const group of [state.product.ui,state.product.ip]) {
      if(!group) continue;
      const choices=group.options.map((name,i)=>({name,digest:group.digests[i]}));
      for(const {name,digest,raw} of [...choices,...group.assets]) {
        if(!digest) {
          try { product.previewEntry(root,name,true); }
          catch { previewProblem('预览名称已有同名文件或无法核实 '+name); }
          continue;
        }
        if((previews.has(name) && previews.get(name)!==digest) || (raw && rawPreviews.has(name) && rawPreviews.get(name)!==raw))
          previewProblem('预览有不同版本，请先核对 '+name);
        previews.set(name,digest);
        if(raw) rawPreviews.set(name,raw);
      }
    }
  }
  // Exclusion can acknowledge tracked dependencies even when they are
  // outside the verification scope. Required project records stay mandatory.
  const skip=ws.normalizeScope(exclude,p=>p==='.jiuge' || records.includes(p) || p.split('/').includes('.git'));
  // Before splitting a comma list can cause a different file to be
  // selected, compare it with complete file and directory names.
  const delimited=','+exclude.replaceAll('\\','/').replace(/\/+($|,)/g,'$1')+',';
  function checkComma(name) {
    if(!exclude.includes(',') || !name.includes(',')) return;
    for(let end=name.length;end>0;end=name.lastIndexOf('/',end-1)) {
      const part=name.slice(0,end);
      if(part.includes(',') && delimited.includes(','+part+',')) throw Error('排除路径包含逗号且可能被拆分，请单独核对 '+part);
    }
  }
  const excluded=[],entries=[],lineEndings=new Map();
  const algorithm=git(root,['rev-parse','--show-object-format']);
  const modes=ws.indexModes(root);
  // A gitlink can have no directory at all. Check the index before
  // walking disk so that an uninitialized module never vanishes silently.
  const modules=new Set(),nested=new Set();
  for(const [name,mode] of modes) {
    if(mode!=='160000') continue;
    checkComma(name);
    if(!ws.matchesPath(skip,name)) throw Error('交接不包含子模块，请单独核对并明确排除 '+name);
    modules.add(name);
    excluded.push(name);
  }
  function excludeRepository(name) {
    checkComma(name);
    if(!ws.matchesPath(skip,name)) throw Error('请单独核对并明确排除独立仓库 '+name);
    if(!nested.has(name)) excluded.push(name);
    nested.add(name);
    return null;
  }
  function omit(name) {
    // An untracked nested repository is listed with a final slash.
    // Never descend into it, even to determine its exclusion status.
    const directory=name.endsWith('/');
    if(directory) name=name.slice(0,-1);
    if(modules.has(name)) return true;
    const item=checkName(name,excludeRepository);
    if(item===null) return true;
    if(!item) {
      if(!modes.has(name)) throw Error('工作区文件已变化，请重新核对 '+name);
      return true;
    }
    if(directory) {
      if(!item.isDirectory()) throw Error('工作区文件已变化，请重新核对 '+name);
      excludeRepository(name);
      return true;
    }
    checkComma(name);
    const remove=sensitive(name) || ws.matchesPath(skip,name);
    // A tracked file replaced by a directory has its children listed
    // separately. The old entry no longer represents a file on disk.
    if(modes.has(name) && item.isDirectory()) return true;
    if(!remove) return false;
    excluded.push(name);
    return true;
  }
  function collect(name,data,mode,executable=false) {
    if(!data || modes.get(name)==='120000' || /[\r\n"\\]/.test(name))
      throw Error('交接不支持链接或特殊文件名，请核实 '+name);
    if(previews.has(name)) {
      if(product.previewDigest(name,data)!==previews.get(name) || (rawPreviews.has(name) && ws.sha(data)!==rawPreviews.get(name)))
        previewProblem('预览已变化，请核对当时展示的版本 '+name);
      previews.delete(name);
    }
    const oid=createHash(algorithm).update('blob '+data.length+'\0').update(data).digest('hex');
    if(data.includes(10) && !data.includes(0))
      lineEndings.set(name,{lf:/(^|[^\r])\n/.test(data.toString('latin1')),crlf:data.includes('\r\n')});
    entries.push({name,oid,mode:executable?'100755':'100644'});
  }
  ws.snapshot(root,[],collect,omit);
  if(previews.size) previewProblem('交接清单缺少预览，请核对文件是否还在或被排除了。'+[...previews.keys()].join('、'));
  for(const name of records) {
    checkName(name);
    const file=path.join(root,name);
    const item=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!item?.isFile() || item.size>(name===product.file ? 4 : 1)*1024*1024) throw Error('请核对项目记录文件 '+name);
    if(name.endsWith('.gitignore')) checkLocalProtection(root,true);
    collect(name,fs.readFileSync(file),0);
  }
  const names=entries.map(e=>e.name);
  const warnings=checkAttributes(root,names,lineEndings).concat(checkoutWarnings(names),pendingPreviews);
  if(archivePending) {
    excluded.push(product.file);
    warnings.push('项目档案缺失、无法读取或与进度不一致。原稿留在原处，本次只交接已核对的进度，不能当作验收通过。');
  }
  for(const name of modules) warnings.push('已排除子模块 '+name+'，请单独核对并交接');
  // Snapshot skips these directories before calling omit(). Reconcile
  // tracked paths against the index without opening ignored files.
  for(const name of modes.keys()) {
    if(!ws.ignored(name) || records.includes(name) || modules.has(name) || (archivePending && name===product.file)) continue;
    const item=checkName(name,excludeRepository);
    if(item===null) continue;
    if(!item || item.isDirectory()) {
      warnings.push(name+' 已被 Git 跟踪，原文件在磁盘上已不存在，未计入排除项');
      continue;
    }
    checkComma(name);
    excluded.push(name);
    warnings.push(name+' 已被 Git 跟踪，属于默认排除目录，未写入交接分支');
  }
  for(const name of nested) warnings.push('已排除独立仓库 '+name+'，请单独核对并交接');
  const missing=skip.filter(p=>!excluded.some(name=>name===p || name.startsWith(p+'/')));
  if(missing.length) throw Error('排除项未匹配，请核对路径和大小写 '+missing.join('、'));
  return {entries,excluded,warnings,previewPending:pendingPreviews.length>0,digest:ws.sha(JSON.stringify([entries,excluded,warnings]))};
}

function checkWriteHooks(root,events) {
  // Git can register hooks in config as well as in the hooks directory.
  const configured=git(root,['config','--null','--get-regexp','^hook\\..*\\.event$'])
    .split('\0').map(entry=>entry.slice(entry.lastIndexOf('\n')+1));
  for(const event of events) {
    const hook=git(root,['rev-parse','--git-path','hooks/'+event]);
    if(configured.includes(event) || fs.lstatSync(path.resolve(root,hook),{throwIfNoEntry:false}))
      throw Error('仓库配置了 '+event+'，请保留现场并按项目要求审阅钩子');
  }
}
function saveBranch(root,plan) {
  checkWriteHooks(root,['post-index-change','reference-transaction']);
  // Use a separate index and parentless commit. No hidden prior commits, no
  // checkout, no changes to HEAD, staging or the working copy.
  const index=path.join(root,'.jiuge','local','index-'+randomUUID());
  const env={GIT_INDEX_FILE:index};
  try {
    const names=plan.entries.map(e=>e.name+'\n').join('');
    const ids=git(root,['hash-object','-w','--no-filters','--stdin-paths'],{input:names}).split('\n');
    if(ids.length!==plan.entries.length || plan.entries.some((e,i)=>e.oid!==ids[i]))
      throw Error('生成交接时文件有变化，请重新核对');
    const input=plan.entries.map(e=>e.mode+' '+e.oid+'\t'+e.name+'\0').join('');
    git(root,['update-index','-z','--index-info'],{input,env});
    const tree=git(root,['write-tree'],{env});
    const stamp=new Date().toISOString().replace(/\D/g,'');
    const identity={GIT_AUTHOR_NAME:'Jiuge',GIT_AUTHOR_EMAIL:'jiuge@localhost',
      GIT_COMMITTER_NAME:'Jiuge',GIT_COMMITTER_EMAIL:'jiuge@localhost'};
    const commit=git(root,['commit-tree',tree,'-m','九哥交接 · 开发现场，未作为发布版本验收\n\n'+plan.digest],{env:identity});
    const branch=prefix+stamp+'-'+commit.slice(0,12);
    git(root,['update-ref','refs/heads/'+branch,commit,'']);
    return {branch,commit,tree,synced:false};
  } finally {
    fs.rmSync(index,{force:true});
  }
}
function localCommit(root,branch) {
  if(!branch.startsWith(prefix) || !/^\d{17}-[a-f0-9]{12}$/.test(branch.slice(prefix.length)))
    throw Error('请核对九哥交接分支');
  const commit=git(root,['rev-parse','--verify','refs/heads/'+branch]);
  if(!branch.endsWith('-'+commit.slice(0,12))) throw Error('本地交接分支已变动');
  return commit;
}
function checkRemote(root,url,branch,commit) {
  if(!remoteRefs(root,url).list.some(r=>r.branch===branch && r.commit===commit))
    throw Error('未核实远端交接分支与本地提交一致，请保留本地分支');
  return {branch,commit,synced:true};
}
// --private is the caller's explicit attestation after checking visibility
// with the hosting service. Git itself cannot report repository visibility.
function sync(root,url,branch,plan) {
  if(!url) throw Error('需先核实私库归属、可见性和用户授权，再明确给出 --private 地址');
  validateRemote(root,url);
  if(git(root,['config','--null','--get-regexp','^remotes\\.origin$']))
    throw Error('存在名为 origin 的远端组，不能确定唯一推送目标');
  if(git(root,['remote','get-url','--push','--all','origin'])!==url ||
    git(root,['ls-remote','--get-url','--',url])!==url)
    throw Error('推送地址与核对的 origin 不一致，未上传');
  const commit=localCommit(root,branch);
  const header=git(root,['cat-file','commit',commit]).split('\n\n')[0];
  const files=git(root,['ls-tree','-rz',commit]).split('\0').filter(Boolean).sort();
  const reviewed=plan.entries.map(e=>e.mode+' blob '+e.oid+'\t'+e.name).sort();
  if(/^parent /m.test(header) || files.length!==reviewed.length || files.some((v,i)=>v!==reviewed[i]))
    throw Error('交接提交与已核对文件不一致，请重新交接');
  const existing=remoteRefs(root,url).list.find(r=>r.branch===branch);
  if(existing && existing.commit!==commit) throw Error('远端已有不同的同名分支，未覆盖');
  if(!existing) {
    checkWriteHooks(root,['pre-push','reference-transaction']);
    // Use the exact remote name verified above. Passing its URL directly
    // would reapply pushInsteadOf even if origin has an explicit pushurl.
    git(root,['push','--no-follow-tags','--recurse-submodules=no','--','origin',commit+':refs/heads/'+branch]);
  }
  return checkRemote(root,url,branch,commit);
}
function handoff(root,get) {
  if(!repoRoot(root)) throw Error('交接分支需要独立 Git 仓库，现有项目文件和记忆已保留');
  const check=get('check',''), remote=get('remote',''), confirm=get('confirm',''), exclude=get('exclude','');
  const branch=get('sync',''), url=get('private','');
  const draft=get('draft','');
  if(draft && draft!=='yes') throw Error('交接未定稿预览请使用 --draft yes');
  if(check || remote) {
    if(!check || !remote || confirm || exclude || branch || url || draft)
      throw Error('请仅提供 --check 交接分支和 --remote 仓库地址');
    return checkRemote(root,remote,check,localCommit(root,check));
  }
  if((branch || url) && (!branch || !confirm)) throw Error('同步私库需指定 --sync 分支和 --confirm 清单摘要');
  const s=ws.state(root);
  const plan=buildPlan(root,exclude,draft==='yes');
  // Rechecking a full proof would reopen the files just excluded.
  const gate=plan.previewPending ? {ok:false,reason:'预览还要重新核对，这份交接只保存进度。'} :
    plan.excluded.length ? {ok:false,reason:'交接有排除项，未核实完整工作区的凭据。请单独运行 gate 核对。'} : gateInfo(root,s);
  const summary={digest:plan.digest,files:plan.entries.map(e=>e.name),excluded:plan.excluded,warnings:plan.warnings,gate};
  if(!confirm) return summary;
  if(plan.digest!==confirm) throw Error('交接清单、文件或项目记忆有变化，请重新核对');
  if(branch) return {...summary,...sync(root,url,branch,plan)};
  return {...summary,...saveBranch(root,plan)};
}

function release(root,names) {
  const s=ws.state(root);
  if(s.releaseEnabled!==true) throw Error('当前项目未启用发布。开工和交接可照常使用。');
  const finish=s.history.findLast(e=>e.kind==='finish' && e.task===s.task?.id);
  if(!s.task?.finished || !finish) throw Error('尚未技术结项，不能准备发布');
  const selected=new Set(names), files=new Map();
  if(s.task.scope.length) for(const name of selected) {
    if(!ws.matchesPath(s.task.scope,name)) throw Error('文件不在本次任务的核验范围内 '+name);
  }
  const inGit=git(root,['rev-parse','--is-inside-work-tree'],{optional:true})==='true';
  if(!inGit && ws.hasRepository(root)) throw Error('Git 状态没查清楚，暂时不能导出这个项目。');
  checkLocalProtection(root,inGit);
  const modes=inGit ? ws.indexModes(root) : null;
  const snapshot=ws.snapshot(root,s.task.scope,(name,data,mode,executable)=>{
    if(!selected.has(name)) return;
    const internal=/(?:^|[\\/])(?:dev_logs|AGENTS(?:\.override)?\.md|CLAUDE(?:\.local)?\.md|\.claude[\\/]rules|\.jiuge|\.git)(?:[\\/]|$)/i;
    if(!data || sensitive(name) || internal.test(name))
      throw Error('禁止发布私人记录、链接或敏感文件 '+name);
    files.set(name,{data,mode,executable});
  });
  const gate=ws.gate(root,s,snapshot);
  if(!gate.ok) throw Error(gate.reason);
  if(s.product && !product.tried(s,ws.proof(root))) throw Error('这版还没有用户试用后确认的记录。');
  const legacy=finish.digestVersion===undefined && s.task.outsideVersion===undefined;
  if(!legacy && finish.digestVersion!==2) throw Error('无法识别结项版本，请核实原验收记录');
  // Old records only kept the title, check list and binding events.
  // Do not infer a modern binding from the task's current contents.
  const sameTerms=legacy ?
    finish.title===s.task.title && JSON.stringify(finish.checks)===JSON.stringify(s.task.checks) &&
      !s.history.slice(s.history.indexOf(finish)+1).some(e=>e.task===s.task.id && e.kind==='bind') :
    finish.binding===ws.binding(s.task);
  if(!sameTerms || finish.at!==s.task.finished) throw Error('验收条件与结项记录不符，请重新验收');
  if(finish.digest!==(legacy ? snapshot.diskDigest : snapshot.digest))
    throw Error('当前文件与结项版本不同，请为新版本重新验收');
  if(files.size!==selected.size) throw Error('只能选择当前核验范围内的普通文件，使用项目相对路径');
  if(files.size && modes) {
    for(const name of files.keys()) if(modes.get(name)==='120000') throw Error('禁止发布 Git 索引中的链接文件 '+name);
    checkAttributes(root,[...files.keys()]);
  }
  const result={digest:snapshot.digest,gate,published:false,files:[],warnings:[]};
  if(legacy) result.warnings.push('旧版结项未保存完整验收条件和 Git 执行标记，分发前请另行核实');
  if(files.size) {
    result.directory=fs.mkdtempSync(path.join(root,'.jiuge','local','release-'));
    for(const [name,{data,mode,executable}] of files) {
      const dest=path.join(result.directory,name);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      const permissions=executable ? (mode & 0o777) | 0o100 : mode & 0o666;
      fs.writeFileSync(dest,data,{flag:'wx',mode:permissions});
      if(process.platform==='win32' ? executable : !!(fs.statSync(dest).mode & 0o100)!==executable)
        result.warnings.push(name+' 在当前文件系统上无法保证脚本执行权限，请在目标环境核实后再分发');
      result.files.push({name,sha256:ws.sha(data),executable});
    }
  }
  return result;
}

module.exports={start,handoff,release,checkoutWarnings,protectLocal};
