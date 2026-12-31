import { newsroomScreen, newsroomActions, threadScreen, reviewPane } from "./newsroom.js";
import { $, api, post, button, esc, icon, input, modal, notify, popup, platforms, draftStatus, outputURL } from "./ui.js";
import { draftScreen, draftActions } from "./drafts.js";
import { accountScreen, settingsScreen, connectionActions, thinkingLabel } from "./connections.js";
import { renderMarkdown } from "./markdown.js";
import { bindPreviewGalleries, previewGallery } from "./image-gallery.js";

if (window.webkit?.messageHandlers?.openPlatform) document.documentElement.classList.add("native");

const state = {
  view: "desk",
  topicId: "",
  topicSearch: "",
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
  images: new Map(),
  readingImages: new Set(),
  sending: new Set(),
  pending: new Map(),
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
function pendingImages(key) {
  return state.images.get(key) || [];
}

function composerImages(images) {
  return images.map(({ name, url }, index) => `<div class="compose-preview">
    <img src="${esc(url)}" alt="${esc(name)}">
    ${button("remove-compose-image", `移除 ${name}`, "close", "icon-only", index)}
  </div>`).join("");
}

function updateComposerImages(key) {
  if (state.view !== "write" || conversationKey() !== key) return;
  const images = pendingImages(key);
  const preview = $("compose-images");
  preview.innerHTML = composerImages(images);
  preview.hidden = !images.length;
  $("compose").querySelector(".send").disabled = state.sending.has(key) || state.readingImages.has(key);
}

async function addComposerImages(files) {
  const key = conversationKey();
  if (state.sending.has(key) || state.readingImages.has(key)) return;
  if (files.some((file) => !["image/png", "image/jpeg"].includes(file.type))) {
    notify("请选择 JPG 或 PNG 图片。");
    return;
  }
  if (files.some((file) => file.size > 5 * 1024 * 1024)) {
    notify("每张图片最多 5 MB。");
    return;
  }
  const existing = pendingImages(key);
  if (existing.length + files.length > 4) {
    notify("每条消息最多添加 4 张图片。");
    return;
  }
  state.readingImages.add(key);
  updateComposerImages(key);
  try {
    const additions = await Promise.all(files.map((file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name || "粘贴的图片", url: reader.result });
      reader.onerror = reject;
      reader.readAsDataURL(file);
    })));
    state.images.set(key, [...pendingImages(key), ...additions]);
  } catch {
    notify("无法读取图片，请重新选择。");
  } finally {
    state.readingImages.delete(key);
    updateComposerImages(key);
  }
}

const toolLabels = {
  read_skill: "查阅创作技能", tavily_search: "Tavily 联网搜索", web_fetch: "抓取网页", get_creation_drafts: "读取原稿",
  propose_platform_draft: "生成候选稿并质检", check_content_quality: "检查稿件",
  render_creation_cards: "生成小红书图卡",
};

function creationBrief(chat) {
  const creation = chat?.creation;
  if (!creation) return "";
  const selected = creation.platforms.map(platform => platforms[platform]).join(" · ");
  return `<div class="creation-brief">
    <b>${esc(selected)}</b>
    ${creation.story ? `<span>${esc(creation.story.translation?.title || creation.story.title)}</span>` : ""}
    ${creation.platforms.includes("xiaohongshu") ? "<small>已加载小红书笔记创作技能</small>" : ""}
  </div>`;
}

function previewCards(preview, creation, busy) {
  if (!preview) return "";
  const proposals = Object.values(preview.proposals);
  const current = preview.id === creation.previewId;
  const ready = creation.platforms.every(platform => creation.proposals[platform] || creation.targets[platform]);
  const stateLabel = preview.saved ? "已保存" : current ? "" : "历史版本";
  return `<section class="creation-preview" aria-label="候选稿">
    ${proposals.map(proposal => {
      const cover = proposal.mediaPaths.map(outputURL).find(Boolean);
      return `<article class="creation-proposal">
        ${cover ? `<img class="creation-cover" src="${esc(cover)}" alt="" loading="lazy">` : ""}
        <div class="creation-excerpt">
          <small>${esc(platforms[proposal.platform])}候选稿 · ${proposal.qualityReport.passed ? "质检通过" : "待修改"}${stateLabel ? " · " + stateLabel : ""}</small>
          <h3>${esc(proposal.title || "无标题")}</h3>
          <p>${esc(proposal.summary || proposal.body)}</p>
        </div>
        ${button("proposal-detail", "查看详情", "next", "", preview.id + ":" + proposal.platform)}
      </article>`;
    }).join("")}
    ${current ? `<div class="actions">${ready && !busy
      ? button("save-creation", proposals.every(proposal => proposal.target) ? "采用修改" : "确认保存到稿件库", "tick", "primary", preview.id)
      : !ready ? "<small>所有已选平台提交候选稿后即可保存。</small>" : ""}
      ${proposals.filter(proposal => proposal.target).map(proposal =>
        button("inspect", "查看" + platforms[proposal.platform] + "原稿", "next", "", proposal.target.id)).join("")}
    </div>` : ""}
    ${preview.saved ? `<div class="actions">${Object.entries(preview.saved).map(([platform, draft]) =>
      button("inspect", "打开" + platforms[platform] + "稿件", "next", "", draft.id)).join("")}</div>` : ""}
  </section>`;
}

function showProposal(id) {
  const [previewId, platform] = id.split(":");
  const preview = state.chat?.creation?.previews?.find(item => item.id === previewId);
  const proposal = preview?.proposals[platform];
  if (!proposal) return;
  const images = proposal.mediaPaths.map(path => ({ preview: outputURL(path) }));
  modal(platforms[platform] + "候选稿", `<article class="proposal-detail">
    ${previewGallery(images)}
    <h2>${esc(proposal.title || "无标题")}</h2>
    ${proposal.summary ? `<p>${esc(proposal.summary)}</p>` : ""}
    ${platform === "wechat_oa" || proposal.contentType === "article"
      ? `<div class="markdown">${renderMarkdown(proposal.body)}</div>`
      : `<div class="review">${esc(proposal.body)}</div>`}
    ${proposal.tags.length ? `<p>${esc(proposal.tags.map(tag => "#" + tag).join(" "))}</p>` : ""}
    ${proposal.qualityReport.issues.map(issue => `<small>${esc(issue.message)}</small>`).join("")}
    ${proposal.evidence ? `<details><summary>审稿备注与来源</summary><div class="review">${esc(proposal.evidence)}</div></details>` : ""}
  </article>`);
  bindPreviewGalleries($("dialog"));
}

function displayedMessages(chat, key) {
  const messages = [...(chat?.messages || [])];
  const pending = state.pending.get(key);
  if (pending && !sameUserMessage(messages[pending.index], pending)) messages.push(pending);
  return messages;
}

function previewsByMessage(messages, creation) {
  const byTurn = new Map((creation?.previews || []).map(preview => [preview.turn, preview]));
  const lastReply = messages.findLastIndex(message => message.role === "assistant");
  return messages.map((message, index) => message.role === "assistant"
    ? byTurn.get(message.turn) ?? (index === lastReply ? byTurn.get(undefined) : undefined)
    : undefined);
}

function messageSignature(message, streaming, preview, creation, busy) {
  return JSON.stringify([
    message.role,
    message.text || "",
    message.thinking || "",
    message.tools || [],
    message.durationMs ?? null,
    (message.images || []).length,
    message.error || "",
    streaming,
    preview?.id,
    preview?.saved,
    preview?.id === creation?.previewId && busy,
    preview?.id === creation?.previewId,
  ]);
}

function messageHtml(message, streaming, preview, creation, busy) {
  const signature = messageSignature(message, streaming, preview, creation, busy);
  const images = message.images?.length
    ? `<div class="message-images">${message.images.map((url, i) => `<img src="${esc(url)}" alt="创作图片 ${i + 1}" loading="lazy">`).join("")}</div>`
    : "";
  const thinking = message.thinking
    ? `<div class="thinking-block"><div class="thinking-head"><span class="thinking-label">${icon("spark")}<b>思考过程</b></span><small class="thinking-state">${streaming ? "实时输出中…" : "已完成"}</small></div><div class="thinking-content">${esc(message.thinking)}</div></div>`
    : "";
  const body = message.role === "user" ? esc(message.text) : `${thinking}<div class="markdown">${renderMarkdown(message.text)}</div>`;
  const error = message.error ? `<p class="error">${esc(message.error)}</p>` : "";
  const activity = message.tools?.length
    ? `<div class="activity">${message.tools.map((tool) => `<span>${esc(toolLabels[tool] || ("已调用 " + tool))}</span>`).join("")}${message.durationMs ? `<span>${Math.round(message.durationMs / 1000)} 秒</span>` : ""}</div>`
    : "";
  return `<div class="message ${message.role === "user" ? "mine" : "reply"}" data-sig="${esc(signature)}">${images}${body}${error}${activity}${previewCards(preview, creation, busy)}</div>`;
}

function writeScreen() {
  const key = conversationKey();
  const messages = displayedMessages(state.chat, key);
  const creation = state.chat?.creation;
  const previews = previewsByMessage(messages, creation);
  const busy = state.sending.has(key) || state.chat?.status === "running";
  const streaming = state.pending.has(key) || state.chat?.status === "running";
  const images = pendingImages(key);
  const modelName = state.data.settings.model === "auto" ? "自动" : state.data.settings.model;
  const thinkingName = thinkingLabel(state.data.settings.thinkingLevel || "medium");
  return `<div class="write ${messages.length ? "ongoing" : "start"}">
    ${creationBrief(state.chat)}
    ${
      messages.length
        ? `<div class="messages" aria-live="polite"><div class="column">
      <div id="chat-stream">${messages.map((m, index) => messageHtml(m, streaming && index === messages.length - 1, previews[index], creation, busy)).join("")}${
        streaming ? `<div class="agent-busy"><span></span>创作 Agent 正在处理…</div>` : ""
      }</div>
    </div></div>${button("latest-message", "回到最新消息", "down", "latest-message")}`
        : ""
    }
    <div class="column composer">
      ${messages.length || state.chat?.creation ? "" : `<div class="welcome"><h1>今天要推进哪一条？</h1></div>`}
      <form id="compose">
        <textarea id="idea" aria-label="创作素材" rows="${messages.length ? 2 : 3}" ${busy ? "disabled" : ""} placeholder="${messages.length ? "继续补充，确认方向，或告诉 Agent 怎么改…" : state.chat?.creation ? "告诉 Agent 想改什么，也可以补充素材…" : "写下一个想法，粘贴笔记或链接…"}">${esc(state.inputs.get(key))}</textarea>
        <div id="compose-images" class="compose-images" ${images.length ? "" : "hidden"}>${composerImages(images)}</div>
        <div class="composer-meta">
          <input id="compose-image-input" type="file" accept="image/jpeg,image/png" multiple hidden>
          <button type="button" class="compose-add" data-action="add-compose-images" title="添加图片 · 可粘贴或拖入" aria-label="添加图片" ${busy ? "disabled" : ""}>${icon("image")}</button>
          <button type="button" class="compose-model" data-action="model" title="写作模型 · ${esc(modelName)} · ${esc(thinkingName)}" aria-label="写作模型 · ${esc(modelName)} · ${esc(thinkingName)}"><span class="clip compose-model-name">${esc(modelName)}</span><span class="compose-thinking">· ${esc(thinkingName)}</span>${icon("down")}</button>
          <button class="send" type="submit" title="Enter 发送，Shift+Enter 换行" aria-label="发送" ${busy || state.readingImages.has(key) ? "disabled" : ""}>${icon("send")}</button>
        </div>
      </form>
      ${messages.length || state.chat?.creation ? "" : `<div class="shortcuts">${button("prompt", "写短帖", "x", "", "short")}${button("prompt", "一稿三平台", "layers", "", "adapt")}${button("prompt", "润色文字", "edit", "", "polish")}</div>`}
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
  }[state.view] || "Swingg";
}

function renderReview() {
  const pane = $("review");
  const html = reviewPane(state);
  const open = Boolean(state.reviewOpen && html);
  $("shell").classList.toggle("reviewing", open);
  pane.hidden = !open;
  pane.innerHTML = open ? html : "";
}

function atBottom(element) {
  return element.scrollHeight - element.clientHeight - element.scrollTop < 40;
}

function updateLatestButton(messages) {
  const button = document.querySelector(".latest-message");
  if (button) button.hidden = atBottom(messages);
}

function render() {
  const previousMessages = document.querySelector(".messages");
  const sameChat = previousMessages?.dataset.chatKey === conversationKey();
  const scrollTop = sameChat && !atBottom(previousMessages) ? previousMessages.scrollTop : null;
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
  if (state.view === "drafts") bindPreviewGalleries($("page"));
  $("page").scrollTop = 0;
  const messages = document.querySelector(".messages");
  if (messages) {
    messages.dataset.chatKey = conversationKey();
    messages.scrollTop = scrollTop ?? messages.scrollHeight;
    messages.onscroll = () => updateLatestButton(messages);
    updateLatestButton(messages);
  }
  const thinkingBoxes = document.querySelectorAll(".thinking-content");
  const thinkingContent = thinkingBoxes[thinkingBoxes.length - 1];
  if (thinkingContent) thinkingContent.scrollTop = thinkingContent.scrollHeight;
  if ($("compose")) $("compose").onsubmit = send;
  if ($("draft-revision")) $("draft-revision").onsubmit = reviseDraft;
  renderReview();
}

function updateWriteLive(forceBottom = false) {
  if (state.view !== "write") return;
  const key = conversationKey();
  const stream = $("chat-stream");
  if (!stream) return;
  const messages = displayedMessages(state.chat, key);
  const creation = state.chat?.creation;
  const previews = previewsByMessage(messages, creation);
  const busy = state.sending.has(key) || state.chat?.status === "running";
  const streaming = state.pending.has(key) || state.chat?.status === "running";
  const container = stream.closest(".messages");
  const follow = forceBottom || atBottom(container);
  const nodes = [...stream.querySelectorAll(":scope > .message")];
  messages.forEach((message, index) => {
    const live = streaming && index === messages.length - 1;
    const preview = previews[index];
    const signature = messageSignature(message, live, preview, creation, busy);
    const current = nodes[index];
    if (current?.dataset.sig === signature) return;
    const template = document.createElement("template");
    template.innerHTML = messageHtml(message, live, preview, creation, busy);
    const next = template.content.firstElementChild;
    if (!next) return;
    if (current) {
      const oldThinking = current.querySelector(".thinking-content");
      const newThinking = next.querySelector(".thinking-content");
      const thinkingTop = oldThinking && !atBottom(oldThinking) ? oldThinking.scrollTop : null;
      current.replaceWith(next);
      if (newThinking) newThinking.scrollTop = thinkingTop ?? newThinking.scrollHeight;
    }
    else {
      const status = stream.querySelector(":scope > .agent-busy");
      if (status) status.before(next);
      else stream.append(next);
    }
  });
  for (let index = messages.length; index < nodes.length; index++) nodes[index].remove();
  const status = stream.querySelector(":scope > .agent-busy");
  if (streaming && !status) stream.insertAdjacentHTML("beforeend", `<div class="agent-busy"><span></span>创作 Agent 正在处理…</div>`);
  if (!streaming && status) status.remove();
  if (follow) container.scrollTop = container.scrollHeight;
  updateLatestButton(container);
}

function navigate(view, options = {}) {
  Object.assign(state, options, { view });
  if (options.leadId || view === "thread") state.reviewOpen = true;
  else if (!("reviewOpen" in options) && !reviewPane(state)) state.reviewOpen = false;
  render();
}

async function send(event) {
  event.preventDefault();
  await sendMessage($("idea").value.trim());
}

async function reviseDraft(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const draft = state.draft;
  const input = form.elements.instruction;
  const submit = form.querySelector('button[type="submit"]');
  const message = input.value.trim();
  if (!draft || !message || submit.disabled) return;
  input.disabled = true;
  submit.disabled = true;
  try {
    const { chat } = await post("drafts/" + draft.id + "/creation", { revision: draft.updatedAt });
    if (form.isConnected && state.draft === draft) await openCreation(chat, message);
  } catch (error) {
    notify(error.message);
  } finally {
    input.disabled = false;
    submit.disabled = false;
  }
}

async function openCreation(chat, kickoff) {
  if (chat.personaId !== state.account) return;
  navigate("write", { chat, draft: null, leadId: "", reviewOpen: false });
  if (state.chat?.id === chat.id && state.view === "write" && kickoff) await sendMessage(kickoff);
  else if (await refresh()) sidebar();
}

function sameUserMessage(left, right) {
  return left?.role === "user" && right?.role === "user" && left.text === right.text &&
    (left.images?.length || 0) === (right.images?.length || 0);
}

async function sendMessage(text) {
  const original = conversationKey();
  const images = pendingImages(original);
  if ((!text && !images.length) || state.sending.has(original) || state.readingImages.has(original)) return;
  let key = original;
  const account = state.account;
  state.sending.add(key);
  const submit = $("compose").querySelector(".send");
  submit.disabled = true;
  const idea = $("idea");
  idea.disabled = true;
  let chat;
  let optimisticMessage;
  let baselineMessages = 0;
  let pollStopped = false;
  let pollTimer;
  const pollLive = async () => {
    if (pollStopped) return;
    const saved = await api("chats/" + chat.id).catch(() => null);
    if (!pollStopped && saved?.chat && state.chat?.id === chat.id) {
      Object.assign(state.chat, saved.chat);
      if (state.view === "write" && conversationKey() === key) updateWriteLive();
    }
    if (!pollStopped) pollTimer = setTimeout(pollLive, 500);
  };
  try {
    chat = state.chat || (await post("chats", { personaId: account })).chat;
    if (conversationKey() !== original || state.view !== "write") return;
    state.inputs.delete(original);
    state.images.delete(original);
    state.chat = chat;
    baselineMessages = chat.messages?.length || 0;
    key = conversationKey();
    state.sending.add(key);
    const attachments = images.map((image) => image.url);
    optimisticMessage = {
      role: "user",
      index: chat.messages.length,
      text: text || (attachments.length ? "请根据图片提炼可用素材，并给出写作方向。" : ""),
      images: attachments,
    };
    state.pending.set(key, optimisticMessage);
    if ($("chat-stream")) {
      idea.value = "";
      const composeImages = $("compose-images");
      if (composeImages) {
        composeImages.innerHTML = "";
        composeImages.hidden = true;
      }
      updateWriteLive(true);
    } else {
      render();
    }
    pollTimer = setTimeout(pollLive, 500);
    const result = await post("chats/" + chat.id + "/messages", { message: text, ...(attachments.length ? { images: attachments } : {}) });
    pollStopped = true;
    clearTimeout(pollTimer);
    state.pending.delete(key);
    if (state.chat?.id === chat.id) {
      state.chat.title = result.title;
      state.chat.messages = result.messages;
      state.chat.creation = result.creation;
      state.chat.status = "idle";
      state.chat.error = null;
    } else {
      chat.title = result.title;
      chat.messages = result.messages;
      chat.creation = result.creation;
      chat.status = "idle";
    }
  } catch (error) {
    pollStopped = true;
    clearTimeout(pollTimer);
    state.pending.delete(key);
    let persisted = false;
    if (state.chat && (state.chat.id === chat?.id || conversationKey() === key)) {
      const saved = await api("chats/" + state.chat.id).catch(() => null);
      if (saved && state.chat?.id === saved.chat.id) {
        Object.assign(state.chat, saved.chat);
        const messages = saved.chat.messages || [];
        const lastUser = messages.findLast((message) => message.role === "user");
        persisted = messages.length > baselineMessages &&
          sameUserMessage(lastUser, { role: "user", text: text || optimisticMessage?.text || "", images: Array(images.length).fill("") });
      }
    }
    if (!persisted) {
      state.inputs.set(key, text);
      if (images.length) state.images.set(key, images);
    }
    notify(error.message);
  } finally {
    pollStopped = true;
    clearTimeout(pollTimer);
    state.sending.delete(original);
    state.sending.delete(key);
    submit.disabled = false;
    idea.disabled = false;
    if (account === state.account) {
      if (state.view === "write" && conversationKey() === key) render();
      if (await refresh().catch(() => false)) sidebar();
    }
  }
}

async function switchAccount(account) {
  const previous = state.account;
  state.account = account;
  try {
    if (await refresh()) navigate("desk", { chat: null, draft: null, platform: "all", feedSource: "", topicId: "", topicSearch: "", expandedPicks: undefined, threadAt: 0, leadId: "", reviewOpen: false });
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
      run: () => actions.inspect(draft.id),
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

const context = { openCreation, state, refresh, render, navigate };
const connections = connectionActions(context);
let choiceTrigger;
const actions = {
  ...newsroomActions(context),
  ...draftActions(context),
  ...connections,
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
    : id === "desk" ? { draft: null, topicSearch: "" }
    : { draft: null, leadId: "", reviewOpen: false }),
  model: connections.model,
  "add-compose-images": () => $("compose-image-input").click(),
  "remove-compose-image": (id) => {
    const key = conversationKey();
    if (state.sending.has(key)) return;
    state.images.set(key, pendingImages(key).filter((_, index) => index !== Number(id)));
    updateComposerImages(key);
  },
  prompt: (id) => {
    const idea = $("idea");
    idea.value = prompts[id] + "\n\n" + idea.value;
    idea.dispatchEvent(new Event("input", { bubbles: true }));
    idea.focus();
    idea.setSelectionRange(idea.value.length, idea.value.length);
  },
  chat: async (id) => {
    const { chat } = await api("chats/" + id);
    await openCreation(chat);
  },
  "proposal-detail": showProposal,
  "latest-message": () => {
    const messages = document.querySelector(".messages");
    if (messages) messages.scrollTop = messages.scrollHeight;
  },
  "save-creation": async (id) => {
    const chat = state.chat;
    const key = conversationKey();
    if (!chat?.creation?.previewId || chat.creation.previewId !== id || state.sending.has(key) || chat.status === "running") return;
    state.sending.add(key);
    render();
    try {
      const isRevision = Object.values(chat.creation.proposals).every(proposal => proposal.target);
      const result = await post("chats/" + chat.id + "/creation/save", { previewId: id });
      chat.creation = result.creation;
      notify(isRevision ? "已采用修改" : "已保存到稿件库");
      await refresh();
    } finally {
      state.sending.delete(key);
      if (state.view === "write" && conversationKey() === key) render();
      else sidebar();
    }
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
});
$("page").addEventListener("change", (event) => {
  if (event.target.id !== "compose-image-input") return;
  const files = Array.from(event.target.files);
  event.target.value = "";
  if (files.length) void addComposerImages(files);
});
$("page").addEventListener("paste", (event) => {
  if (event.target.id !== "idea") return;
  const files = Array.from(event.clipboardData?.files || []).filter((file) => file.type.startsWith("image/"));
  if (!files.length) return;
  event.preventDefault();
  void addComposerImages(files);
});
$("page").addEventListener("dragover", (event) => {
  if (event.target.closest("#compose") && event.dataTransfer?.types.includes("Files")) event.preventDefault();
});
$("page").addEventListener("drop", (event) => {
  if (!event.target.closest("#compose") || !event.dataTransfer?.files.length) return;
  event.preventDefault();
  void addComposerImages(Array.from(event.dataTransfer.files));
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
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229 &&
      (event.target.id === "idea" || (event.target.name === "instruction" && event.target.form?.id === "draft-revision"))) {
    event.preventDefault();
    if (!event.repeat) event.target.form.requestSubmit();
  }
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
