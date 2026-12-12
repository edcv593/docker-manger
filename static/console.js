"use strict";
document.getElementById("reload").onclick = e => {
  e.currentTarget.disabled = true;
  e.currentTarget.textContent = "刷新中…";
  location.reload();
};
const search = document.querySelector(".dock-tools input");
const filter = document.querySelector(".dock-tools select");
if (search) {
  function display() {
    let count = 0;
    for (const row of document.querySelectorAll(".dock tbody tr")) {
      const status = row.cells[1].textContent;
      const match = !filter?.value || (filter.value === "running" ? status==="运行中" : ["已停止","dead"].includes(status));
      row.hidden = !match || !row.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
      if (!row.hidden) count++;
    }
    document.getElementById("count").textContent = count+" 条";
    document.getElementById("empty").hidden = !!count;
  }
  if (filter) {
    filter.value = new URLSearchParams(location.search).get("state") || "";
    filter.onchange = display;
  }
  search.oninput = display;
  display();
}
for (const form of document.querySelectorAll(".dock form")) {
  form.onsubmit = () => {
    const button = form.querySelector("button");
    if (button.disabled || !confirm("确认删除悬空镜像 "+form.elements.image.value.slice(7,19)+"？此操作无法撤销。")) return false;
    button.disabled = true;
    button.textContent = "删除中…";
  };
}
const sample = document.getElementById("sample");
let last;
async function measure() {
  if (document.hidden) return;
  let values = {};
  try {
    const response = await fetch("/docker/resources",{cache:"no-store",signal:AbortSignal.timeout(4500)});
    if (!response.ok) throw Error();
    values = await response.json();
    sample.textContent = new Date().toLocaleTimeString()+" · 5 秒刷新";
  } catch { sample.textContent = "读取失败，稍后重试"; }
  for (const id of ["cpu","memory","disk"]) {
    const node = document.getElementById(id);
    const bar = node.querySelector("progress");
    let [used,total] = values[id] || [];
    let note = "暂不可用";
    if (id==="cpu" && values.cpu) {
      total = used-last?.[0];
      used = total-(values.cpu[1]-last?.[1]);
      last = values.cpu;
      note = total>0 ? "主机全部核心" : "正在采样";
    } else if (total) {
      note = [used,total].map(n=>(n/1073741824).toFixed(2)+" GiB").join(" / ");
    }
    bar.value = total>0 ? Math.max(0,Math.min(100,100*used/total)) : 0;
    node.querySelector("output").textContent = total>0 ? bar.value.toFixed(1)+"%" : "—";
    node.querySelector("small").textContent = note;
  }
}
if (sample) {measure(); setInterval(measure,5000);}


const library = document.getElementById("library");
if (library) {
  const images = JSON.parse(library.dataset.images);
  const one = s => library.querySelector(s);
  const list = one("#im-list"), panel = one("#im-side");
  const input = one("input"), sort = one("select");
  let page = 1, selected, filters = [0,0,0];
  function bytes(n) {
    return n>=1073741824 ? (n/1073741824).toFixed(2)+" GiB" : (n/1048576).toFixed(1)+" MiB";
  }
  const stats = [images.length,images.filter(i=>i.links.length).length,images.filter(i=>i.update).length,
    bytes(images.reduce((n,i)=>n+i.size,0))];
  library.querySelectorAll(".im-summary strong").forEach((el,i)=>el.textContent=stats[i]);
  function add(parent,tag,text,cls) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    parent.append(el);
    return el;
  }
  for (const i of images) {
    const ref = i.tags[0] || "无标签";
    const split = ref.lastIndexOf(":");
    i.name = split>ref.lastIndexOf("/") ? ref.slice(0,split) : ref;
    i.tag = split>ref.lastIndexOf("/") ? ref.slice(split+1) : "";
    i.short = i.id.replace(/^sha256:/,"").slice(0,12);
    i.state = i.update ? 1 : i.links.length && i.links.every(c=>c.status==="已是当前版本") ? 2 : 3;
    i.status = ["","有更新","已最新",i.links.length?"待确认":"未检测"][i.state];
    i.search = [i.id,...i.tags,...i.digests,...i.links.map(c=>c.name),i.name].join(" ").toLowerCase();
  }
  function heading(el,i) {
    const box = add(el,"span","","im-name");
    add(box,"b",i.name).title=i.name;
    const sub = add(box,"small",i.short);
    if(i.tag) add(sub,"em",i.tag+(i.tags.length>1?" +"+(i.tags.length-1):""));
  }
  function details(i) {
    selected=i;
    panel.replaceChildren();
    panel.hidden=!i;
    if(!i)return;
    heading(panel,i);
    const tools=add(panel,"div","","im-actions");
    const copy=add(tools,"button","复制 ID");
    copy.onclick=async()=>{
      try {await navigator.clipboard.writeText(i.id);copy.textContent="已复制";}
      catch {copy.textContent="请手动复制下方 ID";}
      setTimeout(()=>copy.textContent="复制 ID",1800);
    };
    if(i.links.length) add(tools,"a","更新中心 ↗","btn primary").href="/update-center?q="+encodeURIComponent((i.links.find(c=>c.update)||i.links[0]).name);
    else if(!i.tags.length) add(tools,"a","检查可清理项","btn").href="/docker/cleanup";
    const grid=add(panel,"div","","im-facts");
    for(const [k,v] of [["状态",i.links.length?"使用中":"未使用"],["更新",i.status],["镜像大小",bytes(i.size)],["创建时间",i.created]]){
      const cell=add(grid,"div","");
      add(cell,"small",k);add(cell,"b",v);
    }
    add(panel,"h3","标签与 ID");
    for(const t of i.tags) add(panel,"code",t);
    add(panel,"code",i.id);
    if(i.digests.length){
      const dig=add(panel,"details","");
      add(dig,"summary","仓库摘要 · "+i.digests.length);
      for(const d of i.digests)add(dig,"code",d);
    }
    add(panel,"h3","关联容器 · "+i.links.length);
    if(!i.links.length)add(panel,"small","暂无容器引用，未自动检查版本。");
    for(const c of i.links){
      const box=add(panel,"div","","im-link");
      add(box,"a",c.name+" ↗").href="/workbench/project/"+encodeURIComponent(c.project);
      add(box,"small",(c.state==="running"?"运行中":c.state)+" · "+c.status);
      add(box,"small",c.reference+" · "+c.checked);
      add(box,"a","查看更新").href="/update-center?q="+encodeURIComponent(c.name);
    }
  }
  function render() {
    const q=input.value.trim().toLowerCase();
    const rows=images.filter(i=>i.search.includes(q)&&(!filters[0]||filters[0]===i.state)
      &&(!filters[1]||!!i.links.length===(filters[1]===1)));
    if(sort.value==="size")rows.sort((a,b)=>b.size-a.size);
    if(sort.value==="name")rows.sort((a,b)=>a.name.localeCompare(b.name));
    if(sort.value==="created")rows.sort((a,b)=>b.created.localeCompare(a.created));
    const pages=Math.max(1,Math.ceil(rows.length/20));
    page=Math.min(pages,Math.max(1,page));
    const visible=rows.slice(20*(page-1),20*page);
    details(visible.includes(selected)?selected:visible[0]);
    list.replaceChildren();
    list.classList.toggle("im-cards",!!filters[2]);
    one(".im-head").hidden=!!filters[2];
    if(!visible.length)add(list,"p","没有匹配的镜像，请调整筛选条件。");
    for(const i of visible) {
      const row=add(list,"button","","im-row");
      row.setAttribute("aria-pressed",String(i===selected));
      heading(row,i);
      add(row,"span",i.status,i.update?"im-new":"");
      add(row,"span",bytes(i.size));
      add(row,"span",i.created.slice(0,10));
      add(row,"span",i.links.length?"● 使用中":"未使用",i.links.length?"im-used":"");
      row.onclick=()=>{
        for(const other of list.children)other.setAttribute("aria-pressed",String(other===row));
        details(i);
        panel.scrollTop=0;
        if(matchMedia("(max-width:1100px)").matches)panel.scrollIntoView({block:"start"});
      };
    }
    one("footer small").textContent="共 "+rows.length+" 条";
    one("footer span").textContent=page+" / "+pages;
    one("#im-prev").disabled=page===1;
    one("#im-next").disabled=page===pages;
    list.scrollTop=0;
  }
  input.oninput=sort.onchange=()=>{page=1;render()};
  library.querySelectorAll(".im-group").forEach((group,index)=>{
    [...group.children].forEach((btn,n)=>btn.onclick=()=>{
      for(const child of group.children)child.setAttribute("aria-pressed",String(child===btn));
      filters[index]=n;
      if(index!==2)page=1;
      render();
    });
  });
  one("#im-prev").onclick=()=>{page--;render()};
  one("#im-next").onclick=()=>{page++;render()};
  render();
}
