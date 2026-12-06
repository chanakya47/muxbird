// Fails if a test-only name (e.g. "muxbird-test") is in shipped source. Run by CI.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
const bad = [];
const SKIP = ["target", "node_modules", "gen"];
const walk = (d) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) { if (!SKIP.includes(n)) walk(p); continue; }
    if (!/\.(rs|ts|json|toml)$/.test(n) || /\.test\.ts$/.test(n)) continue;
    readFileSync(p, "utf8").split("\n").forEach((l, i) => {
      if (/muxbird-test|-test"|-test\\/i.test(l) && !/^\s*\/\//.test(l) && !/MUXBIRD_TEST_PIPE/.test(l)) bad.push(`${p}:${i + 1}: ${l.trim()}`);
    });
  }
};
for (const d of ["src", "src-tauri/src", "src-tauri/capabilities"]) walk(d);
for (const f of ["src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "package.json"]) {
  readFileSync(f, "utf8").split("\n").forEach((l, i) => { if (/-test/i.test(l) && /muxbird|identifier/i.test(l)) bad.push(`${f}:${i + 1}: ${l.trim()}`); });
}
if (bad.length) { console.error("test-only names in source:\n" + bad.join("\n")); process.exit(1); }
console.log("no test-only names in source");
