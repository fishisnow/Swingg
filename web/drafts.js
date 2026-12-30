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
  row,
  tabs,
  platforms,
  draftStatus as status,
  outputURL as outputImageURL,
} from "./ui.js";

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

function coverField(draft, locked) {
  const stored = draft.mediaPaths[0];
  const preview = outputImageURL(stored);
  return `<div class="wechat-cover">
    <b>公众号封面图</b>
    <img id="cover-preview" class="thumbnail" alt="公众号封面预览" ${preview ? `src="${esc(preview)}"` : "hidden"}>
    <small id="cover-hint">${stored ? "已添加封面" : "请选择 10 MB 以内的 JPG 或 PNG 图片。"}</small>
    ${locked ? "" : `<input id="cover-file" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" hidden>
      <div class="actions">${button("choose-cover", stored ? "更换封面图" : "选择封面图", "plus")}</div>`}
  </div>`;
}

const maxPhotos = (draft) => draft.platform === "x" ? 4 : 9;
const savedPhotos = (draft) => draft.mediaPaths.map(path => ({
  path, name: path.split("/").pop(), preview: outputImageURL(path),
}));

function imageItems(images, locked) {
  return images.map((image, index) => `<div class="draft-image">
    ${image.preview ? `<img src="${esc(image.preview)}" alt="配图 ${index + 1}">` : `<small>${esc(image.name)}</small>`}
    ${locked ? "" : button("remove-image", "移除第 " + (index + 1) + " 张图片", "close", "icon-only", String(index))}
  </div>`).join("");
}

function imageField(draft, locked) {
  return `<div class="wechat-cover">
    <b>配图</b>
    <div id="draft-images" class="draft-images">${imageItems(savedPhotos(draft), locked)}</div>
    ${locked ? "" : `<input id="draft-image-file" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" hidden>
      <div class="actions">${button("choose-image", "添加图片", "plus")}</div>
      <small>支持 JPG、PNG，最多 ${maxPhotos(draft)} 张。</small>`}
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

export function draftScreen(state) {
  const { draft: d, platform, data } = state;
  if (!d) {
    const drafts = data.drafts.filter((item) => platform === "all" || item.platform === platform);
    return `<section class="column sheet"><header><h1>稿件库</h1>${button("new-draft", "新建稿件", "plus", "primary")}</header>
      ${tabs("filter", { all: "全部", ...platforms }, platform)}
      ${
        drafts
          .map(
            (item) => `<div class="draft-list-row"><button class="entry" data-action="draft" data-id="${item.id}">
        ${icon(item.platform)}<span class="grow"><b class="clip">${esc(item.title || item.body.split("\n")[0] || "无标题")}</b>
        <small>${platforms[item.platform]} · ${new Date(item.updatedAt).toLocaleDateString("zh-CN")}</small></span>
        <small>${status(item)}</small>${icon("next")}</button>${button("remove", "删除稿件", "trash", "icon-only", item.id)}</div>`,
          )
          .join("") ||
        `<div class="empty">${icon("papers")}<h2>还没有${platforms[platform] || ""}稿件</h2><p>在对话里让助手保存草稿，或直接开始写。</p>${button("nav", "开始创作", "compose", "", "write")}</div>`
      }
      </section>`;
  }
  const x = d.platform === "x",
    wx = d.platform === "wechat_oa";
  const batch = data.desk?.batches.find(b=>b.drafts.includes(d.id));
  const locked = d.platformReceipt?.uncertain || ["published", "publishing"].includes(d.status);
  const publication = d.platformReceipt?.publication;
  const canSubmitWechat = wx && d.platformReceipt?.mode === "wechat_mcp_draft" && !publication;
  const themeOptions = Object.fromEntries(data.wechatThemes.map((t) => [t, t]));
  const link = /^https?:\/\//.test(d.publishedUrl || "")
    ? `<a href="${esc(d.publishedUrl)}" target="_blank" rel="noreferrer">查看原帖 ↗</a>`
    : "";
  return `<section class="column sheet">
    <header>${button("library", "稿件库", "back")}<small>${platforms[d.platform]} · ${status(d)}</small>
      ${button("copy", "复制正文", "copy", "icon-only right")}
      ${locked ? link : ""}${button("remove", "删除稿件", "trash", "icon-only", d.id)}</header>
    ${d.errorMessage ? `<p class="error">${esc(d.errorMessage)}</p>` : ""}
    ${batch ? `<details class="evidence"><summary>审稿提示 · ${esc(batch.pitch.angle)}</summary><p>${esc(batch.report)}</p><a target="_blank" rel="noopener noreferrer" href="${esc(batch.story.link)}">${esc(batch.story.title)} ↗</a></details>` : ""}
    <form data-edit id="editor">
      <fieldset ${locked ? "disabled" : ""}>
      ${x ? tabs("format", modes, d.contentType) : ""}
      ${input(x ? "标题（短帖仅供自己查看）" : "标题", "title", d.title, "输入标题")}
      ${wx ? input("摘要", "summary", d.summary) : ""}
      ${area(d.contentType === "thread" ? "正文 · 用单独一行 --- 分隔每条帖子" : "正文", "body", d.body, "从这里开始写…", 10)}
      ${wx ? coverField(d, locked) : imageField(d, locked)}
      <details><summary>标签</summary>
        ${input("标签，用逗号分隔", "tags", d.tags.join(", "))}</details>
      ${wx ? `<div class="actions">${choice("theme", themeOptions, d.theme || data.wechatThemes[0])}${button("preview", "生成排版预览")}</div>` : ""}
      </fieldset>
    </form>
    ${wx && outputImageURL(d.renderedHtmlPath) ? `<iframe title="公众号预览" sandbox src="${esc(outputImageURL(d.renderedHtmlPath))}"></iframe>` : ""}
    ${(wx ? d.mediaPaths.slice(1) : []).map(outputImageURL).filter(Boolean).map(src => `<img class="thumbnail" alt="配图" src="${esc(src)}">`).join("")}
    ${checks(d.qualityReport)}
    ${publication?.text ? `<p>${esc(publication.text)}</p>` : ""}
    ${d.platformReceipt?.mode === "wechat_mcp_draft" && d.platformReceipt.verified === false
      ? "<p>公众号已返回草稿 ID，回读暂未完成，可在「内容管理」查看。</p>" : ""}
    ${canSubmitWechat || publication?.publishId ? `<footer class="sticky">
      ${canSubmitWechat ? button("wechat-submit", "提交公众号发布", "next", "primary")
          : button("wechat-publication", "查询发布状态", "refresh")}
    </footer>` : ""}
    ${locked ? "" : `<footer class="sticky">${button("save-draft", "保存并检查")}${button("review", wx ? "送入公众号草稿箱" : "发布前确认", "next", "primary")}</footer>`}
    </section>`;
}

export function draftActions({ state, render, navigate, refresh }) {
  let pendingGrokPrompt = "";
  let saving = false;
  const photoEdits = new WeakMap();
  const photos = (draft) => photoEdits.get(draft) ?? savedPhotos(draft);
  const showPhotos = (draft, items) => {
    photoEdits.set(draft, items);
    state.dirty = true;
    $("draft-images").innerHTML = imageItems(items, false);
  };
  async function save() {
    if (saving) return;
    saving = true;
    try {
      return await saveEditor();
    } finally {
      saving = false;
    }
  }

  async function saveEditor() {
    if (!$("editor")) return state.draft;
    const data = Object.fromEntries(new FormData($("editor")));
    const d = state.draft;
    const payload = {
      ...data,
      contentType: d.contentType,
      tags: data.tags
        .split(/[,，]/)
        .map((t) => t.trim().replace(/^#/, ""))
        .filter(Boolean),
      mediaPaths: d.platform === "wechat_oa" ? d.mediaPaths : photos(d).flatMap(item => item.path ? [item.path] : []),
    };
    const images = photos(d).flatMap(item => item.data ? [item.data] : []);
    if (images.length) payload.images = images;
    const selected = $("cover-file")?.files[0];
    if (selected) payload.coverImage = await readCover(selected);
    if (state.draft !== d) return;
    const result = await api("drafts/" + d.id, "PATCH", payload);
    if (state.draft !== d) return;
    state.draft = result.draft;
    state.data.drafts = state.data.drafts.map((item) => (item.id === d.id ? result.draft : item));
    render();
    return result.draft;
  }

  async function review() {
    const draft = await save();
    if (!draft) return;
    if (draft.platform === "wechat_oa" && !draft.mediaPaths[0]) return notify("请先选择一张公众号封面图。");
    if (!draft.qualityReport?.passed) return notify("请先处理检查中列出的问题。");
    const destination = platforms[draft.platform];
    const target = { confirmed: true, revision: draft.updatedAt };

    if (draft.platform === "x") {
      if (draft.mediaPaths.length || draft.contentType === "article")
        return notify("目前可发送纯文字短帖和串文。长文与配图已存为草稿。");
      notify("正在检查 X 发布工具…");
      const status = await api("personas/" + draft.personaId + "/platforms/x/status");
      if (state.draft !== draft) return;
      if (!status.handle) return modal("设置目标 X 账号", "<p>请先在平台账号填写目标 X 用户名。</p>",
        "前往平台账号", () => navigate("accounts"));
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
      modal("X · @" + status.handle, `<p>打开本机 Grok Bot 并复制指令。请在 Bot 中核对账号和正文后确认发送。</p>
        <div class="review">${esc(draft.body)}</div>${controls}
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
        return modal("连接公众号", "<p>请先在「平台账号」设置公众号的 AppID 和 AppSecret。</p>",
          "前往平台账号", () => navigate("accounts"));
      }
      const id = draft.id;
      const preview = await post("drafts/" + id + "/render-wechat-html", {
        revision: draft.updatedAt,
        snapshot: true,
      });
      if (state.draft !== draft || state.dirty) return;
      state.draft = preview.draft;
      const cover = outputImageURL(draft.mediaPaths[0]);
      modal("预览公众号稿件", `<article class="wechat-review">
        ${cover ? `<img alt="公众号封面" src="${esc(cover)}">` : ""}
        <h2>${esc(draft.title)}</h2>
        ${draft.summary ? `<p>${esc(draft.summary)}</p>` : ""}
        <iframe title="公众号正文排版" sandbox src="${esc(preview.relativeUrl)}"></iframe>
      </article>`, "确认送入草稿箱", async () => {
        try {
          await post("drafts/" + id + "/publish", { confirmed: true, revision: preview.draft.updatedAt });
        } catch (error) {
          const submit = $("dialog").querySelector("footer .primary");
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
    const id = draft.id;
    modal(
      destination,
      `<div class="review">${esc(draft.title)}\n${esc(draft.body)}</div>
      ${draft.mediaPaths.length ? `<small>${esc(draft.mediaPaths.join(" · "))}</small>` : ""}`,
      "确认发布",
      async () => {
        try {
          await post("drafts/" + id + "/publish", target);
          notify("已收到发布回执");
        } finally {
          $("dialog").close();
          await refresh();
          if (state.draft?.id === id) {
            state.draft = state.data.drafts.find((item) => item.id === id);
            render();
          }
        }
      },
    );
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
    draft: (id) => navigate("drafts", { draft: { ...state.data.drafts.find((d) => d.id === id) }, reviewOpen: true }),
    library: () => navigate("drafts", { draft: null, reviewOpen: false }),
    format: (id, el) => {
      state.draft.contentType = id;
      state.dirty = true;
      el.parentElement.querySelectorAll("button").forEach((b) => b.classList.toggle("selected", b === el));
      $("editor").elements.body.previousSibling.textContent =
        id === "thread" ? "正文 · 用单独一行 --- 分隔每条帖子" : "正文";
    },
    copy: async () => {
      await navigator.clipboard.writeText($("editor").elements.body.value);
      notify("已复制正文");
    },
    remove: (id) =>
      modal("删除本地稿件？", "<p>此操作仅移除 SwiftPost 中的稿件，不会撤回平台上的内容或正在处理的发布。</p>", "删除", async () => {
        await api("drafts/" + id, "DELETE");
        if (state.draft?.id === id) {
          state.draft = null;
          state.dirty = false;
        }
        await refresh();
        render();
      }),
    "choose-image": () => {
      const picker = $("draft-image-file");
      const draft = state.draft;
      if (photos(draft).length >= maxPhotos(draft)) return notify("配图已达上限，请先移除一张。");
      picker.onchange = async () => {
        const file = picker.files[0];
        if (!file) return;
        picker.value = "";
        try {
          const pendingSize = photos(draft).reduce((total, item) => total + (item.size || 0), 0);
          if (!["image/png", "image/jpeg"].includes(file.type) || file.size + pendingSize > 10 * 1024 * 1024) {
            throw Error("请选择 JPG 或 PNG，单次添加的图片总大小不能超过 10 MB。");
          }
          const data = await readCover(file);
          if (state.draft !== draft || !picker.isConnected) return;
          if (photos(draft).length >= maxPhotos(draft)) return notify("配图已达上限，请先移除一张。");
          showPhotos(draft, [...photos(draft), { name: file.name, data, preview: data, size: file.size }]);
        } catch (error) {
          notify(error.message);
        }
      };
      picker.click();
    },
    "remove-image": (index) => showPhotos(state.draft,
      photos(state.draft).filter((_, i) => i !== Number(index))),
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
          hint.textContent = selected.name + " · 保存或送入草稿箱时会附上这张图";
        } catch (error) {
          picker.value = "";
          preview.src = outputImageURL(state.draft.mediaPaths[0]);
          preview.hidden = !state.draft.mediaPaths[0] || !outputImageURL(state.draft.mediaPaths[0]);
          hint.textContent = error.message;
        }
      };
      picker.click();
    },
    "save-draft": async () => {
      if (await save()) notify("稿件已保存");
    },
    preview: async () => {
      const d = await save();
      if (!d) return;
      const result = await post("drafts/" + d.id + "/render-wechat-html", { theme: d.theme });
      if (state.draft === d) {
        state.draft = result.draft;
        render();
      }
    },
    review,
  };
}
