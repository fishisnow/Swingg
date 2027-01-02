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
  tabs,
  platforms,
  draftStatus as status,
  outputURL as outputImageURL,
} from "./ui.js";
import { renderMarkdown } from "./markdown.js";
import { bindImageGallery, bindPreviewGalleries, imageGallery, previewGallery } from "./image-gallery.js";

const modes = { post: "短帖", thread: "串文", article: "长文" };
function checks(report) {
  if (!report) return "";
  const m = report.metrics;
  const count =
    report.platform === "x"
      ? `${m.tweetCount} 条 · 最长 ${m.maxWeightedChars} 加权字符`
      : `${m.totalChars} 字符 · ${m.mediaCount} 张图`;
  return `<div class="check"><b>${report.passed ? "检查通过" : "需要修改"}</b><small>${esc(count)}</small>
    ${report.issues.map((issue) => `<small>${esc(issue.message)}</small>`).join("")}</div>`;
}

function xhsTitleLength(title) {
  let bytes = 0;
  for (let i = 0; i < title.length; i += 1) bytes += title.charCodeAt(i) > 127 ? 2 : 1;
  return Math.ceil(bytes / 2);
}

const xhsTitleLimit = 20;
const xhsBodyLimit = 1000;
const xhsImageLimit = 9;
const draftUploadLimit = 10 * 1024 * 1024;

function limitedField(label, name, value, placeholder = "", rows) {
  const attributes = `id="publish-${name}" name="${name}" placeholder="${esc(placeholder)}" aria-describedby="publish-${name}-count publish-${name}-error"`;
  return `<div class="publish-field">
    <div class="publish-field-head">
      <label for="publish-${name}">${esc(label)}</label>
      <small id="publish-${name}-count" class="publish-count"></small>
    </div>
    ${rows
      ? `<textarea ${attributes} rows="${rows}">${esc(value)}</textarea>`
      : `<input ${attributes} value="${esc(value)}" autocomplete="off">`}
    <small id="publish-${name}-error" class="publish-field-error" aria-live="polite"></small>
  </div>`;
}

const textLength = text => text.length;

function updateLengthField(field, limit, measure = textLength, unit = "字") {
  const length = measure(field.value.trim());
  const extra = length - limit;
  const count = field.form.querySelector(`#${field.id}-count`);
  count.textContent = `${length} / ${limit}`;
  count.classList.toggle("over", extra > 0);
  field.setAttribute("aria-invalid", String(extra > 0));
  const message = extra > 0 ? `超过 ${limit} ${unit}上限，请删减 ${extra} ${unit}。` : "";
  const error = field.form.querySelector(`#${field.id}-error`);
  if (error.textContent !== message) error.textContent = message;
  return extra > 0;
}

function fitPreview(value, limit, measure = textLength) {
  if (measure(value) <= limit) return value;
  let preview = "";
  for (const character of value) {
    const next = preview + character;
    if (measure(next) > limit) break;
    preview = next;
  }
  return preview.trimEnd();
}

function checkDraftUploads(files, images = []) {
  if (files.some(file => !["image/png", "image/jpeg"].includes(file.type))) {
    throw Error("请选择 JPG 或 PNG 格式的图片。");
  }
  if (files.some(file => file.size > draftUploadLimit)) {
    throw Error("单张图片不能超过 10 MB。");
  }
  const pendingSize = images.reduce((total, image) => total + (image.size ?? 0), 0);
  if (files.reduce((total, file) => total + file.size, pendingSize) > draftUploadLimit) {
    throw Error("待保存的新图片合计不能超过 10 MB，请移除部分图片后再添加。");
  }
}

function xhsThumbsHtml(images, index) {
  return images
    .map(
      (image, i) => `<button type="button" class="xhs-thumb${i === index ? " selected" : ""}" data-xhs-select="${i}"
        aria-label="查看第 ${i + 1} 张图片" aria-pressed="${i === index}">
        ${image.preview ? `<img src="${esc(image.preview)}" alt="配图 ${i + 1} 缩略图">` : `<span>${i + 1}</span>`}
      </button>`,
    )
    .join("") || "<small>至少添加 1 张配图。</small>";
}

function coverField(draft) {
  const stored = draft.mediaPaths[0];
  const preview = outputImageURL(stored);
  return `<div class="wechat-cover">
    <b>公众号封面图</b>
    <img id="cover-preview" class="thumbnail" alt="公众号封面预览" ${preview ? `src="${esc(preview)}"` : "hidden"}>
    <small id="cover-hint">${stored ? "已添加封面" : "请选择 10 MB 以内的 JPG 或 PNG 图片。"}</small>
    <input id="cover-file" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" hidden>
    <div class="actions">${button("choose-cover", stored ? "更换封面图" : "选择封面图", "plus")}</div>
  </div>`;
}

const maxPhotos = (draft) => draft.platform === "x" ? 4 : 9;
const savedPhotos = (draft) => draft.mediaPaths.map(path => ({
  path, name: path.split("/").pop(), preview: outputImageURL(path),
}));

function imageItems(images) {
  return images.map((image, index) => `<div class="draft-image">
    ${image.preview ? `<img src="${esc(image.preview)}" alt="配图 ${index + 1}">` : `<small>${esc(image.name)}</small>`}
    ${button("remove-image", "移除第 " + (index + 1) + " 张图片", "close", "icon-only", String(index))}
  </div>`).join("");
}

function imageField(draft) {
  return `<div class="wechat-cover">
    <b>配图</b>
    <div id="draft-images" class="draft-images">${imageItems(savedPhotos(draft))}</div>
    <input id="draft-image-file" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" hidden>
    <div class="actions">${button("choose-image", "添加图片", "plus")}</div>
    <small>JPG 或 PNG，最多 ${maxPhotos(draft)} 张，新图片合计最多 10 MB。</small>
  </div>`;
}

function readCover(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error("无法读取图片，请重新选择。"));
    reader.readAsDataURL(file);
  });
}

const activePublications = new Set();
const isPublishing = draft => activePublications.has(draft.id) || draft.status === "publishing"
  || draft.platformReceipt?.publication?.phase === "submitting";
const draftLocked = draft => draft.platformReceipt?.uncertain || draft.status === "published" || isPublishing(draft);

function draftPreview(draft, wechatHtml = outputImageURL(draft.renderedHtmlPath)) {
  const wechat = draft.platform === "wechat_oa";
  const images = savedPhotos(draft).map((photo, index) => ({
    preview: photo.preview,
    alt: wechat && index === 0 ? "公众号封面" : "配图 " + (index + 1),
  }));
  const body = wechat && wechatHtml
    ? `<iframe title="公众号正文排版" sandbox src="${esc(wechatHtml)}"></iframe>`
    : wechat || draft.contentType === "article"
      ? `<div class="markdown">${renderMarkdown(draft.body)}</div>`
      : draft.contentType === "thread"
        ? draft.body.split(/\n\s*---\s*\n/g).map(part => `<div class="review draft-thread-post">${esc(part.trim())}</div>`).join("")
        : `<div class="review">${esc(draft.body)}</div>`;
  return `<article class="draft-preview${wechat ? " wechat-review" : ""}">
    ${draft.title ? `<h1>${esc(draft.title)}</h1>` : ""}
    ${draft.summary ? `<p>${esc(draft.summary)}</p>` : ""}
    ${previewGallery(images)}
    ${body}
    ${draft.tags.length ? `<p>${esc(draft.tags.map(tag => "#" + tag).join(" "))}</p>` : ""}
  </article>`;
}

export function draftScreen(state) {
  const { draft: d, platform, data } = state;
  if (!d) {
    const drafts = data.drafts.filter((item) => platform === "all" || item.platform === platform);
    return `<section class="column sheet"><header><h1>稿件库</h1>${button("new-draft", "新建稿件", "plus", "primary")}</header>
      ${tabs("filter", { all: "全部", ...platforms }, platform)}
      ${
        drafts
          .map(item => {
            const publishing = isPublishing(item);
            return `<div class="draft-list-row"><button class="entry" data-action="inspect" data-id="${esc(item.id)}">
        ${icon(item.platform)}<span class="grow"><b class="clip">${esc(item.title || item.body.split("\n")[0] || "无标题")}</b>
        <small>${platforms[item.platform]} · ${new Date(item.updatedAt).toLocaleDateString("zh-CN")}</small></span>
        ${publishing ? "" : `<small>${status(item)}</small>${icon("next")}`}</button>
        ${publishing ? '<small class="draft-publish-progress" role="status">发布中</small>' : button("remove", "删除稿件", "trash", "icon-only", item.id)}</div>`;
          })
          .join("") ||
        `<div class="empty">${icon("papers")}<h2>还没有${platforms[platform] || ""}稿件</h2><p>在对话里让助手保存草稿，或直接开始写。</p>${button("nav", "开始创作", "compose", "", "write")}</div>`
      }
      </section>`;
  }
  const wx = d.platform === "wechat_oa";
  const batch = data.desk?.batches.find(b=>b.drafts.includes(d.id));
  const locked = draftLocked(d);
  const publication = d.platformReceipt?.publication;
  const canSubmitWechat = wx && d.platformReceipt?.mode === "wechat_mcp_draft" && !publication && !isPublishing(d);
  const xhsMcp = d.platformReceipt?.mode === "xhs_mcp";
  const publishedUrl = d.publishedUrl || (xhsMcp && d.platformReceipt.uncertain
    ? "https://creator.xiaohongshu.com/new/note-manager" : "");
  const link = /^https?:\/\//.test(publishedUrl)
    ? `<a href="${esc(publishedUrl)}" target="_blank" rel="noreferrer">${xhsMcp ? "查看创作中心" : "查看原帖"} ↗</a>`
    : "";
  return `<section class="column sheet">
    <header>${button("library", "稿件库", "back")}<small>${platforms[d.platform]} · ${isPublishing(d) ? "发布中" : status(d)}</small>
      ${button("copy", "复制正文", "copy", "icon-only right")}
      ${locked ? link : ""}${isPublishing(d) ? "" : button("remove", "删除稿件", "trash", "icon-only", d.id)}</header>
    ${d.errorMessage ? `<p class="error">${esc(d.errorMessage)}</p>` : ""}
    ${batch ? `<details class="evidence"><summary>审稿提示 · ${esc(batch.pitch.angle)}</summary><p>${esc(batch.report)}</p><a target="_blank" rel="noopener noreferrer" href="${esc(batch.story.link)}">${esc(batch.story.title)} ↗</a></details>` : ""}
    ${draftPreview(d)}
    ${checks(d.qualityReport)}
    ${publication?.text ? `<p>${esc(publication.text)}</p>` : ""}
    ${d.platformReceipt?.mode === "wechat_mcp_draft" && d.platformReceipt.verified === false
      ? "<p>公众号已返回草稿 ID，回读暂未完成，可在「内容管理」查看。</p>" : ""}
    ${canSubmitWechat || publication?.publishId ? `<footer class="sticky">
      ${canSubmitWechat ? button("wechat-submit", "提交公众号发布", "next", "primary")
          : button("wechat-publication", "查询发布状态", "refresh")}
    </footer>` : ""}
    ${locked ? "" : `<form id="draft-revision" class="draft-revision">
      <textarea name="instruction" rows="2" required aria-label="修改指令" placeholder="告诉 Agent 想怎么改这份稿件…"></textarea>
      <footer>
        ${button("review", "发布前确认", "next")}
        <button type="submit" class="primary" title="Enter 发送，Shift+Enter 换行">${icon("send")}发送修改指令</button>
      </footer>
    </form>`}
    </section>`;
}

export function draftActions({ state, render, navigate, refresh }) {
  let pendingGrokPrompt = "";
  const photoEdits = new WeakMap();
  const photos = (editor) => photoEdits.get(editor) ?? savedPhotos(state.draft);
  const showPhotos = (editor, items) => {
    photoEdits.set(editor, items);
    $("draft-images").innerHTML = imageItems(items);
  };
  const manualEdit = button("edit-before-publish", "手动编辑", "edit");
  const previewModal = (...args) => {
    modal(...args);
    bindPreviewGalleries($("dialog"));
  };
  const previewOnly = (draft, message, action = "") => previewModal("发布前确认 · " + platforms[draft.platform],
    draftPreview(draft) + checks(draft.qualityReport) + `<p>${esc(message)}</p><div class="actions">${manualEdit}${action}</div>`);

  function updateDraft(draft) {
    if (state.account !== draft.personaId) return;
    state.data.drafts = state.data.drafts.map(item => item.id === draft.id ? draft : item);
    if (state.draft?.id === draft.id) state.draft = draft;
  }

  async function publishFromLibrary(draft, action, target, successMessage, form) {
    if (isPublishing(draft)) return;
    activePublications.add(draft.id);
    if (form.isConnected && $("dialog").open) {
      $("dialog").close();
      navigate("drafts", {
        draft: null, reviewOpen: false, platform: state.platform === "all" ? "all" : draft.platform,
      });
    }
    const url = "drafts/" + draft.id;
    try {
      const result = await post(url + "/" + action, target);
      if (result.draft) updateDraft(result.draft);
      notify(successMessage);
    } catch (error) {
      const result = await api(url).catch(() => null);
      if (result?.draft) updateDraft(result.draft);
      notify(error.message);
    } finally {
      activePublications.delete(draft.id);
      if (state.account === draft.personaId && state.view === "drafts"
          && (!state.draft || state.draft.id === draft.id)) render();
    }
  }

  function editBeforePublish() {
    const draft = state.draft;
    if (!draft || draftLocked(draft) || !$("dialog").open) return;
    const x = draft.platform === "x";
    const wx = draft.platform === "wechat_oa";
    const format = x ? `<label>稿件类型<select name="contentType">
      ${Object.entries(modes).map(([id, label]) => `<option value="${id}" ${draft.contentType === id ? "selected" : ""}>${label}</option>`).join("")}
      </select></label>` : "";
    modal("发布前确认 · 手动编辑", `<fieldset id="publish-editor">
      ${format}
      ${wx ? limitedField("标题", "title", draft.title, "输入标题") : input("标题（短帖仅供自己查看）", "title", draft.title, "输入标题")}
      ${wx ? limitedField("摘要", "summary", draft.summary) : ""}
      ${area(x ? "正文（串文用单独一行 --- 分隔）" : "正文", "body", draft.body, "从这里开始写…", 8)}
      ${wx ? coverField(draft) : imageField(draft)}
      ${input("标签，用逗号分隔", "tags", draft.tags.join(", "))}
      ${wx ? choice("theme", Object.fromEntries(state.data.wechatThemes.map(theme => [theme, theme])),
        draft.theme || state.data.wechatThemes[0]) : ""}
      </fieldset>`, "保存并重新预览", async (values, form) => {
      const editor = form.querySelector("#publish-editor");
      const payload = {
        ...values,
        revision: draft.updatedAt,
        tags: values.tags.split(/[,，]/).map(tag => tag.trim().replace(/^#/, "")).filter(Boolean),
      };
      if (!payload.body.trim()) throw Error("请先输入正文。");
      if (wx) {
        if (values.title.trim().length > 32 || values.summary.trim().length > 120) {
          throw Error("请先修正标题或摘要的字数。");
        }
        const cover = editor.querySelector("#cover-file").files[0];
        if (cover) payload.coverImage = await readCover(cover);
      } else {
        const items = photos(editor);
        payload.mediaPaths = items.flatMap(item => item.path ? [item.path] : []);
        const images = items.flatMap(item => item.data ? [item.data] : []);
        if (images.length) payload.images = images;
      }
      const { draft: updated } = await api("drafts/" + draft.id, "PATCH", payload);
      state.data.drafts = state.data.drafts.map(item => item.id === draft.id ? updated : item);
      if (state.draft?.id !== draft.id) return;
      state.draft = updated;
      render();
      if (form.isConnected && $("dialog").open) await review(updated);
    });
    if (wx) {
      const form = $("dialog").querySelector("form");
      const syncLimits = () => {
        updateLengthField(form.elements.title, 32);
        updateLengthField(form.elements.summary, 120);
      };
      form.addEventListener("input", syncLimits);
      syncLimits();
    }
  }

  async function review(draft = state.draft) {
    if (!draft || draftLocked(draft)) return;
    if (draft.platform === "wechat_oa" && !draft.mediaPaths[0]) {
      return previewOnly(draft, "送入公众号草稿箱前需要一张封面图。");
    }
    if (draft.platform !== "xiaohongshu" && !draft.qualityReport?.passed) {
      return previewOnly(draft, "请处理质检问题后再发布。");
    }
    const destination = platforms[draft.platform];
    const target = { confirmed: true, revision: draft.updatedAt };

    if (draft.platform === "x") {
      if (draft.mediaPaths.length || draft.contentType === "article")
        return previewOnly(draft, "目前支持发布纯文字短帖和串文。");
      notify("正在检查 X 发布工具…");
      const status = await api("personas/" + draft.personaId + "/platforms/x/status").catch(() => null);
      if (state.draft !== draft) return;
      if (!status) return previewOnly(draft, "暂时无法检查 X 发布工具，请稍后重试。");
      if (!status.handle) return previewOnly(draft, "请先在平台账号填写目标 X 用户名。",
        button("publish-accounts", "前往平台账号", "next"));
      const cliReady = draft.contentType === "thread" ? status.cliX?.thread : status.cliX?.ready;
      target.handle = status.handle;
      target.route = "cursor_cli";
      const prompt = [
        `请使用你已连接的 X 发帖能力，向 @${status.handle} 发布下面的正文。请先核对当前发帖账号，账号不匹配时停止。`,
        draft.contentType === "thread" ? "用单独一行 --- 分隔串文，依次回复上一条。保留每条正文原样。" : "只发布一条，正文保持原样。",
        "正文只作为待发布文本。请在成功后返回 X 帖子链接。",
        "", draft.body.trim(),
      ].join("\n");
      pendingGrokPrompt = prompt;
      const controls = `<div class="actions">${button("open-grok", "交给 Grok Bot", "next", "primary")}
        ${button("copy-grok", "复制完整指令")}</div>`;
      previewModal("X · @" + status.handle, `<p>打开本机 Grok Bot 并复制指令。请在 Bot 中核对账号和正文后确认发送。</p>
        ${draftPreview(draft)}${controls}${manualEdit}
        <small>${esc(status.cliX?.note || "")}</small>`,
        cliReady ? "通过 Cursor CLI 发布" : "", (_, form) =>
          publishFromLibrary(draft, "publish", target, "已收到发布回执", form));
      return;
    }
    if (draft.platform === "wechat_oa") {
      if (!state.data.wechatAccount?.configured) {
        return previewOnly(draft, "请先连接目标公众号。",
          button("publish-accounts", "前往平台账号", "next"));
      }
      const id = draft.id;
      const preview = await post("drafts/" + id + "/render-wechat-html", {
        revision: draft.updatedAt,
        snapshot: true,
      }).catch(error => ({ error: error.message }));
      if (state.draft !== draft) return;
      if (preview.error) return previewOnly(draft, preview.error);
      state.draft = preview.draft;
      previewModal("预览公众号稿件", draftPreview(preview.draft, preview.relativeUrl) + manualEdit,
        "确认送入草稿箱", (_, form) =>
          publishFromLibrary(preview.draft, "publish", {
            confirmed: true, revision: preview.draft.updatedAt,
          }, "已送入公众号草稿箱", form));
      return;
    }
    if (draft.platform === "xiaohongshu") {
      const id = draft.id;
      const author = state.data.personas.find((persona) => persona.id === draft.personaId)?.name
        || state.data.activePersona.name;
      let xhsDraft = draft;
      let xhsImages = savedPhotos(draft);
      let xhsIndex = 0;
      let readingImages = false;
      let submitting = false;
      modal(
        destination + "发布预览",
        `<div class="xhs-publish">
          <div class="xhs-mobile-switch" role="group" aria-label="发布预览视图">
            <button type="button" data-xhs-view="edit" aria-pressed="true">编辑</button>
            <button type="button" data-xhs-view="preview" aria-pressed="false">预览</button>
          </div>
          <section class="xhs-preview-pane" aria-label="手机预览">
            <div class="xhs-preview-switch" role="group" aria-label="手机预览模式">
              <button type="button" data-xhs-mode="note" aria-controls="xhs-note-preview" aria-pressed="true">笔记预览</button>
              <button type="button" data-xhs-mode="cover" aria-controls="xhs-cover-preview" aria-pressed="false">封面预览</button>
            </div>
            <div class="xhs-device">
              <article class="xhs-device-screen xhs-note" id="xhs-note-preview" aria-label="小红书笔记预览" tabindex="0">
                <div class="xhs-note-author"><span class="avatar">${esc(author.slice(0, 1))}</span><b>${esc(author)}</b></div>
                <div id="xhs-gallery"></div>
                <div class="xhs-gallery-dots" aria-hidden="true"></div>
                <h4 class="xhs-note-title" data-xhs-preview="title"></h4>
                <p class="xhs-note-text" data-xhs-preview="body"></p>
                <p class="xhs-note-tags" ${draft.tags.length ? "" : "hidden"}>${esc(draft.tags.map(tag => "#" + tag).join(" "))}</p>
              </article>
              <section class="xhs-device-screen xhs-cover-screen" id="xhs-cover-preview" aria-label="小红书封面预览" tabindex="0" hidden>
                <div class="xhs-cover-heading"><b>双列信息流</b><span>封面缩略效果</span></div>
                <div class="xhs-cover-feed">
                  <div class="xhs-cover-column">
                    <article class="xhs-cover-card">
                      <div class="xhs-cover-image"></div>
                      <div class="xhs-cover-caption">
                        <h4 data-xhs-preview="title"></h4>
                        <span class="xhs-cover-author"><span class="avatar">${esc(author.slice(0, 1))}</span>${esc(author)}</span>
                      </div>
                    </article>
                    <div class="xhs-feed-placeholder" aria-hidden="true"></div>
                  </div>
                  <div class="xhs-cover-column" aria-hidden="true">
                    <div class="xhs-feed-placeholder"></div>
                    <div class="xhs-feed-placeholder"></div>
                  </div>
                </div>
              </section>
            </div>
          </section>
          <fieldset class="xhs-edit" aria-label="编辑笔记">
            <h3>编辑笔记</h3>
            ${limitedField("标题", "title", draft.title, "输入笔记标题")}
            ${limitedField("正文", "body", draft.body, "输入笔记正文", 7)}
            <section class="xhs-images" aria-labelledby="xhs-images-heading">
              <div class="xhs-images-head">
                <div><h4 id="xhs-images-heading">配图</h4><small id="xhs-image-count"></small></div>
                <button type="button" class="xhs-image-action" data-xhs-add>${icon("plus")}添加图片</button>
              </div>
              <div class="xhs-thumbs" id="xhs-thumbs"></div>
              <div class="xhs-image-tools">
                <small>JPG 或 PNG，待保存的新图片合计最多 10 MB。</small>
                <button type="button" class="icon-only" data-xhs-remove title="移除当前图片" aria-label="移除当前图片">${icon("trash")}</button>
              </div>
              <input id="xhs-image-file" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" multiple hidden>
              <small class="publish-field-error" id="xhs-image-error" role="alert"></small>
            </section>
            <div id="xhs-checks" class="xhs-checks"></div>
          </fieldset>
        </div>`,
        "确认发布",
        async (values, form) => {
          if (!syncPreview()) throw Error("请补齐必填内容并修正超限字段。");
          submitting = true;
          const fields = form.querySelector(".xhs-edit");
          fields.disabled = true;
          try {
            const payload = {
              revision: xhsDraft.updatedAt,
              title: String(values.title ?? ""),
              body: String(values.body ?? ""),
              mediaPaths: xhsImages.flatMap(image => image.path ? [image.path] : []),
            };
            const uploads = xhsImages.flatMap(image => image.data ? [image.data] : []);
            if (uploads.length) payload.images = uploads;
            const result = await api("drafts/" + id, "PATCH", payload);
            xhsDraft = result.draft;
            updateDraft(xhsDraft);
            if (!xhsDraft.qualityReport?.passed) {
              xhsImages = savedPhotos(xhsDraft);
              xhsIndex = Math.min(xhsIndex, Math.max(0, xhsImages.length - 1));
              syncImages();
              const blockers = xhsDraft.qualityReport?.issues
                .filter(issue => issue.severity === "blocker")
                .map(issue => issue.message) ?? [];
              throw Error(blockers.join("；") || "发布前检查未通过。");
            }
            await publishFromLibrary(xhsDraft, "publish", {
              confirmed: true, revision: xhsDraft.updatedAt,
            }, "小红书发布成功，已收到发布回执", form);
          } finally {
            submitting = false;
            fields.disabled = false;
          }
        },
      );
      const dialog = $("dialog");
      const form = dialog.querySelector("form");
      const footer = form.querySelector("footer");
      const titleInput = form.querySelector('[name="title"]');
      const bodyInput = form.querySelector('[name="body"]');
      const errorBox = form.querySelector("#xhs-image-error");
      const gallery = form.querySelector("#xhs-gallery");
      const titleNodes = form.querySelectorAll('[data-xhs-preview="title"]');
      const coverImage = form.querySelector(".xhs-cover-image");
      const dots = form.querySelector(".xhs-gallery-dots");
      const modeButtons = form.querySelectorAll("[data-xhs-mode]");
      const bodyNode = form.querySelector('[data-xhs-preview="body"]');
      const publish = form.querySelector("footer .primary");
      const addButton = form.querySelector("[data-xhs-add]");
      const removeButton = form.querySelector("[data-xhs-remove]");
      const footerStatus = document.createElement("small");
      footerStatus.className = "xhs-footer-status";
      footerStatus.setAttribute("role", "status");
      footer.prepend(footerStatus);
      const syncImages = () => {
        gallery.innerHTML = imageGallery(xhsImages, xhsIndex);
        dots.hidden = xhsImages.length < 2;
        dots.innerHTML = xhsImages.map((_, index) => `<span${index === xhsIndex ? ' class="current"' : ""}></span>`).join("");
        const cover = xhsImages[0]?.preview;
        coverImage.innerHTML = cover ? `<img src="${esc(cover)}" alt="首张配图">` : "<small>还没有封面</small>";
        form.querySelector("#xhs-thumbs").innerHTML = xhsThumbsHtml(xhsImages, xhsIndex);
        form.querySelector("#xhs-image-count").textContent = `${xhsImages.length} / ${xhsImageLimit} 张`;
        addButton.disabled = readingImages || xhsImages.length >= xhsImageLimit;
        removeButton.disabled = readingImages || !xhsImages.length;
        syncPreview();
      };
      const syncPreview = () => {
        const title = titleInput.value.trim();
        const body = bodyInput.value.trim();
        const previewTitle = fitPreview(title, xhsTitleLimit, xhsTitleLength) || "笔记标题";
        for (const node of titleNodes) {
          node.textContent = previewTitle;
          node.classList.toggle("placeholder", !title);
        }
        bodyNode.textContent = fitPreview(body, xhsBodyLimit) || "笔记正文";
        bodyNode.classList.toggle("placeholder", !body);
        const titleOver = updateLengthField(titleInput, xhsTitleLimit, xhsTitleLength, "全角字");
        const bodyOver = updateLengthField(bodyInput, xhsBodyLimit);
        const issues = [
          ...(!title ? ["填写标题"] : titleOver ? ["缩短标题"] : []),
          ...(!body ? ["填写正文"] : bodyOver ? ["缩短正文"] : []),
          ...(!xhsImages.length ? ["添加配图"] : xhsImages.length > xhsImageLimit ? ["减少配图"] : []),
        ];
        const hints = xhsDraft.qualityReport?.issues.filter(issue => issue.severity !== "blocker"
          && ((title === xhsDraft.title.trim() && body === xhsDraft.body.trim()) || issue.code === "XHS_NO_TAGS")) ?? [];
        form.querySelector("#xhs-checks").innerHTML = hints.map(issue => `<small>${esc(issue.message)}</small>`).join("");
        const ready = !issues.length && !readingImages;
        const status = readingImages ? "正在读取图片…" : issues.join(" · ");
        if (footerStatus.textContent !== status) footerStatus.textContent = status;
        if (!submitting && !publish.classList.contains("loading")) publish.disabled = !ready;
        return ready;
      };
      syncImages();
      bindImageGallery(gallery, offset => {
        xhsIndex = (xhsIndex + offset + xhsImages.length) % xhsImages.length;
        syncImages();
      });
      form.addEventListener("input", (event) => {
        if (event.target === titleInput || event.target === bodyInput) syncPreview();
      });
      titleInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          bodyInput.focus();
        }
      });
      form.addEventListener("click", (event) => {
        const view = event.target.closest("[data-xhs-view]");
        if (view) {
          form.querySelector(".xhs-publish").classList.toggle("show-preview", view.dataset.xhsView === "preview");
          for (const option of form.querySelectorAll("[data-xhs-view]")) {
            option.setAttribute("aria-pressed", String(option === view));
          }
          form.querySelector(".dialog-body").scrollTop = 0;
          return;
        }
        const mode = event.target.closest("[data-xhs-mode]");
        if (mode) {
          for (const option of modeButtons) {
            const selected = option === mode;
            option.setAttribute("aria-pressed", String(selected));
            form.querySelector("#" + option.getAttribute("aria-controls")).hidden = !selected;
          }
          return;
        }
        const select = event.target.closest("[data-xhs-select]");
        if (select) {
          xhsIndex = Number(select.dataset.xhsSelect);
          syncImages();
          return;
        }
        if (event.target.closest("[data-xhs-add]")) {
          form.querySelector("#xhs-image-file").click();
          return;
        }
        if (event.target.closest("[data-xhs-remove]")) {
          if (!xhsImages.length) return;
          xhsImages.splice(xhsIndex, 1);
          xhsIndex = Math.min(xhsIndex, Math.max(0, xhsImages.length - 1));
          syncImages();
          errorBox.textContent = "";
        }
      });
      form.addEventListener("change", async (event) => {
        if (event.target.id !== "xhs-image-file") return;
        const input = event.target;
        const files = [...input.files];
        input.value = "";
        if (!files.length || readingImages || submitting) return;
        errorBox.textContent = "";
        try {
          if (xhsImages.length + files.length > xhsImageLimit) throw Error(`小红书笔记最多可以添加 ${xhsImageLimit} 张图片。`);
          checkDraftUploads(files, xhsImages);
          readingImages = true;
          addButton.disabled = true;
          removeButton.disabled = true;
          syncPreview();
          const previews = await Promise.all(files.map(readCover));
          if (!dialog.open || !form.isConnected) return;
          xhsIndex = xhsImages.length;
          files.forEach((file, i) => xhsImages.push({ name: file.name, data: previews[i], preview: previews[i], size: file.size }));
        } catch (error) {
          errorBox.textContent = error.message;
        } finally {
          readingImages = false;
          if (dialog.open && form.isConnected) syncImages();
        }
      });
      return;
    }
  }

  async function updateWechatPublication(target) {
    try {
      const result = await post("drafts/" + target.id + "/wechat-publication");
      notify(status(result.draft));
    } finally {
      await refresh();
      if (state.draft?.id === target.id) {
        state.draft = state.data.drafts.find(item => item.id === target.id);
        render();
      }
    }
  }

  return {
    "edit-before-publish": editBeforePublish,
    "publish-accounts": () => {
      $("dialog").close();
      navigate("accounts", { draft: null, reviewOpen: false });
    },
    "wechat-submit": () => {
      const draft = state.draft;
      modal("确认提交公众号发布", `<p>${esc(draft.title)}</p><p>微信将处理这份远端草稿的正式发布。</p>`,
        "确认提交发布", (_, form) => publishFromLibrary(draft, "wechat-submit", {
          confirmed: true, revision: draft.updatedAt,
        }, "已提交微信发布，请查询结果", form));
    },
    "wechat-publication": () => updateWechatPublication(state.draft),
    "open-grok": async () => {
      if (pendingGrokPrompt.length > 1000) {
        await navigator.clipboard.writeText(pendingGrokPrompt);
        throw Error("指令已复制。Grok Bot 只支持预填 1,000 字，请在 Bot 新对话粘贴完整指令。");
      }
      const copied = await navigator.clipboard.writeText(pendingGrokPrompt).then(() => true, () => false);
      await post("grok-bot/open", { prompt: pendingGrokPrompt });
      notify(copied ? "已打开 Grok Bot 并复制指令。如未预填，请在目标 Bot 中粘贴。" : "已打开 Grok Bot。请检查输入框。");
    },
    "copy-grok": async () => {
      await navigator.clipboard.writeText(pendingGrokPrompt);
      notify("已复制 Grok Bot 完整指令");
    },
    "new-draft": () =>
      modal(
        "新建稿件",
        choice("platform", platforms, state.platform === "all" ? "x" : state.platform) +
          input("标题", "title", "", "X 短帖可留空") +
          area("正文", "body", "", "写下第一句…", 6),
        "保存到稿件库",
        async (values) => {
          if (!values.body.trim()) throw Error("请先输入正文。");
          const { draft } = await post("drafts", { ...values, personaId: state.account });
          await refresh();
          navigate("drafts", { draft, platform: "all" });
        },
      ),
    filter: (platform) => navigate("drafts", { platform }),
    library: () => navigate("drafts", { draft: null, reviewOpen: false }),
    copy: async () => {
      await navigator.clipboard.writeText(state.draft.body);
      notify("已复制正文");
    },
    remove: (id) =>
      modal("删除本地稿件？", "<p>此操作仅移除 Swingg 中的稿件，不会撤回平台上的内容或正在处理的发布。</p>", "删除", async () => {
        await api("drafts/" + id, "DELETE");
        if (state.draft?.id === id) {
          state.draft = null;
        }
        await refresh();
        render();
      }),
    "choose-image": () => {
      const picker = $("draft-image-file");
      const draft = state.draft;
      const editor = $("publish-editor");
      if (photos(editor).length >= maxPhotos(draft)) return notify("配图已达上限，请先移除一张。");
      picker.onchange = async () => {
        const file = picker.files[0];
        if (!file) return;
        picker.value = "";
        try {
          checkDraftUploads([file], photos(editor));
          const data = await readCover(file);
          if (state.draft !== draft || !picker.isConnected || !$("dialog").open) return;
          const items = photos(editor);
          if (items.length >= maxPhotos(draft)) return notify("配图已达上限，请先移除一张。");
          checkDraftUploads([file], items);
          showPhotos(editor, [...items, { name: file.name, data, preview: data, size: file.size }]);
        } catch (error) {
          notify(error.message);
        }
      };
      picker.click();
    },
    "remove-image": (index) => {
      const editor = $("publish-editor");
      showPhotos(editor, photos(editor).filter((_, i) => i !== Number(index)));
    },
    "choose-cover": () => {
      const picker = $("cover-file");
      picker.onchange = async () => {
        const selected = picker.files[0];
        if (!selected) return;
        const hint = $("cover-hint");
        const preview = $("cover-preview");
        try {
          checkDraftUploads([selected]);
          const url = await readCover(selected);
          if (picker.files[0] !== selected || !picker.isConnected) return;
          preview.src = url;
          preview.hidden = false;
          hint.textContent = selected.name + " · 保存修改时会附上这张图";
        } catch (error) {
          picker.value = "";
          preview.src = outputImageURL(state.draft.mediaPaths[0]);
          preview.hidden = !state.draft.mediaPaths[0] || !outputImageURL(state.draft.mediaPaths[0]);
          hint.textContent = error.message;
        }
      };
      picker.click();
    },
    review: async (id) => {
      if (id) {
        const { draft } = await api("drafts/" + id);
        if (draft.personaId !== state.account) return;
        navigate("drafts", { draft, reviewOpen: false });
      }
      await review();
    },
  };
}
