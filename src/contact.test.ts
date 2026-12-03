// Self-check: how people contact the maker (GitHub only), and that "Report on GitHub" still fills the form.
// Run: node src/contact.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
for (const p of ["../README.md", "../site/index.html", "./about.ts", "./welcome.ts"]) {
  const t = read(p);
  for (const link of ["/issues/new/choose", "/discussions"]) assert.ok(t.includes(link), `${p}: no ${link} link`);
  assert.ok(t.includes("SECURITY.md"), `${p}: no Security link`);
  assert.ok(!/mailto:/i.test(t), `${p}: contact is GitHub only`);
}
const config = read("../.github/ISSUE_TEMPLATE/config.yml");
assert.match(config, /^blank_issues_enabled: false$/m);
assert.ok(config.includes("/discussions") && config.includes("/security/advisories/new"));
// every field the app pre-fills must exist in the form
const form = read("../.github/ISSUE_TEMPLATE/bug_report.yml");
const url = read("./problems.ts").match(/issues\/new\?template=bug_report\.yml[^`]*/)?.[0];
assert.ok(url, "issueUrl must open the bug-report form");
for (const m of url.matchAll(/&(\w+)=/g)) if (m[1] !== "title") assert.match(form, new RegExp(`id: ${m[1]}$`, "m"), `no form field ${m[1]}`);
console.log("contact self-check ok");
