import { newsroomScreen, newsroomActions, threadScreen, reviewPane } from "./newsroom.js";
import { $, api, post, button, esc, icon, input, modal, notify, popup, platforms, draftStatus } from "./ui.js";
import { draftScreen, draftActions } from "./drafts.js";
import { accountScreen, settingsScreen, connectionActions } from "./connections.js";

if (window.webkit?.messageHandlers?.openPlatform) document.documentElement.classList.add("native");

const state = {
  view: "desk",
  topicId: "",
  account: localStorage.getItem("swiftpost.personaId") || "",
  chat: null,
  draft: null,
  threadAt: 0,
  leadId: "",
  leadFromPick: false,
  reviewOpen: false,
  platform: "all",
  settings: "model",
  profile: "identity",
  inputs: new Map(),
  sending: new Set(),
  dirty: false,
  paletteIndex: 0,
};
const prompts = {
  short: "把以下素材写成一条 X 短帖，质检后保存为草稿。",
  adapt: "用以下素材分别写一条 X 短帖、一篇公众号文章和一篇小红书笔记，质检后分别保存。",
  polish: "按我的写作偏好润色这段文字，保留事实和原意。",
};
let generation = 0;
async function refresh() {
  const request = ++generation;
  const data = await api("overview?personaId=" + encodeURIComponent(state.account));
  if (request !== generation) return false;
  state.data = data;
  state.account = data.activePersona.id;
  localStorage.setItem("swiftpost.personaId", state.account);
  return true;
}

function pendingCount(drafts) {
  return drafts.filter((d) => !["published", "publishing"].includes(d.status)).length;
}

function sidebar() {
  const { activePersona, chats, drafts, desk } = state.data;
  const pending = pendingCount(drafts);
  const links = [
    ["desk", "desk", "选题"],
    ["factory", "layers", "进行中"],
    ["write", "compose", "自由创作"],
    ["drafts", "papers", "稿件库"],
    ["accounts", "profile", "平台账号"],
    ["profile", "edit", "写作偏好"],
  ];
  const threads = (desk.batches || []).slice(0, 8);
  $("rail").innerHTML = `<div class="account">
    <button data-action="account-menu" aria-haspopup="true">
      <span class="avatar">${esc(activePersona.name.slice(0, 1))}</span>
      <b class="clip">${esc(activePersona.name)}</b>${icon("down")}
    </button></div>
    <nav>${links
      .map(
        ([id, symbol, label]) => `<button data-action="nav" data-id="${id}"
      class="${(state.view === id || (id === "desk" && ["topics", "subscriptions"].includes(state.view)) || (id === "factory" && state.view === "thread")) && !(id === "write" && state.chat) ? "selected" : ""}">
      ${icon(symbol)}${label}${id === "drafts" && pending ? `<small>${pending}</small>` : ""}</button>`,
      )
      .join("")}</nav>
    <div class="history-title">工作${button("palette", "命令面板", "command", "icon-only")}</div>
    <div class="history">${
      threads
        .map((batch) => {
          const waiting = batch.drafts
            .map((id) => drafts.find((d) => d.id === id))
            .filter((d) => d && !["published", "publishing"].includes(d.status)).length;
          return `<div class="recent ${state.view === "thread" && state.threadAt === batch.at ? "selected" : ""}">
            ${button("thread", batch.pitch.angle, "", "clip", String(batch.at))}${waiting ? `<small>${waiting}</small>` : ""}</div>`;
        })
        .join("") +
      chats
        .filter((c) => c.title !== "新创作会话" || state.chat?.id === c.id)
        .map(
          (c) =>
            `<div class="recent ${state.view === "write" && state.chat?.id === c.id ? "selected" : ""}">
       ${button("chat", c.title, "", "clip", c.id)}${button("delete-chat", "删除会话", "trash", "icon-only", c.id)}</div>`,
        )
        .join("") || "<small>选题或发送后，工作会留在这里</small>"
    }</div>
    <footer>${button("nav", "设置", "settings", state.view === "settings" ? "selected" : "", "settings")}</footer>`;
}

function conversationKey() {
  return state.account + "/" + (state.chat?.id || "new");
}
function writeScreen() {
  const messages = state.chat?.messages || [];
  const busy = state.sending.has(conversationKey());
  const model = state.data.settings;
  const persona = state.data.activePersona.name;
  return `<div class="write ${messages.length ? "ongoing" : "start"}">
    ${
      messages.length
        ? `<div class="messages" aria-live="polite"><div class="column">
      ${messages.map((m) => `<div class="message ${m.role === "user" ? "mine" : "reply"}">${esc(m.text)}${m.error ? `<p class="error">${esc(m.error)}</p>` : ""}${m.tools?.length ? `<div class="activity">${m.tools.map((tool) => `<span>已调用 ${esc(tool)}</span>`).join("")}${m.durationMs ? `<span>${Math.round(m.durationMs / 1000)} 秒</span>` : ""}</div>` : ""}</div>`).join("")}
      ${busy ? `<div class="activity"><span>正在写稿…</span></div>` : ""}
    </div></div>`
        : ""
    }
    <div class="column composer">
      ${messages.length ? "" : `<div class="welcome"><h1>今天要推进哪一条？</h1></div>`}
      <form id="compose">
        <textarea id="idea" aria-label="创作素材" rows="${messages.length ? 2 : 3}" placeholder="${messages.length ? "继续补充，或告诉我怎么改…" : "写下一个想法，粘贴笔记或链接…"}">${esc(state.inputs.get(conversationKey()))}</textarea>
        <div class="composer-meta">
          <span class="chip">${esc(persona)}</span>
          ${Object.values(platforms).map((label) => `<span class="chip">${esc(label)}</span>`).join("")}
          <button type="button" class="chip" data-action="model" title="模型设置">${esc(model.provider === "cursor" ? "Cursor" : model.provider)} · ${esc(model.model)}</button>
          <button class="send" type="submit" title="发送 ⌘ ↵" aria-label="发送" ${busy ? "disabled" : ""}>${icon("send")}</button>
        </div>
      </form>
      ${messages.length ? "" : `<div class="shortcuts">${button("prompt", "写短帖", "x", "", "short")}${button("prompt", "一稿三平台", "layers", "", "adapt")}${button("prompt", "润色文字", "edit", "", "polish")}</div>`}
    </div></div>`;
}

function toolbarTitle() {
  if (state.view === "write") return state.chat?.title || "自由创作";
  if (state.view === "thread") {
    const batch = state.data.desk.batches.find((item) => item.at === state.threadAt);
    return batch?.pitch.angle || "进行中";
  }
  if (state.view === "drafts" && state.draft) return state.draft.title || "稿件";
  return {
    desk: "选题",
    topics: "关注主题",
    subscriptions: "订阅",
    factory: "进行中",
    drafts: "稿件库",
    accounts: "平台账号",
    profile: "写作偏好",
    settings: "设置",
  }[state.view] || "SwiftPost";
}

function renderReview() {
  const pane = $("review");
  const html = reviewPane(state);
  const open = Boolean(state.reviewOpen && html);
  $("shell").classList.toggle("reviewing", open);
  pane.hidden = !open;
  pane.innerHTML = open ? html : "";
}

function render() {
  state.dirty = false;
  sidebar();
  const reviewHtml = reviewPane(state);
  const reviewVisible = Boolean(state.reviewOpen && reviewHtml);
  $("toolbar").innerHTML =
    button("toggle", "切换侧栏", "panel", "icon-only") +
    `<span class="clip">${esc(toolbarTitle())}</span>` +
    button("palette", "命令", "command", "right") +
    `<kbd>⌘K</kbd>` +
    (reviewHtml ? button("toggle-review", reviewVisible ? "收起审阅" : "打开审阅", "review", "icon-only") : "") +
    (state.view === "write" ? button("new-draft", "手写草稿", "compose") : "");
  const screens = {
    desk: newsroomScreen, topics: newsroomScreen, subscriptions: newsroomScreen, factory: newsroomScreen,
    thread: threadScreen,
    write: writeScreen,
    drafts: draftScreen,
    accounts: accountScreen,
    profile: accountScreen,
    settings: settingsScreen,
  };
  $("page").innerHTML = screens[state.view](state);
  $("page").scrollTop = 0;
  const messages = document.querySelector(".messages");
  if (messages) messages.scrollTop = messages.scrollHeight;
  if ($("compose")) $("compose").onsubmit = send;
  renderReview();
}

function leave() {
  if (!state.dirty) return true;
  modal("放弃未保存的修改？", "<p>留在当前页可以继续编辑。</p>", "放弃修改", () => {
    state.dirty = false;
    state.pendingNavigation?.();
  });
  return false;
}

function navigate(view, options = {}) {
  state.pendingNavigation = () => navigate(view, options);
  if (!leave()) return;
  Object.assign(state, options, { view });
  if (options.draft || options.leadId || view === "thread") state.reviewOpen = true;
  else if (!("reviewOpen" in options) && !reviewPane(state)) state.reviewOpen = false;
  render();
}

async function send(event) {
  event.preventDefault();
  const text = $("idea").value.trim();
  const original = conversationKey();
  if (!text || state.sending.has(original)) return;
  let key = original;
  const account = state.account;
  state.sending.add(key);
  const submit = event.currentTarget.querySelector(".send");
  submit.disabled = true;
  try {
    const chat = state.chat || (await post("chats", { personaId: account })).chat;
    if (conversationKey() !== original || state.view !== "write") return;
    state.inputs.delete(original);
    state.chat = chat;
    key = conversationKey();
    state.sending.add(key);
    chat.messages.push({ role: "user", text });
    render();
    const result = await post("chats/" + chat.id + "/messages", { message: text });
    chat.title = result.title;
    chat.messages = result.messages;
  } catch (error) {
    state.inputs.set(key, text);
    if (state.chat && conversationKey() === key)
      state.chat.messages = (await api("chats/" + state.chat.id)).chat.messages;
    notify(error.message);
  } finally {
    state.sending.delete(original);
    state.sending.delete(key);
    submit.disabled = false;
    if (account === state.account && (await refresh())) {
      if (state.view === "write" && conversationKey() === key) render();
      else sidebar();
    }
  }
}

async function switchAccount(account) {
  state.pendingNavigation = () => switchAccount(account);
  if (!leave()) return;
  const previous = state.account;
  state.account = account;
  try {
    if (await refresh()) navigate("desk", { chat: null, draft: null, platform: "all", feedSource: "", topicId: "", expandedPicks: undefined, threadAt: 0, leadId: "", reviewOpen: false });
  } catch (error) {
    state.account = previous;
    throw error;
  }
}

function paletteItems(query) {
  const q = query.trim().toLowerCase();
  const items = [
    { label: "选题", hint: "工作区", run: () => navigate("desk", { draft: null }) },
    { label: "进行中", hint: "工作区", run: () => navigate("factory", { draft: null, leadId: "", reviewOpen: false }) },
    { label: "自由创作", hint: "工作区", run: () => navigate("write", { chat: null, draft: null, leadId: "", reviewOpen: false }) },
    { label: "稿件库", hint: "工作区", run: () => navigate("drafts", { draft: null, leadId: "" }) },
    { label: "平台账号", hint: "工作区", run: () => navigate("accounts", { draft: null, leadId: "", reviewOpen: false }) },
    { label: "设置", hint: "工作区", run: () => navigate("settings", { settings: "model", draft: null, leadId: "", reviewOpen: false }) },
    { label: "立即更新订阅", hint: "命令", run: () => actions.scan() },
    { label: "生成精选", hint: "命令", run: () => { navigate("desk"); return actions.pitch(); } },
    { label: "待确认稿件", hint: "审阅", run: () => navigate("drafts", { draft: null }) },
  ];
  for (const draft of state.data.drafts) {
    items.push({
      label: draft.title || draft.body.split("\n")[0] || "无标题",
      hint: platforms[draft.platform] + " · " + draftStatus(draft),
      run: () => navigate("drafts", { draft: { ...draft }, reviewOpen: true }),
    });
  }
  for (const batch of state.data.desk.batches || []) {
    items.push({
      label: batch.pitch.angle,
      hint: "进行中",
      run: () => navigate("thread", { threadAt: batch.at, reviewOpen: true }),
    });
  }
  for (const story of (state.data.desk.stories || []).slice(0, 40)) {
    items.push({
      label: story.translation?.title || story.title,
      hint: story.source,
      run: () => navigate("desk", { leadId: story.id, reviewOpen: true }),
    });
  }
  return items.filter((item) => !q || (item.label + item.hint).toLowerCase().includes(q)).slice(0, 20);
}

function renderPalette() {
  const items = paletteItems($("palette-query").value);
  state.paletteIndex = Math.max(0, Math.min(state.paletteIndex, items.length - 1));
  $("palette-list").innerHTML = items
    .map((item, index) => `<button type="button" role="option" data-palette="${index}" aria-selected="${index === state.paletteIndex}">
      <span class="clip">${esc(item.label)}</span><small>${esc(item.hint)}</small></button>`)
    .join("") || "<small>没有匹配的命令</small>";
  $("palette-list").querySelector("[aria-selected='true']")?.scrollIntoView({ block: "nearest" });
}

function openPalette() {
  state.paletteIndex = 0;
  $("palette-query").value = "";
  renderPalette();
  $("palette").showModal();
  $("palette-query").focus();
}

async function runPalette(index = state.paletteIndex) {
  const item = paletteItems($("palette-query").value)[index];
  if (!item) return;
  $("palette").close();
  await item.run();
}

const context = { state, refresh, render, navigate };
let choiceTrigger;
const actions = {
  ...newsroomActions(context),
  ...draftActions(context),
  ...connectionActions(context),
  close: () => $("dialog").close(),
  toggle: () => $("shell").classList.toggle("compact"),
  "toggle-review": () => {
    state.reviewOpen = !state.reviewOpen;
    renderReview();
    $("toolbar").querySelector("[data-action='toggle-review']")?.setAttribute("aria-label", state.reviewOpen ? "收起审阅" : "打开审阅");
  },
  "close-review": () => {
    state.reviewOpen = false;
    renderReview();
  },
  palette: openPalette,
  nav: (id) => navigate(id, id === "write"
    ? { chat: null, draft: null, leadId: "", reviewOpen: false }
    : id === "drafts" ? { draft: null, leadId: "" }
    : id === "desk" ? { draft: null }
    : { draft: null, leadId: "", reviewOpen: false }),
  model: () => navigate("settings", { settings: "model" }),
  prompt: (id) => {
    const idea = $("idea");
    idea.value = prompts[id] + "\n\n" + idea.value;
    idea.dispatchEvent(new Event("input", { bubbles: true }));
    idea.focus();
    idea.setSelectionRange(idea.value.length, idea.value.length);
  },
  chat: async (id) => {
    const { chat } = await api("chats/" + id);
    if (chat.personaId === state.account) navigate("write", { chat, reviewOpen: false });
  },
  thread: (id) => navigate("thread", { threadAt: Number(id), reviewOpen: true }),
  "delete-chat": (id) =>
    modal("删除这次创作？", "<p>关联的稿件仍保存在稿件库。</p>", "删除", async () => {
      await api("chats/" + id, "DELETE");
      if (state.chat?.id === id) state.chat = null;
      await refresh();
      if (state.view === "write") render();
      else sidebar();
    }),
  search: openPalette,
  "account-menu": (_, trigger) =>
    popup(
      trigger,
      `<small>切换账号组</small>${state.data.personas
        .map((p) => button("switch", p.name, p.id === state.account ? "tick" : "profile", "clip", p.id))
        .join("")}
    <hr>${button("add-persona", "新建账号组", "plus")}${button("rename", "修改名称", "edit")}`,
    ),
  switch: switchAccount,
  rename: () =>
    modal("修改账号组名称", input("名称", "name", state.data.activePersona.name), "保存", async (data) => {
      if (!data.name.trim()) throw Error("请输入名称");
      await api("personas/" + state.account, "PATCH", data);
      await refresh();
      sidebar();
    }),
  "add-persona": () =>
    modal(
      "新建账号组",
      input("账号组名称", "name", "", "例如，开发笔记") + input("定位", "description", "", "可选"),
      "创建",
      async (data) => {
        const result = await post("personas", {
          ...data,
          slug: "creator-" + crypto.randomUUID().slice(0, 8),
        });
        $("dialog").close();
        await switchAccount(result.persona.id);
      },
    ),
  choose: (_, trigger) => {
    choiceTrigger = trigger;
    const selected = trigger.nextElementSibling.value;
    popup(
      trigger,
      Object.entries(JSON.parse(trigger.dataset.values))
        .map(([id, label]) => button("option", label, id === selected ? "tick" : "", "", id))
        .join(""),
    );
  },
  option: (id) => {
    const hidden = choiceTrigger.nextElementSibling;
    hidden.value = id;
    choiceTrigger.querySelector("span").textContent = JSON.parse(choiceTrigger.dataset.values)[id];
    hidden.dispatchEvent(new Event("change", { bubbles: true }));
    choiceTrigger.focus();
  },
};

document.addEventListener("click", async (event) => {
  const paletteHit = event.target.closest("[data-palette]");
  if (paletteHit) return runPalette(Number(paletteHit.dataset.palette));
  const trigger = event.target.closest("button[data-action]");
  if (!trigger || trigger.disabled) return;
  const { action, id } = trigger.dataset;
  if (trigger.closest("#menu")) $("menu").hidePopover();
  try {
    const result = actions[action](id, trigger);
    if (result instanceof Promise) {
      trigger.disabled = true;
      await result;
    }
  } catch (error) {
    notify(error.message);
  } finally {
    trigger.disabled = false;
  }
});
$("page").addEventListener("input", (event) => {
  if (event.target.id === "idea") state.inputs.set(conversationKey(), event.target.value);
  else if (event.target.closest("[data-edit]")) state.dirty = true;
});
$("palette-query").addEventListener("input", () => {
  state.paletteIndex = 0;
  renderPalette();
});
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if ($("palette").open) $("palette").close();
    else openPalette();
    return;
  }
  if ($("palette").open) {
    const items = paletteItems($("palette-query").value);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      state.paletteIndex = Math.min(items.length - 1, state.paletteIndex + 1);
      renderPalette();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      state.paletteIndex = Math.max(0, state.paletteIndex - 1);
      renderPalette();
    } else if (event.key === "Enter") {
      event.preventDefault();
      runPalette();
    }
    return;
  }
  if (event.key === "Enter" && event.metaKey && event.target.id === "idea") $("compose").requestSubmit();
  if (
    event.key === "Escape" &&
    !$("dialog").open &&
    !$("menu").matches(":popover-open")
  ) {
    if (state.reviewOpen) {
      state.reviewOpen = false;
      renderReview();
    } else if (state.view === "drafts" && state.draft) navigate("drafts", { draft: null, reviewOpen: false });
    else if (state.view === "thread") navigate("factory");
  }
});
refresh()
  .then(render)
  .catch((error) => {
    $("page").textContent = error.message;
  });
