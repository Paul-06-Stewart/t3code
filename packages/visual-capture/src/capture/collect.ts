export interface RawElement {
  readonly index: number;
  readonly src: string | null;
  readonly call: string | null;
  readonly tag: string;
  readonly role: string | null;
  readonly name: string | null;
  readonly testId: string | null;
  readonly rect: { x: number; y: number; w: number; h: number };
  readonly text: string;
  readonly style: string;
  readonly classes: string[];
  readonly dataKeys: string[];
}

export interface RawPage {
  readonly elements: RawElement[];
  readonly fixedRects: Array<{ x: number; y: number; w: number; h: number }>;
}

/** Runs inside the page. Must not reference anything outside its own body. */
export function collectInPage(): RawPage {
  const PROPS = [
    "color",
    "background-color",
    "font-size",
    "font-weight",
    "border",
    "border-radius",
    "padding",
    "margin",
    "opacity",
    "display",
    "box-shadow",
    "width",
    "height",
  ];
  const IMPLICIT: Record<string, string> = {
    a: "link",
    button: "button",
    select: "combobox",
    textarea: "textbox",
    img: "img",
    nav: "navigation",
    main: "main",
    ul: "list",
    ol: "list",
    li: "listitem",
    table: "table",
    header: "banner",
    footer: "contentinfo",
    dialog: "dialog",
    h1: "heading",
    h2: "heading",
    h3: "heading",
    h4: "heading",
    h5: "heading",
    h6: "heading",
  };
  const INPUT_ROLES: Record<string, string> = {
    checkbox: "checkbox",
    radio: "radio",
    button: "button",
    submit: "button",
    range: "slider",
  };
  const roleOf = (el: Element): string | null => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a" && !el.hasAttribute("href")) return null;
    if (tag === "input") return INPUT_ROLES[(el as HTMLInputElement).type] ?? "textbox";
    return IMPLICIT[tag] ?? null;
  };
  const clip = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 80);
  const nameOf = (el: Element): string | null => {
    const label = el.getAttribute("aria-label");
    if (label) return clip(label);
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const text = by
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      if (clip(text)) return clip(text);
    }
    const alt =
      el.getAttribute("alt") ?? el.getAttribute("placeholder") ?? el.getAttribute("title");
    if (alt) return clip(alt);
    const text = clip(el.textContent ?? "");
    return text || null;
  };
  const rectOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.x + scrollX),
      y: Math.round(r.y + scrollY),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  };

  const elements: RawElement[] = [];
  for (const el of document.querySelectorAll("[data-vd-src],[data-vd-call]")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    let own = "";
    for (const node of el.childNodes) if (node.nodeType === 3) own += node.textContent;
    const index = elements.length;
    el.setAttribute("data-vd-eid", String(index));
    elements.push({
      index,
      src: el.getAttribute("data-vd-src"),
      call: el.getAttribute("data-vd-call"),
      tag: el.tagName.toLowerCase(),
      role: roleOf(el),
      name: nameOf(el),
      testId: el.getAttribute("data-testid") ?? el.getAttribute("data-test-id"),
      rect: rectOf(el),
      text: (own.trim() || (el.textContent ?? "").trim()).slice(0, 200),
      style: PROPS.map((p) => cs.getPropertyValue(p)).join("|"),
      classes: [...el.classList],
      dataKeys: Object.keys((el as HTMLElement).dataset ?? {}).filter(
        (k) => k !== "vdSrc" && k !== "vdCall" && k !== "vdEid",
      ),
    });
  }
  const fixedRects: RawPage["fixedRects"] = [];
  for (const el of document.querySelectorAll("body *")) {
    if (getComputedStyle(el).position !== "fixed") continue;
    const rect = rectOf(el);
    if (rect.w > 0 && rect.h > 0) fixedRects.push(rect);
  }
  return { elements, fixedRects };
}
