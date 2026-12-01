// mb browser helpers: injected into every page of a browser surface (and re-run before each command,
// so it must be idempotent). Element targets are CSS selectors or snapshot refs like "@e12".
if (!window.__mb) {
  (() => {
    const REF_ATTR = "data-mb-ref";
    let counter = 0;

    const INTERACTIVE_ROLES = new Set([
      "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
      "option", "combobox", "textbox", "searchbox", "slider", "spinbutton", "listbox", "treeitem",
    ]);
    const WRAPPER = {
      FORM: "form", NAV: "navigation", MAIN: "main", HEADER: "banner", FOOTER: "contentinfo", SECTION: "region",
      ARTICLE: "article", ASIDE: "complementary", UL: "list", OL: "list", LI: "listitem", TABLE: "table",
      TR: "row", FIELDSET: "group", DIALOG: "dialog",
    };
    const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "svg", "SVG"]);

    const clean = (s, max = 200) => {
      const t = String(s ?? "").replace(/\s+/g, " ").trim();
      return t.length > max ? t.slice(0, max - 1) + "…" : t;
    };

    function visible(el) {
      if (!(el instanceof Element)) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse" || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    function role(el) {
      const explicit = el.getAttribute("role");
      if (explicit) return explicit.split(/\s+/)[0];
      const tag = el.tagName;
      if (tag === "A") return el.hasAttribute("href") ? "link" : "";
      if (tag === "BUTTON" || tag === "SUMMARY") return "button";
      if (tag === "SELECT") return el.multiple ? "listbox" : "combobox";
      if (tag === "TEXTAREA") return "textbox";
      if (tag === "OPTION") return "option";
      if (tag === "IMG") return el.getAttribute("alt") === "" ? "" : "img";
      if (/^H[1-6]$/.test(tag)) return "heading";
      if (tag === "INPUT") {
        const t = (el.getAttribute("type") || "text").toLowerCase();
        if (t === "hidden") return "";
        if (["button", "submit", "reset", "image"].includes(t)) return "button";
        if (t === "checkbox") return "checkbox";
        if (t === "radio") return "radio";
        if (t === "range") return "slider";
        if (t === "number") return "spinbutton";
        if (t === "search") return "searchbox";
        return "textbox";
      }
      if (el.isContentEditable && el.getAttribute("contenteditable") !== null) return "textbox";
      return WRAPPER[tag] || "";
    }

    function interactive(el) {
      const r = role(el);
      if (INTERACTIVE_ROLES.has(r)) return true;
      if (el.isContentEditable && el.getAttribute("contenteditable") !== null) return true;
      if (el.hasAttribute("onclick")) return true;
      const ti = el.getAttribute("tabindex");
      return ti !== null && Number(ti) >= 0 && el !== document.body;
    }

    function labelText(el) {
      if (el.id) {
        const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (l) return l.innerText;
      }
      const wrap = el.closest("label");
      return wrap ? wrap.innerText : "";
    }

    function name(el) {
      const aria = el.getAttribute("aria-label");
      if (aria) return clean(aria);
      const by = el.getAttribute("aria-labelledby");
      if (by) {
        const t = by.split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ");
        if (t.trim()) return clean(t);
      }
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        const t = (el.getAttribute("type") || "").toLowerCase();
        if (["button", "submit", "reset"].includes(t)) return clean(el.value || t);
        if (t === "image") return clean(el.getAttribute("alt") || "");
        return clean(labelText(el) || el.getAttribute("placeholder") || el.getAttribute("title") || "");
      }
      if (tag === "IMG") return clean(el.getAttribute("alt") || el.getAttribute("title") || "");
      return clean(el.innerText || el.getAttribute("title") || "");
    }

    function assignRef(el) {
      let r = el.getAttribute(REF_ATTR);
      if (!r) {
        r = String(++counter);
        el.setAttribute(REF_ATTR, r);
      }
      return "@e" + r;
    }

    function resolve(target) {
      const m = /^@?e(\d+)$/.exec(String(target).trim());
      const el = m ? document.querySelector(`[${REF_ATTR}="${m[1]}"]`) : document.querySelector(target);
      if (!el) throw new Error(m ? `no element with ref ${target} (take a new snapshot)` : `no element matches ${target}`);
      return el;
    }

    function describe(el, ref) {
      const r = role(el) || el.tagName.toLowerCase();
      let line = `${r}${name(el) ? ` "${name(el)}"` : ""}`;
      if (ref) line += ` [${ref}]`;
      if (r === "heading") line += ` level=${el.tagName.slice(1)}`;
      if (r === "link") {
        const href = el.getAttribute("href");
        if (href) line += ` href=${href}`;
      }
      if (r === "textbox" || r === "searchbox" || r === "spinbutton" || r === "combobox") {
        if (el.value !== undefined && el.value !== "") line += ` value="${clean(el.value, 80)}"`;
      }
      if (r === "checkbox" || r === "radio" || r === "switch") line += el.checked || el.getAttribute("aria-checked") === "true" ? " checked" : "";
      if (el.disabled) line += " disabled";
      return line;
    }

    /** Agent-friendly tree: "- button "Sign in" [@e3]" lines, indented. */
    function snapshot(opts = {}) {
      const { interactive: onlyInteractive = false, compact = false, selector = null, maxDepth = Infinity } = opts;
      document.querySelectorAll(`[${REF_ATTR}]`).forEach((e) => e.removeAttribute(REF_ATTR));
      counter = 0;
      const root = selector ? resolve(selector) : document.body;
      const lines = [];
      const emit = (depth, text) => lines.push(`${"  ".repeat(depth)}- ${text}`);

      function walk(node, depth) {
        if (depth > maxDepth) return;
        for (const child of node.childNodes) {
          if (child.nodeType === Node.TEXT_NODE) {
            if (onlyInteractive) continue;
            const t = clean(child.textContent);
            if (t) emit(depth, `text "${t}"`);
            continue;
          }
          if (child.nodeType !== Node.ELEMENT_NODE || SKIP.has(child.tagName) || !visible(child)) continue;
          const r = role(child);
          if (interactive(child)) {
            emit(depth, describe(child, assignRef(child)));
            if (r === "combobox" || r === "listbox") continue; // options are noise
            continue; // its text is its name
          }
          if (r === "heading" || r === "img") {
            if (!onlyInteractive) emit(depth, describe(child, null));
            continue;
          }
          if (r && WRAPPER[child.tagName] !== undefined && !compact && !onlyInteractive) {
            const label = child.getAttribute("aria-label");
            emit(depth, r + (label ? ` "${clean(label)}"` : ""));
            walk(child, depth + 1);
            continue;
          }
          walk(child, depth); // a plain div/span: look through it
        }
      }
      walk(root, 0);
      return { text: lines.join("\n"), refs: counter };
    }

    /** find role|text|label|placeholder|alt|title|testid VALUE → matching elements (gets refs). */
    function find(by, value, opts = {}) {
      const v = String(value).toLowerCase();
      const has = (s) => String(s || "").toLowerCase().includes(v);
      const all = [...document.querySelectorAll("body *")].filter((el) => !SKIP.has(el.tagName) && visible(el));
      let hits;
      if (by === "role") hits = all.filter((el) => role(el) === value && (!opts.name || name(el).toLowerCase().includes(String(opts.name).toLowerCase())));
      else if (by === "text") hits = all.filter((el) => has(el.innerText) && ![...el.children].some((c) => visible(c) && has(c.innerText)));
      else if (by === "label") hits = all.filter((el) => ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) && (has(labelText(el)) || has(el.getAttribute("aria-label"))));
      else if (by === "placeholder") hits = all.filter((el) => has(el.getAttribute("placeholder")));
      else if (by === "alt") hits = all.filter((el) => has(el.getAttribute("alt")));
      else if (by === "title") hits = all.filter((el) => has(el.getAttribute("title")));
      else if (by === "testid") hits = all.filter((el) => el.getAttribute("data-testid") === value);
      else throw new Error(`unknown find type '${by}'`);
      if (opts.first) hits = hits.slice(0, 1);
      else if (opts.last) hits = hits.slice(-1);
      else if (opts.nth !== undefined && opts.nth !== null) hits = hits[opts.nth - 1] ? [hits[opts.nth - 1]] : [];
      return hits.map((el) => ({ ref: assignRef(el), line: describe(el, assignRef(el)) }));
    }

    /** Viewport point at the element's center (scrolled into view first), for real mouse events. */
    function center(target) {
      const el = resolve(target);
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) throw new Error(`element ${target} has no size (hidden?)`);
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }

    function setValue(el, value) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      setter ? setter.call(el, value) : (el.value = value); // native setter, so frameworks see the change
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }

    window.__mb = {
      resolve, snapshot, find, center, role, name, visible,
      fill(target, text) {
        const el = resolve(target);
        el.focus();
        if (el.isContentEditable) {
          el.textContent = text;
          el.dispatchEvent(new Event("input", { bubbles: true }));
        } else setValue(el, text);
        return true;
      },
      select(target, value) {
        const el = resolve(target);
        if (!(el instanceof HTMLSelectElement)) throw new Error(`${target} is not a <select>`);
        const opt = [...el.options].find((o) => o.value === value) || [...el.options].find((o) => o.text.trim() === value);
        if (!opt) throw new Error(`no option '${value}' in ${target}`);
        setValue(el, opt.value);
        return opt.value;
      },
      focus(target) {
        resolve(target).focus();
        return true;
      },
      get(what, target, opts = {}) {
        if (what === "title") return document.title;
        if (what === "url") return location.href;
        if (what === "count") {
          if (/^@?e\d+$/.test(String(target))) return document.querySelectorAll(`[${REF_ATTR}="${String(target).replace(/^@?e/, "")}"]`).length;
          return document.querySelectorAll(target).length;
        }
        const el = resolve(target);
        if (what === "text") return el.innerText;
        if (what === "html") return el.outerHTML;
        if (what === "value") return el.value ?? "";
        if (what === "attr") {
          if (!opts.attr) throw new Error("get attr needs --attr NAME");
          return el.getAttribute(opts.attr);
        }
        if (what === "box") {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }
        if (what === "styles") {
          const st = getComputedStyle(el);
          if (opts.property) return st.getPropertyValue(opts.property);
          const out = {};
          for (const p of ["display", "visibility", "color", "background-color", "font-size", "width", "height", "position"]) out[p] = st.getPropertyValue(p);
          return out;
        }
        throw new Error(`unknown get '${what}'`);
      },
      is(what, target) {
        const el = resolve(target);
        if (what === "visible") return visible(el);
        if (what === "enabled") return !el.disabled && el.getAttribute("aria-disabled") !== "true";
        if (what === "checked") return !!el.checked || el.getAttribute("aria-checked") === "true";
        throw new Error(`unknown is '${what}'`);
      },
      checked(target) {
        const el = resolve(target);
        return !!el.checked || el.getAttribute("aria-checked") === "true";
      },
      scroll(dx, dy, selector) {
        const el = selector ? resolve(selector) : null;
        (el || window).scrollBy({ left: dx || 0, top: dy || 0, behavior: "instant" });
        return { x: el ? el.scrollLeft : scrollX, y: el ? el.scrollTop : scrollY };
      },
      scrollIntoView(target) {
        resolve(target).scrollIntoView({ block: "center", behavior: "instant" });
        return true;
      },
      highlight(target) {
        const el = resolve(target);
        const prev = el.style.outline;
        el.style.outline = "2px solid #4a9eff";
        setTimeout(() => (el.style.outline = prev), 2000);
        return true;
      },
    };
  })();
}
