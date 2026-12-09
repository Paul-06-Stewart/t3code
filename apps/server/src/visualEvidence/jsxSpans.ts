const HIDDEN_ATTRIBUTE =
  /^(?:\.\.\.|data-[\w-]*|key|ref|className|class|style|id|tabIndex|role|lang|dir|href|rel|target|htmlFor|on[A-Z][\w]*|aria-(?!label$)[\w-]+)$/;
const NAME_CHAR = /[\w$.:-]/;
const BEFORE_EXPRESSION = /[\w$)\]]/;

export const blankComments = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .replace(
      /(^|\s)(\/\/.*)$/gm,
      (_match, lead: string, comment: string) => `${lead}${" ".repeat(comment.length)}`,
    );

export const lineStarts = (text: string): ReadonlyArray<number> => {
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  return starts;
};

const skipString = (text: string, at: number): number => {
  const quote = text[at]!;
  let i = at + 1;
  while (i < text.length) {
    const char = text[i]!;
    if (char === "\\") i += 2;
    else if (char === quote) return i + 1;
    else if (char === "\n" && quote !== "`") return i;
    else i++;
  }
  return i;
};

const skipBraces = (text: string, at: number): number => {
  let depth = 0;
  let i = at;
  while (i < text.length) {
    const char = text[i]!;
    if (char === '"' || char === "'" || char === "`") {
      i = skipString(text, i);
      continue;
    }
    if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return i + 1;
    i++;
  }
  return i;
};

interface OpenTag {
  readonly end: number;
  readonly selfClosing: boolean;
  readonly attribute: string | null | undefined;
}

const readOpenTag = (text: string, at: number, target: number): OpenTag => {
  let i = at + 1;
  while (i < text.length && NAME_CHAR.test(text[i]!)) i++;
  let attribute: string | null | undefined;
  while (i < text.length) {
    const char = text[i]!;
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (char === ">" || (char === "/" && text[i + 1] === ">")) {
      const end = char === ">" ? i + 1 : i + 2;
      if (attribute === undefined && at <= target && target < end) attribute = null;
      return { end, selfClosing: char === "/", attribute };
    }
    if (char === "{") {
      const end = skipBraces(text, i);
      if (i <= target && target < end) attribute = "...";
      i = end;
      continue;
    }
    const nameStart = i;
    while (i < text.length && /[^\s=>/{]/.test(text[i]!)) i++;
    const name = text.slice(nameStart, i);
    if (i === nameStart) i++;
    while (i < text.length && /\s/.test(text[i]!)) i++;
    if (text[i] !== "=") continue;
    i++;
    while (i < text.length && /\s/.test(text[i]!)) i++;
    const valueStart = i;
    const quote = text[i];
    i =
      quote === "{"
        ? skipBraces(text, i)
        : quote === '"' || quote === "'"
          ? skipString(text, i)
          : i;
    if (valueStart <= target && target < i) attribute = name;
  }
  return { end: i, selfClosing: true, attribute };
};

const opensElement = (text: string, at: number): boolean => {
  const next = text[at + 1] ?? "";
  if (!/[A-Za-z>]/.test(next)) return false;
  let before = at - 1;
  while (before >= 0 && /\s/.test(text[before]!)) before--;
  return before < 0 || !BEFORE_EXPRESSION.test(text[before]!);
};

export const renderedBy = (text: string, start: number, target: number): boolean => {
  if (text[start] !== "<" || target < start) return false;
  const root = readOpenTag(text, start, target);
  if (target < root.end)
    return typeof root.attribute === "string" && !HIDDEN_ATTRIBUTE.test(root.attribute);
  if (root.selfClosing) return false;
  const frames: Array<"children" | "expression"> = ["children"];
  let elements = 1;
  let i = root.end;
  while (i < text.length) {
    if (i >= target) return elements === 1;
    const char = text[i]!;
    const frame = frames.at(-1);
    if (frame === "expression") {
      if (char === "}") frames.pop();
      else if (char === "{") frames.push("expression");
      else if (char === '"' || char === "'" || char === "`") {
        i = skipString(text, i);
        continue;
      }
    }
    if (char === "<" && text[i + 1] === "/" && frame === "children") {
      frames.pop();
      if (--elements === 0) return false;
      i = text.indexOf(">", i) + 1 || text.length;
      continue;
    }
    if (char === "<" && (frame === "children" || opensElement(text, i))) {
      const tag = readOpenTag(text, i, target);
      if (tag.attribute !== undefined) return false;
      if (!tag.selfClosing) {
        frames.push("children");
        elements++;
      }
      i = tag.end;
      continue;
    }
    if (char === "{" && frame === "children") frames.push("expression");
    i++;
  }
  return false;
};
