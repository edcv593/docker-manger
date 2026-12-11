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
const historyWindow = 240000;
function formatMemory(bytes) {
  const unit = bytes >= 1073741824 ? "GiB" : "MiB";
  return (bytes / (unit === "GiB" ? 1073741824 : 1048576)).toFixed(1) + " " + unit;
}

function drawTrend(canvas, points, metric, minimum, color) {
  const plot = points.filter(point => Number.isFinite(point[metric]));
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  const top = Math.max(minimum, ...plot.map(point => point[metric])) * 1.12;
  ctx.strokeStyle = "#dce8ed";
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    ctx.beginPath();
    ctx.moveTo(0, height * fraction - 1);
    ctx.lineTo(width, height * fraction - 1);
    ctx.stroke();
  }
  const end = Date.now();
  const start = Math.max(end - historyWindow, (points[0]?.time || end) - 4000);
  const span = Math.max(15000, end - start);
  const x = point => (point.time - (end - span)) / span * (width - 4);
  const y = point => height - 2 - point[metric] / top * (height - 5);
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  let contiguous = false;
  for (const point of points) {
    if (!Number.isFinite(point[metric])) {
      contiguous = false;
      continue;
    }
    if (contiguous) ctx.lineTo(x(point), y(point));
    else ctx.moveTo(x(point), y(point));
    contiguous = true;
  }
  ctx.stroke();
  if (plot.length) {
    const latest = plot.at(-1);
    ctx.beginPath();
    ctx.fillStyle = color;
    ctx.arc(x(latest), y(latest), 2, 0, Math.PI * 2);
    ctx.fill();
  }
  return top;
}

function renderTrend(card) {
  const points = statsHistory.get(card)?.points || [];
  const cpuScale = drawTrend(card.querySelector('[data-series="cpu"]'), points, "cpu", 5, "#107971");
  const memoryScale = drawTrend(card.querySelector('[data-series="memory"]'), points, "memory", 1048576, "#4664b4");
  if (cpuScale) card.querySelector("[data-cpu-scale]").textContent = "刻度 0–" + cpuScale.toFixed(1) + "%";
  if (memoryScale) card.querySelector("[data-memory-scale]").textContent = "刻度 0–" + formatMemory(memoryScale);
}

async function refreshUsage() {
  const panel = document.getElementById("panel-containers");
  if (panel && !panel.hidden && !document.hidden) {
    await Promise.allSettled(usageCards.map(async card => {
      const cpu = card.querySelector("[data-cpu]");
      const memory = card.querySelector("[data-memory]");
      const history = statsHistory.get(card) || {points:[]};
      const now = Date.now();
      const point = {time:now};
      try {
        const response = await fetch(card.dataset.statsUrl, {cache:"no-store", signal:AbortSignal.timeout(8000)});
        if (!response.ok) throw new Error();
        const sample = await response.json();
        const previous = history.previous;
        const comparable = sample.running && previous && now - previous.time < 15000;
        const systemDelta = comparable ? sample.system - previous.system : 0;
        const cpuDelta = comparable ? sample.cpu - previous.cpu : -1;
        if (systemDelta > 0 && cpuDelta >= 0 && sample.cpu !== null && previous.cpu !== null) {
          point.cpu = cpuDelta / systemDelta * sample.cpus * 100;
        }
        if (sample.running && sample.memory !== null) point.memory = sample.memory;
        history.previous = sample.running ? {...sample,time:now} : undefined;
        cpu.textContent = !sample.running ? "已停止" : point.cpu === undefined ? "采样中" : point.cpu.toFixed(1) + "%";
        memory.textContent = point.memory === undefined
          ? "—" : formatMemory(point.memory) + (sample.limit ? " / " + formatMemory(sample.limit) : "");
      } catch {
        history.previous = undefined;
        cpu.textContent = "暂不可用";
        memory.textContent = "—";
      }
      history.points.push(point);
      history.points = history.points.filter(item => item.time >= now - historyWindow);
      statsHistory.set(card, history);
      renderTrend(card);
    }));
  }
  setTimeout(refreshUsage, 4000);
}
if (usageCards.length) {
  const chartObserver = new ResizeObserver(entries => {
    for (const entry of entries) renderTrend(entry.target);
  });
  for (const card of usageCards) chartObserver.observe(card);
  refreshUsage();
}

const terminal = document.getElementById("container-terminal");
if (terminal) {
  const title = document.getElementById("terminal-title");
  const status = document.getElementById("terminal-state");
  const screen = document.getElementById("terminal-screen");
  const fullscreen = document.getElementById("terminal-fullscreen");
  const keys = [...terminal.querySelectorAll("[data-terminal-key]")];
  const sequences = {tab:"\t", up:"\x1b[A", down:"\x1b[B", left:"\x1b[D", right:"\x1b[C", interrupt:"\x03"};
  let current;
  let view;
  let fit;
  let generation = 0;

  function post(url, fields, keepalive = false) {
    return fetch(url, {
      method:"POST",
      headers:{"X-Requested-With":"XMLHttpRequest"},
      body:new URLSearchParams({...fields, csrf:terminal.dataset.csrf}),
      keepalive,
    });
  }

  function stop() {
    generation += 1;
    const session = current;
    current = undefined;
    if (session) {
      clearTimeout(session.timer);
      post(session.url, {close:"yes"}, true).catch(() => {});
    }
    view?.dispose();
    view = undefined;
    fit = undefined;
    screen.replaceChildren();
    for (const key of keys) key.disabled = true;
  }

  async function exchange(session) {
    session.busy = true;
    try {
      const chars = [...session.pending];
      const fields = {input:chars.slice(0, 768).join(""), ...session.size};
      session.pending = chars.slice(768).join("");
      session.size = undefined;
      const response = await post(session.url, fields);
      if (!response.ok) throw new Error();
      const reply = await response.json();
      if (current !== session) return;
      view.write(Uint8Array.from(atob(reply.output), char => char.charCodeAt(0)));
      if (reply.closed) {
        current = undefined;
        view.options.disableStdin = true;
        for (const key of keys) key.disabled = true;
        status.textContent = "终端已结束";
        return;
      }
      session.timer = setTimeout(() => exchange(session), session.pending || session.size ? 0 : 160);
    } catch {
      if (current !== session) return;
      const url = session.url;
      current = undefined;
      view.options.disableStdin = true;
      for (const key of keys) key.disabled = true;
      post(url, {close:"yes"}, true).catch(() => {});
      status.textContent = "终端连接已中断";
    } finally {
      session.busy = false;
    }
  }

  function wake() {
    if (!current || current.busy) return;
    clearTimeout(current.timer);
    exchange(current);
  }

  function send(data) {
    if (!current) return;
    if (current.pending.length + data.length > 32000) {
      status.textContent = "单次粘贴内容过长，请分段发送。";
      return;
    }
    current.pending += data;
    wake();
  }

  const terminalObserver = new ResizeObserver(() => {
    if (screen.offsetWidth && terminal.open) fit?.fit();
  });
  terminalObserver.observe(screen);

  for (const button of document.querySelectorAll("[data-terminal-url]")) {
    button.addEventListener("click", async () => {
      stop();
      const opening = generation;
      title.textContent = button.dataset.terminalName + " · 终端";
      terminal.showModal();
      if (!window.Terminal || !window.FitAddon) {
        status.textContent = "终端组件未加载，请刷新页面。";
        return;
      }
      status.textContent = "正在连接…";
      view = new window.Terminal({cursorBlink:true, fontSize:13, scrollback:1500,
                                  disableStdin:true, theme:{background:"#101827",foreground:"#e2ecff"}});
      fit = new window.FitAddon.FitAddon();
      view.loadAddon(fit);
      view.open(screen);
      view.onData(send);
      view.onResize(({rows, cols}) => {
        if (current) {
          current.size = {rows:Math.min(300, rows),cols:Math.min(500, cols)};
          wake();
        }
      });
      fit.fit();
      try {
        const result = await post(button.dataset.terminalUrl, {});
        const reply = await result.json();
        if (!result.ok) throw new Error(reply.message || "终端连接失败");
        const url = "/workbench/terminal/" + reply.token;
        if (generation !== opening || !terminal.open) {
          post(url, {close:"yes"}, true).catch(() => {});
          return;
        }
        current = {url, pending:"", size:{rows:Math.min(300,view.rows),cols:Math.min(500,view.cols)}};
        status.textContent = "已连接 · 会话最长 10 分钟";
        view.options.disableStdin = false;
        for (const key of keys) key.disabled = false;
        view.focus();
        wake();
      } catch (error) {
        if (generation === opening) status.textContent = error.message;
      }
    });
  }

  for (const key of keys) key.addEventListener("click", () => {
    send(sequences[key.dataset.terminalKey]);
    view?.focus();
  });

  function syncFullscreen() {
    const expanded = document.fullscreenElement === terminal || terminal.classList.contains("terminal-expanded");
    fullscreen.setAttribute("aria-pressed", String(expanded));
    fullscreen.textContent = expanded ? "退出全屏" : "全屏";
  }

  fullscreen.addEventListener("click", async () => {
    if (document.fullscreenElement === terminal) await document.exitFullscreen();
    else if (terminal.classList.contains("terminal-expanded")) terminal.classList.remove("terminal-expanded");
    else if (terminal.requestFullscreen) {
      try { await terminal.requestFullscreen(); }
      catch { terminal.classList.add("terminal-expanded"); }
    } else terminal.classList.add("terminal-expanded");
    syncFullscreen();
    view?.focus();
  });
  document.addEventListener("fullscreenchange", syncFullscreen);
  document.getElementById("terminal-close").addEventListener("click", () => terminal.close());
  terminal.addEventListener("close", () => {
    if (document.fullscreenElement === terminal) document.exitFullscreen().catch(() => {});
    terminal.classList.remove("terminal-expanded");
    syncFullscreen();
    stop();
  });
  window.addEventListener("pagehide", stop);
}