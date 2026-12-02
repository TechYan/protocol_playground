(() => {
  "use strict";

  const model = window.PcieResetScenarios;
  const byId = (id) => document.getElementById(id);
  const groups = [
    ["常规复位", ["hot", "cold", "warm"]],
    ["Function 级复位", ["vf", "pf"]],
    ["链路控制", ["disable", "retrain"]],
    ["电源管理", ["pm"]]
  ];
  const signalLabels = [
    ["power", "主电源"], ["perst", "PERST#"], ["ltssm", "LTSSM"], ["dl", "数据链路"], ["wire", "链路活动 / 触发"]
  ];
  const stateTones = {
    run: "run", control: "control", reset: "reset", train: "train", init: "train",
    quiesce: "train", local: "train", off: "off", absent: "off", hold: "off"
  };
  const wireNames = {uplink: "Root Port 至 Switch", nic: "Switch 至网卡", link: "Switch 至 GPU"};
  let mode = "hot";
  let scope = "downstream";
  let index = 0;
  let timer = null;

  function make(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function scenario() {
    return model.getScenario(mode, scope);
  }

  function initializeControls() {
    const container = byId("scenarios");
    for (const [label, ids] of groups) {
      const group = make("div", "mode-group");
      const list = make("div", "mode-list");
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", label);
      group.append(make("h3", "", label), list);
      for (const id of ids) {
        const button = make("button", "mode", model.scenarios[id].label);
        button.type = "button";
        button.dataset.mode = id;
        button.addEventListener("click", () => {
          stop();
          mode = id;
          if (id !== "hot") scope = "downstream";
          index = Math.min(index, scenario().steps.length - 1);
          update();
        });
        list.append(button);
      }
      container.append(group);
    }
    for (const button of byId("scope-options").querySelectorAll("button")) {
      button.addEventListener("click", () => {
        stop();
        scope = button.dataset.scope;
        update();
      });
    }
    for (const [i] of scenario().steps.entries()) {
      const button = make("button");
      button.type = "button";
      button.dataset.step = i;
      button.addEventListener("click", () => goTo(i));
      byId("stages").append(button);
    }
    for (const [key, label] of signalLabels) {
      const item = make("div");
      const value = make("dd");
      value.id = "signal-" + key;
      item.append(make("dt", "", label), value);
      byId("signals").append(item);
    }
    for (const source of model.sources) {
      const link = make("a", "", source.label);
      link.href = source.url;
      const li = make("li");
      li.append(link);
      byId("sources").append(li);
    }
  }

  function initializeMatrix() {
    const rows = byId("matrix-rows");
    for (const id of ["cold", "warm", "hot", "pf", "vf", "pm", "disable", "retrain"]) {
      const scopes = id === "hot" ? ["downstream", "root"] : ["downstream"];
      for (const port of scopes) {
        const scene = model.getScenario(id, port);
        const peak = id === "cold" ? 1 : 2;
        const frame = scene.steps[peak];
        const row = make("tr");
        const name = make("th");
        name.scope = "row";
        const qualifier = port === "root" ? "Root Port" : "Switch 下行";
        const label = id === "hot" ? scene.label + " · " + qualifier : scene.label;
        const link = make("a", "", label);
        const url = new URL(location.href);
        url.searchParams.set("scene", id);
        url.searchParams.set("step", peak + 1);
        if (port === "root") url.searchParams.set("scope", port);
        else url.searchParams.delete("scope");
        url.hash = "scene-title";
        link.href = url.href;
        name.append(link, make("small", "", frame.label));
        row.append(name);
        for (const key of ["power", "ltssm", "dl"]) row.append(make("td", "signal-cell", frame.signals[key]));
        for (const key of ["pf0", "vf0", "vf1", "pf1", "nic"]) {
          const cell = make("td", "state-cell", model.states[frame.nodes[key]]);
          cell.dataset.tone = stateTones[frame.nodes[key]];
          row.append(cell);
        }
        rows.append(row);
      }
    }
  }

  function restoreLocation() {
    const params = new URLSearchParams(location.search);
    mode = model.order.includes(params.get("scene")) ? params.get("scene") : "hot";
    scope = mode === "hot" && params.get("scope") === "root" ? "root" : "downstream";
    const step = Number(params.get("step"));
    index = Number.isInteger(step) ? Math.min(scenario().steps.length - 1, Math.max(0, step - 1)) : 0;
  }

  function storeLocation() {
    const url = new URL(location.href);
    url.searchParams.set("scene", mode);
    url.searchParams.set("step", index + 1);
    if (mode === "hot" && scope === "root") url.searchParams.set("scope", "root");
    else url.searchParams.delete("scope");
    // file: URLs can restrict history updates in an offline copy.
    try { history.replaceState(null, "", url); } catch { /* Playback stays local. */ }
  }

  function renderTopology(frame) {
    const fabric = byId("fabric");
    for (const node of fabric.querySelectorAll(".node[data-node]")) {
      const key = frame.nodes[node.dataset.node];
      node.dataset.state = key;
      node.querySelector(".node-state").textContent = model.states[key];
    }
    for (const wire of fabric.querySelectorAll("[data-wire]")) {
      const key = wire.dataset.wire;
      const state = frame.nodes[key];
      const title = wireNames[key] + " · " + model.states[state];
      wire.dataset.node = key === "nic" ? "nic-link" : key;
      wire.dataset.state = state;
      wire.dataset.tone = stateTones[state];
      wire.title = title;
      wire.setAttribute("aria-label", title);
      // The sibling can still carry TLPs while the GPU branch is unavailable.
      if (key === "link") wire.dataset.flow = frame.traffic;
      else if (state === "reset" || state === "train" || state === "init") wire.dataset.flow = "training";
      else if (state === "off") wire.dataset.flow = "none";
      else wire.dataset.flow = "all";
    }
    byId("trunk-state").textContent = model.states[frame.nodes.link];
    fabric.dataset.playing = String(timer !== null);
    for (const [key] of signalLabels) byId("signal-" + key).textContent = frame.signals[key];
  }

  function render() {
    const scene = scenario();
    const frame = scene.steps[index];
    const end = index === scene.steps.length - 1;
    byId("scene-family").textContent = scene.family;
    byId("scene-title").textContent = scene.label;
    byId("scope-options").hidden = mode !== "hot";
    for (const button of byId("scenarios").querySelectorAll("button[data-mode]")) {
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    }
    for (const button of byId("scope-options").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.scope === scope));
    }
    for (const [i, button] of [...byId("stages").children].entries()) {
      button.textContent = scene.steps[i].label;
      button.dataset.done = String(i < index);
      button.setAttribute("aria-label", "第 " + (i + 1) + " 步，" + scene.steps[i].title);
      if (i === index) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    }
    const playing = timer !== null;
    byId("play-icon").setAttribute("href", playing ? "#ic-pause" : end ? "#ic-repeat" : "#ic-play");
    byId("play-label").textContent = playing ? "暂停" : end ? "重播" : "播放";
    byId("previous").disabled = index === 0;
    byId("next").disabled = end;
    byId("restart").disabled = !playing && index === 0;
    byId("counter").textContent = (index + 1) + " / " + scene.steps.length;
    byId("current-title").textContent = frame.title;
    byId("current-detail").textContent = frame.detail;
    byId("trigger").textContent = scene.trigger;
    byId("scope-note").textContent = scene.scope;
    byId("watch").textContent = scene.watch;
    byId("notes").textContent = scene.notes;
    renderTopology(frame);
  }

  function update() {
    render();
    storeLocation();
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
  }

  function goTo(to) {
    stop();
    index = Math.min(scenario().steps.length - 1, Math.max(0, to));
    update();
  }

  function scheduleNext() {
    const delay = 3300 * Number(byId("speed").value);
    timer = setTimeout(() => {
      index += 1;
      if (index < scenario().steps.length - 1) scheduleNext();
      else stop();
      update();
    }, delay);
  }

  function togglePlay() {
    if (timer !== null) stop();
    else {
      if (index === scenario().steps.length - 1) index = 0;
      scheduleNext();
    }
    update();
  }

  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    byId("theme").setAttribute("aria-label", theme === "dark" ? "切换至浅色外观" : "切换至深色外观");
  }

  let theme = "dark";
  try {
    if (localStorage.getItem("pcie-analyzer-theme") === "light") theme = "light";
  } catch { /* Some offline browsers disable storage. */ }
  setTheme(theme);
  byId("theme").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    setTheme(next);
    try { localStorage.setItem("pcie-analyzer-theme", next); } catch { /* Optional preference. */ }
  });

  initializeControls();
  initializeMatrix();
  restoreLocation();
  render();
  byId("play").addEventListener("click", togglePlay);
  byId("restart").addEventListener("click", () => goTo(0));
  byId("previous").addEventListener("click", () => goTo(index - 1));
  byId("next").addEventListener("click", () => goTo(index + 1));
  byId("speed").addEventListener("change", () => {
    if (timer !== null) {
      stop();
      scheduleNext();
      render();
    }
  });
  window.addEventListener("popstate", () => {
    stop();
    restoreLocation();
    render();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && timer !== null) {
      stop();
      render();
    }
  });
})();
