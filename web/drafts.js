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

function xhsChecks(report) {
  if (!report) return "";
  const issues = report.issues || [];
  const blockers = issues.filter((issue) => issue.severity === "blocker");
  const notes = issues.filter((issue) => issue.severity !== "blocker");
  return `<div class="xhs-checks">
    <b>${report.passed ? "发布检查通过" : "发布检查未通过"}</b>
    ${blockers.map((issue) => `<small>${esc(issue.message)}</small>`).join("")}
    ${notes.map((issue) => `<small>${esc(issue.message)}</small>`).join("")}
    ${report.passed && !notes.length ? "<small>标题、正文与配图符合小红书发布要求。</small>" : ""}
  </div>`;
}

function xhsThumbsHtml(images, index) {
  return images
    .map(
      (image, i) => `<button type="button" class="xhs-thumb${i === index ? " selected" : ""}" data-xhs-select="${i}"
        aria-label="查看第 ${i + 1} 张图片" aria-pressed="${i === index}">
        ${image.preview ? `<img src="${esc(image.preview)}" alt="配图 ${i + 1} 缩略图">` : `<span>${i + 1}</span>`}
      </button>`,
    )
    .join("") || "<small>还没有配图，点击“添加图片”补充。</small>";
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
    <small>支持 JPG、PNG，最多 ${maxPhotos(draft)} 张。</small>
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

const draftLocked = (draft) => draft.platformReceipt?.uncertain || ["published", "publishing"].includes(draft.status);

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
          .map(
            (item) => `<div class="draft-list-row"><button class="entry" data-action="inspect" data-id="${esc(item.id)}">
        ${icon(item.platform)}<span class="grow"><b class="clip">${esc(item.title || item.body.split("\n")[0] || "无标题")}</b>
        <small>${platforms[item.platform]} · ${new Date(item.updatedAt).toLocaleDateString("zh-CN")}</small></span>
        <small>${status(item)}</small>${icon("next")}</button>${button("remove", "删除稿件", "trash", "icon-only", item.id)}</div>`,
          )
          .join("") ||
        `<div class="empty">${icon("papers")}<h2>还没有${platforms[platform] || ""}稿件</h2><p>在对话里让助手保存草稿，或直接开始写。</p>${button("nav", "开始创作", "compose", "", "write")}</div>`
      }
      </section>`;
  }
  const wx = d.platform === "wechat_oa";
  const batch = data.desk?.batches.find(b=>b.drafts.includes(d.id));
  const locked = draftLocked(d);
  const publication = d.platformReceipt?.publication;
  const canSubmitWechat = wx && d.platformReceipt?.mode === "wechat_mcp_draft" && !publication;
  const xhsMcp = d.platformReceipt?.mode === "xhs_mcp";
  const publishedUrl = d.publishedUrl || (xhsMcp && d.platformReceipt.uncertain
    ? "https://creator.xiaohongshu.com/new/note-manager" : "");
  const link = /^https?:\/\//.test(publishedUrl)
    ? `<a href="${esc(publishedUrl)}" target="_blank" rel="noreferrer">${xhsMcp ? "查看创作中心" : "查看原帖"} ↗</a>`
    : "";
  return `<section class="column sheet">
    <header>${button("library", "稿件库", "back")}<small>${platforms[d.platform]} · ${status(d)}</small>
      ${button("copy", "复制正文", "copy", "icon-only right")}
      ${locked ? link : ""}${button("remove", "删除稿件", "trash", "icon-only", d.id)}</header>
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
      ${input(x ? "标题（短帖仅供自己查看）" : "标题", "title", draft.title, "输入标题")}
      ${wx ? input("摘要", "summary", draft.summary) : ""}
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
        cliReady ? "通过 Cursor CLI 发布" : "", async () => {
          await post("drafts/" + draft.id + "/publish", target);
          await refresh();
          if (state.draft?.id === draft.id) {
            state.draft = state.data.drafts.find(item => item.id === draft.id);
            render();
          }
          notify("已收到发布回执");
        });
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
        "确认送入草稿箱", async (_, form) => {
        try {
          await post("drafts/" + id + "/publish", { confirmed: true, revision: preview.draft.updatedAt });
        } catch (error) {
          const submit = form.querySelector("footer .primary");
          if (submit) submit.hidden = true;
          throw error;
        } finally {
          try {
            await refresh();
            if (state.draft?.id === id) {
              state.draft = state.data.drafts.find(item => item.id === id);
              render();
            }
          } catch {}
        }
        notify("已送入公众号草稿箱");
      });
      return;
    }
    if (draft.platform === "xiaohongshu") {
      const id = draft.id;
      const author = state.data.personas.find((persona) => persona.id === draft.personaId)?.name
        || state.data.activePersona.name;
      let xhsDraft = draft;
      let xhsImages = savedPhotos(draft);
      let xhsIndex = 0;
      modal(
        destination + "发布预览",
        `<div class="xhs-publish">
          <article class="xhs-note" aria-label="小红书笔记预览">
            <div id="xhs-gallery">${imageGallery(xhsImages, xhsIndex)}</div>
            <div class="xhs-note-body">
              <h3 class="xhs-note-title${draft.title ? "" : " placeholder"}" data-xhs-preview="title">${esc(draft.title || "填写标题会有更多赞哦～")}</h3>
              <p class="xhs-note-text${draft.body ? "" : " placeholder"}" data-xhs-preview="body">${esc(draft.body || "输入正文描述，真诚有价值的分享予人温暖")}</p>
            </div>
            <div class="xhs-note-author"><span class="avatar">${esc(author.slice(0, 1))}</span><b>${esc(author)}</b></div>
          </article>
          <div class="xhs-edit">
            <label>标题
              <input name="title" value="${esc(draft.title)}" placeholder="填写标题会有更多赞哦～" autocomplete="off">
              <span class="xhs-count" data-xhs-count="title"></span>
            </label>
            <label>正文
              <textarea name="body" rows="8" placeholder="输入正文描述，真诚有价值的分享予人温暖">${esc(draft.body)}</textarea>
              <span class="xhs-count" data-xhs-count="body"></span>
            </label>
            <div class="xhs-images">
              <div class="xhs-images-head"><b>配图</b><small id="xhs-image-count"></small></div>
              <div class="xhs-thumbs" id="xhs-thumbs">${xhsThumbsHtml(xhsImages, xhsIndex)}</div>
              <div class="actions">
                <button type="button" class="xhs-image-action" data-xhs-add>${icon("plus")}添加图片</button>
                <button type="button" class="xhs-image-action" data-xhs-remove ${xhsImages.length ? "" : "disabled"}>${icon("trash")}移除当前图片</button>
              </div>
              <input id="xhs-image-file" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" multiple hidden>
              <small>最多 9 张，支持 JPG、PNG；单次添加总大小不超过 10 MB。</small>
            </div>
            <div id="xhs-checks">${xhsChecks(draft.qualityReport)}</div>
          </div>
        </div>`,
        "确认发布",
        async (values) => {
          const setProgress = (text) => {
            const box = form.querySelector("#xhs-publish-progress");
            if (box) box.textContent = text;
          };
          try {
            setProgress("正在保存稿件修改…");
            const payload = {
              revision: xhsDraft.updatedAt,
              title: String(values.title ?? ""),
              body: String(values.body ?? ""),
              mediaPaths: xhsImages.flatMap((image) => image.path ? [image.path] : []),
            };
            const uploads = xhsImages.flatMap((image) => image.data ? [image.data] : []);
            if (uploads.length) payload.images = uploads;
            const result = await api("drafts/" + id, "PATCH", payload);
            xhsDraft = result.draft;
            state.draft = xhsDraft;
            state.data.drafts = state.data.drafts.map((item) => (item.id === id ? xhsDraft : item));
            xhsImages = savedPhotos(xhsDraft);
            xhsIndex = Math.min(xhsIndex, Math.max(0, xhsImages.length - 1));
            syncImages();
            form.querySelector("#xhs-checks").innerHTML = xhsChecks(xhsDraft.qualityReport);
            render();
            if (!xhsDraft.qualityReport?.passed) {
              const blockers = (xhsDraft.qualityReport?.issues || [])
                .filter((issue) => issue.severity === "blocker")
                .map((issue) => issue.message);
              throw Error(blockers.join("；") || "发布前检查未通过。");
            }
            setProgress("正在上传图片并发布到小红书，请稍候…");
            try {
              await post("drafts/" + id + "/publish", { confirmed: true, revision: xhsDraft.updatedAt });
            } catch (error) {
              await refresh();
              if (state.draft?.id === id) {
                state.draft = state.data.drafts.find((item) => item.id === id) ?? state.draft;
                render();
              }
              throw error;
            }
            setProgress("发布成功，正在更新稿件状态…");
            await refresh();
            if (state.draft?.id === id) {
              state.draft = state.data.drafts.find((item) => item.id === id) ?? state.draft;
              render();
            }
            notify("小红书发布成功，已收到发布回执");
          } catch (error) {
            setProgress("");
            throw error;
          }
        },
      );
      const dialog = $("dialog");
      const form = dialog.querySelector("form");
      const footer = form.querySelector("footer");
      if (footer) {
        const progress = document.createElement("span");
        progress.id = "xhs-publish-progress";
        progress.className = "publish-progress";
        progress.setAttribute("role", "status");
        progress.setAttribute("aria-live", "polite");
        footer.prepend(progress);
      }
      const titleInput = form.querySelector('[name="title"]');
      const bodyInput = form.querySelector('[name="body"]');
      const errorBox = form.querySelector(".error");
      const gallery = form.querySelector("#xhs-gallery");
      const syncImages = () => {
        gallery.innerHTML = imageGallery(xhsImages, xhsIndex);
        form.querySelector("#xhs-thumbs").innerHTML = xhsThumbsHtml(xhsImages, xhsIndex);
        const count = form.querySelector("#xhs-image-count");
        if (count) count.textContent = `${xhsImages.length}/9`;
        const remove = form.querySelector("[data-xhs-remove]");
        if (remove) remove.disabled = !xhsImages.length;
      };
      const syncPreview = () => {
        const title = titleInput.value;
        const body = bodyInput.value;
        const titleNode = form.querySelector('[data-xhs-preview="title"]');
        const bodyNode = form.querySelector('[data-xhs-preview="body"]');
        titleNode.textContent = title || "填写标题会有更多赞哦～";
        titleNode.classList.toggle("placeholder", !title);
        bodyNode.textContent = body || "输入正文描述，真诚有价值的分享予人温暖";
        bodyNode.classList.toggle("placeholder", !body);
        const titleCount = form.querySelector('[data-xhs-count="title"]');
        const bodyCount = form.querySelector('[data-xhs-count="body"]');
        const titleLength = xhsTitleLength(title);
        titleCount.textContent = `${titleLength}/20`;
        titleCount.classList.toggle("over", titleLength > 20);
        bodyCount.textContent = `${body.length}/1000`;
        bodyCount.classList.toggle("over", body.length > 1000);
      };
      syncPreview();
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
        if (!files.length) return;
        errorBox.textContent = "";
        try {
          if (xhsImages.length + files.length > 9) throw Error("小红书图文最多上传 9 张图片。");
          if (files.reduce((sum, file) => sum + file.size, 0) > 10 * 1024 * 1024) {
            throw Error("一次添加的图片总大小不能超过 10 MB。");
          }
          for (const file of files) {
            if (!["image/png", "image/jpeg"].includes(file.type)) throw Error("请选择 JPG 或 PNG 图片。");
          }
          const previews = await Promise.all(files.map((file) => readCover(file)));
          if (!dialog.open || !form.isConnected) return;
          const start = xhsImages.length;
          files.forEach((file, i) => xhsImages.push({ name: file.name, data: previews[i], preview: previews[i] }));
          xhsIndex = start;
          syncImages();
        } catch (error) {
          errorBox.textContent = error.message;
        }
      });
      return;
    }
  }

  async function updateWechatPublication(action, target, body = {}) {
    try {
      const result = await post("drafts/" + target.id + "/" + action, body);
      notify(action === "wechat-submit" ? "已提交微信发布，请查询结果" : status(result.draft));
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
        "确认提交发布", () => updateWechatPublication("wechat-submit", draft, {
          confirmed: true, revision: draft.updatedAt,
        }));
    },
    "wechat-publication": () => updateWechatPublication("wechat-publication", state.draft),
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
          const pendingSize = photos(editor).reduce((total, item) => total + (item.size || 0), 0);
          if (!["image/png", "image/jpeg"].includes(file.type) || file.size + pendingSize > 10 * 1024 * 1024) {
            throw Error("请选择 JPG 或 PNG，单次添加的图片总大小不能超过 10 MB。");
          }
          const data = await readCover(file);
          if (state.draft !== draft || !picker.isConnected || !$("dialog").open) return;
          if (photos(editor).length >= maxPhotos(draft)) return notify("配图已达上限，请先移除一张。");
          showPhotos(editor, [...photos(editor), { name: file.name, data, preview: data, size: file.size }]);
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
          if (!["image/png", "image/jpeg"].includes(selected.type) || selected.size > 10 * 1024 * 1024) {
            throw Error("请选择 10 MB 以内的 JPG 或 PNG 图片。");
          }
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
