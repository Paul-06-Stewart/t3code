import type {
  BackendEntry,
  BackendImpact,
  BackendImpactSurface,
  BackendUnlinkedReason,
  CapturedRequest,
  ElementId,
  ElementRecord,
  JourneyId,
  StepId,
} from "@t3tools/contracts";

import {
  CODE_FILE,
  endpointPattern,
  entryOf,
  isTestFile,
  mentions,
  parseModule,
  resolveSpecifier,
  routeMatches,
  type Declaration,
  type ModuleImport,
  type ModuleInfo,
  type PathAlias,
} from "./backendModules.ts";
import type { ChangeBlock, LineRange } from "./visualDiffCore.ts";

const MEMBER_KEY = /^\s*["']?([A-Za-z_$][\w$]*)["']?\??\s*:/;
const MEMBER_CONTINUATION = /^(?:["'`]|[}\])]+[,;]?$|\/\/)/;
const STRING_LITERAL = /"([^"\\\n]{6,120})"|'([^'\\\n]{6,120})'|`([^`\\\n$]{6,120})`/g;
const COLLECTING_TAGS = new Set(["input", "textarea", "select", "form", "option"]);
const COLLECTING_ROLES = new Set([
  "textbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "searchbox",
  "listbox",
]);
const MAX_MEMBERS = 8;
const MAX_LITERALS = 12;
const MAX_SURFACES_PER_SCREEN = 3;
const MAX_CHAIN = 8;
const MAX_ENTRIES = 12;
const HUB_IMPORTERS = 20;
const TEXT_TIER_DISTANCE = 1;
const TEXT_SHARE = 0.8;
const DIRECT_PAGE_DISTANCE = 1;
const BOUNDARY_STEM =
  /(?:^|[-_.])(?:layout|shell|providers?|loading|template|context|error|not-found)$/i;
const SINK_WORDS = new Set([
  "email",
  "emails",
  "mail",
  "mailer",
  "sms",
  "notify",
  "notification",
  "notifications",
  "enqueue",
  "log",
  "logger",
  "audit",
  "telemetry",
  "webhook",
]);

/**
 * Layouts, shells, providers and loading boundaries wrap every screen below them, so reaching one says
 * nothing about which screen shows the change. The walk records them but never continues past them.
 */
export const isBoundary = (file: string): boolean => {
  if (entryOf(file)?.kind === "layout") return true;
  const stem = (file.split("/").at(-1) ?? file).replace(/\.[cm]?[jt]sx?$/, "");
  return BOUNDARY_STEM.test(stem);
};

/** Every module at one commit, with edges from a module to the modules that use it. */
export interface Program {
  readonly modules: ReadonlyMap<string, ModuleInfo>;
  readonly importers: ReadonlyMap<
    string,
    ReadonlyArray<{ readonly importer: string; readonly binding: ModuleImport }>
  >;
  /** Route handler file to the modules whose string literals request its path. */
  readonly callers: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly patterns: ReadonlyMap<string, RegExp>;
  /** Exports used by so many modules that a change in them says nothing about any one screen. */
  readonly hubs: ReadonlySet<string>;
}

const withoutComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

const hubKey = (file: string, name: string) => `${file}\u0000${name}`;

export const buildProgram = (input: {
  readonly sources: ReadonlyMap<string, string>;
  readonly files: ReadonlyArray<string>;
  readonly aliases: ReadonlyArray<PathAlias>;
}): Program => {
  const files = new Set(input.files);
  const modules = new Map<string, ModuleInfo>();
  const importers = new Map<string, Array<{ importer: string; binding: ModuleImport }>>();
  const usage = new Map<string, number>();
  for (const [file, source] of input.sources) {
    const info = parseModule(source);
    modules.set(file, info);
    for (const binding of info.imports) {
      const target = resolveSpecifier(file, binding.specifier, files, input.aliases);
      if (target === null || target === file) continue;
      const list = importers.get(target) ?? [];
      list.push({ importer: file, binding });
      importers.set(target, list);
      if (isTestFile(file)) continue;
      for (const pair of binding.names) {
        const key = hubKey(target, pair.imported);
        usage.set(key, (usage.get(key) ?? 0) + 1);
      }
    }
  }
  const patterns = new Map<string, RegExp>();
  const callers = new Map<string, string[]>();
  for (const file of input.sources.keys()) {
    const entry = entryOf(file);
    const pattern = entry?.kind === "route-handler" ? endpointPattern(entry.route) : null;
    if (pattern === null || entry === null) continue;
    patterns.set(file, pattern);
    const first = `/${entry.route.split("/").filter(Boolean)[0] ?? ""}/`;
    for (const [caller, source] of input.sources) {
      if (caller === file || isTestFile(caller) || !source.includes(first)) continue;
      if (pattern.test(source)) callers.set(file, [...(callers.get(file) ?? []), caller]);
    }
  }
  const hubs = new Set([...usage].filter(([, count]) => count > HUB_IMPORTERS).map(([key]) => key));
  return { modules, importers, callers, patterns, hubs };
};

interface FileReach {
  readonly locals: Set<string>;
  /** Declarations that only mention a requested path; other code in the file does not inherit them. */
  readonly sealed: Set<string>;
  readonly exported: Set<string>;
  readonly passthrough: Set<string>;
  readonly distance: number;
  readonly previous: string | null;
}

type Reach = ReadonlyMap<string, FileReach>;

interface Seed {
  readonly file: string;
  readonly locals: ReadonlyArray<string>;
  readonly members: ReadonlyArray<string>;
}

const closeOver = (info: ModuleInfo, locals: Set<string>, sealed: ReadonlySet<string>) => {
  let grew = true;
  while (grew) {
    grew = false;
    for (const declaration of info.declarations) {
      if (locals.has(declaration.name)) continue;
      for (const local of locals) {
        if (sealed.has(local)) continue;
        if (mentions(declaration.text, local)) {
          locals.add(declaration.name);
          grew = true;
          break;
        }
      }
    }
  }
};

const exportedOf = (info: ModuleInfo, reach: FileReach) => {
  const out = new Set(reach.passthrough);
  for (const [exported, local] of info.exports) if (reach.locals.has(local)) out.add(exported);
  return out;
};

/** Follows changed declarations through the modules that use them, one declaration at a time. */
const propagate = (program: Program, seed: Seed): Reach => {
  const reach = new Map<string, FileReach>();
  const queue: string[] = [];
  const affect = (
    file: string,
    locals: Iterable<string>,
    passthrough: Iterable<string>,
    distance: number,
    previous: string | null,
    sealed = false,
  ) => {
    const info = program.modules.get(file);
    if (info === undefined) return;
    let state = reach.get(file);
    const before = state?.exported.size ?? -1;
    if (state === undefined) {
      state = {
        locals: new Set(),
        sealed: new Set(),
        exported: new Set(),
        passthrough: new Set(),
        distance,
        previous,
      };
    }
    for (const local of locals) {
      if (sealed && !state.locals.has(local)) state.sealed.add(local);
      if (!sealed) state.sealed.delete(local);
      state.locals.add(local);
    }
    for (const name of passthrough) state.passthrough.add(name);
    if (state.locals.size === 0 && state.passthrough.size === 0) return;
    reach.set(file, state);
    closeOver(info, state.locals, state.sealed);
    for (const name of exportedOf(info, state)) state.exported.add(name);
    if (state.exported.size > before && (file === seed.file || !isBoundary(file))) queue.push(file);
  };

  const step = (file: string, members: ReadonlyArray<string>) => {
    const state = reach.get(file)!;
    const exported = new Set(
      [...state.exported].filter(
        (name) => file === seed.file || !program.hubs.has(hubKey(file, name)),
      ),
    );
    const hits: Array<{
      importer: string;
      locals: string[];
      passthrough: string[];
      sealed: boolean;
    }> = [];
    for (const { importer, binding } of program.importers.get(file) ?? []) {
      if (isTestFile(importer)) continue;
      const info = program.modules.get(importer);
      if (info === undefined) continue;
      const passthrough: string[] = [];
      if (binding.reexportAll)
        for (const name of exported) if (name !== "default") passthrough.push(name);
      for (const pair of binding.reexports) {
        if (pair.imported === "*" ? exported.size > 0 : exported.has(pair.imported)) {
          passthrough.push(pair.exported);
        }
      }
      const bound = binding.names
        .filter((pair) => (pair.imported === "*" ? exported.size > 0 : exported.has(pair.imported)))
        .map((pair) => pair.local);
      const namespace = binding.namespace;
      const direct = info.declarations.filter(
        (declaration) =>
          (bound.some((local) => mentions(declaration.text, local)) ||
            (namespace !== null &&
              [...exported].some((name) => declaration.text.includes(`${namespace}.${name}`)))) &&
          (members.length === 0 ||
            members.some((member) => mentions(withoutComments(declaration.text), member))),
      );
      if (direct.length > 0 || passthrough.length > 0) {
        hits.push({ importer, locals: direct.map((d) => d.name), passthrough, sealed: false });
      }
    }
    const pattern = program.patterns.get(file);
    if (pattern !== undefined && exported.size > 0) {
      for (const caller of program.callers.get(file) ?? []) {
        const info = program.modules.get(caller);
        const direct = info?.declarations.filter((d) => pattern.test(d.text)) ?? [];
        if (direct.length > 0) {
          hits.push({
            importer: caller,
            locals: direct.map((d) => d.name),
            passthrough: [],
            sealed: true,
          });
        }
      }
    }
    return hits;
  };

  affect(seed.file, seed.locals, [], 0, null);
  for (let head = 0; head < queue.length; head++) {
    const file = queue[head]!;
    const state = reach.get(file)!;
    const filtered = head === 0 && seed.members.length > 0;
    let hits = step(file, filtered ? seed.members : []);
    if (filtered && hits.length === 0) hits = step(file, []);
    for (const hit of hits) {
      affect(hit.importer, hit.locals, hit.passthrough, state.distance + 1, file, hit.sealed);
    }
  }
  return reach;
};

const overlapping = (info: ModuleInfo, range: LineRange): ReadonlyArray<Declaration> =>
  info.declarations.filter(
    (declaration) => declaration.start <= range.end && range.start <= declaration.end,
  );

/** The declarations a hunk edits and the object members its lines name, read from the commit's source. */
const seedOf = (
  program: Program,
  baseModules: ReadonlyMap<string, ModuleInfo>,
  block: ChangeBlock,
): Seed | null => {
  const file = block.head === null ? block.baseFile : block.file;
  const info = program.modules.get(block.file);
  const touched =
    block.head !== null && info !== undefined
      ? overlapping(info, block.head)
      : block.base !== null
        ? overlapping(
            baseModules.get(block.baseFile) ?? {
              declarations: [],
              imports: [],
              exports: new Map(),
            },
            block.base,
          )
        : [];
  if (info === undefined) return null;
  if (touched.length === 0) {
    return { file, locals: info.declarations.map((d) => d.name), members: [] };
  }
  return { file, locals: touched.map((d) => d.name), members: memberEdits(block) };
};

/** Object keys a hunk edits, when every changed line is a member or the rest of one. */
const memberEdits = (block: ChangeBlock): ReadonlyArray<string> => {
  const members = new Set<string>();
  for (const line of [...block.headText, ...block.baseText]) {
    const trimmed = line.trim();
    if (trimmed === "" || MEMBER_CONTINUATION.test(trimmed)) continue;
    const key = MEMBER_KEY.exec(line)?.[1];
    if (key === undefined) return [];
    members.add(key);
  }
  return [...members].slice(0, MAX_MEMBERS);
};

const hunkLiterals = (block: ChangeBlock): ReadonlyArray<string> => {
  const out = new Set<string>();
  for (const line of block.headText) {
    for (const match of line.matchAll(STRING_LITERAL)) {
      const text = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (/\s/.test(text) && /[A-Za-z]{3}/.test(text)) out.add(text);
      if (out.size >= MAX_LITERALS) return [...out];
    }
  }
  return [...out];
};

/**
 * One captured screen: a journey, the step whose elements stand for it, and the requests each of its
 * steps recorded.
 */
export interface LinkableScreen {
  readonly journeyId: JourneyId;
  readonly stepId: StepId;
  readonly path: string;
  readonly requests: ReadonlyArray<{ readonly stepId: StepId; readonly request: CapturedRequest }>;
  readonly elements: ReadonlyArray<ElementRecord>;
}

/** Optional tier for hunks the static tiers cannot place: suggests entries with a confidence. Off unless passed. */
export interface BackendLinkOracle {
  readonly suggest: (input: {
    readonly file: string;
    readonly text: ReadonlyArray<string>;
    readonly entries: ReadonlyArray<BackendEntry>;
  }) => ReadonlyArray<{ readonly file: string; readonly confidence: number }>;
}

const chainTo = (reach: Reach, file: string): string[] => {
  const chain: string[] = [];
  let current: string | null = file;
  while (current !== null && chain.length < 64) {
    chain.push(current);
    current = reach.get(current)?.previous ?? null;
  }
  chain.reverse();
  return chain.length <= MAX_CHAIN
    ? chain
    : [...chain.slice(0, 2), ...chain.slice(-(MAX_CHAIN - 2))];
};

const roleOf = (element: ElementRecord): BackendImpactSurface["role"] =>
  COLLECTING_TAGS.has(element.tag) || (element.role !== null && COLLECTING_ROLES.has(element.role))
    ? "collects"
    : "displays";

const area = (element: ElementRecord) => element.rect.w * element.rect.h;

const confidenceAt = (base: number, distance: number) =>
  Math.max(0.2, Math.round((base - 0.05 * distance) * 100) / 100);

const calleeWords = (callee: string) =>
  callee
    .split(".")
    .flatMap((part) => part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_]+/))
    .map((word) => word.toLowerCase());

/** The function called by the nearest call that encloses `line` of a declaration, if any. */
const enclosingCallee = (declaration: Declaration, line: number): string | null => {
  const text = declaration.text
    .split("\n")
    .slice(0, Math.max(0, line - declaration.start))
    .join("\n");
  let depth = 0;
  for (let at = text.length - 1; at >= 0; at--) {
    const char = text[at]!;
    if (char === ")" || char === "}" || char === "]") depth++;
    else if (char === "{" || char === "[") depth = Math.max(0, depth - 1);
    else if (char === "(") {
      if (depth > 0) {
        depth--;
        continue;
      }
      return /([A-Za-z_$][\w$.]*)\s*$/.exec(text.slice(0, at))?.[1] ?? null;
    }
  }
  return null;
};

/** True when every changed line feeds a call that sends or records data instead of returning it. */
const feedsSideEffect = (info: ModuleInfo | undefined, block: ChangeBlock): boolean => {
  if (info === undefined || block.head === null) return false;
  const touched = overlapping(info, block.head);
  if (touched.length !== 1) return false;
  const callee = enclosingCallee(touched[0]!, block.head.start);
  if (callee === null) return false;
  return callee.startsWith("console.") || calleeWords(callee).some((word) => SINK_WORDS.has(word));
};

const unlinkedFor = (file: string): BackendUnlinkedReason | null => {
  if (isTestFile(file)) return "test-only";
  if (!CODE_FILE.test(file)) return "not-app-code";
  return null;
};

const inAffected = (
  program: Program,
  reach: Reach,
  span: ElementRecord["source"],
): { file: string; distance: number } | null => {
  if (span === null || isBoundary(span.file)) return null;
  const state = reach.get(span.file);
  const info = program.modules.get(span.file);
  if (state === undefined || info === undefined) return null;
  const inside = info.declarations.some(
    (d) => state.locals.has(d.name) && d.start <= span.startLine && span.startLine <= d.end,
  );
  return inside ? { file: span.file, distance: state.distance } : null;
};

const pickElements = (
  program: Program,
  reach: Reach,
  elements: ReadonlyArray<ElementRecord>,
  literals: ReadonlyArray<string>,
  entryFile: string,
): ReadonlyArray<{ element: ElementRecord; file: string; distance: number; text: boolean }> => {
  const byText = elements
    .filter((element) => {
      const name = element.name;
      return (
        name !== null &&
        literals.some(
          (literal) => name.includes(literal) && literal.length >= name.trim().length * TEXT_SHARE,
        ) &&
        [element.source, ...element.calls].some(
          (span) =>
            span !== null && (reach.get(span.file)?.distance ?? Infinity) <= TEXT_TIER_DISTANCE,
        )
      );
    })
    .toSorted((a, b) => area(a) - area(b))
    .slice(0, MAX_SURFACES_PER_SCREEN);
  if (byText.length > 0) {
    return byText.map((element) => ({
      element,
      file: element.source?.file ?? entryFile,
      distance: 0,
      text: true,
    }));
  }
  const best = new Map<string, { element: ElementRecord; distance: number }>();
  for (const element of elements) {
    for (const span of [element.source, ...element.calls]) {
      const hit = inAffected(program, reach, span);
      if (hit === null || hit.file === entryFile) continue;
      const current = best.get(hit.file);
      if (current === undefined || area(element) > area(current.element)) {
        best.set(hit.file, { element, distance: hit.distance });
      }
    }
  }
  const seen = new Set<ElementId>();
  return [...best]
    .toSorted(([, a], [, b]) => a.distance - b.distance || area(b.element) - area(a.element))
    .filter(([, pick]) => {
      if (seen.has(pick.element.eid)) return false;
      seen.add(pick.element.eid);
      return true;
    })
    .slice(0, MAX_SURFACES_PER_SCREEN)
    .map(([file, pick]) => ({ ...pick, file, text: false }));
};

const reachedEntries = (reach: Reach): ReadonlyArray<BackendEntry> =>
  [...reach.keys()]
    .map(entryOf)
    .filter((entry): entry is BackendEntry => entry !== null && entry.kind !== "layout")
    .toSorted((a, b) => reach.get(a.file)!.distance - reach.get(b.file)!.distance);

const reachesBoundary = (reach: Reach, seedFile: string) =>
  [...reach.keys()].some((file) => file !== seedFile && isBoundary(file));

/**
 * Links each logic hunk to the screens that show it, by direct evidence only: the screen's own page
 * module uses the changed code, a request the screen made reaches a route handler that uses it, or a
 * captured element shows text the hunk adds. Reaching a layout, shell or provider is not evidence.
 */
export const linkBackendHunks = (input: {
  readonly blocks: ReadonlyArray<ChangeBlock>;
  readonly program: Program;
  readonly baseModules: ReadonlyMap<string, ModuleInfo>;
  readonly screens: ReadonlyArray<LinkableScreen>;
  readonly oracle?: BackendLinkOracle;
}): ReadonlyArray<BackendImpact> => {
  const { program } = input;
  const cache = new Map<string, Reach>();
  const impacts: BackendImpact[] = [];
  for (const block of input.blocks) {
    if (block.kind !== "logic") continue;
    const file = block.head === null ? block.baseFile : block.file;
    const skip = unlinkedFor(file);
    if (skip !== null) {
      impacts.push({ hunkId: block.hunkId, symbol: file, surfaces: [], unlinked: skip });
      continue;
    }
    const seed = seedOf(program, input.baseModules, block);
    const symbol =
      seed === null
        ? (file.split("/").at(-1) ?? file)
        : seed.members.length > 0
          ? seed.members
              .slice(0, 3)
              .map((member) => `${seed.locals[0]}.${member}`)
              .join(", ")
          : seed.locals.slice(0, 3).join(", ");
    if (feedsSideEffect(program.modules.get(block.file), block)) {
      impacts.push({
        hunkId: block.hunkId,
        symbol,
        surfaces: [],
        unlinked: "server-only-side-effect",
      });
      continue;
    }
    let base = seed !== null && seed.locals.length > 0 ? 0.8 : 0.5;
    let via: BackendImpactSurface["via"] = "import-graph";
    let reach: Reach = new Map();
    if (seed !== null) {
      const key = `${seed.file}|${seed.locals.join(",")}|${seed.members.join(",")}`;
      reach = cache.get(key) ?? propagate(program, seed);
      cache.set(key, reach);
    }
    let entries = reachedEntries(reach);
    const shared = seed !== null && reachesBoundary(reach, seed.file);
    if (entries.length === 0 && !shared && input.oracle !== undefined) {
      const all = [...program.modules.keys()]
        .map(entryOf)
        .filter((entry): entry is BackendEntry => entry !== null && entry.kind !== "layout");
      const suggested = input.oracle
        .suggest({ file, text: [...block.headText, ...block.baseText], entries: all })
        .filter((suggestion) => all.some((entry) => entry.file === suggestion.file));
      if (suggested.length > 0) {
        const empty = {
          locals: new Set<string>(),
          sealed: new Set<string>(),
          exported: new Set<string>(),
          passthrough: new Set<string>(),
        };
        reach = new Map<string, FileReach>([
          [file, { ...empty, distance: 0, previous: null }],
          ...suggested.map((s): [string, FileReach] => [
            s.file,
            { ...empty, distance: 1, previous: file },
          ]),
        ]);
        base = Math.min(...suggested.map((s) => s.confidence));
        via = "llm";
        entries = reachedEntries(reach);
      }
    }
    const literals = hunkLiterals(block);
    const surfaces: BackendImpactSurface[] = [];
    for (const screen of input.screens) {
      const handler = entries
        .filter((entry) => entry.kind === "route-handler")
        .flatMap((entry) => {
          const hit = screen.requests.find(({ request }) =>
            routeMatches(entry.route, request.path, false),
          );
          return hit === undefined ? [] : [{ entry, stepId: hit.stepId }];
        })[0];
      const routed = entries.find(
        (entry) => entry.kind === "page" && routeMatches(entry.route, screen.path, false),
      );
      const picks = pickElements(
        program,
        reach,
        screen.elements,
        literals,
        handler?.entry.file ?? routed?.file ?? "",
      );
      const shown = picks.filter((pick) => pick.text);
      const page =
        routed !== undefined &&
        (picks.length > 0 || reach.get(routed.file)!.distance <= DIRECT_PAGE_DISTANCE)
          ? routed
          : undefined;
      const entry = handler?.entry ?? page;
      if (entry === undefined && shown.length === 0) continue;
      const requested = handler !== undefined;
      const observed = requested || picks.length > 0;
      const locator = {
        journeyId: screen.journeyId,
        stepId: handler?.stepId ?? screen.stepId,
        via: requested ? ("runtime-network" as const) : via,
        observed,
      };
      if (entry !== undefined) {
        const distance = reach.get(entry.file)!.distance;
        surfaces.push({
          ...locator,
          route: entry.route,
          role: "displays",
          eid: null,
          confidence: requested ? 0.85 : confidenceAt(observed ? base : base / 2, distance),
          reason: requested
            ? `The screen requested ${entry.route}, served by ${entry.file}.`
            : observed
              ? `${entry.file} renders this screen, and the screen shows code that uses the change.`
              : `${entry.file} renders this screen and uses the change, but none of it was captured.`,
          chain: chainTo(reach, entry.file),
        });
      }
      for (const pick of entry === undefined ? shown : picks) {
        surfaces.push({
          ...locator,
          stepId: screen.stepId,
          ...(entry === undefined ? {} : { route: entry.route }),
          role: roleOf(pick.element),
          eid: pick.element.eid,
          rect: pick.element.rect,
          confidence: pick.text ? 0.9 : confidenceAt(base, pick.distance),
          reason: pick.text
            ? "Shows text the change adds."
            : `Rendered by ${pick.file}, which uses the changed code.`,
          chain: chainTo(reach, pick.file),
        });
      }
    }
    const unlinked: BackendUnlinkedReason | null =
      surfaces.length > 0
        ? null
        : shared
          ? "reaches-shared-layout-only"
          : entries.length > 0
            ? "no-step-calls-endpoint"
            : "no-endpoint-reached";
    impacts.push({
      hunkId: block.hunkId,
      symbol,
      surfaces: surfaces.toSorted((a, b) => Number(b.observed) - Number(a.observed)),
      ...(entries.length === 0 ? {} : { entries: entries.slice(0, MAX_ENTRIES) }),
      ...(unlinked === null ? {} : { unlinked }),
    });
  }
  return impacts;
};
