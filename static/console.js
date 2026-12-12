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

