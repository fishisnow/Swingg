export const $ = (id) => document.getElementById(id);
export const esc = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
export const platforms = { x: "X", wechat_oa: "公众号", xiaohongshu: "小红书" };
const paths = {
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v6m0-9.2v.2",
  radio: "M5 12.5a7 7 0 0 1 14 0M8 12.5a4 4 0 0 1 8 0M12 16.5v.2",
  refresh: "M19.5 12a7.5 7.5 0 1 1-2.1-5.2M19.5 5.5v4h-4",
  panel: "M4 5.5h16v13H4zM9.5 5.5v13",
  compose: "M13 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19h11a1.5 1.5 0 0 0 1.5-1.5V11M14.5 4.5l5 5-8.2 8.2H6.8v-4.5z",
  papers: "M7 4.5h7.5L19 9v10.5H7zM9.5 4.5V9H14",
  profile: "M5 19.5v-1.2A3.3 3.3 0 0 1 8.3 15h7.4A3.3 3.3 0 0 1 19 18.3v1.2M12 12.2A3.1 3.1 0 1 0 12 6a3.1 3.1 0 0 0 0 6.2",
  settings: "M4 8h10M18 8h2M4 16h2M10 16h10M14 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 16a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  plus: "M12 5v14M5 12h14",
  down: "m7 10 5 5 5-5",
  next: "m10 7 5 5-5 5",
  back: "m14 7-5 5 5 5",
  close: "M7 7l10 10M17 7 7 17",
  tick: "m5 12.5 4.2 4.2L19 7.5",
  image: "M5 5.5h14v13H5zM5 15l4.4-4.4 3.3 3.3 2-2 4.3 4.3M15.4 9h.3",
  stop: "M8 8h8v8H8z",
  send: "M12 18.5V6.2M7.2 10.5 12 5.7l4.8 4.8",
  x: "M5 5h3.4L19 19h-3.4zM19 5l-5.6 6.4M10.2 13.2 5 19",
  wechat_oa: "M5 6.5c0-1.4 3.1-2.5 7-2.5s7 1.1 7 2.5-3.1 2.5-7 2.5-7-1.1-7-2.5ZM5 6.5v7c0 1.4 3.1 2.5 7 2.5 1.2 0 2.3-.1 3.3-.4L19 17.5v-3.2c1.2-.6 2-1.4 2-2.3",
  xiaohongshu: "M5 5.5h14v13H5zM5 14.2l4.2-4.2 3.3 3.3 2.3-2.3 4.2 4.2M15.2 8.4h.2",
  copy: "M8.5 8.5H19v11H8.5zM5 15.5H4V4h11.5v1.2",
  search: "M16.2 16.2 20 20M10.8 17a6.2 6.2 0 1 0 0-12.4 6.2 6.2 0 0 0 0 12.4",
  list: "M9 7h11M9 12h11M9 17h11M4.5 7h.2M4.5 12h.2M4.5 17h.2",
  layers: "m12 4 8.5 4.2L12 12.4 3.5 8.2zm-8.5 8 8.5 4.2 8.5-4.2M3.5 16.2 12 20.4l8.5-4.2",
  trash: "M5 7.5h14M9.5 7.5V5h5v2.5M7.2 7.5 8 19.5h8l.8-12M10.2 11v5.2m3.6-5.2v5.2",
  spark: "M12 3.8 13.4 9l5.1 1.4-5.1 1.4L12 17.2 10.6 11.8 5.5 10.4 10.6 9z",
  more: "M6.5 12h.2M12 12h.2M17.5 12h.2",
  edit: "m5 16.8 11.2-11.2 2.2 2.2L7.2 19H5zM14.2 7.6l2.2 2.2",
  desk: "M5 6.5h14v11H5zM5 10h14M8.5 13.5h7",
  command: "M8 8.5h8v7H8zM8 8.5 5.5 6M16 8.5 18.5 6M8 15.5 5.5 18M16 15.5 18.5 18",
  review: "M5 5.5h9.5v13H5zM16.5 8.5H19v10H9.5",
};
export function icon(name) {
  return name ? `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>` : "";
}

export function button(action, label, symbol = "", style = "", id = "") {
  return `<button type="button" data-action="${action}" data-id="${esc(id)}" class="${style} ${symbol === "next" || symbol === "down" ? "trailing" : ""}"
      ${style.includes("icon-only") ? `title="${esc(label)}" aria-label="${esc(label)}"` : ""}>
      ${icon(symbol)}${style.includes("icon-only") ? "" : esc(label)}</button>`;
}

export function input(label, name, value = "", placeholder = "", type = "text") {
  return `<label>${esc(label)}<input type="${type}" name="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}"></label>`;
}
export function area(label, name, value = "", placeholder = "", rows = 3) {
  return `<label>${esc(label)}<textarea name="${name}" rows="${rows}" placeholder="${esc(placeholder)}">${esc(value)}</textarea></label>`;
}
export function tabs(action, options, active) {
  return `<div class="tabs">${Object.entries(options)
    .map(([id, label]) => button(action, label, "", id === active ? "selected" : "", id))
    .join("")}</div>`;
}
export function row(title, detail, actions, symbol = "", tag = "") {
  return `<div class="line">${icon(symbol)}<div class="grow"><b>${esc(title)}</b>${tag ? `<span class="row-tag">${esc(tag)}</span>` : ""}${detail ? `<small>${esc(detail)}</small>` : ""}</div>${actions}</div>`;
}

export function choice(name, options, value) {
  return `<button type="button" class="choice" data-action="choose" data-values="${esc(JSON.stringify(options))}">
    <span>${esc(options[value] || value)}</span>${icon("down")}</button>
    <input type="hidden" name="${name}" value="${esc(value)}">`;
}

export function popup(trigger, html) {
  const menu = $("menu");
  const rect = trigger.getBoundingClientRect();
  menu.hidePopover();
  (trigger.closest("dialog") || document.body).append(menu);
  menu.innerHTML = html;
  menu.showPopover();
  const top =
    rect.bottom + menu.offsetHeight + 10 > innerHeight ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6;
  menu.style.top = Math.max(8, top) + "px";
  menu.style.left = Math.min(innerWidth - menu.offsetWidth - 12, Math.max(12, rect.left)) + "px";
  menu.querySelector("button")?.focus();
}

export function modal(title, html, submit, onsubmit) {
  const dlg = $("dialog");
  if (dlg.contains($("menu"))) document.body.append($("menu"));
  if (dlg.open) dlg.close();
  dlg.innerHTML = `<form><header><h2>${esc(title)}</h2>${button("close", "关闭", "close", "icon-only")}</header>
    <div class="dialog-body">${html}</div><p class="error" role="alert"></p>
    ${submit ? `<footer>${button("close", "取消")}<button type="submit" class="primary">${esc(submit)}</button></footer>` : ""}</form>`;
  dlg.querySelector("form").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const send = form.querySelector('footer button[type="submit"]');
    if (!send || send.disabled) return;
    send.disabled = true;
    send.classList.add("loading");
    send.setAttribute("aria-busy", "true");
    try {
      await onsubmit(Object.fromEntries(new FormData(form)), form);
      if (dlg.contains(form)) dlg.close();
    } catch (error) {
      if (dlg.open && dlg.contains(form)) form.querySelector(".error").textContent = error.message;
      else notify(error.message);
    } finally {
      send.disabled = false;
      send.classList.remove("loading");
      send.removeAttribute("aria-busy");
    }
  };
  dlg.showModal();
}

let timer;
export function notify(text) {
  const node = $("notice");
  node.textContent = text;
  node.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => {
    node.hidden = true;
  }, 4500);
}
export async function api(path, method = "GET", body) {
  const res = await fetch("/api/" + path, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "操作未完成，请重试。");
  return data;
}
export const post = (path, body = {}) => api(path, "POST", body);

export function draftStatus(d) {
  if (d.platformReceipt?.uncertain) return "待核对";
  if (d.platform === "wechat_oa") {
    const phase = d.platformReceipt?.publication?.phase;
    if (phase === "published") return "已发布";
    if (phase === "pending") return "微信处理中";
    if (phase === "submitting" || phase === "uncertain") return "发布待核对";
    if (phase === "failed") return "微信发布失败";
  }
  if (d.status === "published") return d.platform === "wechat_oa" ? "已送入草稿箱" : "已发布";
  if (d.status === "publishing") return "发布中";
  if (d.status === "failed") return "发布失败";
  return d.qualityReport?.passed ? "待确认" : "待修改";
}

export function outputURL(file) {
  const relative = file?.split("/outputs/").pop();
  return file?.includes("/outputs/") ? "/api/outputs/" + relative.split("/").map(encodeURIComponent).join("/") : "";
}
