// One floating panel, as the palette and About do it: browser webviews hide behind it, Esc and a click outside
// close it, focus goes back to the current tab. Used by the dashboard, queue, shortcut sheet and small menus.
import { ensureMainFocus, setOverlay } from "./browser";
import { refocusCurrent } from "./workspaces";

export type Overlay = { el: HTMLElement; open(): void; close(refocus?: boolean): void; isOpen(): boolean };

export function createOverlay(name: string, className: string, onClose?: () => void): Overlay {
  const el = document.createElement("div");
  el.className = `palette overlay ${className}`;
  el.hidden = true;
  el.tabIndex = -1;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", name);
  document.body.appendChild(el);
  const api: Overlay = {
    el,
    isOpen: () => !el.hidden,
    open() {
      el.hidden = false;
      setOverlay(name, true);
      ensureMainFocus(); // a web page may hold native focus
      el.focus();
    },
    close(refocus = true) {
      if (el.hidden) return;
      el.hidden = true;
      el.replaceChildren(); // drops the content's listeners with it
      setOverlay(name, false);
      onClose?.();
      if (refocus) refocusCurrent();
    },
  };
  // on the document: a panel that redraws itself drops the focused button, and Esc must still close it
  document.addEventListener("keydown", (e) => {
    if (el.hidden || e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    api.close();
  }, true);
  // the target is checked before a click inside can re-render (and detach) it
  document.addEventListener("mousedown", (e) => { if (!el.hidden && !el.contains(e.target as Node)) api.close(); }, true);
  return api;
}

/** A DOM element with text (never HTML: titles and prompts come from files and users). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function button(label: string, run: () => void, className = "set-btn"): HTMLButtonElement {
  const b = h("button", className, label);
  b.addEventListener("click", run);
  return b;
}
