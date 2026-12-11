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
    if (form.dataset.composeConfirm && !window.confirm(form.dataset.composeConfirm)) {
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

const usageCards = [...document.querySelectorAll("[data-stats-url]")];
const statsHistory = new WeakMap();
function formatMemory(bytes) {
  const unit = bytes >= 1073741824 ? "GiB" : "MiB";
  return (bytes / (unit === "GiB" ? 1073741824 : 1048576)).toFixed(1) + " " + unit;
}

async function refreshUsage() {
  const panel = document.getElementById("panel-containers");
  if (panel && !panel.hidden && !document.hidden) {
    await Promise.allSettled(usageCards.map(async card => {
      const cpu = card.querySelector("[data-cpu]");
      const memory = card.querySelector("[data-memory]");
      try {
        const response = await fetch(card.dataset.statsUrl, {cache: "no-store", signal: AbortSignal.timeout(8000)});
        if (!response.ok) throw new Error();
        const sample = await response.json();
        const previous = statsHistory.get(card);
        statsHistory.set(card, sample);
        const systemDelta = previous ? sample.system - previous.system : 0;
        const cpuDelta = previous ? sample.cpu - previous.cpu : 0;
        cpu.textContent = !sample.running ? "已停止" : systemDelta > 0 && cpuDelta >= 0
          ? (cpuDelta / systemDelta * sample.cpus * 100).toFixed(1) + "%" : "采样中";
        memory.textContent = sample.running && sample.memory !== null
          ? formatMemory(sample.memory) + (sample.limit ? " / " + formatMemory(sample.limit) : "") : "—";
      } catch {
        cpu.textContent = "暂不可用";
        memory.textContent = "—";
      }
    }));
  }
  setTimeout(refreshUsage, 4000);
}
if (usageCards.length) refreshUsage();

const terminal = document.getElementById("container-terminal");
if (terminal) {
  const title = document.getElementById("terminal-title");
  const status = document.getElementById("terminal-state");
  const output = document.getElementById("terminal-output");
  const input = document.getElementById("terminal-input");
  const send = document.getElementById("terminal-send");
  const interrupt = document.getElementById("terminal-interrupt");
  let current;
  let timer;
  let generation = 0;

  function post(url, fields, keepalive = false) {
    return fetch(url, {
      method: "POST",
      headers: {"X-Requested-With":"XMLHttpRequest"},
      body: new URLSearchParams({...fields, csrf: terminal.dataset.csrf}),
      keepalive,
    });
  }

  function setInput(enabled) {
    for (const field of [input, send, interrupt]) field.disabled = !enabled;
  }

  function stop() {
    generation += 1;
    clearTimeout(timer);
    const session = current;
    current = undefined;
    setInput(false);
    if (session) post(session.url, {close:"yes"}, true).catch(() => {});
  }

  async function exchange(session) {
    try {
      const data = session.pending.splice(0).join("");
      const result = await post(session.url, {input:data});
      if (!result.ok) throw new Error();
      const reply = await result.json();
      if (current !== session) return;
      const chunk = session.decoder.decode(Uint8Array.from(atob(reply.output), char => char.charCodeAt(0)), {stream:!reply.closed});
      output.textContent = (output.textContent + chunk.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replaceAll("\r", "")).slice(-48000);
      output.scrollTop = output.scrollHeight;
      if (reply.closed) {
        current = undefined;
        setInput(false);
        status.textContent = "终端已结束";
        return;
      }
      timer = setTimeout(() => exchange(session), session.pending.length ? 0 : 400);
    } catch {
      if (current !== session) return;
      stop();
      status.textContent = "终端连接已中断";
    }
  }

  for (const button of document.querySelectorAll("[data-terminal-url]")) {
    button.addEventListener("click", async () => {
      stop();
      const opening = generation;
      title.textContent = button.dataset.terminalName + " · 终端";
      output.textContent = "";
      status.textContent = "正在连接…";
      terminal.showModal();
      try {
        const result = await post(button.dataset.terminalUrl, {});
        const reply = await result.json();
        if (!result.ok) throw new Error(reply.message || "终端连接失败");
        const url = "/workbench/terminal/" + reply.token;
        if (generation !== opening || !terminal.open) {
          post(url, {close:"yes"}, true).catch(() => {});
          return;
        }
        current = {url, decoder:new TextDecoder(), pending:[]};
        status.textContent = "已连接 · 会话最长 10 分钟";
        setInput(true);
        input.focus();
        exchange(current);
      } catch (error) {
        if (generation === opening) status.textContent = error.message;
      }
    });
  }
  document.getElementById("terminal-close").addEventListener("click", () => terminal.close());
  terminal.addEventListener("close", stop);
  window.addEventListener("pagehide", stop);
  document.getElementById("terminal-input-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!current || current.pending.length) return;
    current.pending.push(input.value + "\n");
    input.value = "";
  });
  interrupt.addEventListener("click", () => { if (current) current.pending = ["\x03"]; });
}
