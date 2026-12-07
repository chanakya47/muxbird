// Real model lists (1.10.0): what each installed agent actually offers, from the agent itself (Rust `agent_models`: Claude's aliases +
// settings, Codex's models_cache.json + config.toml, `agy models`, `opencode models`). Cached 24 h in localStorage; free text stays possible.
import { invoke } from "@tauri-apps/api/core";
import { validModel } from "./dispatchmodel";
import { h } from "./overlay";

export type ModelOpt = { id: string; label: string };
const TTL = 24 * 3600 * 1000;
const key = (agent: string) => `muxbird.models.${agent}`;
const inflight = new Map<string, Promise<ModelOpt[]>>();

const read = (agent: string): { at: number; list: ModelOpt[] } | null => {
  try {
    const v = JSON.parse(localStorage.getItem(key(agent)) ?? "null");
    if (v && Number.isFinite(v.at) && Array.isArray(v.list)) return { at: v.at, list: v.list.filter((m: ModelOpt) => m && typeof m.id === "string" && validModel(m.id)).map((m: ModelOpt) => ({ id: m.id, label: String(m.label ?? m.id) })) };
  } catch { /* corrupt cache: ask again */ }
  return null;
};

/** The agent's models, newest/first as the agent lists them. A failure gives the cached list (even stale) or nothing. */
export function agentModels(agent: string, force = false): Promise<ModelOpt[]> {
  const cached = read(agent);
  if (cached && !force && Date.now() - cached.at < TTL) return Promise.resolve(cached.list);
  let p = inflight.get(agent);
  if (!p) {
    p = invoke<ModelOpt[]>("agent_models", { agent })
      .then((list) => { if (list.length) { try { localStorage.setItem(key(agent), JSON.stringify({ at: Date.now(), list })); } catch { /* storage full */ } } return list.length ? list : cached?.list ?? []; })
      .catch(() => cached?.list ?? [])
      .finally(() => inflight.delete(agent));
    inflight.set(agent, p);
  }
  return p;
}

/** "default" + the agent's real models + "Other…" (free text, checked like every model name). */
export function modelSelect(agent: string, value: string, set: (v: string) => void, label: string): HTMLElement {
  const wrap = h("span", "dp-modelwrap");
  const sel = h("select", "dp-model");
  sel.setAttribute("aria-label", label);
  const fill = (list: ModelOpt[]) => {
    sel.replaceChildren(new Option("default", "", false, value === ""));
    const ids = new Set(list.map((m) => m.id));
    for (const m of list) sel.append(new Option(m.label, m.id, false, m.id === value));
    if (value && !ids.has(value)) sel.append(new Option(value, value, false, true));
    sel.append(new Option("other…", "\u0000other"));
  };
  fill([]);
  void agentModels(agent).then((l) => { if (sel.isConnected || wrap.isConnected) fill(l); });
  sel.addEventListener("change", () => {
    if (sel.value !== "\u0000other") return set(sel.value);
    const input = h("input", "dp-modelin");
    input.placeholder = "model name";
    input.setAttribute("aria-label", `${label} (type a name)`);
    input.addEventListener("input", () => { const v = input.value.trim(); input.classList.toggle("error", !validModel(v)); if (validModel(v)) set(v); });
    wrap.replaceChildren(input);
    input.focus();
  });
  wrap.append(sel);
  return wrap;
}
