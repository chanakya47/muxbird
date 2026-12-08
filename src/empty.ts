// An empty list says one short thing and offers one button that does something useful (1.11.0), instead of blank space.
import { button, h } from "./overlay";
import { icon, type IconName } from "./icons";
import { runAction } from "./actions";

export function emptyState(iconName: IconName, text: string, label: string, run: () => void): HTMLElement {
  const d = h("div", "empty-state");
  const i = h("div", "empty-icon");
  i.innerHTML = icon(iconName, 28, 1.5);
  d.append(i, h("div", "empty-text", text), button(label, run));
  return d;
}

/** The button runs an existing action (actions.ts) after the panel that shows the empty state has closed. */
export const doAction = (id: string, close?: () => void) => () => { close?.(); runAction(id); };
