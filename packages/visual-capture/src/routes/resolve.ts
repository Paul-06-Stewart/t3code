import * as NodeModule from "node:module";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type * as TS from "typescript";

export interface ResolvedRoutes {
  readonly routes: ReadonlyArray<string>;
  readonly dynamicSkipped: ReadonlyArray<string>;
}

const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs"];
const APP_DIRS = ["src/app", "app"];

interface PathAlias {
  readonly prefix: string;
  readonly suffix: string;
  readonly wildcard: boolean;
  readonly targets: ReadonlyArray<string>;
}

function loadTypescript(root: string): typeof TS {
  const require = NodeModule.createRequire(NodePath.join(root, "package.json"));
  return require("typescript") as typeof TS;
}

function readAliases(ts: typeof TS, root: string): { aliases: PathAlias[]; baseDir: string } {
  const file = NodePath.join(root, "tsconfig.json");
  if (!NodeFS.existsSync(file)) return { aliases: [], baseDir: root };
  const parsed = ts.readConfigFile(file, ts.sys.readFile);
  const options = (parsed.config?.compilerOptions ?? {}) as {
    baseUrl?: string;
    paths?: Record<string, string[]>;
  };
  const baseDir = NodePath.resolve(root, options.baseUrl ?? ".");
  const aliases: PathAlias[] = Object.entries(options.paths ?? {}).map(([pattern, targets]) => {
    const star = pattern.indexOf("*");
    return star < 0
      ? { prefix: pattern, suffix: "", wildcard: false, targets }
      : {
          prefix: pattern.slice(0, star),
          suffix: pattern.slice(star + 1),
          wildcard: true,
          targets,
        };
  });
  return { aliases, baseDir };
}

function isFile(candidate: string): boolean {
  try {
    return NodeFS.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function resolveFile(candidate: string): string | null {
  if (isFile(candidate)) return candidate;
  const bare = candidate.replace(/\.(m|c)?jsx?$/, "");
  for (const base of bare === candidate ? [candidate] : [candidate, bare]) {
    for (const ext of EXTENSIONS) if (isFile(base + ext)) return base + ext;
  }
  for (const ext of EXTENSIONS)
    if (isFile(NodePath.join(candidate, `index${ext}`)))
      return NodePath.join(candidate, `index${ext}`);
  return null;
}

/** Route paths whose static import graph reaches one of `changedFiles` (repo-relative), at the checkout in `root`. */
export function resolveRoutes(root: string, changedFiles: ReadonlyArray<string>): ResolvedRoutes {
  const realRoot = NodeFS.realpathSync.native(root);
  const ts = loadTypescript(realRoot);
  const { aliases, baseDir } = readAliases(ts, realRoot);
  const changed = new Set(changedFiles.map((file) => NodePath.join(realRoot, file)));

  const appDir = APP_DIRS.map((dir) => NodePath.join(realRoot, dir)).find((dir) =>
    NodeFS.existsSync(dir),
  );
  if (!appDir) return { routes: [], dynamicSkipped: [] };

  const importCache = new Map<string, string[]>();
  const resolveSpecifier = (from: string, specifier: string): string | null => {
    if (specifier.startsWith("."))
      return resolveFile(NodePath.resolve(NodePath.dirname(from), specifier));
    for (const alias of aliases) {
      if (alias.wildcard) {
        if (!specifier.startsWith(alias.prefix) || !specifier.endsWith(alias.suffix)) continue;
        const middle = specifier.slice(alias.prefix.length, specifier.length - alias.suffix.length);
        for (const target of alias.targets) {
          const hit = resolveFile(NodePath.resolve(baseDir, target.replace("*", middle)));
          if (hit) return hit;
        }
      } else if (specifier === alias.prefix) {
        for (const target of alias.targets) {
          const hit = resolveFile(NodePath.resolve(baseDir, target));
          if (hit) return hit;
        }
      }
    }
    return null;
  };

  const importsOf = (file: string): string[] => {
    const cached = importCache.get(file);
    if (cached) return cached;
    const specifiers: string[] = [];
    if (/\.(tsx?|jsx?|mjs|cjs)$/.test(file)) {
      const sf = ts.createSourceFile(
        file,
        NodeFS.readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (node: TS.Node): void => {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specifiers.push(node.moduleSpecifier.text);
        } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
          const [arg] = node.arguments;
          const dynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
          if (dynamicImport && arg && ts.isStringLiteralLike(arg)) specifiers.push(arg.text);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    const resolved: string[] = [];
    for (const specifier of specifiers) {
      const hit = resolveSpecifier(file, specifier);
      if (hit && !hit.includes(`${NodePath.sep}node_modules${NodePath.sep}`)) resolved.push(hit);
    }
    importCache.set(file, resolved);
    return resolved;
  };

  const reaches = (entries: ReadonlyArray<string>): boolean => {
    const seen = new Set<string>();
    const stack = [...entries];
    while (stack.length > 0) {
      const file = stack.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      if (changed.has(file)) return true;
      stack.push(...importsOf(file));
    }
    return false;
  };

  const pages: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const full = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/^page\.(tsx|jsx|ts|js)$/.test(entry.name)) pages.push(full);
    }
  };
  walk(appDir);

  const routes: string[] = [];
  const dynamicSkipped: string[] = [];
  for (const page of pages.toSorted()) {
    const segments = NodePath.relative(appDir, NodePath.dirname(page))
      .split(NodePath.sep)
      .filter(Boolean);
    const entries = [page];
    for (let depth = 0; depth <= segments.length; depth++) {
      const dir = NodePath.join(appDir, ...segments.slice(0, depth));
      for (const name of NodeFS.readdirSync(dir))
        if (/^(layout|template)\.(tsx|jsx|ts|js)$/.test(name))
          entries.push(NodePath.join(dir, name));
    }
    if (!reaches(entries)) continue;
    const urlSegments = segments.filter(
      (segment) => !/^\(.*\)$/.test(segment) && !segment.startsWith("@"),
    );
    const route = `/${urlSegments.join("/")}`;
    if (urlSegments.some((segment) => segment.startsWith("["))) dynamicSkipped.push(route);
    else routes.push(route);
  }
  return { routes, dynamicSkipped };
}

/** Accepts one route per line or comma-separated, like the spike's routes-300.txt. */
export function parseRoutesFile(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((route) => route.trim())
    .filter((route) => route.startsWith("/"));
}
