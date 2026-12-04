// Which group of the shortcut sheet an action belongs to. Pure: src/sheetgroups.test.ts.
export const GROUPS = ["Workspaces", "Panes & tabs", "Agents & chats", "Browser", "Terminal", "App"] as const;
export type Group = (typeof GROUPS)[number];

const RULES: [RegExp, Group][] = [
  [/^(newBrowserTab|splitBrowser|browser|reloadPage|hardReload|zoomIn|zoomOut|zoomReset|devtools|jsConsole|focusAddressBar)/, "Browser"],
  [/(Chat|Agent|agent|Unread|unread|Notification|Prompted|Queue|queue|Spawn|spawn|usage|Snippet)/, "Agents & chats"],
  [/(Workspace|workspace|Folder$|openFolder|Template)/, "Workspaces"],
  [/^(split|focusPane|newSurface|closeSurface|reopenClosed|nextTab|previousTab|selectTab|selectLastTab|renameTab|moveTab|zoomPane|equalize|resizePane)/, "Panes & tabs"],
  [/^(font|clearScreen|find)/, "Terminal"],
];

export const groupOf = (a: { id: string }): Group => RULES.find(([re]) => re.test(a.id))?.[1] ?? "App";
