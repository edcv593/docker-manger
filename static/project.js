"use strict";

const picker = document.getElementById("log-container");
if (picker) {
  const toggle = document.getElementById("log-toggle");
  const output = document.getElementById("live-log");
  const status = document.getElementById("log-state");
  let active = false;
  let timer;
  let request;

  async function refresh() {
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch(picker.value, {cache: "no-store", signal: controller.signal});
      if (!response.ok) throw new Error("Logs unavailable");
      const logs = await response.text();
      if (request !== controller) return;
      const atBottom = output.scrollHeight - output.clientHeight - output.scrollTop < 24;
      output.textContent = logs || "当前没有日志。";
      if (atBottom) output.scrollTop = output.scrollHeight;
      status.textContent = "每 2 秒刷新";
    } catch (error) {
      if (request !== controller || error.name === "AbortError") return;
      status.textContent = "读取失败，正在重试";
    } finally {
      if (active && request === controller) timer = setTimeout(refresh, 2000);
    }
  }

  function pause() {
    active = false;
    clearTimeout(timer);
    request?.abort();
    request = undefined;
    toggle.textContent = "开始刷新";
    toggle.setAttribute("aria-pressed", "false");
    status.textContent = "已暂停";
  }

  toggle.addEventListener("click", () => {
    if (active) {
      pause();
      return;
    }
    active = true;
    toggle.textContent = "暂停刷新";
    toggle.setAttribute("aria-pressed", "true");
    status.textContent = "正在读取";
    refresh();
  });

  picker.addEventListener("change", () => {
    clearTimeout(timer);
    request?.abort();
    output.textContent = active ? "正在读取新容器…" : "点击「开始刷新」查看最近日志。";
    if (active) refresh();
  });

  document.addEventListener("project-tab-change", event => { if (active && event.detail !== "logs") pause(); });
  window.addEventListener("pagehide", pause);
}

for (const form of document.querySelectorAll("[data-compose-confirm]")) {
  form.addEventListener("submit", event => {
    if (!window.confirm(form.dataset.composeConfirm)) {
      event.preventDefault();
      return;
    }
    const button = form.querySelector("button");
    button.disabled = true;
    button.textContent = "处理中…";
    form.setAttribute("aria-busy", "true");
  });
}

const projectTabs = [...document.querySelectorAll("[data-project-tab]")];
function selectProjectTab(tab, updateAddress) {
  for (const candidate of projectTabs) {
    const selected = candidate === tab;
    candidate.setAttribute("aria-selected", String(selected));
    candidate.tabIndex = selected ? 0 : -1;
    document.getElementById(candidate.getAttribute("aria-controls")).hidden = !selected;
  }
  if (updateAddress && location.href !== tab.href) history.pushState(null, "", tab.href);
  document.dispatchEvent(new CustomEvent("project-tab-change", {detail: tab.dataset.projectTab}));
}

for (const tab of projectTabs) {
  tab.addEventListener("click", event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    selectProjectTab(tab, true);
  });
  tab.addEventListener("keydown", event => {
    const index = projectTabs.indexOf(tab);
    const last = projectTabs.length - 1;
    const next = {
      ArrowLeft: (index + last) % projectTabs.length,
      ArrowRight: (index + 1) % projectTabs.length,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    projectTabs[next].focus();
    selectProjectTab(projectTabs[next], true);
  });
}

window.addEventListener("popstate", () => {
  const key = new URLSearchParams(location.search).get("tab");
  const tab = projectTabs.find(item => item.dataset.projectTab === key) || projectTabs[0];
  if (tab) selectProjectTab(tab, false);
});
