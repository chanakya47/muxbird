// Prompt snippets and their placeholders. Pure: src/snippets.test.ts.
import { cleanPrompt } from "./queue.ts";

export type Snippet = { name: string; text: string };

export function fillSnippet(text: string, v: { cwd: string; branch: string; date: Date }): string {
  const d = v.date;
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const values: Record<string, string> = { cwd: v.cwd, branch: v.branch, date };
  // one pass: a value containing "{{…}}" (a folder name) is not expanded again
  return cleanPrompt(text.replace(/\{\{(cwd|branch|date)\}\}/g, (_, k) => values[k]));
}

/** What to paste. A program without bracketed paste would run every line as it arrives, so the lines are joined. */
export const pasteable = (text: string, bracketed: boolean) => (bracketed ? text : text.replace(/\s*\n\s*/g, " "));
