import {
  $,
  api,
  post,
  button,
  esc,
  icon,
  input,
  area,
  choice,
  modal,
  notify,
  popup,
  row,
  tabs,
  platforms,
} from "./ui.js";

const providers = { cursor: "Cursor 订阅", deepseek: "DeepSeek API", openai: "自定义服务" };
const providerLabel = (provider) => providers[provider] || provider;
const thinkingLabels = { off: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最高" };
export const thinkingLabel = (level) => thinkingLabels[level] || level;
function tavilyStatus(status) {
  if (!status) return "";
  const keys = (status.keys || [])
    .map((key) => `<div class="key-row"><code>${esc(key.mask)}</code><small>${esc(key.status)}</small></div>`)
    .join("");
  return `${keys || "<small>还没有配置 Tavily Key。</small>"}
    <small>已保存 ${Number(status.savedCount) || 0} 个 Key${status.environmentCount ? `，环境变量另有 ${Number(status.environmentCount)} 个` : ""}。tavily_search 会自动轮换 Key，并在无效、限流或月度额度用尽时切换下一个。</small>`;
}
const names = {
  identity: "定位",
  style: "风格",
  audience: "读者",
  platforms: "平台",
  preferences: "边界",
  memory: "复盘",
};
const cliNames = { "signed-in": "已登录", "signed-out": "未登录", missing: "未安装", unknown: "无法连接" };
const platformHomes = {
  x: "https://x.com/home",
  wechat_oa: "https://mp.weixin.qq.com/",
  xiaohongshu: "https://www.xiaohongshu.com/explore",
};
const root = (state) => "personas/" + state.account + "/platforms/";

function sections(markdown) {
  const blocks = markdown.split(/(?=^## )/m);
  if (blocks.length === 1) return [{ key: "body", label: "内容", value: markdown, heading: "", hint: "" }];
  return blocks.map((part, index) => {
    const [heading, ...body] = part.split("\n");
    if (!index) return { heading: part, key: "", value: "" };
    const source = body.join("\n").trim();
    const hint = source.match(/^<!--\s*([\s\S]*?)\s*-->$/);
    return {
      key: "part" + index,
      label: heading.replace(/^## /, ""),
      value: hint ? "" : source,
      heading,
      hint: hint?.[1] || "",
    };
  });
}

export function accountScreen(state) {
  const data = state.data;
  if (state.view === "profile") {
    const parts = sections(data.profile[state.profile]);
    return `<section class="sheet column"><h1>写作偏好</h1>
      ${tabs("dimension", names, state.profile)}
      <form id="preferences" data-edit>${parts
        .filter((p) => p.key)
        .map((p) => area(p.label, p.key, p.value, p.hint, 3))
        .join("")}</form>
      <footer class="sticky"><small>${esc(data.activePersona.name)} · 下次创作生效</small>${button("save-profile", "保存偏好", "tick", "primary")}</footer>
    </section>`;
  }
  return `<section class="sheet column">
    <h1>平台账号</h1><div class="rows">
    ${Object.keys(platforms)
      .map((key) => {
        const b = data.bindings.find((item) => item.platform === key);
        if (key === "wechat_oa") {
          const account = data.wechatAccount;
          return row(
            platforms[key],
            account?.configured ? "MCP 已连接" : "请设置公众号开发凭据",
            button("wechat-credentials", account?.configured ? "管理凭据" : "设置 AppID 和 AppSecret", "next"),
            key,
          );
        }
        const metrics = data.metrics.find((m) => m.platform === key);
        const label = b?.handle ? "@" + b.handle : b?.displayName;
        const detail = [
          key === "xiaohongshu" ? "小红书 MCP" : "",
          label,
          b?.authStatus === "connected" ? "已授权" :
            b?.authStatus === "expired" ? "需要重新登录" : "未连接",
          metrics?.followers != null ? "粉丝 " + metrics.followers : "",
        ]
          .filter(Boolean)
          .join(" · ");
        const controls =
          key === "x"
            ? button("x", "管理", "next")
            : button("qr", b?.authStatus === "connected" ? "检查连接" : "扫码连接", "next", "", key);
        return row(
          platforms[key],
          detail,
          `<div class="actions">${button("browse", "打开网页", "", "", key)}${controls}</div>`,
          key,
        );
      })
      .join("")}</div>
    <h2>发布方式</h2>
    <div class="rows">
      ${row("X", "可交给 Grok Bot，也可使用已具备发帖工具的 Cursor CLI。", button("probe", "检测连接"))}
      <div id="probe" aria-live="polite"></div>
      ${row("公众号", "通过 MCP 保存草稿、提交发布和查看公众号内容。", button("wechat-library", "内容管理", "next"))}
      ${row("小红书", "通过本机 xiaohongshu-mcp 扫码授权并发布图文笔记。", "")}
    </div></section>`;
}

export function settingsScreen(state) {
  const { settings: s, skills, mcpServers, pythonEnv } = state.data;
  const sections = { model: "写作模型", tools: "工具连接", skills: "创作技能", local: "本机环境" };
  let html;
  if (state.settings === "model") {
    const usingCursor = s.provider === "cursor";
    html = `<div class="rows">
      ${row("写作模型", `${providerLabel(s.provider)} · ${s.model} · ${thinkingLabel(s.thinkingLevel || "medium")}${Array.isArray(s.models) && s.models.length > 1 ? ` · 已启用 ${s.models.length} 个模型` : ""}`, button("provider", "配置", "down"))}
      ${
        usingCursor
          ? `${row("Cursor 订阅", "当前写作模型来源，用于选题、精选和创作对话", button("cursor", "检查状态", "", "", "status"))}
      <div id="cursor-result"></div>
      <div class="actions">${button("cursor", "登录 Cursor", "", "", "login")}${button("cursor", "查看可用模型", "", "", "models")}${button("cursor", "退出登录", "", "", "logout")}</div>`
          : ""
      }
    </div>`;
  } else if (state.settings === "tools") {
    const tavily = state.data.integrations?.tavily;
    const phoenix = state.data.integrations?.phoenix;
    const tavilyCount = Number(tavily?.savedCount) || 0;
    const tavilyEnv = Number(tavily?.environmentCount) || 0;
    const tavilyDetail =
      tavilyCount || tavilyEnv
        ? [tavilyCount ? `已保存 ${tavilyCount} 个 Key` : "", tavilyEnv ? `环境变量 ${tavilyEnv} 个` : ""]
            .filter(Boolean)
            .join(" · ")
        : "尚未配置 · 为创作 Agent 提供公开网页搜索";
    const phoenixDetail = `${phoenix?.enabled ? "已启用" : "未启用"} · 项目 ${phoenix?.project || "swingg"}`;
    html = `<div class="rows">${row("X 发布", "通过 Grok Bot 或 Cursor CLI 交接稿件。", button("nav", "管理", "next", "", "accounts"), "x")}
      ${row("Tavily 联网搜索", tavilyDetail, button("tavily", "管理", "next"), "search")}
      ${row("网页抓取", "内置 web_fetch，读取 HTTP(S) 网页原文并转为 Markdown，无需密钥。", "", "desk")}
      ${row("Phoenix 追踪", phoenixDetail, button("phoenix", "管理", "next"), "radio")}
      ${mcpServers
        .filter((s) => s.id !== "x-official-mcp")
        .map((server) =>
          row(
            server.name,
            (server.enabled ? "已启用" : "已停用") + " · " + server.toolCount + " 个工具",
            `<div class="actions">${button("toggle-mcp", server.enabled ? "停用" : "启用", "", "", server.id)}${button("refresh-mcp", "同步", "", "", server.id)}
        ${button("remove-mcp", "删除", "trash", "icon-only", server.id)}</div>`,
          ),
        )
        .join("")}
      ${button("add-mcp", "添加服务", "plus")}</div>`;
  } else if (state.settings === "skills") {
    html = `<div class="rows">${skills.map((s) => row(s.name, s.description, "", "spark")).join("")}</div>`;
  } else {
    html = `<div class="rows">${row("Python", pythonEnv.pythonExecutable, "")}
      ${row("Playwright", pythonEnv.playwrightInstalled ? "已安装" : "渲染小红书图卡需要此组件。请在项目目录运行 npm run setup:social。", "")}
    </div>`;
  }
  return `<section class="sheet column"><h1>设置</h1>${tabs("settings-tab", sections, state.settings)}${html}</section>`;
}

export function connectionActions({ state, navigate, refresh, render }) {
  async function reload(message) {
    if (await refresh()) render();
    if (message) notify(message);
  }
  async function settings(values, form) {
    if (!values.apiKey) delete values.apiKey;
    const data = new FormData(form);
    const models = [...new Set(data.getAll("modelOption").map(String).map((id) => id.trim()).filter(Boolean))];
    const model = String(data.get("model") || "").trim();
    if (!models.length) throw Error("请至少启用一个模型。");
    if (!model || !models.includes(model)) throw Error("请选择当前使用的模型。");
    await post("settings", {
      provider: values.provider,
      model,
      models,
      thinkingLevel: values.thinkingLevel,
      apiBaseUrl: values.apiBaseUrl ?? "",
      ...(values.apiKey ? { apiKey: values.apiKey } : {}),
      modelImages: values.provider !== "cursor" && values.modelImages === "on",
    });
    await reload("已保存");
  }
  function provider() {
    const s = state.data.settings;
    const originalModels = Array.isArray(s.models) && s.models.length ? s.models : [s.model];
    const defaults = { cursor: "auto", deepseek: "deepseek-chat", openai: "" };
    const levels = Array.isArray(s.thinkingLevels) && s.thinkingLevels.length ? s.thinkingLevels : Object.keys(thinkingLabels);
    const thinkingOptions = Object.fromEntries(levels.map((level) => [level, thinkingLabel(level)]));
    modal(
      "写作模型",
      `<label>模型来源${choice("provider", providers, s.provider)}</label>
        <small id="provider-hint">${s.provider === "cursor" ? "使用 Cursor 订阅授权，无需填写 API 地址和密钥。" : "使用自定义 API 服务，不使用 Cursor 订阅。"}</small>
        <div id="custom">${input("服务地址", "apiBaseUrl", s.apiBaseUrl)}${input("密钥", "apiKey", "", "留空保留已有密钥", "password")}
          <label class="switch"><input type="checkbox" name="modelImages" ${s.modelImages ? "checked" : ""}>自定义模型支持图片输入</label>
        </div>
        <div class="model-section">
          <div class="model-section-head"><b>模型列表</b><button type="button" id="model-refresh">刷新</button></div>
          <div id="model-list" class="model-list" role="group" aria-label="可用模型"></div>
          <small id="model-list-hint"></small>
          <div class="model-add"><input id="model-manual" placeholder="输入模型 ID 后添加" autocomplete="off"><button type="button" id="model-add">添加</button></div>
        </div>
        <label>思考深度<div id="thinking-options">${choice("thinkingLevel", thinkingOptions, s.thinkingLevel || levels[0])}</div></label>
        <small id="thinking-hint"></small>`,
      "保存",
      settings,
    );
    const form = $("dialog").querySelector("form");
    const modelList = $("model-list");
    const listHint = $("model-list-hint");
    const manualInput = $("model-manual");
    const modelState = {
      available: [],
      selected: new Set(originalModels),
      active: s.model,
      loading: false,
      error: "",
      seq: 0,
    };
    let currentLevels = levels;
    let capabilitySeq = 0;
    let capabilityTimer;
    let loadTimer;
    const hint = () => {
      if (currentLevels.length === 1 && currentLevels[0] === "off") return "当前模型不支持思考档位。";
      return `当前模型支持：${currentLevels.map(thinkingLabel).join(" / ")}。`;
    };
    const renderModels = () => {
      const infos = new Map(modelState.available.map((item) => [item.id, item]));
      const ids = [...new Set([...modelState.available.map((item) => item.id), ...modelState.selected])];
      if (!modelState.selected.has(modelState.active)) {
        modelState.active = ids.find((id) => modelState.selected.has(id)) || "";
      }
      modelList.innerHTML =
        ids
          .map((id) => {
            const info = infos.get(id);
            const checked = modelState.selected.has(id);
            const name = info?.name && info.name !== id ? `<small>${esc(info.name)}</small>` : "";
            return `<div class="model-option">
              <label><input type="checkbox" name="modelOption" value="${esc(id)}" ${checked ? "checked" : ""}><span class="model-name">${esc(id)}</span>${name}</label>
              <label class="model-active" title="当前使用"><input type="radio" name="model" value="${esc(id)}" ${id === modelState.active ? "checked" : ""} ${checked ? "" : "disabled"}>当前</label>
            </div>`;
          })
          .join("") || `<small>没有可选的模型，请手动输入模型 ID。</small>`;
      listHint.textContent = modelState.loading
        ? "正在读取模型列表…"
        : modelState.error
          ? modelState.error
          : `已启用 ${modelState.selected.size} 个模型，勾选后可在此处或创作输入框的模型标签中切换当前模型。`;
    };
    const loadModels = (immediate = false) => {
      clearTimeout(loadTimer);
      const run = async () => {
        const seq = ++modelState.seq;
        modelState.loading = true;
        modelState.error = "";
        renderModels();
        try {
          const params = new URLSearchParams({ provider: form.elements.provider.value });
          const baseUrl = form.elements.apiBaseUrl.value.trim();
          const apiKey = form.elements.apiKey.value.trim();
          if (baseUrl) params.set("baseUrl", baseUrl);
          if (apiKey) params.set("apiKey", apiKey);
          const result = await api("models?" + params.toString());
          if (seq !== modelState.seq || !form.isConnected) return;
          modelState.available = Array.isArray(result.models) ? result.models : [];
        } catch (error) {
          if (seq !== modelState.seq || !form.isConnected) return;
          modelState.available = [];
          modelState.error = error.message || "读取模型列表失败，可手动输入模型 ID。";
        }
        modelState.loading = false;
        renderModels();
      };
      if (immediate) return run();
      loadTimer = setTimeout(run, 400);
    };
    const update = () => {
      const cursor = form.elements.provider.value === "cursor";
      $("custom").hidden = cursor;
      $("provider-hint").textContent = cursor
        ? "使用 Cursor 订阅授权，无需填写 API 地址和密钥。"
        : "使用自定义 API 服务，不使用 Cursor 订阅。";
      $("thinking-hint").textContent = hint();
    };
    const refreshThinking = () => {
      clearTimeout(capabilityTimer);
      capabilityTimer = setTimeout(async () => {
        const seq = ++capabilitySeq;
        const provider = form.elements.provider.value;
        const model = modelState.active;
        if (!model) return;
        try {
          const caps = await api(
            "model-capabilities?provider=" + encodeURIComponent(provider) +
            "&model=" + encodeURIComponent(model) +
            "&baseUrl=" + encodeURIComponent(form.elements.apiBaseUrl.value || ""),
          );
          if (seq !== capabilitySeq || !form.isConnected) return;
          currentLevels = Array.isArray(caps.supportedThinkingLevels) && caps.supportedThinkingLevels.length
            ? caps.supportedThinkingLevels
            : ["off"];
          const options = Object.fromEntries(currentLevels.map((level) => [level, thinkingLabel(level)]));
          const current = form.elements.thinkingLevel?.value || "";
          const next = currentLevels.includes(current) ? current : (caps.thinkingLevel || currentLevels[0]);
          $("thinking-options").innerHTML = choice("thinkingLevel", options, next);
          $("thinking-hint").textContent = hint();
        } catch {}
      }, 250);
    };
    const addModel = () => {
      const id = manualInput.value.trim();
      if (!id) return;
      if (id.length > 200) {
        notify("模型名称不能超过 200 个字符。");
        return;
      }
      modelState.selected.add(id);
      if (!modelState.active) modelState.active = id;
      manualInput.value = "";
      renderModels();
      refreshThinking();
    };
    modelList.addEventListener("change", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target.name === "modelOption") {
        if (target.checked) modelState.selected.add(target.value);
        else modelState.selected.delete(target.value);
        if (target.checked && !modelState.selected.has(modelState.active)) modelState.active = target.value;
        if (!modelState.selected.has(modelState.active)) {
          modelState.active = [...modelState.selected][0] || "";
        }
        renderModels();
        refreshThinking();
      } else if (target.name === "model") {
        modelState.active = target.value;
        refreshThinking();
      }
    });
    $("model-add").onclick = addModel;
    manualInput.onkeydown = (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      addModel();
    };
    $("model-refresh").onclick = () => {
      void loadModels(true);
    };
    form.elements.apiBaseUrl.oninput = () => {
      void loadModels();
      refreshThinking();
    };
    form.elements.apiKey.oninput = () => {
      void loadModels();
    };
    form.elements.provider.onchange = () => {
      const next = form.elements.provider.value;
      const nextModel = next === s.provider ? s.model : defaults[next] || "";
      const nextModels = next === s.provider ? originalModels : nextModel ? [nextModel] : [];
      modelState.selected = new Set(nextModels);
      modelState.active = nextModel;
      modelState.available = [];
      modelState.error = "";
      form.elements.modelImages.checked = next === s.provider && s.modelImages;
      update();
      renderModels();
      refreshThinking();
      void loadModels(true);
    };
    update();
    renderModels();
    refreshThinking();
    void loadModels(true);
  }
  function modelPicker(_, trigger) {
    const s = state.data.settings;
    const models = Array.isArray(s.models) && s.models.length ? s.models : [s.model];
    popup(
      trigger,
      `<small>写作模型</small>` +
        models
          .map((id) => button("select-model", id === "auto" ? "自动" : id, id === s.model ? "tick" : "", "clip", id))
          .join("") +
        `<hr>${button("provider", "管理模型…", "settings")}`,
    );
  }
  function x() {
    const binding = state.data.bindings.find((b) => b.platform === "x");
    modal(
      "连接 X",
      input("目标用户名", "handle", binding?.handle, "@username") +
        `<p>Grok Bot 使用你在 Bot 中已有的 X 连接。Cursor CLI 需能列出 X 写入工具。</p>
        ${button("probe", "检测 Cursor CLI")}<div id="dialog-probe"></div>`,
      "保存用户名",
      async ({ handle }) => {
        handle = handle.trim().replace(/^@/, "");
        if (!/^[a-zA-Z0-9_]{1,15}$/.test(handle)) throw Error("请输入有效的 X 用户名");
        if (handle !== binding?.handle)
          await api("personas/" + state.account + "/bindings/x", "PATCH", { handle });
        await reload();
      },
    );
  }
  function tavily() {
    const status = state.data.integrations?.tavily;
    modal(
      "Tavily 联网搜索",
      `<p>为创作 Agent 提供公开网页搜索。支持多个 API Key 轮换，失效、限流或额度用尽时自动切换。</p>
      <label>API Key 列表（每行一个，也支持逗号或分号批量粘贴）
        <textarea id="tavily-keys" name="keys" rows="4" spellcheck="false" placeholder="tvly-..."></textarea>
      </label>
      <div class="actions">${button("tavily-test", "测试搜索", "refresh")}</div>
      <div id="tavily-status" class="key-status" aria-live="polite">${tavilyStatus(status)}</div>`,
      "保存 Key 列表",
      async ({ keys }) => {
        const updated = await api("integrations/tavily", "PUT", { keys: keys ?? "" });
        if (state.data.integrations) state.data.integrations.tavily = updated;
        await reload("Tavily Key 列表已保存");
      },
    );
  }
  function phoenix() {
    const settings = state.data.integrations?.phoenix;
    modal(
      "Phoenix 追踪",
      `<p>通过 OTLP/HTTP protobuf 上报 Agent 运行（AGENT / LLM / TOOL），覆盖对话、选题和创作会话。</p>
      <div class="integration-fields">
        <label class="switch"><input type="checkbox" name="enabled" id="phoenix-enabled" ${settings?.enabled ? "checked" : ""}>启用 Agent 运行追踪</label>
        <label>Phoenix 地址<input id="phoenix-url" name="url" value="${esc(settings?.url || "http://localhost:6006")}" placeholder="http://localhost:6006"></label>
        <label>Collector 端点<input id="phoenix-endpoint" name="endpoint" value="${esc(settings?.endpoint || "")}" placeholder="默认使用 Phoenix 地址，自动补全 /v1/traces"></label>
        <label>项目名称<input id="phoenix-project" name="project" value="${esc(settings?.project || "swingg")}" placeholder="swingg"></label>
        <label>API Key<input id="phoenix-api-key" name="apiKey" type="password" value="" placeholder="${settings?.hasApiKey ? "已保存，留空保留当前 Key" : "可选"}"></label>
        ${settings?.hasApiKey ? `<label class="switch"><input type="checkbox" name="clearApiKey" id="phoenix-clear-key">清除已保存的 API Key</label>` : ""}
        <label class="switch"><input type="checkbox" name="captureContent" id="phoenix-capture" ${settings?.captureContent ? "checked" : ""}>采集对话内容（默认仅记录阶段、用量和工具名）</label>
      </div>
      <div class="actions">${button("phoenix-test", "测试连接", "refresh")}</div>
      <div id="phoenix-result" class="integration-result" role="status"></div>
      <small>修改设置后请先保存，再测试连接。</small>`,
      "保存设置",
      async (values) => {
        const updated = await api("integrations/phoenix", "PUT", {
          enabled: values.enabled === "on",
          url: values.url ?? "",
          endpoint: values.endpoint ?? "",
          project: values.project ?? "",
          apiKey: values.apiKey ?? "",
          clearApiKey: values.clearApiKey === "on",
          captureContent: values.captureContent === "on",
        });
        if (state.data.integrations) state.data.integrations.phoenix = updated;
        await reload("Phoenix 设置已保存");
      },
    );
  }
  async function probe() {
    const box = $("dialog").open ? $("dialog-probe") : $("probe");
    box.textContent = "正在检查 Cursor CLI 的 X 工具…";
    try {
      const info = await api(root(state) + "x/status?probe");
      if (
        state.account === state.data.activePersona.id &&
        info.handle !== state.data.bindings.find((b) => b.platform === "x")?.handle
      ) {
        await refresh();
        if (!$("dialog").open && state.view === "accounts") render();
      }
      const output = box.isConnected ? box : $("probe");
      if (!output) return;
      output.textContent = `Cursor CLI ${cliNames[info.cli]}。${info.cliX?.note || ""}。`;
    } catch (error) {
      box.textContent = error.message;
    }
  }
  async function qr(id) {
    const url = root(state) + id + "/";
    modal("连接" + platforms[id], '<div id="qr" aria-live="polite">正在启动小红书 MCP…</div>');
    const box = $("qr");
    try {
      await post(url + "login");
      async function poll() {
        if (!box.isConnected || !$("dialog").open) return;
        try {
          const data = await api(url + "login-status");
          if (!box.isConnected || !$("dialog").open) return;
          box.innerHTML =
            esc(data.message || data.state) +
            (data.qrUrl ? `<img alt="小红书登录二维码" src="${esc(data.qrUrl)}">` : "");
          if (data.state === "success") {
            $("dialog").close();
            await reload("连接成功");
          } else if (["error", "expired"].includes(data.state)) {
            box.insertAdjacentHTML("beforeend", button("qr", "重试连接", "", "", id));
            if (await refresh()) render();
          } else setTimeout(poll, 1800);
        } catch (error) {
          box.textContent = error.message;
        }
      }
      await poll();
    } catch (error) {
      box.textContent = error.message;
    }
  }
  async function mcp(id, method, body, suffix = "") {
    await api("mcp" + (id ? "/" + id : "") + suffix, method, body);
    await reload();
  }
  async function cursor(id) {
    const box = $("cursor-result");
    box.textContent = "正在连接…";
    try {
      box.textContent = (await post("cursor/" + id)).output;
    } catch (error) {
      box.textContent = error.message;
    }
  }
  function browse(platform, url) {
    const message = {
      platform,
      account: state.account,
      accountName: state.data.activePersona.name,
      ...(url ? { url } : {}),
    };
    const nativeBrowser = window.webkit?.messageHandlers?.openPlatform;
    if (nativeBrowser) nativeBrowser.postMessage(message);
    else window.open(url || platformHomes[platform], "_blank", "noopener,noreferrer");
  }

  let libraryKind = "drafts";
  let libraryOffset = 0;
  async function showLibrary() {
    const container = $("wechat-library-results");
    const url = root(state) + "wechat_oa/library";
    container.textContent = "正在读取公众号内容…";
    try {
      const page = await api(url + "?kind=" + libraryKind + "&offset=" + libraryOffset);
      if (!container.isConnected || !$("dialog").open) return;
      container.innerHTML =
        page.items
          .map((item) => {
            const date =
              item.updatedAt && !Number.isNaN(Date.parse(item.updatedAt))
                ? new Date(item.updatedAt).toLocaleDateString("zh-CN")
                : "";
            return row(
              item.title,
              date || "",
              item.url ? button("wechat-article", "阅读", "next", "", item.url) : "",
            );
          })
          .join("") || "<small>当前列表没有内容。</small>";
      container.insertAdjacentHTML(
        "beforeend",
        `<div class="actions">
        ${libraryOffset ? button("wechat-page", "上一页", "", "", String(Math.max(0, libraryOffset - 10))) : ""}
        ${page.hasMore ? button("wechat-page", "下一页", "next", "", String(page.nextOffset)) : ""}</div>`,
      );
    } catch (error) {
      container.textContent = error.message;
    }
  }
  function wechatCredentials() {
    const account = state.data.wechatAccount;
    const endpoint = root(state) + "wechat_oa/credentials";
    modal("设置公众号", `
      ${input("AppID", "appId", account?.appId || "", "wx…")}
      ${input("AppSecret", "appSecret", "", account?.configured ? "留空保留当前密钥" : "", "password")}
      <small>请在微信公众平台的「开发 → 基本配置」获取凭据，并将这台 Mac 的出口 IP 加入公众号白名单。</small>`,
      "验证并保存", async (values, form) => {
        const save = form.querySelector("footer .primary");
        save.textContent = "正在验证…";
        try {
          await api(endpoint, "PUT", values);
          await reload("公众号 MCP 已连接");
        } finally {
          save.textContent = "验证并保存";
        }
      });
  }
  function wechatLibrary() {
    if (!state.data.wechatAccount?.configured) return wechatCredentials();
    libraryKind = "drafts";
    libraryOffset = 0;
    modal("公众号内容管理", `
      <div id="wechat-library-tabs">${tabs("wechat-kind", { drafts: "远端草稿", published: "已发布" }, libraryKind)}</div>
      <div id="wechat-library-results" aria-live="polite"></div>`);
    return showLibrary();
  }
  return {
    browse,
    tavily,
    "tavily-test": async () => {
      try {
        const result = await post("integrations/tavily/test");
        if (result.status) {
          if (state.data.integrations) state.data.integrations.tavily = result.status;
          const box = $("tavily-status");
          if (box) box.innerHTML = tavilyStatus(result.status);
        }
        notify(`Tavily 搜索连接成功，返回 ${Number(result.resultCount) || 0} 条结果。`);
      } catch (error) {
        const updated = await refresh().catch(() => false);
        const status = updated ? state.data.integrations?.tavily : undefined;
        const box = $("tavily-status");
        if (status && box) box.innerHTML = tavilyStatus(status);
        throw error;
      }
    },
    phoenix,
    "phoenix-test": async () => {
      const box = $("phoenix-result");
      if (box) box.textContent = "正在连接 Phoenix Collector…";
      try {
        const result = await post("integrations/phoenix/test");
        if (result.settings && state.data.integrations) state.data.integrations.phoenix = result.settings;
        if (box) box.textContent = result.connected ? "连接成功，Phoenix Collector 可接收追踪。" : "测试完成。";
        notify("Phoenix 连接测试成功");
      } catch (error) {
        if (box) box.textContent = error.message;
        throw error;
      }
    },
    "wechat-library": wechatLibrary,
    "wechat-credentials": wechatCredentials,
    "wechat-article": (url) => browse("wechat_oa", url),
    "wechat-kind": (kind, trigger) => {
      libraryKind = kind;
      libraryOffset = 0;
      trigger.parentElement
        .querySelectorAll("button")
        .forEach((button) => button.classList.toggle("selected", button === trigger));
      return showLibrary();
    },
    "wechat-page": (offset) => {
      libraryOffset = Number(offset);
      return showLibrary();
    },
    dimension: (profile) => navigate("profile", { profile }),
    "save-profile": async () => {
      const parts = sections(state.data.profile[state.profile]);
      const form = new FormData($("preferences"));
      const content = parts
        .map((p) => {
          if (!p.key) return p.heading;
          if (!p.heading) return form.get(p.key);
          const text = form.get(p.key).trim() || (p.hint ? `<!-- ${p.hint} -->` : "");
          return p.heading + "\n\n" + text + "\n\n";
        })
        .join("");
      await api(`personas/${state.account}/profile/${state.profile}`, "PUT", { content });
      await reload("已保存写作偏好");
    },
    "settings-tab": (settings) => navigate("settings", { settings }),
    provider,
    model: modelPicker,
    "select-model": async (id) => {
      if (id === state.data.settings.model) return;
      const result = await post("settings", { model: id });
      state.data.settings = result.settings;
      notify(`已切换为 ${id === "auto" ? "自动" : id}`);
      render();
    },
    x,
    probe,
    qr,
    cursor: (id) =>
      id === "logout"
        ? modal("退出 Cursor？", "下次创作前需要重新登录。", "退出", () => cursor(id))
        : cursor(id),
    "toggle-mcp": (id) =>
      mcp(id, "PATCH", { enabled: !state.data.mcpServers.find((s) => s.id === id).enabled }),
    "refresh-mcp": (id) => mcp(id, "POST", {}, "/refresh"),
    "remove-mcp": (id) => modal("删除工具服务？", "连接配置会从本机移除。", "删除", () => mcp(id, "DELETE")),
    "add-mcp": () =>
      modal(
        "添加 MCP 服务",
        input("服务名", "name") +
          choice("transport", { http: "HTTP", stdio: "本地命令" }, "http") +
          input("网址或命令", "address") +
          input("本地命令参数（JSON 数组）", "args", "", "[]") +
          input("访问令牌", "bearerToken", "", "可选", "password"),
        "添加",
        (data) =>
          mcp("", "POST", {
            ...data,
            args: data.args ? JSON.parse(data.args) : [],
            endpoint: data.transport === "http" ? data.address : "",
            command: data.transport === "stdio" ? data.address : null,
            readOnly: true,
          }),
      ),
  };
}
