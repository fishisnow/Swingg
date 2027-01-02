import {
  $,
  api,
  post,
  button,
  esc,
  icon,
  input,
  area,
  modal,
  popup,
  notify,
  platforms,
  row,
  draftStatus,
  outputURL,
} from "./ui.js";

const time = (t) =>
  t
    ? new Date(t).toLocaleString("zh-CN", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "未标日期";
const path = (id) => "newsroom?personaId=" + encodeURIComponent(id);
const link = (s) =>
  `<a target="_blank" rel="noopener noreferrer" href="${esc(s.link)}">阅读原文 ↗</a>`;
const check = (key, name, on) =>
  `<label class="switch"><input type="checkbox" name="${key}" ${on ? "checked" : ""}>${esc(name)}</label>`;
function lead(s, t, selected = false) {
  const title = s.translation?.title;
  return `<article class="lead-row ${selected ? "selected" : ""}">
    <button type="button" class="lead-main" data-action="${t ? "open-pick" : "open-lead"}" data-id="${esc(s.id)}">
      <small>${esc(s.source)}　·　${time(s.time)}</small>
      <b${title && !t ? ' lang="zh-Hans"' : ""}>${esc(t?.angle || title || s.title)}</b>
    </button>
    <div class="lead-actions">${button("pass", "略过", "", "", s.id)}${button(t ? "create-pick" : "create-lead", t ? "选用" : "用这条", "", "primary", s.id)}</div>
  </article>`;
}
function leadDetail(s, t) {
  const title = s.translation?.title;
  const summary = s.translation?.summary;
  return `<article class="lead">
    <small>${esc(s.source)}　·　${time(s.time)}</small>
    <h2${title && !t ? ' lang="zh-Hans"' : ""}>${esc(t?.angle || title || s.title)}</h2>
    ${title && !t ? `<p class="feed-original feed-original-title">${esc(s.title)}</p>` : ""}
    <p${summary && !t ? ' lang="zh-Hans"' : ""}>${esc(t?.value || summary || s.summary)}</p>
    ${summary && !t ? `<p class="feed-original">${esc(s.summary)}</p>` : ""}
    ${t ? `<div class="evidence"><b>待核实</b>　${esc(t.verify)}</div>` : ""}
    <footer>${link(s)}${button(t ? "create-pick" : "create-lead", t ? "选这个方向" : "用这条线索", "next", "primary", s.id)}</footer>
  </article>`;
}
const sourceName = (source) => source.customName || source.name;
const sourceStatus = (source) => source.error || (source.checkedAt || source.count
  ? `${source.count} 条${source.checkedAt ? " · " + time(source.checkedAt) : ""}` : "尚未更新");
const translationStatus = (source) => source.translate ? ` · ${source.translationError || "自动翻译"}` : "";
const regionNames = { domestic: "国内", overseas: "海外" };
function regionSelect(value, forTopic = false) {
  return `<label>订阅标签<select class="region-select" name="region" ${forTopic ? "" : "required"}>
    <option value="">${forTopic ? "不限标签" : "请选择标签"}</option>
    ${Object.entries(regionNames).map(([id, label]) => `<option value="${id}" ${id === value ? "selected" : ""}>${label}</option>`).join("")}
  </select></label>`;
}
const availableTopics = (desk) => (desk.topics || []).filter((topic) => Array.isArray(topic.stories));
const selectedTopic = (desk, id) => availableTopics(desk).find((topic) => topic.id === id);
const sourcesForTopic = (desk, topic) => topic?.region ? desk.sources.filter((source) => source.region === topic.region) : desk.sources;
const selectedSource = (desk, url, topic) => sourcesForTopic(desk, topic).find((source) => source.url === url);
const feedStories = (scope, source) => source
  ? (scope.sourceStories || scope.stories).filter((story) => story.url === source.url)
  : scope.stories;
const newsroomViews = ["desk", "topics", "factory", "subscriptions", "thread"];

function topicSearchForm(query) {
  return `<div class="topic-search" role="search">
    ${icon("search")}
    <input id="topic-search-input" type="search" name="q" value="${esc(query)}" placeholder="输入关键词，自动搜索近三天订阅线索…" aria-label="搜索近三天订阅线索" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search">
    <button type="button" id="topic-search-clear" data-action="clear-topic-search" class="icon-only" title="清除搜索" aria-label="清除搜索" ${query ? "" : "hidden"}>${icon("close")}</button>
  </div>`;
}

function filterStories(stories, query) {
  const tokens = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
  if (!tokens.length) return stories;
  return stories.filter((story) => {
    const text = [story.title, story.summary, story.source, story.translation?.title, story.translation?.summary]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    return tokens.every((token) => text.includes(token));
  });
}

function streamEmptyHtml(topic, source) {
  const manageFeeds = button("nav", "管理订阅", "settings", "", "subscriptions");
  const emptyAction = source ? button("source-pick", "查看全部来源")
    : topic?.region ? manageFeeds : topic ? button("edit-topic", "编辑主题关键词", "edit", "", topic.id) : manageFeeds;
  return `<div class="empty">${icon("radio")}<h2>近三天暂无匹配线索</h2>${emptyAction}</div>`;
}

function streamListHtml(stories, query, leadId, empty) {
  if (query) {
    const matched = filterStories(stories, query);
    return matched.length
      ? matched.map((story) => lead(story, undefined, leadId === story.id)).join("")
      : `<div class="empty">${icon("search")}<h2>近三天没有匹配的线索</h2><p>换个关键词，或清除搜索查看全部线索。</p>${button("clear-topic-search", "清除搜索")}</div>`;
  }
  return stories.map((story) => lead(story, undefined, leadId === story.id)).join("") || empty;
}

export function threadScreen({ data, threadAt }) {
  const batch = (data.desk.batches || []).find((item) => item.at === threadAt) || data.desk.batches[0];
  if (!batch)
    return `<section class="column sheet"><div class="empty">${icon("layers")}<h2>还没有进行中的工作</h2><p>从选题里用一条线索，写稿过程会留在这里。</p>${button("nav", "去选题", "next", "primary", "desk")}</div></section>`;
  const drafts = batch.drafts.map((id) => data.drafts.find((item) => item.id === id)).filter(Boolean);
  const waiting = drafts.filter((item) => !["published", "publishing"].includes(item.status)).length;
  return `<section class="column sheet">
    <header><div><h1>${esc(batch.pitch.angle)}</h1><small>${time(batch.at)}　·　${esc(batch.story.source)}</small></div>${link(batch.story)}</header>
    <div class="activity">
      <span>已选线索　${esc(batch.story.translation?.title || batch.story.title)}</span>
      <span>已分平台写稿　${drafts.length} 份</span>
      <span>${waiting ? `待确认 ${waiting} 份` : "这次写稿已处理完"}</span>
    </div>
    <p class="review">${esc(batch.report)}</p>
    ${batch.chatId && data.chats.some(chat => chat.id === batch.chatId) ? button("chat", "继续创作", "next", "", batch.chatId) : ""}
    <div class="thread-drafts">${drafts.map((draft) => `<button class="entry" data-action="inspect" data-id="${esc(draft.id)}">
      ${icon(draft.platform)}<span class="grow"><b class="clip">${esc(draft.title || draft.body.split("\n")[0] || platforms[draft.platform])}</b>
      <small>${platforms[draft.platform]}</small></span>
      <small class="status-pill">${esc(draftStatus(draft))}</small>${icon("next")}</button>`).join("")}</div>
  </section>`;
}

export function reviewPane(state) {
  const { data, draft, leadId, leadFromPick, topicId, feedSource, view } = state;
  if (draft && view === "thread") {
    const wx = draft.platform === "wechat_oa";
    const html = outputURL(draft.renderedHtmlPath);
    const cards = (draft.mediaPaths || []).map(outputURL).filter(Boolean);
    return `<header><b>${esc(platforms[draft.platform])} · ${esc(draftStatus(draft))}</b>${button("close-review", "关闭审阅", "close", "icon-only")}</header>
      <div class="review-body">
        <h2>${esc(draft.title || "未标题")}</h2>
        ${draft.summary ? `<p>${esc(draft.summary)}</p>` : ""}
        ${wx && html ? `<iframe title="公众号预览" sandbox src="${esc(html)}"></iframe>` : `<div class="review">${esc(draft.body)}</div>`}
        ${cards.length ? `<div class="review-cards">${cards.map((src) => `<img alt="图卡" src="${esc(src)}">`).join("")}</div>` : ""}
        ${draft.qualityReport ? `<div class="check"><b>${draft.qualityReport.passed ? "检查通过" : "需要修改"}</b>${(draft.qualityReport.issues || []).map((issue) => `<small>${esc(issue.message)}</small>`).join("")}</div>` : ""}
        <div class="actions">${button("inspect", "打开稿件", "next", "", draft.id)}${draft.qualityReport?.passed && !draft.platformReceipt?.uncertain && !["published", "publishing"].includes(draft.status) ? button("review", "去确认", "", "primary", draft.id) : ""}</div>
      </div>`;
  }
  if (leadId && ["desk", "topics"].includes(view)) {
    const topic = selectedTopic(data.desk, topicId);
    const scope = topic || data.desk;
    const source = selectedSource(data.desk, feedSource, topic);
    const pick = leadFromPick ? scope.pitches.find((item) => item.id === leadId) : undefined;
    const story = pick?.story || feedStories(scope, source).find((item) => item.id === leadId) || data.desk.stories.find((item) => item.id === leadId);
    if (!story) return "";
    return `<header><b>线索</b>${button("close-review", "关闭审阅", "close", "icon-only")}</header>
      <div class="review-body">${leadDetail(story, pick)}</div>`;
  }
  if (view === "thread") {
    const batch = (data.desk.batches || []).find((item) => item.at === state.threadAt);
    const first = batch?.drafts.map((id) => data.drafts.find((item) => item.id === id)).find(Boolean);
    if (first) return reviewPane({ ...state, draft: first });
  }
  return "";
}

export function newsroomScreen(state) {
  const { data, view, feedSource, topicId, expandedPicks, leadId } = state;
  const d = data.desk;
  const topics = availableTopics(d);
  const busy = d.busy ? `<div class="busy-panel" role="status"><b>${esc(d.busy)}中</b><small>完成后会刷新当前列表。</small></div>` : "";
  const translating = d.translating ? `<small role="status">正在使用 Apple 翻译订阅内容…</small>` : "";
  const failure = d.sources.filter((s) => s.error).length;
  const status = `<small>${d.sources.length} 个订阅源　·　${d.checked ? time(d.checked) + " 更新" : "等待首次更新"}${failure ? "　·　" + failure + " 个源异常" : ""}</small>`;
  if (view === "factory")
    return `<section class="column sheet"><header><h1>进行中</h1>${button("nav", "自由创作", "compose", "", "write")}</header>${busy}
    ${
      d.batches
        .map((b) => {
          const waiting = b.drafts.map((id) => data.drafts.find((x) => x.id === id)).filter((draft) => draft && !["published", "publishing"].includes(draft.status)).length;
          return `<button class="entry" data-action="thread" data-id="${b.at}">
            ${icon("layers")}<span class="grow"><b class="clip">${esc(b.pitch.angle)}</b>
            <small>${time(b.at)} · ${esc(b.story.source)} · ${b.drafts.length} 份稿</small></span>
            <small class="status-pill">${waiting ? `待确认 ${waiting}` : "已处理"}</small>${icon("next")}</button>`;
        })
        .join("") ||
      `<div class="empty">${icon("layers")}<h2>还没有选定方向</h2><p>选题后，各平台的初稿和核实建议会一起出现在这里。</p>${button("nav", "去选题", "next", "primary", "desk")}</div>`
    }
    </section>`;
  if (view === "subscriptions") {
    return `<section class="column sheet">
      <header>${button("nav", "选题工作台", "back", "", "desk")}${button("edit-source", "新增订阅", "plus", "primary")}</header>
      <header><h1>管理订阅</h1></header>
      ${status}${busy}${translating}
      <div class="rows">${d.sources.map((source) => row(
        sourceName(source), sourceStatus(source) + translationStatus(source),
        `<div class="actions">${button("scan-source", "刷新此来源", "refresh", "icon-only", source.url)}
          ${button("edit-source", "编辑订阅", "edit", "icon-only", source.url)}
          ${button("remove-source", "移除订阅", "trash", "icon-only", source.url)}</div>`,
        "radio", regionNames[source.region] || "未分类",
      )).join("") || "<p>还没有订阅源。</p>"}</div>
    </section>`;
  }
  if (view === "topics") {
    return `<section class="column sheet">
      <header>${button("nav", "选题工作台", "back", "", "desk")}${button("edit-topic", "新增主题", "plus", "primary")}</header>
      <header><h1>关注主题</h1>${button("feed-preferences", "全部选题设置", "settings")}</header>
      ${busy}
      <div class="rows">${topics.map((topic) => row(
        topic.name, [topic.keywords, topic.auto ? "每日自动精选已开启" : ""].filter(Boolean).join(" · "),
        `<div class="actions">${button("topic-pick", "查看线索", "next", "", topic.id)}
          ${button("edit-topic", "编辑主题", "edit", "icon-only", topic.id)}
          ${button("remove-topic", "移除主题", "trash", "icon-only", topic.id)}</div>`,
        "spark", regionNames[topic.region],
      )).join("") || "<p>还没有关注主题。</p>"}</div>
    </section>`;
  }
  const topic = selectedTopic(d, topicId);
  const scope = topic || d;
  const source = selectedSource(d, feedSource, topic);
  const stories = feedStories(scope, source);
  const picks = scope.date === d.today ? scope.pitches : [];
  const showPicks = expandedPicks === (topic?.id || "");
  const manageFeeds = button("nav", "管理订阅", "settings", "", "subscriptions");
  const refresh = source ? button("scan-source", "刷新此来源", "refresh", "", source.url) : button("scan", "立即更新", "refresh");
  const issue = source ? source.error || source.translationError : sourcesForTopic(d, topic).find((item) => item.translate && item.translationError)?.translationError;
  const topicTabs = [["", "全部"], ...topics.map(({ id, name }) => [id, name])].map(([id, name]) => {
    const current = (topic?.id || "") === id;
    return `<button type="button" data-action="topic-pick" data-id="${esc(id)}" class="${current ? "selected" : ""}" aria-pressed="${current}">${esc(name)}</button>`;
  }).join("");
  const empty = streamEmptyHtml(topic, source);
  const query = (state.topicSearch || "").trim();
  const matchedStories = filterStories(stories, query);
  const searchForm = topicSearchForm(query);
  const header = `<header><div><h1>选题工作台</h1>${status}</div><div class="actions">${button("nav", "管理主题", "", "", "topics")}${manageFeeds}${refresh}</div></header>`;
  return `<section class="column sheet newsroom">
    ${header}
    ${busy}
    <nav class="topic-tabs" aria-label="关注主题">${topicTabs}</nav>
    ${scope.stories.length || scope.error ? `<section class="ai-selection" aria-labelledby="ai-selection-title">
      <header><div><h2 id="ai-selection-title">AI 精选</h2><small>${scope.auto ? "每日自动生成" : "按需生成"} · ${esc(topic?.name || "全部线索")}</small></div>
        <div class="actions">${picks.length ? `<button type="button" data-action="toggle-picks" aria-expanded="${showPicks}" aria-controls="ai-picks">${showPicks ? "收起精选" : `查看 ${picks.length} 条精选`}</button>` : ""}
          ${scope.stories.length ? button("pitch", picks.length ? "重新生成" : "生成精选", "spark") : ""}</div></header>
      ${scope.error && !d.busy ? `<p class="error">${esc(scope.error)}</p>` : ""}
      ${picks.length ? `<div id="ai-picks" ${showPicks ? "" : "hidden"}>${picks.map((pick) => lead(pick.story, pick, leadId === pick.id)).join("")}</div>` : ""}
    </section>` : ""}
    <section class="subscription-stream" aria-labelledby="stream-title">
      <header><div><h2 id="stream-title">订阅线索</h2><small id="stream-count">近三天 · ${stories.length} 条${query ? ` · 匹配 ${matchedStories.length} 条` : ""}</small></div>
        ${button("source-menu", source ? sourceName(source) : "全部来源", "down")}</header>
      ${searchForm}
      ${translating}${issue ? `<small role="status">${esc(issue)}</small>` : ""}
      <div id="stream-list">${streamListHtml(stories, query, leadId, empty)}</div>
    </section>
  </section>`;
}

export function newsroomActions({ state, navigate, render, refresh, openCreation }) {
  const get = () => state.data.desk;
  const currentTopic = () => state.view === "desk" ? selectedTopic(get(), state.topicId) : undefined;
  const edits = new Map();
  function redraw() {
    if (!newsroomViews.includes(state.view)) return;
    const scroll = $("page").scrollTop;
    render();
    $("page").scrollTop = scroll;
  }
  function updateStreamResults() {
    const list = $("stream-list");
    if (!list) return;
    const d = get();
    const topic = currentTopic();
    const source = selectedSource(d, state.feedSource, topic);
    const stories = feedStories(topic || d, source);
    const query = (state.topicSearch || "").trim();
    const count = $("stream-count");
    if (count) count.textContent = `近三天 · ${stories.length} 条${query ? ` · 匹配 ${filterStories(stories, query).length} 条` : ""}`;
    list.innerHTML = streamListHtml(stories, query, state.leadId, streamEmptyHtml(topic, source));
  }
  function clearSearch() {
    state.topicSearch = "";
    const input = $("topic-search-input");
    if (input) {
      input.value = "";
      input.focus({ preventScroll: true });
    }
    const clear = $("topic-search-clear");
    if (clear) clear.hidden = true;
    updateStreamResults();
  }
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (!input || input.id !== "topic-search-input") return;
    state.topicSearch = input.value;
    const clear = $("topic-search-clear");
    if (clear) clear.hidden = !input.value;
    updateStreamResults();
  });
  const disclosure = () =>
    `<details class="product-info"><summary aria-label="写作模型数据说明" title="写作模型数据说明">${icon("info")}</summary>
      <small>生成选题或稿件时，写作模型会收到当前账号组画像、选中素材和补充说明。请勿填写敏感信息。</small>
    </details>`;
  async function run(action, values = {}) {
    const id = state.account;
    if (get().busy) throw Error("请等待当前任务完成");
    get().busy =
      { pitch: "评估选题" }[action] || "更新订阅";
    redraw();
    try {
      const desk = await post(path(id), { action, ...values });
      if (state.account !== id) return;
      state.data.desk = desk;
      if (action === "pitch") state.expandedPicks = values.topicId || "";
    } catch (e) {
      if (state.account === id) {
        get().busy = "";
        const scope = selectedTopic(get(), values.topicId) || get();
        scope.error = e.message;

      }
      throw e;
    } finally {
      if (state.account === id) redraw();
    }
  }
  setInterval(async () => {
    if (
      !state.data ||
      !newsroomViews.includes(state.view) ||
      $("dialog").open ||
      $("menu").matches(":popover-open") ||
      (state.view === "desk" && state.topicSearch)
    )
      return;
    const id = state.account,
      prior = get();
    try {
      const d = await api(path(id));
      if (
        state.account !== id ||
        get() !== prior ||
        !newsroomViews.includes(state.view) ||
        $("dialog").open
      )
        return;
      if (
        d.checked !== prior.checked ||
        d.busy !== prior.busy ||
        d.today !== prior.today ||
        d.date !== prior.date ||
        d.error !== prior.error ||
        d.translating !== prior.translating ||
        d.translationRevision !== prior.translationRevision ||
        JSON.stringify(d.sources) !== JSON.stringify(prior.sources) ||
        JSON.stringify(d.topics) !== JSON.stringify(prior.topics) ||
        d.batches[0]?.at !== prior.batches[0]?.at
      ) {
        state.data.desk = d;
        redraw();
      }
    } catch {}
  }, 5000);
  async function openDraft(id, fromPick = false, newWork = false) {
    const d = get();
    const topic = currentTopic();
    const scope = topic || d;
    const source = fromPick ? undefined : selectedSource(d, state.feedSource, topic);
    const t = fromPick ? scope.pitches.find((pick) => pick.id === id) : undefined;
    const s = fromPick ? t?.story : feedStories(scope, source).find((story) => story.id === id);
    const editKey = state.account + "/" + (topic?.id || "") + "/" + id;
    if (!s) throw Error("线索已更新，请重新选择");
    if (!newWork) {
      const { account, view } = state;
      const query = new URLSearchParams({ personaId: account, id, url: s.url });
      const { chat } = await api("newsroom/creation?" + query);
      if (account !== state.account || view !== state.view || topic?.id !== currentTopic()?.id) return;
      if (chat) {
        modal("继续线索创作", `<p>${esc(chat.title)}</p>
          ${button(fromPick ? "new-work-pick" : "new-work-lead", "另开创作", "plus", "", id)}`,
          "继续创作", async () => {
            const result = await api("chats/" + chat.id);
            await openCreation(result.chat);
          });
        return;
      }
    }
    modal(
      "使用线索创作",
      (s.translation?.summary ? `<p lang="zh-Hans">${esc(s.translation.summary)}</p>` : "") +
      `<p>${esc(s.summary || s.title)}　${link(s)}</p>` +
        area("创作方向", "angle", edits.get(editKey)?.angle || t?.angle || s.translation?.title || s.title, "", 2) +
        area(
          "补充证据与个人判断",
          "notes",
          edits.get(editKey)?.notes || "",
          t?.verify || "贴入你核实过的事实或一手经验，避免只改写新闻。",
          4,
        ) +
        `<div class="actions">${Object.entries(platforms)
          .map(([k, v]) => check(k, v, edits.get(editKey)?.platforms.includes(k) ?? true))
          .join("")}</div>` +
        disclosure(),
      "开始创作",
      async (data) => {
        const selected = Object.keys(platforms).filter((k) => data[k]);
        if (!selected.length || !data.angle.trim())
          throw Error("请填写方向并选择平台");
        if(data.notes.length>6000||data.angle.length>500)throw Error("方向最多 500 字，补充说明最多 6000 字");
        edits.set(editKey, {...data, platforms:selected});
        const account = state.account;
        const { chat } = await post("newsroom/creation?personaId=" + encodeURIComponent(account), {
          id,
          topicId: topic?.id,
          sourceUrl: source?.url,
          fromPick,
          newWork,
          platforms: selected,
          angle: data.angle,
          notes: data.notes,
        });
        if (account !== state.account) return;
        edits.delete(editKey);
        $("dialog").close();
        const kickoff = chat.status === "idle" && !chat.messages.length
          ? "请先核实这条线索，建议合适的创作方向，并和我确认读者与内容形式。"
          : undefined;
        await openCreation(chat, kickoff);
      },
    );
  }

  return {
    "new-work-lead": (id) => openDraft(id, false, true),
    "new-work-pick": (id) => openDraft(id, true, true),
    "clear-topic-search": () => clearSearch(),
    scan: () => run("refresh"),
    pass: (id) => run("hide", { id, topicId: currentTopic()?.id }),
    inspect: async (id) => {
      const { draft } = await api("drafts/" + id);
      if (state.account === draft.personaId) navigate("drafts", { draft, reviewOpen: false });
    },
    "open-lead": (id) => {
      state.leadId = id;
      state.leadFromPick = false;
      state.draft = null;
      state.reviewOpen = true;
      render();
    },
    "open-pick": (id) => {
      state.leadId = id;
      state.leadFromPick = true;
      state.draft = null;
      state.reviewOpen = true;
      state.expandedPicks = state.topicId || "";
      render();
    },
    "source-menu": (_, trigger) => {
      const topic = currentTopic();
      const active = selectedSource(get(), state.feedSource, topic)?.url || "";
      const sources = [["", "全部来源"], ...sourcesForTopic(get(), topic).map(source => [source.url, sourceName(source)])];
      popup(trigger, sources.map(([url, name]) =>
        button("source-pick", name, active === url ? "tick" : "", "clip", url),
      ).join(""));
    },
    "source-pick": (url) => navigate("desk", { feedSource: url }),
    "scan-source": (url) => run("refresh-source", { originalUrl: url }),
    "edit-source": (url) => {
      const selected = get().sources.find(source => source.url === url);
      modal(selected ? "编辑订阅" : "新增订阅",
        input("名称", "name", selected?.customName || "", selected?.name || "使用来源名称") +
        input("采集地址", "url", selected?.url || "", "https://…") +
        regionSelect(selected?.region) +
        check("translate", "自动翻译成简体中文", selected?.translate) +
        `<small>${esc(get().translationSupported
          ? "使用 Apple 在本机翻译标题和摘要，保留原文。"
          : "Apple 自动翻译需要 macOS 26 或更新版本。")}</small>` +
        (selected?.translationError ? `<p class="error">${esc(selected.translationError)}</p>` : ""),
        "保存", (values) => run("save-source", { ...values, translate: !!values.translate, originalUrl: selected?.url || "" }),
      );
    },
    "remove-source": (url) => {
      const selected = get().sources.find(source => source.url === url);
      if (!selected) return;
      modal("移除订阅？", `<p>「${esc(sourceName(selected))}」的线索将从订阅流移除。</p>`,
        "移除", () => run("remove-source", { originalUrl: url }));
    },
    "feed-preferences": () => {
      const d = get();
      modal("全部选题设置", `<div class="actions">${check("auto", "自动生成每日精选", d.auto)}${disclosure()}</div>`,
        "保存", (data) => run("preferences", { auto: !!data.auto }));
    },
    "topic-pick": (id, trigger) => {
      const restoreFocus = trigger?.closest(".topic-tabs") && trigger.matches(":focus-visible");
      const source = selectedSource(get(), state.feedSource, selectedTopic(get(), id));
      navigate("desk", { topicId: id, feedSource: source?.url || "" });
      if (restoreFocus) $("page").querySelector('.topic-tabs [aria-pressed="true"]')?.focus({ preventScroll: true });
    },
    "toggle-picks": (_, trigger) => {
      const id = currentTopic()?.id || "";
      state.expandedPicks = state.expandedPicks === id ? undefined : id;
      const restoreFocus = trigger.matches(":focus-visible");
      redraw();
      if (restoreFocus) $("page").querySelector('[data-action="toggle-picks"]')?.focus({ preventScroll: true });
    },
    "edit-topic": (id) => {
      const topic = selectedTopic(get(), id);
      modal(topic ? "编辑关注主题" : "新增关注主题",
        input("主题名称", "name", topic?.name, "例如 创业") +
        regionSelect(topic?.region, true) +
        area("关键词，用逗号、顿号或换行分隔", "keywords", topic?.keywords, "例如 融资、营收、startup、revenue", 3) +
        `<div class="actions">${check("auto", "自动生成本主题的每日精选", topic?.auto)}${disclosure()}</div>`,
        "保存", (data) => run("save-topic", { topicId: topic?.id, name: data.name, region: data.region, keywords: data.keywords, auto: !!data.auto }));
    },
    "remove-topic": (id) => {
      const topic = selectedTopic(get(), id);
      if (topic) modal("移除关注主题？", `<p>将移除「${esc(topic.name)}」及其选题记录。</p>`, "移除",
        () => run("remove-topic", { topicId: id }));
    },
    pitch: () => {
      const topic = currentTopic();
      if (!(topic || get()).stories.length) throw Error("请先检查订阅和关键词");
      modal(
        "筛选今日方向",
        `<p>从${topic ? `「${esc(topic.name)}」近三天的线索` : "近三天的全部线索"}中，用 AI 选出最多三个方向，给出读者价值和待核实问题。将替换当前精选。</p>${disclosure()}`,
        "生成精选",
        () => {
          $("dialog").close();
          return run("pitch", { topicId: topic?.id });
        },
      );
    },
    "create-lead": (id) => openDraft(id),
    "create-pick": (id) => openDraft(id, true),
  };
}
