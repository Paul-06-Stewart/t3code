import * as NodeModule from "node:module";

const require = NodeModule.createRequire(import.meta.url);
const { stamp, shouldStamp, resolveRoot } = require("./stamp.cjs") as {
  stamp: (source: string, file: string, root: string) => string;
  shouldStamp: (file: string) => boolean;
  resolveRoot: (fallback?: string) => string;
};

export interface VdSrcPluginOptions {
  readonly root?: string;
}

export function vdSrcPlugin(options: VdSrcPluginOptions = {}) {
  let root: string | undefined;
  return {
    name: "t3-vd-src",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      const file = id.split("?")[0] ?? id;
      if (!shouldStamp(file)) return null;
      root ??= resolveRoot(options.root);
      const out = stamp(code, file, root);
      return out === code ? null : { code: out, map: null };
    },
  };
}
