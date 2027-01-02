import { newsroomScreen, newsroomActions, threadScreen, reviewPane } from "./newsroom.js";
import { $, api, post, button, esc, icon, input, area, modal, notify, popup, platforms, draftStatus, outputURL } from "./ui.js";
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
  stopping: new Set(),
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
  const batches = desk.batches || [];
  const legacyThreads = batches.filter(batch => !batch.chatId).slice(0, 8);
  const batchesByChat = new Map(batches.map(batch => [batch.chatId, batch]));
  const waiting = batch => (batch?.drafts || [])
    .map(id => drafts.find(draft => draft.id === id)).filter(draft => draft && pendingCount([draft])).length;
  const badge = batch => {
    const count = waiting(batch);
    return count ? `<small aria-label="${count} 份稿件待处理">${count}</small>` : "";
  };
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
      chats
        .filter(chat => chat.title !== "新创作会话" || state.chat?.id === chat.id)
        .map(chat => `<div class="recent ${state.view === "write" && state.chat?.id === chat.id ? "selected" : ""}">
          ${button("chat", chat.title, "", "clip", chat.id)}${badge(batchesByChat.get(chat.id))}
          ${button("delete-chat", "删除会话", "trash", "icon-only", chat.id)}</div>`)
        .join("") +
      legacyThreads
        .map(batch => `<div class="recent ${state.view === "thread" && state.threadAt === batch.at ? "selected" : ""}">
          ${button("thread", batch.pitch.angle, "", "clip", String(batch.at))}${badge(batch)}
          ${button("delete-legacy-work", "删除工作记录", "trash", "icon-only", batch.at)}</div>`)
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
  $("compose").querySelector(".send").disabled = state.chat?.status === "running" || state.sending.has(key) || state.readingImages.has(key);
  const messages = document.querySelector(".write .messages");
  if (messages) updateLatestButton(messages);
}

async function addComposerImages(files) {
  const key = conversationKey();
  if (state.chat?.status === "running" || state.sending.has(key) || state.readingImages.has(key)) return;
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
  read_skill: "查阅创作技能",
  list_available_skills: "查看可用技能",
  tavily_search: "联网搜索",
  web_fetch: "读取网页",
  get_creation_drafts: "读取原稿",
  propose_platform_draft: "提交候选稿",
  check_content_quality: "检查稿件",
  render_creation_cards: "渲染图卡",
};

function creationBrief(chat) {
  const creation = chat?.creation;
  const versions = chat?.versions || [];
  if (!creation && !versions.length) return "";
  return `<div class="column creation-brief">
    ${(creation?.platforms || []).map(platform => `<span>${icon(platform)}${esc(platforms[platform])}</span>`).join("")}
    ${versions.length ? button("chat-versions", "历史版本", "layers", "chat-versions") : ""}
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
      const mediaCount = proposal.mediaPaths.length;
      return `<article class="creation-proposal">
        ${cover ? `<img class="creation-cover" src="${esc(cover)}" alt="" loading="lazy">`
          : `<span class="creation-proposal-icon">${icon(proposal.platform)}</span>`}
        <div class="creation-excerpt">
          <div class="creation-file-meta">
            <span>${esc(platforms[proposal.platform])}候选稿</span>
            ${mediaCount ? `<span>${mediaCount} 张图</span>` : ""}
            ${stateLabel ? `<span>${stateLabel}</span>` : ""}
          </div>
          <h3>${esc(proposal.title || "无标题")}</h3>
          <p>${esc(proposal.summary || proposal.body)}</p>
        </div>
        <div class="creation-card-actions">
          <small class="creation-quality ${proposal.qualityReport.passed ? "passed" : "needs-review"}">${proposal.qualityReport.passed ? "质检通过" : "待修改"}</small>
          ${button("proposal-detail", "查看详情", "next", "", preview.id + ":" + proposal.platform)}
        </div>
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
  const images = proposal.mediaPaths.map(path => ({ preview: outputURL(path) })).filter(image => image.preview);
  const issues = proposal.qualityReport.issues;
  modal(platforms[platform] + "候选稿", `<article class="proposal-detail${images.length ? " has-images" : ""}">
    ${images.length ? `<section class="proposal-media" aria-label="候选稿配图">${previewGallery(images)}</section>` : ""}
    <div class="proposal-copy">
      <h2>${esc(proposal.title || "无标题")}</h2>
      ${proposal.summary && proposal.summary.trim() !== proposal.body.trim() ? `<p>${esc(proposal.summary)}</p>` : ""}
      ${platform === "wechat_oa" || proposal.contentType === "article"
        ? `<div class="markdown">${renderMarkdown(proposal.body)}</div>`
        : `<div class="review">${esc(proposal.body)}</div>`}
      ${proposal.tags.length ? `<p class="proposal-tags">${esc(proposal.tags.map(tag => "#" + tag).join(" "))}</p>` : ""}
      ${issues.length ? `<details><summary>质检结果 · ${issues.length} 项</summary>${issues.map(issue => `<small>${esc(issue.message)}</small>`).join("")}</details>` : ""}
      ${proposal.evidence ? `<details><summary>审稿备注与来源</summary><div class="review">${esc(proposal.evidence)}</div></details>` : ""}
    </div>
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
    message.turn,
    busy,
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

function formatDuration(milliseconds) {
  if (!milliseconds) return "";
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const remainder = seconds % 60;
  return `${Math.floor(seconds / 60)} 分${remainder ? ` ${remainder} 秒` : ""}`;
}

function activityHtml(message, streaming) {
  const tools = message.tools || [];
  const duration = !streaming && formatDuration(message.durationMs);
  if (!message.thinking && !tools.length) return duration ? `<small class="chat-duration">${duration}</small>` : "";
  return `<details class="chat-activity">
    <summary>${icon("next")}<span>${tools.length ? "工作过程" : "思考过程"}</span>
      ${duration ? `<span class="chat-duration">${duration}</span>` : ""}
    </summary>
    <div class="chat-activity-body">
      ${tools.length ? `<ul>${tools.map(tool => `<li>${esc(toolLabels[tool] || tool)}</li>`).join("")}</ul>` : ""}
      ${message.thinking ? `<div class="thinking-content">${esc(message.thinking)}</div>` : ""}
    </div>
  </details>`;
}

function messageHtml(message, streaming, preview, creation, busy) {
  const signature = messageSignature(message, streaming, preview, creation, busy);
  const attributes = `data-turn="${esc(message.turn)}" data-sig="${esc(signature)}"`;
  if (message.role === "user") {
    const images = message.images?.length
      ? `<div class="message-images">${message.images.map((url, i) => `<img src="${esc(url)}" alt="创作图片 ${i + 1}" loading="lazy">`).join("")}</div>`
      : "";
    const edit = Number.isInteger(message.turn) && !busy
      ? `<div class="message-actions">${button("revise-message", "修改并重新提交", "edit", "icon-only", message.turn)}</div>`
      : "";
    return `<article class="message mine" ${attributes}><div class="chat-user-content">${images}${esc(message.text)}</div>${edit}</article>`;
  }
  return `<article class="message reply${streaming ? " streaming" : ""}" ${attributes}>
    <div class="reply-activity">${activityHtml(message, streaming)}</div>
    <div class="chat-answer markdown">${renderMarkdown(message.text)}</div>
    <div class="reply-extras">${message.error ? `<p class="error">${esc(message.error)}</p>` : ""}${previewCards(preview, creation, busy)}
      ${!busy && Number.isInteger(message.turn) ? `<div class="message-actions">
        ${button("regenerate-reply", "重新生成", "refresh", "icon-only", message.turn)}</div>` : ""}
    </div>
  </article>`;
}

function chatStatus(messages, streaming, chat) {
  if (streaming) return "";
  if (chat?.error && !messages.at(-1)?.error) return `<p class="error">${esc(chat.error)}</p>`;
  return chat?.status === "interrupted" && !chat.error ? '<small class="chat-interrupted">已中断生成</small>' : "";
}

function composerProgress(messages, streaming, stopping) {
  if (!streaming) return "";
  const last = messages.at(-1);
  const label = stopping ? "正在中断…" : last?.role === "assistant" && last.text ? "正在输出…" : "正在处理…";
  return `<span class="agent-busy"><span aria-hidden="true"><i></i><i></i><i></i></span>${label}</span>`;
}

function updateComposer(key, messages, busy, streaming) {
  const form = $("compose");
  if (!form) return;
  const stopping = state.stopping.has(key);
  form.dataset.generating = String(streaming);
  $("idea").disabled = busy;
  form.querySelector(".compose-add").disabled = busy;
  const send = form.querySelector(".send");
  send.hidden = streaming;
  send.disabled = busy || state.readingImages.has(key);
  const stop = form.querySelector(".stop-generation");
  stop.hidden = !streaming;
  stop.disabled = stopping || state.chat?.status !== "running";
  const progress = $("composer-progress");
  const html = composerProgress(messages, streaming, stopping);
  if (progress.innerHTML !== html) progress.innerHTML = html;
}

function writeScreen() {
  const key = conversationKey();
  const messages = displayedMessages(state.chat, key);
  const creation = state.chat?.creation;
  const previews = previewsByMessage(messages, creation);
  const busy = state.sending.has(key) || state.chat?.status === "running";
  const streaming = state.pending.has(key) || state.chat?.status === "running";
  const stopping = state.stopping.has(key);
  const images = pendingImages(key);
  const modelName = state.data.settings.model === "auto" ? "自动" : state.data.settings.model;
  const thinkingName = thinkingLabel(state.data.settings.thinkingLevel || "medium");
  return `<div class="write ${messages.length ? "ongoing" : "start"}">
    ${creationBrief(state.chat)}
    ${
      messages.length
        ? `<div class="messages" role="region" aria-label="对话记录"><div class="column">
      <div id="chat-stream">${messages.map((m, index) => messageHtml(m, streaming && index === messages.length - 1, previews[index], creation, busy)).join("")}
        <div id="chat-status" role="status">${chatStatus(messages, streaming, state.chat)}</div>
      </div>
    </div></div>${button("latest-message", "回到最新消息", "down", "latest-message icon-only")}`
        : ""
    }
    <div class="column composer">
      ${messages.length || state.chat?.creation ? "" : `<div class="welcome"><h1>今天要推进哪一条？</h1></div>`}
      <form id="compose" data-generating="${streaming}">
        <textarea id="idea" aria-label="创作素材" rows="${messages.length ? 1 : 3}" ${busy ? "disabled" : ""} placeholder="${messages.length ? "继续补充，确认方向，或告诉 Agent 怎么改…" : state.chat?.creation ? "告诉 Agent 想改什么，也可以补充素材…" : "写下一个想法，粘贴笔记或链接…"}">${esc(state.inputs.get(key))}</textarea>
        <div id="compose-images" class="compose-images" ${images.length ? "" : "hidden"}>${composerImages(images)}</div>
        <div class="composer-meta">
          <input id="compose-image-input" type="file" accept="image/jpeg,image/png" multiple hidden>
          <button type="button" class="compose-add" data-action="add-compose-images" title="添加图片 · 可粘贴或拖入" aria-label="添加图片" ${busy ? "disabled" : ""}>${icon("image")}</button>
          <div id="composer-progress" role="status">${composerProgress(messages, streaming, stopping)}</div>
          <button type="button" class="compose-model" data-action="model" title="写作模型 · ${esc(modelName)} · ${esc(thinkingName)}" aria-label="写作模型 · ${esc(modelName)} · ${esc(thinkingName)}"><span class="clip compose-model-name">${esc(modelName)}</span><span class="compose-thinking">· ${esc(thinkingName)}</span>${icon("down")}</button>
          <button class="send" type="submit" title="Enter 发送，Shift+Enter 换行" aria-label="发送" ${streaming ? "hidden" : ""} ${busy || state.readingImages.has(key) ? "disabled" : ""}>${icon("send")}</button>
          <button class="stop-generation" type="button" data-action="stop-generation" title="中断生成" aria-label="中断生成"
            ${streaming ? "" : "hidden"} ${stopping || state.chat?.status !== "running" ? "disabled" : ""}>
            ${icon("stop")}</button>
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
  if (button) {
    button.hidden = atBottom(messages);
    button.style.setProperty("--composer-height", document.querySelector(".write .composer").offsetHeight + "px");
  }
}

function render() {
  const previousMessages = document.querySelector(".messages");
  const sameChat = previousMessages?.dataset.chatKey === conversationKey();
  const scrollTop = sameChat && !atBottom(previousMessages) ? previousMessages.scrollTop : null;
  const expanded = sameChat ? new Map([...previousMessages.querySelectorAll(".chat-activity[open]")].map(details => [
    details.closest(".message").dataset.turn, details.querySelector(".thinking-content")?.scrollTop,
  ])) : new Map();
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
    messages.onscroll = () => updateLatestButton(messages);
  }
  for (const details of messages?.querySelectorAll(".chat-activity") ?? []) {
    const turn = details.closest(".message").dataset.turn;
    if (!expanded.has(turn)) continue;
    details.open = true;
    const thinking = details.querySelector(".thinking-content");
    if (thinking) thinking.scrollTop = expanded.get(turn) ?? 0;
  }
  if (messages) {
    messages.scrollTop = scrollTop ?? messages.scrollHeight;
    updateLatestButton(messages);
  }
  if ($("compose")) {
    $("compose").onsubmit = send;
    resizeComposer($("idea"));
  }
  if ($("draft-revision")) $("draft-revision").onsubmit = reviseDraft;
  renderReview();
}

function resizeComposer(idea) {
  idea.style.height = "";
  idea.style.height = idea.scrollHeight + "px";
  const messages = document.querySelector(".write .messages");
  if (messages) updateLatestButton(messages);
}

function resizeWriteLayout() {
  const idea = $("idea");
  if (!idea) return;
  const messages = document.querySelector(".write .messages");
  const follow = document.querySelector(".latest-message")?.hidden;
  resizeComposer(idea);
  if (messages && follow) {
    messages.scrollTop = messages.scrollHeight;
    updateLatestButton(messages);
  }
}

function updateReply(current, next, streaming) {
  current.className = next.className;
  current.dataset.sig = next.dataset.sig;
  const activity = current.querySelector(".reply-activity");
  const nextActivity = next.querySelector(".reply-activity");
  const currentDetails = activity.querySelector("details");
  const nextDetails = nextActivity.querySelector("details");
  const unchangedDetails = currentDetails && nextDetails
    && currentDetails.innerHTML === nextDetails.innerHTML;
  if (!unchangedDetails && activity.innerHTML !== nextActivity.innerHTML) {
    const open = currentDetails?.open;
    const focused = activity.contains(document.activeElement);
    const thinking = activity.querySelector(".thinking-content");
    const follow = open && thinking && atBottom(thinking);
    const top = thinking?.scrollTop ?? 0;
    activity.replaceChildren(...nextActivity.children);
    const details = activity.querySelector("details");
    if (details && open) {
      details.open = true;
      const content = details.querySelector(".thinking-content");
      if (content) content.scrollTop = follow ? content.scrollHeight : top;
    }
    if (focused) details?.querySelector("summary").focus({ preventScroll: true });
  }

  const answer = current.querySelector(".chat-answer");
  const incoming = next.querySelector(".chat-answer");
  const previousBlocks = [...answer.childNodes];
  const animate = streaming && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const incomingBlocks = [...incoming.childNodes];
  incomingBlocks.forEach((block, index) => {
    const previous = previousBlocks[index];
    if (previous?.isEqualNode(block)) return;
    if (previous) previous.replaceWith(block);
    else {
      answer.append(block);
      if (animate && block instanceof Element) {
        block.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
      }
    }
  });
  for (const block of previousBlocks.slice(incomingBlocks.length)) block.remove();
  const extras = current.querySelector(".reply-extras");
  const nextExtras = next.querySelector(".reply-extras");
  if (extras.innerHTML !== nextExtras.innerHTML) extras.replaceChildren(...nextExtras.childNodes);
}

function updateWriteLive(forceBottom = false) {
  if (state.view !== "write") return;
  const key = conversationKey();
  const stream = $("chat-stream");
  const messages = displayedMessages(state.chat, key);
  const creation = state.chat?.creation;
  const previews = previewsByMessage(messages, creation);
  const busy = state.sending.has(key) || state.chat?.status === "running";
  const streaming = state.pending.has(key) || state.chat?.status === "running";
  updateComposer(key, messages, busy, streaming);
  if (!stream) return;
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
    if (current?.classList.contains("reply") && message.role === "assistant" && current.dataset.turn === next.dataset.turn) {
      updateReply(current, next, live);
    } else if (current) current.replaceWith(next);
    else $("chat-status").before(next);
  });
  for (let index = messages.length; index < nodes.length; index++) nodes[index].remove();
  const status = $("chat-status");
  const nextStatus = chatStatus(messages, streaming, state.chat);
  if (status.innerHTML !== nextStatus) status.innerHTML = nextStatus;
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

async function watchRunningChat(chat) {
  while (state.view === "write" && state.chat === chat && chat.status === "running") {
    await new Promise(resolve => setTimeout(resolve, 500));
    if (state.view !== "write" || state.chat !== chat) return;
    const result = await api("chats/" + chat.id).catch(() => null);
    if (!result || state.view !== "write" || state.chat !== chat) continue;
    Object.assign(chat, result.chat);
    if (chat.status === "running") updateWriteLive();
    else {
      state.stopping.delete(conversationKey());
      render();
    }
  }
}

async function stopGeneration() {
  const chat = state.chat;
  const key = conversationKey();
  if (chat?.status !== "running" || state.stopping.has(key)) return;
  state.stopping.add(key);
  updateWriteLive();
  try {
    const { stopping } = await post(`chats/${chat.id}/interrupt`);
    if (!stopping) state.stopping.delete(key);
  } catch (error) {
    state.stopping.delete(key);
    throw error;
  } finally {
    if (state.chat === chat) updateWriteLive();
  }
}

async function submitRevision(source, turn, text) {
  const key = conversationKey();
  if (state.chat !== source || state.view !== "write" || source.status === "running" || state.sending.has(key)) return;
  state.stopping.delete(key);
  state.sending.add(key);
  updateWriteLive();
  try {
    const { chat } = await post(`chats/${source.id}/messages/${turn}/revise`, { message: text });
    if (state.chat === source && state.view === "write") {
      Object.assign(source, chat);
      render();
      if (chat.status === "running") void watchRunningChat(source);
    }
  } finally {
    state.sending.delete(key);
    if (state.chat === source && state.view === "write") updateWriteLive();
  }
}

function reviseMessage(turn) {
  const source = state.chat;
  const message = source?.messages?.find(item => item.role === "user" && item.turn === Number(turn));
  if (!message) return;
  modal("修改历史消息", `
    ${area("消息", "message", message.text, "", 7)}
    <p>从这条消息重新生成。原消息及之后的内容会保存在本会话的历史版本中。${message.images?.length ? "原消息的图片会一起提交。" : ""}</p>`,
    "重新提交", ({ message: text }) => submitRevision(source, turn, text.trim()));
}

function showChatVersions() {
  const versions = state.chat?.versions || [];
  modal("历史版本", `<div class="chat-version-list">${versions.map((version, index) =>
    button("read-chat-version", `版本 ${versions.length - index} · ${new Date(version.createdAt).toLocaleString()}`, "next", "", version.id)).join("")}</div>`);
}

async function showChatVersion(id) {
  const source = state.chat;
  if (!source) return;
  const { messages, previews } = await api(`chats/${source.id}/versions/${id}`);
  if (state.chat !== source || state.view !== "write" || !$("dialog").open) return;
  modal("历史版本", `<div class="chat-version-list">
    ${button("chat-versions", "返回版本列表", "back")}
    ${messages.map(message => messageHtml(message, false, undefined, undefined, true)).join("")}
    ${previews.flatMap(preview => Object.values(preview.proposals)).map(proposal => `
      <details class="chat-activity"><summary>${esc(platforms[proposal.platform])}候选稿 · ${esc(proposal.title)}</summary>
        <div class="markdown">${renderMarkdown(proposal.body)}</div>
        <div class="message-images">${proposal.mediaPaths.map(outputURL).filter(Boolean).map(url =>
          `<img src="${esc(url)}" alt="候选稿配图" loading="lazy">`).join("")}</div>
      </details>`).join("")}
  </div>`);
}

async function openCreation(chat, kickoff) {
  if (chat.personaId !== state.account) return;
  navigate("write", { chat, draft: null, leadId: "", reviewOpen: false });
  if (chat.status === "running" && !state.sending.has(conversationKey())) void watchRunningChat(chat);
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
  if ((!text && !images.length) || state.chat?.status === "running" || state.sending.has(original) || state.readingImages.has(original)) return;
  let key = original;
  const account = state.account;
  state.stopping.delete(key);
  state.sending.add(key);
  const idea = $("idea");
  updateWriteLive();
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
      resizeComposer(idea);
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
      state.chat.status = result.status ?? "idle";
      state.chat.error = null;
    } else {
      chat.title = result.title;
      chat.messages = result.messages;
      chat.creation = result.creation;
      chat.status = result.status ?? "idle";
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
    state.stopping.delete(key);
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
  toggle: () => {
    $("shell").classList.toggle("compact");
    resizeWriteLayout();
  },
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
  "revise-message": reviseMessage,
  "stop-generation": stopGeneration,
  "regenerate-reply": (turn) => {
    const source = state.chat;
    const message = source?.messages?.find(item => item.role === "user" && item.turn === Number(turn));
    if (message) return submitRevision(source, turn, message.text);
  },
  "chat-versions": showChatVersions,
  "read-chat-version": showChatVersion,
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
      if (state.view === "thread" && !state.data.desk.batches.some(batch => batch.at === state.threadAt)) {
        navigate("factory", { threadAt: 0, reviewOpen: false });
      } else render();
    }),
  "delete-legacy-work": (at) =>
    modal("删除工作记录？", "<p>关联的稿件仍保存在稿件库。</p>", "删除", async () => {
      await api(`newsroom/batches/${at}?personaId=${encodeURIComponent(state.account)}`, "DELETE");
      if (await refresh()) {
        if (state.view === "thread" && state.threadAt === Number(at)) navigate("factory", { threadAt: 0, reviewOpen: false });
        else render();
      }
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
window.addEventListener("resize", resizeWriteLayout);
$("page").addEventListener("input", (event) => {
  if (event.target.id === "idea") {
    state.inputs.set(conversationKey(), event.target.value);
    resizeComposer(event.target);
  }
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
