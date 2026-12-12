"use strict";
function openLaunch(image) {
  const get=id=>document.getElementById(id);
  const dialog=get("launch"), form=get("launch-form"), fields=get("launch-fields");
  const network=form.elements.network, ports=get("launch-ports"), mounts=get("launch-mounts");
  const next=get("launch-next"), back=get("launch-back"), close=get("launch-close");
  const plan=get("launch-plan"), state=get("launch-state"), link=get("launch-link");
  let draft, busy=false;
  function lock(active) {
    busy=active;
    close.disabled=back.disabled=next.disabled=active;
    fields.disabled=active || !!draft;
  }
  function edit() {
    draft=null;
    fields.hidden=false;
    plan.hidden=back.hidden=link.hidden=true;
    next.hidden=false;
    next.textContent="预览部署";
    state.textContent="";
    lock(false);
    dialog.scrollTop=0;
  }
  function field(name,label,values,initial="") {
    const el=document.createElement(values?"select":"input");
    el.name=name;
    el.setAttribute("aria-label",label);
    if(values) for(const [key,text] of values) el.add(new Option(text,key));
    else {
      el.placeholder=label;
      el.required=name!=="external";
      if(["internal","external"].includes(name)) {
        el.type="number";el.min=1;el.max=65535;
      }
    }
    if(initial) el.value=initial;
    return el;
  }
  function row(parent,items) {
    const group=document.createElement("div"), del=document.createElement("button");
    group.className="launch-row";
    del.type="button";del.textContent="×";del.setAttribute("aria-label","移除此行");
    del.onclick=()=>group.remove();
    group.append(...items,del);
    parent.append(group);
  }
  function port(value="") {
    const [target,proto]=value.split("/");
    row(ports,[field("internal","容器端口",null,target),field("protocol","协议",[["tcp","TCP"],["udp","UDP"]],proto),
      field("external","宿主机端口 · 自动")]);
  }
  function networkChanged() {
    const off=network.value==="none";
    get("new-port").disabled=off;
    ports.hidden=off;
    for(const el of ports.querySelectorAll("input,select")) el.disabled=off;
    get("launch-hint").textContent=off?"已禁用网络，端口映射不生效。":"宿主机端口留空时自动分配。不需要发布的端口可移除。";
  }
  async function requestStep(step,data) {
    const res=await fetch("/docker/images/create/"+step,{method:"POST",body:data,cache:"no-store",
      signal:AbortSignal.timeout(step==="apply"?100000:40000)});
    const result=await res.json();
    if(!res.ok)throw new Error(result.message||"请求失败，请刷新后重试。");
    return result;
  }
  function preview(p) {
    const lines=["名称  "+p.name,"镜像  "+p.image,"网络  "+p.network,"重启策略  不自动重启","","端口映射"];
    for(const [target,host] of Object.entries(p.ports))lines.push(p.bind+":"+host+" → "+target);
    if(!Object.keys(p.ports).length)lines.push("不发布端口");
    lines.push("","目录映射");
    for(const m of p.mounts)lines.push(m.source+" → "+m.target+(m.read_only?"  只读":"  可写"));
    const auto=p.volumes.filter(v=>!p.mounts.some(m=>m.target===v));
    for(const v of auto)lines.push("匿名卷 → "+v);
    if(!p.mounts.length&&!auto.length)lines.push("无");
    lines.push("","自定义环境变量",p.environment.map(k=>k+"=••••••").join("\n")||"无");
    plan.textContent=lines.join("\n");
    plan.hidden=back.hidden=false;
    fields.hidden=true;
    next.textContent="确认创建并启动";
    state.textContent="预览有效期 5 分钟。将创建独立容器，使用镜像的默认启动命令。";
    dialog.scrollTop=0;
  }
  form.reset();
  edit();
  get("launch-image").textContent=(image.tags[0]||"无标签")+" · "+image.short;
  form.elements.image.value=image.id;
  form.elements.name.value=(image.name.split("/").pop().replace(/[^a-zA-Z0-9_.-]/g,"").slice(0,60)||"app")+"-"+image.short.slice(0,5);
  ports.replaceChildren();mounts.replaceChildren();network.replaceChildren();
  get("new-port").onclick=()=>port();
  get("new-mount").onclick=()=>row(mounts,[field("source","宿主机已有目录"),field("target","容器目录"),
    field("mode","目录权限",[["ro","只读"],["rw","可写"]])]);
  network.onchange=networkChanged;
  back.onclick=edit;
  close.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(busy)e.preventDefault()};
  dialog.onclose=()=>{form.reset();draft=null;plan.textContent=""};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(busy)return;
    const applying=!!draft;
    const data=draft||new FormData(form);
    lock(true);
    next.textContent=applying?"正在创建…":"正在校验…";
    state.textContent="";
    try {
      const result=await requestStep(applying?"apply":"preview",data);
      if(applying) {
        next.hidden=back.hidden=true;
        link.href="/workbench/project/"+encodeURIComponent(result.name);
        link.hidden=false;
        state.textContent=result.state==="running"?"容器已启动。":"已创建，当前状态为 "+result.state+"，请查看日志。";
        form.elements.env.value="";
        draft=null;
      } else {
        draft=data;draft.set("token",result.token);
        preview(result.plan);
      }
    } catch(error) {
      edit();
      state.textContent=error.name==="Error"?error.message:"请求中断，请先核对容器列表和登录状态。";
      state.scrollIntoView({block:"nearest"});
    } finally {lock(false)}
  };
  dialog.showModal();
  const options=new FormData(form);
  lock(true);
  state.textContent="正在读取镜像和网络…";
  get("vol-hint").textContent="";
  requestStep("options",options).then(info=>{
    for(const n of info.networks)network.add(new Option(n,n));
    if(info.networks.includes("bridge"))network.value="bridge";
    for(const item of info.exposed)if(/^[0-9]+\/(tcp|udp)$/.test(item))port(item);
    networkChanged();
    get("vol-hint").textContent="使用已有绝对路径，默认只读。"+(info.volumes.length?"镜像声明目录："+info.volumes.join("、"):"");
    state.textContent="";
    lock(false);
  }).catch(error=>{
    state.textContent=error.name==="Error"?error.message:"读取失败，请关闭窗口后重试。";
    busy=false;close.disabled=false;
  });
}
