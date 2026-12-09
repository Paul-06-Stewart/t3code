import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { installCommitMsgHook } from "./hook/install.ts";
import { parseRoutesFile, resolveRoutes } from "./routes/resolve.ts";
import { openStore, putBlob, readBundle } from "./bundle/store.ts";
import { writeViteWrapper } from "./wrap/vite.ts";
import { parseSpan } from "./capture/elements.ts";
import * as NodeModule from "node:module";

const packageRoot = NodePath.resolve(import.meta.dirname, "..");
const scratch = NodeFS.mkdtempSync(NodePath.join(packageRoot, ".tmp-test-"));
afterAll(() => NodeFS.rmSync(scratch, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  NodeChildProcess.execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
const write = (root: string, rel: string, text: string) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, rel)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, rel), text);
};

describe("stamp", () => {
  it("stamps host elements and component calls without moving lines", () => {
    const require = NodeModule.createRequire(import.meta.url);
    const { stamp } = require("./loader/stamp.cjs") as {
      stamp: (s: string, f: string, r: string) => string;
    };
    const dir = NodePath.join(scratch, "stamp");
    write(
      dir,
      "src/a.tsx",
      'export const A = () => (\n  <div>\n    <Button label="x" />\n  </div>\n);\n',
    );
    const out = stamp(
      NodeFS.readFileSync(NodePath.join(dir, "src/a.tsx"), "utf8"),
      NodePath.join(dir, "src/a.tsx"),
      dir,
    );
    expect(out).toContain('<div data-vd-src="src/a.tsx:2:3-4:2">');
    expect(out).toContain('<Button data-vd-call="src/a.tsx:3:5-3:3" label="x" />');
    expect(out.split("\n")).toHaveLength(6);
  });
});

describe("vite wrapper", () => {
  it("writes an untracked config that imports the repo config and adds the plugin", () => {
    const repo = NodePath.join(scratch, "vite-repo");
    NodeFS.mkdirSync(repo);
    git(repo, "init", "-q");
    write(repo, "vite.config.ts", "export default { plugins: [] };\n");
    const out = writeViteWrapper(repo);
    const text = NodeFS.readFileSync(out, "utf8");
    expect(text).toContain('import base from "./vite.config.ts"');
    expect(text).toContain("vdSrcPlugin");
    expect(NodeFS.readFileSync(NodePath.join(repo, ".git/info/exclude"), "utf8")).not.toContain(
      "/vd.vite.config.ts",
    );
  });
});

describe("routes resolver", () => {
  it("finds pages whose import graph reaches a changed file, through tsconfig paths and layouts", () => {
    const root = NodePath.join(scratch, "next");
    write(
      root,
      "tsconfig.json",
      '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } } // comment',
    );
    write(root, "src/ui/button.tsx", "export const Button = () => null;\n");
    write(root, "src/ui/index.ts", 'export * from "./button";\n');
    write(root, "src/app/a/page.tsx", 'import { Button } from "@/ui";\nexport default Button;\n');
    write(
      root,
      "src/app/(g)/b/page.tsx",
      'import "../../../ui/other.css";\nexport default () => null;\n',
    );
    write(root, "src/ui/other.css", "a{}\n");
    write(
      root,
      "src/app/c/layout.tsx",
      'import { Button } from "@/ui/button";\nexport default Button;\n',
    );
    write(root, "src/app/c/page.tsx", "export default () => null;\n");
    write(
      root,
      "src/app/d/[id]/page.tsx",
      'import { Button } from "@/ui/button";\nexport default Button;\n',
    );
    write(root, "src/app/e/page.tsx", "export default () => null;\n");
    expect(resolveRoutes(root, ["src/ui/button.tsx"])).toEqual({
      routes: ["/a", "/c"],
      dynamicSkipped: ["/d/[id]"],
    });
    expect(resolveRoutes(root, ["src/ui/other.css"]).routes).toEqual(["/b"]);
  });

  it("parses comma and newline route lists", () => {
    expect(parseRoutesFile("/a?x=1,/b\n/c\n")).toEqual(["/a?x=1", "/b", "/c"]);
  });
});

describe("commit-msg hook", () => {
  let repo: string;
  beforeAll(() => {
    repo = NodePath.join(scratch, "hook-repo");
    NodeFS.mkdirSync(repo);
    git(repo, "init", "-q");
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "t");
    write(repo, "README.md", "x\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
  });
  const commit = (message: string, env: NodeJS.ProcessEnv = {}) => {
    write(repo, "src/Button.tsx", `export const B = () => <b>${Math.random()}</b>;\n`);
    git(repo, "add", ".");
    const result = NodeChildProcess.execFileSync(
      "sh",
      ["-c", `git -C "${repo}" commit -q -m "$MSG" 2>&1; echo "exit=$?"`],
      { encoding: "utf8", env: { ...process.env, ...env, MSG: message } },
    );
    return result;
  };

  it("warns without a UI trailer, passes with one, and blocks when required", () => {
    expect(installCommitMsgHook(repo).status).toBe("installed");
    expect(installCommitMsgHook(repo).status).toBe("unchanged");

    const warned = commit("feat: button");
    expect(warned).toContain("no 'UI:' trailer");
    expect(warned).toContain("exit=0");

    const passed = commit("feat: button\n\nUI: Button is bold now");
    expect(passed).not.toContain("no 'UI:' trailer");
    expect(passed).toContain("exit=0");

    const blocked = commit("feat: button", { T3_VISUAL_REQUIRE_CAPTION: "1" });
    expect(blocked).toContain("exit=1");
  });
});

describe("store", () => {
  it("is content addressed and shared through the git common dir", () => {
    const repo = NodePath.join(scratch, "store-repo");
    NodeFS.mkdirSync(repo);
    git(repo, "init", "-q");
    const store = openStore(repo);
    const ref = putBlob(store, Buffer.from("hello"));
    expect(ref).toBe("sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    expect(NodeFS.existsSync(NodePath.join(store.root, "blobs", "2c", ref.slice(7)))).toBe(true);
    expect(readBundle(store, "a".repeat(40))).toBeNull();
    expect(parseSpan("src/a b.tsx:1:2-3:4")).toEqual({
      file: "src/a b.tsx",
      startLine: 1,
      col: 2,
      endLine: 3,
      openTagEndLine: 4,
    });
  });
});

const shimDir = NodePath.resolve(packageRoot, "adapters/verify-twenty/shims");
const preload = NodePath.resolve(packageRoot, "adapters/verify-twenty/preload.mjs");

describe("verify-twenty adapter", () => {
  it("writes the vite wrapper next to a package config with repo-relative stamps", () => {
    const repo = NodePath.join(scratch, "mono");
    NodeFS.mkdirSync(repo);
    git(repo, "init", "-q");
    write(repo, "packages/front/vite.config.ts", "export default () => ({ plugins: [] });\n");
    const out = writeViteWrapper(NodePath.join(repo, "packages/front"), { root: repo });
    expect(NodePath.relative(repo, out)).toBe("packages/front/vd.vite.config.ts");
    expect(NodeFS.readFileSync(out, "utf8")).toContain(
      JSON.stringify(NodeFS.realpathSync.native(repo)),
    );
    expect(NodeFS.readFileSync(NodePath.join(repo, ".git/info/exclude"), "utf8")).not.toContain(
      "/packages/front/vd.vite.config.ts",
    );
  });

  it("npx shim adds --config only to the front build and only when the wrapper exists", () => {
    const bin = NodePath.join(scratch, "fake-bin");
    write(bin, "npx", '#!/bin/sh\necho "npx $*"\n');
    NodeFS.chmodSync(NodePath.join(bin, "npx"), 0o755);
    const cwd = NodePath.join(scratch, "shim-cwd");
    NodeFS.mkdirSync(cwd, { recursive: true });
    const run = (...args: string[]) =>
      NodeChildProcess.execFileSync(NodePath.join(shimDir, "npx"), args, {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: `${shimDir}:${bin}:/usr/bin:/bin` },
      }).trim();
    expect(run("nx", "build", "twenty-front")).toBe("npx nx build twenty-front");
    write(cwd, "packages/twenty-front/vd.vite.config.ts", "");
    const wrapper = NodePath.join(
      NodeFS.realpathSync.native(cwd),
      "packages/twenty-front/vd.vite.config.ts",
    );
    expect(run("nx", "build", "twenty-front")).toBe(
      `npx nx build twenty-front --config ${wrapper}`,
    );
    expect(run("nx", "build", "twenty-server")).toBe("npx nx build twenty-server");
  });

  it("preload keeps listen(0) inside the port range for the verify-twenty CLI only", () => {
    const cli = NodePath.join(scratch, "cli/verify-twenty.mjs");
    write(
      scratch,
      "cli/verify-twenty.mjs",
      'import net from "node:net";\nconst s = net.createServer();\ns.listen(0, () => { console.log(s.address().port); s.close(); });\n',
    );
    const other = NodePath.join(scratch, "cli/other.mjs");
    write(
      scratch,
      "cli/other.mjs",
      'import net from "node:net";\nconst s = net.createServer();\ns.listen(0, () => { console.log(s.address().port); s.close(); });\n',
    );
    const run = (file: string) =>
      Number(
        NodeChildProcess.execFileSync(process.execPath, ["--import", preload, file], {
          encoding: "utf8",
          env: { ...process.env, VD_PORT_RANGE: "4140-4149" },
        }).trim(),
      );
    const port = run(cli);
    expect(port).toBeGreaterThanOrEqual(4140);
    expect(port).toBeLessThanOrEqual(4149);
    expect(run(other)).not.toBe(port);
  });
});
