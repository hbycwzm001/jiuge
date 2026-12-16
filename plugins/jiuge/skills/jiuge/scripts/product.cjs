'use strict';
const fs=require('node:fs');
const {isUtf8}=require('node:buffer');
const path=require('node:path');
const {userInfo,hostname}=require('node:os');
const ws=require('./workspace.cjs');

const file='.jiuge/项目档案.md';
const fields={
  plan:['form','audience','needs','journey','visual','risks','cost','impact','keep'],
  preview:['kind','options','single','assets'],choose:['kind','pick','note'],
  approve:['stage','note'],feedback:['result','note'],archive:[],
  preference:['person','key','value','forget']
};
const names={ui:'界面',ip:'吉祥物'};
function one(value,options) {
  if(!options.includes(value)) throw Error('请选择 '+options.join(' 或 '));
  return value;
}
function kinds(p) {
  return {none:[],ui:['ui'],both:['ui','ip']}[p.plan.visual];
}
function pending(p) {
  if(!p.plan || !p.direction) return '先和用户确认产品方向';
  for(const key of kinds(p)) if(!p[key]?.pick) return '请用户选定'+names[key]+'预览';
  if(!p.build) return '等用户明确同意开始制作';
}
function step(s) {
  const p=s.product;
  if(!p) return;
  if(s.paused) return '项目已暂停';
  const wait=pending(p);
  if(wait) return wait;
  if(p.feedback?.result==='changes') return '用户要求修改，先看反馈';
  if(p.feedback?.result==='accepted') return '用户已确认当时试用的版本';
  if(p.taskId && p.taskId===s.task?.id) return s.task.finished?'先核对当前检查，通过后等待用户亲手试用':'正在做已确认的任务';
  return '可以安排已确认的制作任务';
}
function tried(s,proof) {
  const feedback=s.product?.feedback;
  const latest=s.history.findLast(e=>e.kind==='feedback' && e.task===s.task?.id);
  return !!(s.task?.finished && feedback?.result==='accepted' && latest?.feedback?.result==='accepted' &&
    latest.at===feedback.at && latest.feedback.digest===feedback.digest &&
    feedback.localModes && latest.feedback.localModes===feedback.localModes && feedback.localModes===proof?.localModes &&
    feedback.task===s.task.id && feedback.digest && feedback.digest===proof?.digest);
}
// A label may refer to an unsaved sketch. Never follow a link or store the
// sender's absolute path, even when the recipient runs a different OS.
function previewDigest(name,data) {
  // Only browser source subject to checkout line-ending conversion. Data
  // files may be read and split on an exact byte sequence by the preview.
  if(/\.(?:x?html?|svg|css|[cm]?js)$/i.test(name) && !data.includes(0) && isUtf8(data))
    return ws.sha(data.toString('utf8').replaceAll('\r\n','\n'));
  return ws.sha(data);
}
function previewEntry(root,text,labelOnly=false) {
  const name=text.trim().replaceAll('\\','/').replace(/^(?:\.\/)+/,'');
  const invalid=()=>{throw Error('请只写预览名称或项目内的相对位置，不要写私人路径。');};
  if(!name || /[:\x00-\x1f]/.test(name) || /^(?:~|\$|%[^%]+%)/.test(name)) invalid();
  const parts=name.split('/');
  if(parts.some(part=>!part || /[. ]$/.test(part) || /^(\.jiuge|\.git)$/i.test(part))) invalid();
  let dir=root,item;
  for(const part of parts) {
    dir=path.join(dir,part);
    item=fs.lstatSync(dir,{throwIfNoEntry:false});
    if(!item) break;
    if(item.isSymbolicLink()) invalid();
    if(item.isDirectory() && ws.isRepository(dir)) throw Error('不读取独立仓库里的预览，请核对项目内的文件。');
    if(!fs.readdirSync(path.dirname(dir)).includes(part)) throw Error('请核对预览文件名的实际大小写');
  }
  if(item?.isFile() && item.size>32*1024*1024) throw Error('预览文件过大，请先用小图展示');
  if(!item?.isFile() && (item || parts.length>1 || text.includes('\\') || text.includes('/') || /\.[a-z][a-z0-9_-]*$/i.test(name)))
    throw Error('找不到预览或配套文件，请核对项目内的实际位置。只有名称时不要写成文件路径。');
  if(labelOnly && item?.isFile()) throw Error('预览名称已有同名文件，请先核对后重新展示');
  return {name,size:item?.size||0,file:item?dir:null};
}
function readPreviews(entries) {
  if(entries.reduce((n,e)=>n+e.size,0)>128*1024*1024)
    throw Error('预览和配套文件超过总容量，请先用小图展示');
  return entries.map(({name,file})=>{
    if(!file) return {name,digest:null};
    const data=fs.readFileSync(file);
    const integrity=/\.(?:x?html?|svg|[cm]?js)$/i.test(name) && /\bintegrity\b/i.test(data.toString('utf8'));
    return {name,digest:previewDigest(name,data),raw:ws.sha(data),integrity};
  });
}
function previewAssets(root,entries,value) {
  if(!value && entries.some(e=>e.file && /\.(?:html?|svg|xhtml)$/i.test(e.name)))
    throw Error('请先核对配套文件。用 --assets 列出全部文件，确认可独立使用时填 []');
  let files;
  try { files=JSON.parse(value || '[]'); } catch { throw Error('请列出预览配套文件'); }
  if(!Array.isArray(files)) throw Error('请列出预览配套文件');
  const separate=files.some(Array.isArray);
  if(separate && files.length!==entries.length) throw Error('请按展示顺序逐版列出配套文件');
  const shared=new Map(),names=new Set(entries.map(e=>e.name));
  const lists=(separate?files:[files]).map(list=>{
    if(!Array.isArray(list) || list.some(f=>typeof f!=='string')) throw Error('请列出预览配套文件');
    const group=new Set();
    for(const f of list) {
      const a=previewEntry(root,f);
      if(!a.file) throw Error('找不到预览配套文件，请先核对');
      if(names.has(a.name) || group.has(a.name)) throw Error('预览和配套文件名不能重复');
      shared.set(a.name,a);
      group.add(a.name);
    }
    return [...group].sort();
  });
  return {resources:[...shared.keys()].sort().map(key=>shared.get(key)),sets:separate?lists:undefined};
}
function checkPreviews(root,p,keys=kinds(p)) {
  const expected=keys.flatMap(key=>{
    const group=p[key];
    if(!group) throw Error(names[key]+'预览有变化，请重新展示并让用户选定');
    return [...group.options.map((name,i)=>({name,digest:group.digests[i]})),...group.assets];
  });
  const versions=new Map(),rawFiles=new Map();
  for(const {name,digest,raw} of expected) {
    if((versions.has(name) && versions.get(name)!==digest) || (raw && rawFiles.has(name) && rawFiles.get(name)!==raw))
      throw Error('两组预览使用了同一个文件的不同版本，请核对后分别展示');
    versions.set(name,digest);
    if(raw) rawFiles.set(name,raw);
  }
  const current=readPreviews([...versions.keys()].map(name=>previewEntry(root,name)));
  if(current.some(e=>e.digest!==versions.get(e.name) || (rawFiles.has(e.name) && e.raw!==rawFiles.get(e.name))))
    throw Error('预览有变化，请重新展示并让用户选定');
}
function record(s,get,event,root) {
  const op=event.kind;
  if(op==='task') {
    if(!s.product) return;
    const wait=pending(s.product);
    if(wait) throw Error(wait);
    checkPreviews(root,s.product);
    s.task.productDigest=ws.productBinding(s.product);
    delete s.product.feedback;
    s.product.taskId=s.task.id;
    return;
  }
  if(op==='archive') {
    if(!s.product) throw Error('请先整理项目方案');
    return;
  }
  if(op==='plan') {
    if(s.task && !s.task.finished) throw Error('还有任务在做，先和用户核对要不要换方向');
    const plan={};
    for(const key of fields.plan) if(!['impact','keep'].includes(key)) plan[key]=get(key);
    one(plan.visual,['ui','both','none']);
    if(s.product?.plan) {
      if(JSON.stringify(s.product.plan)===JSON.stringify(plan)) throw Error('方案没变，原有选择已保留');
      event.impact=get('impact');
    }
    const keep=one(get('keep',''),['','ui','ip','both']),previous=s.product;
    s.product={plan,impact:event.impact};
    if(keep) {
      event.keep=keep==='both'?['ui','ip']:[keep];
      for(const key of event.keep) {
        if(!previous?.[key] || !kinds(s.product).includes(key)) throw Error('这组预览不在新旧方案的共同范围里');
        checkPreviews(root,previous,[key]);
        s.product[key]=previous[key];
      }
    }
    event.plan=plan;
    event.done='整理了方案，等用户选择方向';
  } else {
    const p=s.product;
    if(!p?.plan) throw Error('请先把产品方案讲给用户听');
    if(op==='feedback') {
      if(!s.task?.finished || p.taskId!==s.task.id) throw Error('还没完成这次检查，不能记录最终试用结果');
      const result=one(get('result'),['changes','accepted']);
      const finish=s.history.findLast(e=>e.kind==='finish' && e.task===s.task.id);
      if(result==='accepted') {
        const gate=ws.gate(root,s);
        if(!gate.ok) throw Error('试用前要再核对检查。'+gate.reason);
      }
      const localModes=result==='accepted'?ws.proof(root).localModes:finish?.localModes;
      p.feedback=event.feedback={result,note:get('note'),at:event.at,task:s.task.id,digest:finish?.digest,localModes};
      event.done=result==='accepted'?'用户确认这次试用结果':'用户提出了修改意见';
    } else {
      if(s.task && !s.task.finished) throw Error('任务进行中，先说明改动影响，和用户核对当前任务');
      if(op==='approve') {
        const stage=one(get('stage'),['direction','build']);
        if(stage==='build' && (!p.direction || kinds(p).some(key=>!p[key]?.pick)))
          throw Error(pending(p));
        if(stage==='build') checkPreviews(root,p);
        if(p[stage]) throw Error('这一步已经确认过了');
        p[stage]=event.decision=get('note');
        event.stage=stage;
      } else {
        if(!p.direction) throw Error('先请用户确认产品方向');
        const key=one(get('kind'),kinds(p));
        event.visual=key;
        if(op==='preview') {
          let options;
          try { options=JSON.parse(get('options')); } catch { throw Error('请列出已展示的预览'); }
          if(!Array.isArray(options) || !options.length || options.some(x=>typeof x!=='string'||!x.trim()))
            throw Error('请提供实际展示过的预览名称或位置');
          const entries=options.map(x=>previewEntry(root,x));
          options=entries.map(e=>e.name);
          if(new Set(options).size!==options.length) throw Error('请给出不同的预览，不能重复');
          const {resources,sets}=previewAssets(root,entries,get('assets',''));
          const stamps=readPreviews([...entries,...resources]);
          const digests=stamps.slice(0,entries.length).map(e=>e.digest);
          const strict=stamps.some(e=>e.integrity);
          const assets=stamps.slice(entries.length).map(({name,digest,raw})=>strict?{name,digest,raw}:{name,digest});
          const hashes=new Map(assets.map(e=>[e.name,e.raw||e.digest]));
          const actual=digests.map((digest,i)=>{
            if(!digest || !sets || !/\.(?:x?html?|svg)$/i.test(options[i])) return digest;
            const base=path.posix.dirname('/'+options[i]);
            const parts=sets[i].map(name=>JSON.stringify([path.posix.relative(base,'/'+name),hashes.get(name)])).sort();
            return ws.sha(JSON.stringify([digest,parts]));
          }).filter(Boolean);
          if(new Set(actual).size!==actual.length) throw Error('预览文件内容相同，不能算不同方案。网页不同请逐版列明配套文件');
          if(JSON.stringify(p[key]?.options)===JSON.stringify(options) &&
            JSON.stringify(p[key]?.sets)===JSON.stringify(sets) &&
            JSON.stringify(p[key]?.assets)===JSON.stringify(assets) &&
            JSON.stringify(p[key]?.digests)===JSON.stringify(digests)) return false;
          if(options.length===1 && !get('single','')) throw Error('通常给五版，用户明确只看一版时请记录原因');
          p[key]={options,digests,assets,sets};
          event.sets=sets;
          event.assets=assets;
          event.options=options;
          event.digests=digests;
          event.single=get('single','')||undefined;
          event.done='已展示'+names[key]+'预览，等用户选';
        } else {
          const pick=Number(get('pick')),group=p[key];
          if(!group || !Number.isInteger(pick) || pick<1 || pick>group.options.length)
            throw Error('请从已展示的预览中选择有效编号');
          checkPreviews(root,p,[key]);
          if(group.pick===pick) return false;
          group.pick=event.pick=pick;
          group.note=event.decision=get('note');
        }
        delete p.build;
        delete p.taskId;
        delete p.feedback;
      }
    }
  }
  if(!s.paused) s.next=step(s);
}

// Every field comes from untrusted project data. Indent it as literal Markdown.
function render(s) {
  const p=s.product,plan=p.plan || {};
  const lines=['# Giuge 项目档案','','由项目记录生成。补充内容请告诉助手，原有文档保留在原处。',''];
  const section=(title,...values)=>{
    lines.push('## '+title,'');
    for(const value of values) lines.push(...String(value||'待确认').split(/\r\n?|\n/).map(line=>'    '+line));
    lines.push('');
  };
  section('项目和目标',s.name,s.goal);
  section('进度和下一步',step(s),s.next,...(s.paused?[s.paused.issue]:[]));
  section('给谁用，做什么',plan.audience,plan.form,plan.needs);
  section('页面和使用顺序',plan.journey);
  section('容易漏掉的事和费用',plan.risks,plan.cost);
  if(p.impact) section('改动影响',p.impact);
  section('产品方向',p.direction);
  if(p.plan) for(const key of kinds(p)) {
    const g=p[key];
    section(names[key],...(g?.options||[]).map((x,i)=>(i+1)+'. '+x),
      ...(g?.assets||[]).map(a=>'配套文件 '+a.name),
      g?.pick?'选定 '+g.pick+' · '+g.note:'还没选定');
  }
  section('制作决定',p.build);
  if(p.taskId && p.taskId===s.task?.id)
    section('本次任务和检查',s.task.title,s.task.accept,s.task.checks.join('、'),
      s.task.finished?'当时的检查已通过，文件变化后要重查':'尚未完成检查');
  if(p.feedback) section('用户试用反馈',p.feedback.at,p.feedback.note);
  section('工作记录',...s.history.filter(e=>e.done || e.title || e.decision || e.issue || e.kind==='resume')
    .map(e=>[e.at,e.title,e.done,e.impact,e.decision,e.issue,e.feedback?.note,e.next].filter(Boolean).join(' · ')));
  return lines.join('\n');
}
function readArchive(root,dest=path.join(root,file)) {
  const item=fs.lstatSync(dest,{throwIfNoEntry:false});
  if(!item) return null;
  if(!item.isFile() || item.isSymbolicLink() || item.size>4*1024*1024)
    throw Error('项目档案无法安全读取，已保留原文件。');
  return fs.readFileSync(dest,'utf8').replaceAll('\r\n','\n');
}
// Claim the old file before replacing it. A new file saved by an editor in
// the meantime wins. Never rename over it, even while restoring the original.
function createExclusive(source,dest) {
  try { fs.linkSync(source,dest); }
  catch(error) {
    if(!['EPERM','EXDEV','ENOTSUP','EOPNOTSUPP','ENOSYS'].includes(error.code)) throw error;
    fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);
  }
}
function installArchive(root,tmp,dest,expected) {
  if(expected!==null) require('./workflow.cjs').protectLocal(root);
  const original=path.join(root,'.jiuge','local',path.basename(tmp)+'.original');
  const conflict='项目档案刚被修改，请先核对手写内容。';
  if(readArchive(root)!==expected) throw Error(conflict);
  if(expected!==null) fs.renameSync(dest,original);
  // Editors can still hold the old inode after a successful replacement.
  // Keep it in the local-only directory for recovery, including late saves.
  try {
    if(expected!==null && readArchive(root,original)!==expected) throw Error(conflict);
    createExclusive(tmp,dest);
  } catch(error) {
    if(expected!==null) {
      try { createExclusive(original,dest); }
      catch { throw Error(conflict+'已在 .jiuge/local 保留原稿 '+path.basename(original)); }
    }
    throw error;
  }
}
function checkArchive(root,s,draft=false) {
  let text;
  try { text=readArchive(root); }
  catch(error) { if(draft) return false;throw error; }
  if(text===null) return false;
  if(!s.product || text!==render(s)) {
    if(draft) return false;
    throw Error('项目档案和进度不一致，请先核对手写内容再整理。');
  }
  return true;
}
// A local receipt recognizes only the exact pair left by an interrupted write.
// Never use it to accept a stale archive for handoff or to replace a manual edit.
function persist(root,s,protect=false) {
  if(!s.product) return ws.writeState(root,s);
  const before=ws.state(root),receipt=path.join(root,'.jiuge','local','archive-write.json');
  if(ws.nearLimit(s) && JSON.stringify(s)!==JSON.stringify(before)) {
    const kind=s.history.at(-1)?.kind;
    // At most one transition of each kind may consume the reserve. Undoing
    // any of these transitions is a normal write and requires archiving first.
    const changed=protect && ((kind==='pause' && !before.paused) ||
      (kind==='release-mode' && before.releaseEnabled===true) ||
      (kind==='feedback' && before.product?.feedback?.result!=='changes'));
    if(!changed) throw Error('项目记录快满了，原决定还在。这次补充尚未写入，请先归档历史再补记。');
  }
  let saved=false,staged=false,prior;
  const lastReceipt=()=>fs.lstatSync(receipt,{throwIfNoEntry:false}) && ws.read(receipt);
  // Keep both possible states until the state rename and archive rename finish.
  // A retry can be interrupted even before its own state reaches disk.
  const covers=(last,digest)=>last?.to===digest || last?.base===digest;
  const clear=()=>{try { fs.unlinkSync(receipt); } catch { /* Only a matching receipt can be used. */ }};
  try {
    const old=readArchive(root),body=render(s);
    if(Buffer.byteLength(body)>4*1024*1024) throw Error('项目档案过长，请先核对历史记录');
    if(old!==null) {
      const previous=before.product && render(before);
      if(old!==previous) {
        const last=lastReceipt();
        if(!previous || last?.from!==ws.sha(old) || !covers(last,ws.sha(previous)))
          throw Error('项目档案已被修改，保留原文件，核对手写内容后再整理。');
        prior=last;
      }
      if(old!==body) {
        ws.atomic(receipt,{from:ws.sha(old),base:ws.sha(previous),to:ws.sha(body)});
        staged=true;
      }
    }
    ws.writeState(root,s);
    saved=true;
    if(old!==body) ws.atomicText(path.join(root,file),body,(tmp,dest)=>installArchive(root,tmp,dest,old));
    else if(readArchive(root)!==old) throw Error('项目档案刚被修改，请先核对手写内容。');
    if(staged || prior) clear();
  } catch(error) {
    if(protect) {
      if(!saved) {
        // An exclusive reader may prevent even the first read. Remember only
        // previously generated content, never a hash of an unverified edit.
        if(!staged && before.product) {
          try {
            const previous=ws.sha(render(before)),last=lastReceipt();
            const from=covers(last,previous) ? last.from : previous;
            ws.atomic(receipt,{from,base:previous,to:ws.sha(render(s))});
          } catch { /* A broken receipt must not prevent a protective stop. */ }
        }
        ws.writeState(root,s);
      }
      return '已保存你的决定。项目档案暂时没更新，原文件还在。请先核对档案。';
    }
    if(saved) {
      try { ws.writeState(root,before); }
      catch { throw Error('进度已写入，项目档案未更新。请核对进度并用 archive 补齐档案。'); }
    }
    if(staged) {
      if(prior) ws.atomic(receipt,prior);
      else clear();
    }
    throw error;
  }
}

// Never include personal preferences in state, hook output, handoffs or packages.
function preference(root,get) {
  const user=userInfo();
  const id=ws.sha(JSON.stringify([hostname(),user.uid,user.username,root,get('person')]));
  const dir=path.join(root,'.jiuge','local'),target=path.join(dir,'preferences-'+id+'.json');
  const key=get('key',''),value=get('value',''),forget=get('forget','');
  const write=!!(key||value||forget);
  if(write && (!key || !!value===!!forget || (forget && forget!=='yes')))
    throw Error('请指定一条要记录或忘记的习惯');
  if(key) one(key,['style','examples','design','decisions']);
  const change=()=>{
    const flow=require('./workflow.cjs');
    flow.protectLocal(root);
    if(fs.existsSync(dir)) ws.checkDir(dir);
    const current=fs.lstatSync(target,{throwIfNoEntry:false})?ws.read(target):{};
    if(!current || typeof current!=='object' || Array.isArray(current)) throw Error('本机偏好记录需要核对');
    if(!write) return current;
    if(forget) delete current[key]; else current[key]=value;
    ws.atomic(target,current);
    return {saved:true};
  };
  return write?ws.lock(root,change):change();
}
module.exports={file,fields,record,step,tried,checkArchive,checkPreviews,previewEntry,previewDigest,persist,preference};
