import type { Plugin } from "vite";

// vinext stores absolute paths with forward slashes, including the original
// checkout when the font cache is restored in a different build directory.
const cachedFontRoot = /url\((?:[A-Za-z]:)?\/(?!\/)(?:[^;"\\\r\n]*?\/)?\.vinext\/fonts\//g;

export function fontUrls(): Plugin {
  let servedPrefix = "";
  return {
    name: "cockpit:font-urls",
    enforce: "post",
    configResolved(config) {
      const assetsDir = config.environments?.client?.build?.assetsDir ?? config.build.assetsDir;
      servedPrefix = `/${assetsDir || "_next/static"}/_vinext_fonts/`;
    },
    transform(code, id) {
      if (!servedPrefix || id.includes("node_modules") || !code.includes("selfHostedCSS")) return null;
      const rewritten = code.replace(cachedFontRoot, () => `url(${servedPrefix}`);
      return rewritten === code ? null : { code: rewritten, map: null };
    },
  };
}
