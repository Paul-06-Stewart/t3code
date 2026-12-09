const fs = require("node:fs");
const path = require("node:path");

const SKIP = new Set([
  "Fragment",
  "Suspense",
  "StrictMode",
  "Profiler",
  "Activity",
  "ViewTransition",
]);
let tsModule;

function loadTypescript(root) {
  if (!tsModule) tsModule = require(require.resolve("typescript", { paths: [root] }));
  return tsModule;
}

function resolveRoot(fallback) {
  return fs.realpathSync.native(process.env.VD_ROOT || fallback || process.cwd());
}

function shouldStamp(file) {
  if (!file.includes(`${path.sep}src${path.sep}`) || file.includes("node_modules")) return false;
  return /\.(tsx|jsx)$/.test(file);
}

// Tags every host JSX element with data-vd-src="<repo-relative file>:<startLine>:<col>-<endLine>:<openTagEndLine>"
// and every component call site with data-vd-call (it reaches the DOM only when the component spreads props).
// Insertions sit on the tag-name line, so line numbers do not move.
function stamp(source, file, root) {
  const t = loadTypescript(root);
  const rel = path.relative(root, fs.realpathSync.native(file)).split(path.sep).join("/");
  const sf = t.createSourceFile(
    file,
    source,
    t.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? t.ScriptKind.TSX : t.ScriptKind.TS,
  );
  const inserts = [];
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos);
  function visit(node) {
    let opening = null;
    if (t.isJsxElement(node)) opening = node.openingElement;
    else if (t.isJsxSelfClosingElement(node)) opening = node;
    if (opening) {
      const tag = opening.tagName.getText(sf);
      const host = /^[a-z]/.test(tag) && !tag.includes(".");
      // Placed before any spread so an outer caller's value (inside ...props) wins.
      const comp = /^[A-Z]/.test(tag) && !tag.includes(".") && !SKIP.has(tag);
      if (host || comp) {
        const start = lineOf(node.getStart(sf));
        const end = lineOf(node.getEnd());
        const openEnd = lineOf(opening.getEnd());
        const val = `${rel}:${start.line + 1}:${start.character + 1}-${end.line + 1}:${openEnd.line + 1}`;
        inserts.push([
          opening.attributes.pos,
          ` ${host ? "data-vd-src" : "data-vd-call"}="${val}"`,
        ]);
      }
    }
    t.forEachChild(node, visit);
  }
  visit(sf);
  if (!inserts.length) return source;
  inserts.sort((a, b) => b[0] - a[0]);
  let out = source;
  for (const [pos, text] of inserts) out = out.slice(0, pos) + text + out.slice(pos);
  return out;
}

module.exports = { stamp, shouldStamp, resolveRoot };
