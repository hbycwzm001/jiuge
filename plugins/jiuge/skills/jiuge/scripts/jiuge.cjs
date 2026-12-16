'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const ws = require('./workspace.cjs');
const product = require('./product.cjs');
const now = () => new Date().toISOString();
const [, , input='status', ...args] = process.argv;
const op=new Map([['开工','start'],['交接','handoff'],['发布','release']]).get(input) || input;
const separator = args.indexOf('--');
const opts = separator===-1 ? args : args.slice(0,separator);
const cmd = separator===-1 ? [] : args.slice(separator+1);
const fields = {
  ...product.fields,
  start:['remote'], handoff:['exclude','confirm','check','remote','sync','private','draft'], 'release-mode':['set'], release:[],
  init:['name','goal','next','product'], status:[], gate:[], task:['title','accept','checks','scope','next'],
  save:['done','next','decision','issue'], bind:['check'], verify:['check'], finish:['next'],
  pause:['issue','next'], resume:['next'], cancel:['issue','next']
};
function parse() {
  if(!Object.hasOwn(fields,op)) throw Error('可用命令 '+Object.keys(fields).join('、'));
  if(!['verify','bind','release'].includes(op) && separator!==-1) throw Error('该命令不接受 -- 参数列表');
  if(op==='release' && separator!==-1 && !cmd.length) throw Error('请列出要导出的文件');
  const out = new Map();
  for(let i=0;i<opts.length;i+=2) {
    const key=opts[i].slice(2), value=opts[i+1]?.trim();
    if(value && ['remote','private','exclude'].includes(key) &&
       (opts[i+1]!==value || (key==='exclude' && value.split(',').some(p=>!p || p!==p.trim()))))
      throw Error('仓库地址或排除路径包含首尾空白或空项，请精确核对');
    const limit=op==='preview' && ['assets','options'].includes(key)?12000:600;
    if(!opts[i].startsWith('--') || !fields[op].includes(key) || out.has(key) || !value || value.startsWith('--') || value.length>limit)
      throw Error('请检查参数 '+opts[i]+'，这个参数需要 1 至 '+limit+' 字');
    out.set(key,value);
  }
  return (key,def)=>{ if(out.has(key)) return out.get(key); if(def!==undefined) return def; throw Error('缺少 --'+key); };
}

function checkCommand(t,check) {
  if(!t) throw Error('请先建立任务');
  if(!cmd.length || !cmd[0]) throw Error('请在 -- 后给出经核实的测试程序和参数');
  if(!t.checks.includes(check)) throw Error('该检查不在本次约定清单内');
  return ws.sha(JSON.stringify(cmd));
}
const informational=()=>cmd.slice(1).some(a=>['-v','-V','--version','-h','--help','--versions'].includes(a));
function runCheck(root,t,check) {
  const commandHash=checkCommand(t,check);
  const expected=t.commands?.find(x=>x.check===check)?.hash;
  const nodeTests=/^node(?:\.exe)?$/i.test(path.basename(cmd[0])) && cmd[1]==='--test';
  const before=ws.snapshot(root,t.scope);
  if(!before.count) throw Error('项目还没有可核对的文件');
  const old=ws.proof(root);
  const binding=ws.binding(t);
  const results = old?.task===t.id && old.binding===binding && ws.sameLocalFiles(old,before) ? old.results.filter(r=>r.name!==check) : [];
  const item={name:check,program:path.basename(cmd[0]),commandHash,kind:nodeTests?'node-test':'command',started:now(),status:'running'};
  const report={task:t.id,binding,digest:before.digest,localModes:before.localModes,files:before.count,results:[...results,item]};
  // Invalidate an earlier pass before the subprocess can fail or be interrupted.
  ws.writeProof(root,report);
  const verifyPreviews=()=>{
    if(!t.productDigest) return;
    try {
      const s=ws.state(root);
      if(s.product?.taskId!==t.id || ws.productBinding(s.product)!==t.productDigest)
        throw Error('预览所属的方案或任务变了，请先核对');
      product.checkPreviews(root,s.product);
      item.productDigest=t.productDigest;
    } catch(error) {
      item.status='changed';
      item.finished=now();
      ws.writeProof(root,report);
      throw error;
    }
  };
  verifyPreviews();
  // Git-aware tests must inspect the same checkout and index as the proof.
  const env=ws.gitEnvironment();
  delete env.NODE_TEST_CONTEXT;
  if(informational() || (expected && expected!==commandHash)) {
    item.status='rejected';
    item.finished=now();
    ws.writeProof(root,report);
    console.error('不能以版本、帮助或与约定不符的命令验收');
    process.exitCode=1;
    return;
  }
  const args=cmd.slice(1);
  if(nodeTests) {
    if(args.some(a=>a.startsWith('--test-reporter'))) throw Error('Giuge 验证 Node 测试需使用内置 TAP 报告，请去掉自定义报告参数');
    args.splice(args.indexOf('--test')+1,0,'--test-reporter=tap');
  }
  const r=spawnSync(cmd[0],args,{cwd:root,env,stdio:nodeTests?['ignore','pipe','inherit']:['ignore','inherit','inherit'],
    encoding:'utf8',maxBuffer:16*1024*1024,shell:false,windowsHide:true,timeout:300000});
  if(nodeTests) {
    const tap=r.stdout||'';
    process.stdout.write(tap);
    const counts={};
    for(const [,k,n] of tap.matchAll(/^# (tests|pass|fail|skipped|todo|cancelled) (\d+)\s*$/gm)) counts[k]=Number(n);
    item.counts=counts;
    // Node emits the file path as a synthetic passing test for files with no test cases.
    const fileOnly=[...tap.matchAll(/^ok \d+ - (.+)$/gm)].some(([,name])=>{
      const file=path.resolve(root,name.trim());
      return file.startsWith(root+path.sep) && fs.existsSync(file);
    });
    if(fileOnly || !counts.pass || counts.tests!==counts.pass ||
      ['fail','cancelled','skipped','todo'].some(k=>counts[k]!==0))
      item.incomplete=true;
  } else if(!expected) item.incomplete=true;
  item.exit=r.status;
  item.finished=now();
  verifyPreviews();
  const after=ws.snapshot(root,t.scope);
  item.status=r.status!==0 || r.error ? 'failed' : !ws.sameLocalFiles(before,after) ? 'changed' : item.incomplete ? 'incomplete' : 'pass';
  ws.writeProof(root,report);
  if(item.status!=='pass') {
    process.exitCode=1;
    console.error(item.status==='changed' ? '测试中项目文件有变化，需重新核验' :
      item.status==='incomplete' ? (nodeTests?'Node 测试为空、缺少有效通过记录或有跳过项':'通用命令缺少预先绑定，仅作诊断。请审查后 bind 并重测') : '检查失败 '+(r.error?.code || r.signal || r.status));
  } else console.log('单项通过 '+check+' · '+before.digest.slice(0,12));
  const current=ws.gate(root,ws.state(root),after);
  console.log(current.reason);
}
function main() {
  const get=parse();
  const cwd=fs.realpathSync(process.cwd());
  if(op==='init') {
    if(get('product','yes')!=='yes') throw Error('请用 --product yes 开始产品方案');
    ws.init(cwd,get('name',path.basename(cwd)),get('goal'),get('next','确认第一个可演示的业务流程'),get('product','')==='yes');
    console.log('这个项目的进度以后会记在这里，原来的文件都留着。');
    return;
  }
  const root=ws.findRoot(cwd);
  if(op==='start' || (root && ['handoff','release'].includes(op))) {
    if(op!=='start' && cwd!==root) throw Error('请在项目根目录执行 '+root);
    const workflow=require('./workflow.cjs');
    const result=op==='start' ? workflow.start(root || cwd,root && ws.state(root),get('remote','')) :
      ws.lock(root,()=>op==='handoff' ? workflow.handoff(root,get) : workflow.release(root,cmd));
    console.log(JSON.stringify(result,null,2));
    return;
  }
  if(!root) {
    if(op!=='status') throw Error('尚未接入 Giuge，请先核实项目并初始化');
    console.log('尚未接入 Giuge · '+ws.gitInfo(cwd)+' · 当前目录 '+cwd);
    return;
  }
  if(op==='status' || op==='gate') {
    const s=ws.state(root);
    if(op==='status') {
      // The project record is useful even when local verification
      // cannot be inspected. Do not present unverified result details.
      let gate,p;
      try {
        gate=ws.gate(root,s);
        p=ws.proof(root);
      } catch(error) {
        gate={ok:false,reason:'未核实本机凭据：'+error.message};
      }
      console.log(JSON.stringify({root,git:ws.gitInfo(root),...s,history:s.history.slice(-6),
        localChecks:s.task && p?.task===s.task.id ? p.results : [],gate},null,2));
    } else {
      const gate=ws.gate(root,s);
      console.log(gate.reason);
      if(!gate.ok) process.exitCode=1;
    }
    return;
  }
  if(cwd!==root) throw Error('请在项目根目录执行写入操作 '+root);
  if(op==='preference') {
    console.log(JSON.stringify(product.preference(root,get)));
    return;
  }
  ws.lock(root,()=>{
    const s=ws.state(root), t=s.task;
    const event={at:now(),kind:op};
    const protect=op==='pause' || (op==='release-mode' && get('set')==='off') ||
      (op==='feedback' && get('result')==='changes');
    if(s.paused && !protect && !['resume','cancel','save','archive'].includes(op))
      throw Error('项目已暂停，待用户明确恢复后用 resume 继续');
    if(op==='release-mode') {
      const mode=get('set');
      if(!['on','off'].includes(mode)) throw Error('发布选项仅接受 on 或 off');
      event.releaseEnabled=s.releaseEnabled=mode==='on';
    }
    if(op==='resume') {
      if(!s.paused) throw Error('项目未暂停');
      s.paused=null;
      s.next=get('next');
    }
    if(op==='bind') {
      if(t?.finished) throw Error('任务已结项，变更验收条件请建立新任务');
      const check=get('check'), hash=checkCommand(t,check);
      if(informational()) throw Error('查询版本或帮助不能作为验收检查');
      t.commands??=[];
      if(t.commands.some(x=>x.check===check)) throw Error('已约定该项命令，不能覆盖');
      t.commands.push({check,hash});
      event.check=check;
    }
    if(op==='task') {
      if(t && !t.finished) throw Error('仍有未结任务，不能覆盖。请先用 status 核对。');
      const scope=ws.normalizeScope(get('scope',''));
      const checks=[...new Set(get('checks').split(',').map(c=>c.trim()))];
      if(checks.length>24 || checks.some(c=>!c || c.length>64)) throw Error('请列出 1 至 24 个检查名');
      s.task={id:randomUUID(),title:get('title'),accept:get('accept'),checks,scope,
        outside:scope.length ? ws.snapshot(root,scope).outside : null,outsideVersion:2,started:event.at};
      s.next=get('next',s.task.title);
      event.title=s.task.title;
      product.record(s,get,event,root);
    }
    if(Object.hasOwn(product.fields,op) && product.record(s,get,event,root)===false) {
      console.log('和上次一样，原来的选择和确认都保留了。');
      return;
    }
    if(op==='archive') {
      product.persist(root,s);
      console.log('项目档案已核对。');
      return;
    }
    if(op==='verify') return runCheck(root,t,get('check'));
    if(op==='save' || op==='pause') {
      s.next=get('next');
      if(op==='save') event.done=get('done');
      if(op==='pause') s.paused={at:event.at,issue:get('issue')};
      for(const k of ['decision','issue']) if(get(k,'')) event[k]=get(k);
    }
    if(op==='cancel') {
      if(!t || t.finished) throw Error('没有可撤销的任务');
      event.title=t.title;
      event.issue=get('issue');
      event.task=t.id;
      s.task=null;
      s.paused=null;
      s.next=get('next');
    }
    if(op==='finish') {
      if(!t || t.finished) throw Error('没有可结束的任务');
      const gate=ws.gate(root,s);
      if(!gate.ok) throw Error(gate.reason);
      s.next=get('next');
      t.finished=event.at;
      event.title=t.title;
      const proof=ws.proof(root);
      event.digest=proof.digest;
      if(s.product) {
        event.localModes=proof.localModes;
        event.platform=process.platform;
      }
      event.digestVersion=2;
      event.binding=ws.binding(t);
      event.checks=t.checks;
    }
    if(!s.product || !protect || s.next!==s.history.at(-1)?.next) event.next=s.next;
    event.task??=s.task?.id;
    s.history.push(event);
    s.updated=event.at;
    const warning=product.persist(root,s,protect);
    if(warning) { console.log(warning);return; }
    if(op==='finish') console.log('说好的检查都通过了，进度已保存在这台电脑上。');
    else if(op==='pause') console.log('停下来了，进度已经记好。等你说继续再做。');
    else if(op==='resume') console.log('可以接着做了。下一步是'+s.next);
    else console.log('记下了。下一步是'+s.next);
  });
}
try { main(); } catch(error) { console.error('Giuge · '+error.message); process.exitCode=2; }
