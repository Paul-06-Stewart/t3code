// Webpack and Turbopack loader. The transform lives in stamp.cjs, shared with the Vite plugin.
const { stamp, shouldStamp, resolveRoot } = require("./stamp.cjs");

module.exports = function vdSrcLoader(source) {
  const file = this.resourcePath;
  if (!shouldStamp(file)) return source;
  return stamp(source, file, resolveRoot(this.rootContext));
};
