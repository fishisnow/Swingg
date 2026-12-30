import { Marked } from "./vendor/marked.esm.js";

const escapeHtml = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

function safeUrl(value, image = false) {
  const url = String(value ?? "").trim();
  if (/^(https?:|mailto:)/i.test(url)) return url;
  if (!image && /^(#|\/)/.test(url)) return url;
  return "";
}

const markdown = new Marked({ gfm: true, breaks: true });
markdown.use({
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      const url = safeUrl(href);
      if (!url) return label;
      return `<a href="${escapeHtml(url)}"${title ? ` title="${escapeHtml(title)}"` : ""} target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
    image({ href, title, text }) {
      const url = safeUrl(href, true);
      if (!url) return escapeHtml(text || "");
      return `<img src="${escapeHtml(url)}" alt="${escapeHtml(text || "")}"${title ? ` title="${escapeHtml(title)}"` : ""} loading="lazy">`;
    },
  },
});

export function renderMarkdown(text) {
  if (!text) return "";
  try {
    return markdown.parse(String(text), { async: false });
  } catch {
    return `<p>${escapeHtml(text)}</p>`;
  }
}
