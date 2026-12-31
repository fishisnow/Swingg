import { esc, icon } from "./ui.js";

export function imageGallery(images, index) {
  const image = images[index];
  return `<div class="xhs-stage" role="group" aria-label="配图预览" ${images.length > 1 ? 'tabindex="0"' : ""}>
    ${image?.preview ? `<img src="${esc(image.preview)}" alt="${esc(image.alt || `配图 ${index + 1}`)}" draggable="false">` : `<div class="xhs-missing">${images.length ? "无法预览这张图片" : "还没有配图"}</div>`}
    ${images.length > 1 ? `<button type="button" class="xhs-nav xhs-prev" data-gallery-step="-1" aria-label="上一张">${icon("back")}</button>
      <button type="button" class="xhs-nav xhs-next" data-gallery-step="1" aria-label="下一张">${icon("next")}</button>` : ""}
    ${images.length ? `<span class="xhs-counter" aria-live="polite">${index + 1} / ${images.length}</span>` : ""}
  </div>`;
}

export function previewGallery(images) {
  const visible = images.filter(image => image.preview);
  if (!visible.length) return "";
  return `<div data-preview-gallery="${esc(JSON.stringify(visible))}">${imageGallery(visible, 0)}</div>`;
}

export function bindPreviewGalleries(root) {
  for (const gallery of root.querySelectorAll("[data-preview-gallery]")) {
    const images = JSON.parse(gallery.dataset.previewGallery);
    if (images.length < 2) continue;
    let index = 0;
    bindImageGallery(gallery, offset => {
      index = (index + offset + images.length) % images.length;
      gallery.innerHTML = imageGallery(images, index);
    });
  }
}

export function bindImageGallery(container, selectOffset) {
  let touchStart;
  let lastWheel = -Infinity;
  let wheelDistance = 0;
  let wheelHandled = false;
  const canBrowse = () => Boolean(container.querySelector("[data-gallery-step]"));

  function move(offset) {
    if (!canBrowse()) return;
    const focused = document.activeElement;
    const step = focused.dataset.galleryStep;
    const restoreFocus = container.contains(focused);
    selectOffset(offset);
    if (restoreFocus) {
      const next = step ? container.querySelector(`[data-gallery-step="${step}"]`) : container.querySelector(".xhs-stage");
      next?.focus({ preventScroll: true });
    }
  }

  container.addEventListener("click", event => {
    const control = event.target.closest("[data-gallery-step]");
    if (control) move(Number(control.dataset.galleryStep));
  });
  container.addEventListener("keydown", event => {
    if (!canBrowse() || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    move(event.key === "ArrowLeft" ? -1 : 1);
  });
  container.addEventListener("wheel", event => {
    if (!canBrowse() || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    event.preventDefault();
    if (event.timeStamp - lastWheel > 160) {
      wheelDistance = 0;
      wheelHandled = false;
    }
    lastWheel = event.timeStamp;
    wheelDistance += event.deltaX * (event.deltaMode === 1 ? 16 : 1);
    if (wheelHandled || Math.abs(wheelDistance) < 36) return;
    wheelHandled = true;
    move(Math.sign(wheelDistance));
  }, { passive: false });
  container.addEventListener("pointerdown", event => {
    if (!canBrowse() || event.pointerType !== "touch" || event.target.closest("button")) return;
    touchStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
    container.setPointerCapture(event.pointerId);
  });
  container.addEventListener("pointercancel", () => { touchStart = undefined; });
  container.addEventListener("pointerup", event => {
    if (touchStart?.id !== event.pointerId) return;
    const dx = event.clientX - touchStart.x;
    const dy = event.clientY - touchStart.y;
    touchStart = undefined;
    if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy)) move(-Math.sign(dx));
  });
}
