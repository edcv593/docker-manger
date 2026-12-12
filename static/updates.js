"use strict";
const $=id=>document.getElementById(id), rows=[...document.querySelectorAll(".item")];
const box=r=>r.querySelector("input"), pick=r=>r.querySelector("select");
let view="all", busy=false, waiting=false, plans=[], previous="";
async function api(path,data){
  if(data)data.append("csrf",document.body.dataset.csrf);
  const response=await fetch(path,{method:data?"POST":"GET",body:data,headers:{"X-Requested-With":"XMLHttpRequest"},cache:"no-store"});
  const result=await response.json().catch(()=>null);
  if(!response.ok||!result)throw Error(result?.message||"请求失败，请刷新页面检查登录状态");
  return result;
}
const post=(name,obj)=>api("/update-center/"+name,new URLSearchParams(obj));
function refresh(){
  let n=0,visible=0,selected=0;
  for(const r of rows){
    const match=(r.dataset.project+" "+r.dataset.name+" "+r.dataset.ref).toLowerCase().includes($("query").value.trim().toLowerCase());
    r.hidden=!match||(view==="error"?!r.dataset.failed:view==="same"?!r.dataset.same:view==="upgrade"?!r.dataset.upgrade:view!=="all"&&r.dataset.state!==view);
    if(r.dataset.same)n++;
    if(!r.hidden&&!box(r).disabled){visible++;if(box(r).checked)selected++;}
    if(r.hidden)box(r).checked=false;
  }
  $("count").textContent=rows.filter(r=>!r.hidden).length+" 项 · "+rows.filter(r=>r.dataset.checked).length+" 已检测";
  $("up").textContent=n;
  $("upgrade").textContent=rows.filter(r=>r.dataset.upgrade).length;
  $("current").textContent=rows.filter(r=>r.dataset.state==="current").length;
  $("error").textContent=rows.filter(r=>r.dataset.failed).length;
  $("empty").hidden=rows.some(r=>!r.hidden);
  $("selected").textContent="已选 "+selected+" 项";
  $("all").checked=visible>0&&visible===selected;
  $("all").indeterminate=selected>0&&selected<visible;
  $("preview").disabled=!selected||busy||waiting;
}
$("query").value=new URLSearchParams(location.search).get("q")||"";
$("query").oninput=refresh;
for(const b of document.querySelectorAll("[data-view]"))b.onclick=()=>{
  for(const r of rows){
    box(r).checked=false;
    const sel=pick(r);
    if(!sel.disabled){
      sel.value=b.dataset.view==="upgrade"?"":(r.dataset.same||"");
      box(r).disabled=!!r.dataset.limit||!sel.value;
    }
  }
  view=b.dataset.view;$("view").textContent=b.firstChild.textContent;
  for(const el of document.querySelectorAll("[data-view]"))el.setAttribute("aria-pressed",el===b);
  refresh()
};
$("all").onchange=()=>{for(const r of rows)if(!r.hidden&&!box(r).disabled)box(r).checked=$("all").checked;refresh()};
function display(r,{state,tags,note,stamp,stale,next,last_good,tag_failure}){
  const button=r.querySelector(".check"),select=pick(r),prev=select.value;
  const same=state==="有更新",available=same||tags.length;
  const failed=!["有更新","已是当前版本","固定摘要","本地镜像"].includes(state);
  const tagFailed=!!tag_failure;
  if(failed||tagFailed)r.dataset.failed="1";else delete r.dataset.failed;
  r.dataset.state=available?"available":failed||tagFailed?"error":state==="本地镜像"?"local":state==="固定摘要"?"fixed":"current";
  r.dataset.checked=String(stamp);
  const ref=r.dataset.ref.split("/").pop();
  const current=ref.includes(":")?ref.split(":").pop():"latest";
  if(same)r.dataset.same=current;else delete r.dataset.same;
  if(tags.length)r.dataset.upgrade="1";else delete r.dataset.upgrade;
  select.replaceChildren(new Option(tags.length?"选择升级版本":"选择目标",""));
  if(same)select.add(new Option("同标签 · "+current,current));
  for(const tag of tags)select.add(new Option("升级 · "+tag,tag));
  if(available){
    r.dataset.available="1";select.disabled=false;
    if(prev&&[...select.options].some(o=>o.value===prev))select.value=prev;
    else {select.value=same&&view!=="upgrade"?current:"";box(r).checked=false}
    box(r).disabled=!!r.dataset.limit||!select.value;
  }else{
    delete r.dataset.available;select.disabled=box(r).disabled=true;box(r).checked=false;
    select.replaceChildren(new Option(state==="固定摘要"?"固定摘要":"—",""));
  }
  const titles={available:same?(tags.length?"同标签更新 · 跨版本升级":"同标签更新"):"跨版本升级",error:"检查异常",current:"当前标签最新",fixed:"已固定",local:"本地构建"};
  button.textContent=titles[r.dataset.state]+" ↻";
  button.title=next?"下次检测 "+new Date(next*1000).toLocaleString():"重新检测此容器";
  if(state==="本地镜像"){button.disabled=true;button.textContent="本地构建";button.title=note}
  const when=new Date(stamp*1000).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});
  const details=r.querySelector(".note");
  const cache=stale&&last_good?"上次成功 "+new Date(last_good.stamp*1000).toLocaleString()+" · "+last_good.state+(last_good.tags.length?" · "+last_good.tags[0]:""):"";
  details.textContent=[failed?state:tagFailed?note:"",tags.length?"候选 "+tags[0]:"",when,cache].filter(Boolean).join(" · ");
  if(/拒绝访问|需要登录/.test([state,note].join(" "))){
    const a=document.createElement("a");a.href="/settings/advanced#auth";a.textContent=" 查看认证设置";details.append(a);
  }
}
$("frequency").onchange=async e=>{
  try{
    const result=await post("frequency",{hours:e.target.value});
    $("auto").textContent="每 "+e.target.value+" 小时自动检测 · "+result.message;
  }catch(err){$("notice").textContent=err.message}
};
async function autoResults(){
  let delay=30000;
  try{
    const data=await api("/update-center/results");
    for(const r of rows){
      const v=data.rows[r.dataset.id];
      if(v&&v.ref===r.dataset.ref&&v.stamp>Number(r.dataset.checked||0)&&!r.querySelector(".check").disabled)display(r,v);
    }
    if(document.activeElement!==$("frequency"))$("frequency").value=String(data.interval/3600);
    const checked=rows.filter(r=>r.dataset.checked).length;
    $("auto").textContent="每 "+data.interval/3600+" 小时自动检测 · "+(data.active?"检测中 "+checked+" / "+rows.length:"已开启");
    if(data.cooldown>Date.now()/1000)$("auto").textContent+=" · Docker Hub 限流，暂停至 "+new Date(data.cooldown*1000).toLocaleTimeString();
    if(data.active||checked<rows.length)delay=4000;
    refresh();
  }catch{$("auto").textContent="暂时无法获取检测结果，正在重试"}
  setTimeout(autoResults,delay)
}
autoResults();
async function scan(r){
  const button=r.querySelector(".check"), note=r.querySelector(".note"), select=pick(r);
  if(button.disabled)return;
  button.disabled=true;button.textContent="查询中…";note.textContent="";
  select.disabled=box(r).disabled=true;box(r).checked=false;delete r.dataset.available;refresh();
  try{
    const result=await post("check",{id:r.dataset.id,ref:r.dataset.ref});
    display(r,{stamp:Math.floor(Date.now()/1000),...result});
  }catch(e){note.textContent=e.message;button.textContent="重试"}
  finally{button.disabled=false;refresh()}
}
for(const r of rows){
  pick(r).onchange=()=>{
    box(r).disabled=!!r.dataset.limit||!pick(r).value;
    box(r).checked=!box(r).disabled;
    refresh();
  };
  box(r).onchange=refresh;r.querySelector(".check").onclick=()=>scan(r)}
$("scan").onclick=async()=>{
  const queue=rows.slice();$("scan").disabled=true;
  await Promise.all([1,2,3].map(async()=>{while(queue.length)await scan(queue.shift())}));
  $("scan").disabled=false;
};
function text(parent,str,cls=""){
  const node=document.createElement("div");node.className=cls;node.textContent=str;parent.append(node);return node;
}
$("preview").onclick=async()=>{
  const groups=new Map();plans=[];waiting=true;refresh();$("notice").textContent="";$("preview").textContent="核对镜像…";
  try{
    for(const r of rows.filter(r=>box(r).checked)){
      const {project,service}=r.dataset;
      if(box(r).disabled||!pick(r).value)throw Error("请先选择目标版本");
      if(!groups.has(project))groups.set(project,new URLSearchParams({same_tag:"1"}));
      groups.get(project).set("tag_"+service,pick(r).value);
    }
    $("plans").replaceChildren();
    for(const [p,fields] of groups){
      const result=await api("/projects/"+encodeURIComponent(p)+"/image-preview",fields);
      text($("plans"),p,"good");
      for(const s of result.services){
        if(s.error)throw Error(p+" / "+s.name+" · "+s.error);
        text($("plans"),(s.target===s.current||s.target===s.current+":latest"?"同标签更新":"跨版本升级")+" · "+s.name+" · "+s.current+" → "+s.target+" ("+s.digest.slice(0,19)+")");
      }
      if(!result.plan)throw Error("预览失败");
      plans.push(result.plan);
    }
    $("review").showModal();
  }catch(e){$("notice").textContent=e.message;$("notice").scrollIntoView()}
  finally{waiting=false;refresh();$("preview").textContent="预览更新 →"}
};
async function submit(data){
  waiting=true;refresh();$("apply").disabled=true;
  try{
    await post("submit",data);busy=true;previous="";$("notice").textContent="";
    for(const r of rows)box(r).checked=false;
    await historyList();$("history").scrollIntoView();
  }catch(e){$("notice").textContent=e.message;$("notice").scrollIntoView()}
  finally{waiting=false;$("apply").disabled=false;refresh()}
}
$("apply").onclick=()=>{$("review").close();submit(plans.map(token=>["plan",token]))};
async function historyList(){
  try{
    const data=await api("/update-center/history"), key=JSON.stringify(data);
    if(previous===key)return;
    previous=key;
    if(busy&&!data.busy){
      const affected=new Set(data.jobs.filter(j=>j.batch===data.jobs[0]?.batch).map(j=>j.project));
      for(const r of rows.filter(r=>affected.has(r.dataset.project))){
        box(r).checked=false;box(r).disabled=true;pick(r).disabled=true;
        r.querySelector(".check").disabled=true;r.querySelector(".note").textContent="任务结束 · 请刷新";
        delete r.dataset.available;
      }
      $("notice").textContent="任务已结束，刷新页面查看最新容器和版本。";
      const link=document.createElement("a");link.href="/update-center#history";link.textContent="刷新页面";$("notice").append(link);
    }
    busy=data.busy;refresh();
    const batch=data.jobs.filter(j=>j.batch===data.jobs[0].batch), done=batch.filter(j=>["成功","失败","无需更新"].includes(j.status));
    if(!busy&&batch.length){
      const link=document.createElement("a");link.href="/update-center";link.textContent="刷新容器列表 ↻";
      $("progress").parentElement.querySelector("a")?.remove();
      $("progress").after(link);
    }
    $("progress").textContent=batch.length?"最近一批 · 完成 "+done.length+" / "+batch.length+" · 失败 "+done.filter(j=>j.status==="失败").length:"";
    const bar=document.querySelector("progress");bar.hidden=!busy;bar.max=batch.length||1;bar.value=done.length;
    $("jobs").replaceChildren();
    for(const j of data.jobs){
      const row=text($("jobs"),"","job"), info=text(row,j.project+" · "+j.action);
      text(info,new Date(j.started*1000).toLocaleString()+" · "+j.changes,"note");
      const state=text(row,j.status+" · "+j.message,j.status==="失败"?"bad":j.status==="成功"?"good":"");
      text(state,j.delivery,"note");
      if(j.rollback){
        const b=document.createElement("button");b.textContent="回滚镜像";b.disabled=busy;
        b.onclick=()=>{if(confirm("确认回滚 "+j.project+" 的镜像和配置？数据库和数据卷保持现状。"))submit({rollback:j.id})};row.append(b);
      }
    }
  }catch(e){$("progress").textContent=e.message;previous=""}
}
async function poll(){await historyList();setTimeout(poll,busy?1200:6000)}
poll();refresh();
document.querySelectorAll(".close").forEach(b=>b.onclick=()=>b.closest("dialog").close());
for(const btn of document.querySelectorAll(".adopt")){
  btn.onclick=async()=>{
    const r=btn.closest(".item");
    if(!confirm("接管 "+r.querySelector("small").textContent+"？接管不会停机。后续更新会重建容器，请将重要文件放在挂载卷中。外部 Compose 文件不会同步改写。"))return;
    btn.disabled=true;
    try{
      const {project}=await post("adopt",{id:r.dataset.id});
      Object.assign(r.dataset,{project,service:"container",limit:""});
      r.querySelector("b").textContent=r.querySelector("small").textContent;
      r.querySelector("small").textContent="已接管 · 独立更新";
      btn.remove();await scan(r);
    }catch(e){btn.disabled=false;r.querySelector(".note").textContent=e.message}
  };
}
