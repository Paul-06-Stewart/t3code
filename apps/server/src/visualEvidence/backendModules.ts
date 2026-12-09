import type { BackendEntry } from "@t3tools/contracts";

export const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE =
  /(?:^|\/)(?:e2e|tests?|__tests__|__mocks__|test-support|fixtures)\/|\.(?:test|spec|stories)\.[cm]?[jt]sx?$/;
const RESOLVE_SUFFIXES = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
  "/index.jsx",
];
const ID = "[A-Za-z_$][\\w$]*";
const DECLARATION_HEAD = new RegExp(
  `^(export\\s+)?(default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|interface|type|enum)\\s+(${ID})`,
);
const EXPORT_DEFAULT = /^export\s+default\s+/;
const EXPORT_LIST = /^export\s+(?:type\s+)?\{([^}]*)\}\s*(?:from\s+["']([^"']+)["'])?/;
const EXPORT_ALL = /^export\s+\*\s+(?:as\s+([A-Za-z_$][\w$]*)\s+)?from\s+["']([^"']+)["']/;
const IMPORT_STATEMENT = /^import\s+(type\s+)?([\s\S]*?)\s*from\s+["']([^"']+)["']/;
const SIDE_EFFECT_IMPORT = /^import\s+["']([^"']+)["']/;
const DYNAMIC_IMPORT = /\b(?:import|require)\s*\(\s*["']([^"'\n]+)["']\s*\)/g;
const TOP_LEVEL_START =
  /^(?:export|import|const|let|var|function|async|class|interface|type|enum|declare|abstract)\b/;

export const isTestFile = (file: string) => TEST_FILE.test(file);

export interface PathAlias {
  readonly prefix: string;
  readonly targets: ReadonlyArray<string>;
}

/** Reads `compilerOptions.paths` and `baseUrl` from a tsconfig; comments and trailing commas are tolerated. */
export const parseTsconfigAliases = (text: string | null): ReadonlyArray<PathAlias> => {
  if (text === null) return [];
  const stripped = text
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_match, quoted) => quoted ?? "")
    .replace(/,\s*([}\]])/g, "$1");
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || !("compilerOptions" in parsed)) return [];
  const options = parsed.compilerOptions;
  if (typeof options !== "object" || options === null) return [];
  const baseUrl =
    "baseUrl" in options && typeof options.baseUrl === "string" ? options.baseUrl : "";
  const paths = "paths" in options ? options.paths : null;
  if (typeof paths !== "object" || paths === null) return [];
  const aliases: PathAlias[] = [];
  for (const [pattern, raw] of Object.entries(paths)) {
    if (!Array.isArray(raw)) continue;
    const targets = raw
      .filter((target): target is string => typeof target === "string")
      .map((target) => joinPath(joinPath("", baseUrl), target.replace(/\*$/, "")));
    aliases.push({ prefix: pattern.replace(/\*$/, ""), targets });
  }
  return aliases.toSorted((a, b) => b.prefix.length - a.prefix.length);
};

const joinPath = (dir: string, rel: string): string => {
  const parts = dir.split("/").filter((part) => part !== "");
  for (const part of rel.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
};

const dirname = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf("/")));

const resolveCandidate = (base: string, files: ReadonlySet<string>): string | null => {
  const stem = base.replace(/\.(?:[cm]?js|jsx)$/, "");
  for (const suffix of RESOLVE_SUFFIXES) {
    if (files.has(base + suffix)) return base + suffix;
    if (stem !== base && files.has(stem + suffix)) return stem + suffix;
  }
  return null;
};

export const resolveSpecifier = (
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
  aliases: ReadonlyArray<PathAlias>,
): string | null => {
  if (specifier.startsWith(".")) {
    return resolveCandidate(joinPath(dirname(from), specifier), files);
  }
  for (const alias of aliases) {
    if (!specifier.startsWith(alias.prefix)) continue;
    const rest = specifier.slice(alias.prefix.length);
    for (const target of alias.targets) {
      const hit = resolveCandidate(joinPath(target, rest), files);
      if (hit !== null) return hit;
    }
  }
  return null;
};

/** A top-level statement and the lines it spans, 1-based and inclusive. */
export interface Declaration {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * How one module uses another. `names` maps an imported export to its local binding; `*` stands for a
 * dynamic import, whose local is the specifier text itself.
 */
export interface ModuleImport {
  readonly specifier: string;
  readonly names: ReadonlyArray<{ readonly imported: string; readonly local: string }>;
  readonly namespace: string | null;
  readonly reexportAll: boolean;
  readonly reexports: ReadonlyArray<{ readonly imported: string; readonly exported: string }>;
}

export interface ModuleInfo {
  readonly declarations: ReadonlyArray<Declaration>;
  readonly imports: ReadonlyArray<ModuleImport>;
  /** Exported name to the local declaration that provides it. */
  readonly exports: ReadonlyMap<string, string>;
}

const splitNames = (list: string) =>
  list
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith("type "))
    .map((part) => {
      const [left, right] = part.split(/\s+as\s+/);
      return { left: (left ?? "").trim(), right: (right ?? left ?? "").trim() };
    })
    .filter((pair) => pair.left !== "" && pair.right !== "");

const parseImportClause = (clause: string) => {
  const names: Array<{ imported: string; local: string }> = [];
  let namespace: string | null = null;
  const braces = /\{([^}]*)\}/.exec(clause);
  if (braces !== null) {
    for (const pair of splitNames(braces[1] ?? ""))
      names.push({ imported: pair.left, local: pair.right });
  }
  const outside = clause.replace(/\{[^}]*\}/, "").trim();
  const star = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(outside);
  if (star !== null) namespace = star[1] ?? null;
  const fallback = /^([A-Za-z_$][\w$]*)/.exec(outside.replace(/,$/, "").trim());
  if (fallback !== null && fallback[1] !== undefined && star?.index !== 0) {
    names.push({ imported: "default", local: fallback[1] });
  }
  return { names, namespace };
};

/** Splits a formatted module into top-level statements, assuming each starts at column 0. */
export const parseModule = (source: string): ModuleInfo => {
  const lines = source.split("\n");
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (TOP_LEVEL_START.test(lines[i] ?? "")) starts.push(i);
  }
  const declarations: Declaration[] = [];
  const imports: ModuleImport[] = [];
  const exports = new Map<string, string>();
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k]!;
    const to = (starts[k + 1] ?? lines.length) - 1;
    const text = lines.slice(from, to + 1).join("\n");
    const statement = text.trimEnd();
    const importMatch = IMPORT_STATEMENT.exec(statement);
    if (importMatch !== null) {
      if (importMatch[1] === undefined) {
        const clause = parseImportClause(importMatch[2] ?? "");
        imports.push({
          specifier: importMatch[3] ?? "",
          ...clause,
          reexportAll: false,
          reexports: [],
        });
      }
      continue;
    }
    const sideEffect = SIDE_EFFECT_IMPORT.exec(statement);
    if (sideEffect !== null) continue;
    const all = EXPORT_ALL.exec(statement);
    if (all !== null) {
      imports.push({
        specifier: all[2] ?? "",
        names: [],
        namespace: null,
        reexportAll: all[1] === undefined,
        reexports: all[1] === undefined ? [] : [{ imported: "*", exported: all[1] }],
      });
      continue;
    }
    const list = EXPORT_LIST.exec(statement);
    if (list !== null) {
      const pairs = splitNames(list[1] ?? "");
      if (list[2] !== undefined) {
        imports.push({
          specifier: list[2],
          names: [],
          namespace: null,
          reexportAll: false,
          reexports: pairs.map((pair) => ({ imported: pair.left, exported: pair.right })),
        });
      } else {
        for (const pair of pairs) exports.set(pair.right, pair.left);
      }
      continue;
    }
    const head = DECLARATION_HEAD.exec(statement);
    const name = head?.[3] ?? (EXPORT_DEFAULT.test(statement) ? "default" : null);
    if (name === null) continue;
    declarations.push({ name, start: from + 1, end: to + 1, text });
    if (head?.[1] !== undefined && head[2] !== undefined) exports.set("default", name);
    else if (head?.[1] !== undefined) exports.set(name, name);
    else if (name === "default") exports.set("default", "default");
    for (const match of text.matchAll(DYNAMIC_IMPORT)) {
      const specifier = match[1] ?? "";
      imports.push({
        specifier,
        names: [{ imported: "*", local: specifier }],
        namespace: null,
        reexportAll: false,
        reexports: [],
      });
    }
  }
  return { declarations, imports, exports };
};

/** References to `name` as a whole word, or anywhere for a non-identifier such as a path. */
export const mentions = (text: string, name: string): boolean => {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return text.includes(name);
  let from = 0;
  for (;;) {
    const at = text.indexOf(name, from);
    if (at < 0) return false;
    const before = text[at - 1] ?? " ";
    const after = text[at + name.length] ?? " ";
    if (!/[\w$]/.test(before) && !/[\w$]/.test(after)) return true;
    from = at + name.length;
  }
};

const APP_DIR = /^(?:.*\/)?(?:src\/)?app\//;
const PAGES_DIR = /^(?:.*\/)?(?:src\/)?pages\//;

/** The served route of a Next.js app or pages router file, or null for every other file. */
export const entryOf = (file: string): BackendEntry | null => {
  const app = APP_DIR.exec(file);
  if (app !== null) {
    const rest = file.slice(app[0].length);
    const leaf = /(?:^|\/)(page|layout|template|default|route)\.[cm]?[jt]sx?$/.exec(rest);
    if (leaf === null) return null;
    const segments = rest.slice(0, leaf.index).split("/").filter(Boolean);
    if (segments.some((segment) => segment.startsWith("_"))) return null;
    const route = `/${segments
      .filter((segment) => !/^\(.*\)$/.test(segment) && !segment.startsWith("@"))
      .join("/")}`;
    const kind = leaf[1] === "route" ? "route-handler" : leaf[1] === "page" ? "page" : "layout";
    return { kind, file, route };
  }
  const pages = PAGES_DIR.exec(file);
  if (pages !== null) {
    const rest = file.slice(pages[0].length).replace(/\.[cm]?[jt]sx?$/, "");
    if (rest.split("/").some((segment) => segment.startsWith("_"))) return null;
    const route = `/${rest.replace(/(?:^|\/)index$/, "")}`.replace(/\/$/, "") || "/";
    return { kind: rest.startsWith("api/") ? "route-handler" : "page", file, route };
  }
  return null;
};

/** Matches a concrete path against a route with `[param]`, `[...rest]` and `[[...optional]]` segments. */
export const routeMatches = (route: string, path: string, prefix: boolean): boolean => {
  const want = route.split("/").filter(Boolean);
  const have = (path.split(/[?#]/)[0] ?? "").split("/").filter(Boolean);
  for (let i = 0; i < want.length; i++) {
    const segment = want[i]!;
    if (segment.startsWith("[[...")) return true;
    if (segment.startsWith("[...")) return have.length > i;
    if (i >= have.length) return false;
    if (segment.startsWith("[")) continue;
    if (segment !== have[i]) return false;
  }
  return prefix || have.length === want.length;
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A pattern for string literals that request a route handler: dynamic segments match `${...}` or a
 * concrete value. Catch-all routes return null, since any path under them would match.
 */
export const endpointPattern = (route: string): RegExp | null => {
  const segments = route.split("/").filter(Boolean);
  if (segments.length < 2 || segments.some((segment) => segment.startsWith("[..."))) return null;
  if (segments.some((segment) => segment.startsWith("[["))) return null;
  const body = segments
    .map((segment) =>
      segment.startsWith("[") ? "(?:\\$\\{[^}]*\\}|[^/\"'`?#\\s]+)" : escapeRegExp(segment),
    )
    .join("/");
  return new RegExp(`(?:["'\`]|\\})/${body}(?:["'\`?#]|\\$\\{)`);
};
