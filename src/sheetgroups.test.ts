// Run: node src/sheetgroups.test.ts
import assert from "node:assert/strict";
import { groupOf } from "./sheetgroups.ts";

const cases: Record<string, string> = {
  newWorkspace: "Workspaces", openFolder: "Workspaces", saveTemplate: "Workspaces", splitRight: "Panes & tabs", closeSurface: "Panes & tabs",
  jumpToUnread: "Agents & chats", nextChat: "Agents & chats", chatQueue: "App", insertSnippet: "Agents & chats", usageDashboard: "Agents & chats",
  newBrowserTab: "Browser", browserBack: "Browser", find: "Terminal", clearScreen: "Terminal", openSettings: "App", quit: "App",
};
cases.chatQueue = "Agents & chats";
for (const [id, group] of Object.entries(cases)) assert.equal(groupOf({ id }), group, id);
console.log("sheet groups self-check ok");
