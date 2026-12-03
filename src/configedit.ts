// Edits muxbird.json like a careful human would: only the value at `path` changes; comments, formatting and
// every other line stay as they were (Microsoft's jsonc-parser, the editor VS Code uses for settings.json).
import { applyEdits, modify } from "jsonc-parser";

export type ConfigPath = (string | number)[];

/** The text with `path` set to `value` (undefined = remove the key). Missing parent objects are created. */
export function setConfigValue(text: string, path: ConfigPath, value: unknown): string {
  const edits = modify(text, path, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } });
  return applyEdits(text, edits);
}

/** Several changes in one go (each applied to the result of the previous one). */
export function setConfigValues(text: string, changes: [ConfigPath, unknown][]): string {
  return changes.reduce((t, [path, value]) => setConfigValue(t, path, value), text);
}
