import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../build/font-urls.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
vm.runInNewContext(outputText, { exports, require: createRequire(import.meta.url) });

test("restoring a font cache from another checkout never exposes the old build path", () => {
  const plugin = exports.fontUrls();
  plugin.configResolved({ root: "/current/site", build: { assetsDir: "assets" }, environments: {
    client: { build: { assetsDir: "static/client" } },
  } });
  const prefixed = (prefix) => "src: url(" + prefix + "/.vinext/fonts/geist-123/latin.woff2);";
  const code = "selfHostedCSS: " + JSON.stringify([
    prefixed("D:/builds/old site (1)"),
    prefixed("/home/old/site"),
    prefixed("/current/site"),
    prefixed("https://cdn.example"),
  ].join("\n"));
  const transformed = plugin.transform(code, "/app/layout.tsx").code;
  assert.equal(transformed.match(/url\(\/static\/client\/_vinext_fonts\/geist-123\/latin\.woff2\)/g)?.length, 3);
  assert.ok(transformed.includes(prefixed("https://cdn.example")));
  assert.equal(plugin.transform(transformed, "/app/layout.tsx"), null);
  assert.equal(plugin.transform(code, "/node_modules/other/index.js"), null);
});
