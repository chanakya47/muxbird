// "Change theme…": a short list in the palette's style; the choice is saved to app.theme (and applied live).
import { createOverlay, button, h } from "./overlay";
import { THEME_IDS, THEMES } from "./apptheme";
import { cfg } from "./configmodel";
import { updateConfig } from "./config";

const box = createOverlay("theme-pick", "pick-menu");

export function pickTheme() {
  const cur = cfg().app.theme;
  box.el.replaceChildren(h("div", "ov-title", "Theme"), ...THEME_IDS.map((id) =>
    button(`${id === cur ? "✓ " : "   "}${THEMES[id].name}`, () => { box.close(); updateConfig([[["app", "theme"], id]]); }, "ov-item")));
  Object.assign(box.el.style, { left: "50%", top: "20%", transform: "translateX(-50%)", width: "240px" });
  box.open();
  box.el.querySelector<HTMLElement>("button")?.focus();
}
document.addEventListener("keydown", (e) => {
  if (!box.isOpen()) return;
  const b = [...box.el.querySelectorAll<HTMLButtonElement>("button")], i = b.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "ArrowDown") b[(i + 1) % b.length].focus(); else if (e.key === "ArrowUp") b[(i - 1 + b.length) % b.length].focus(); else return;
  e.preventDefault();
}, true);
