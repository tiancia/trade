import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as api from "../src/api.mjs";

const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  fileName: "App.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

// Trigger timers manually so a slow response can cross a polling tick without real sleeps.
function mount() {
  const hooks = [];
  const requests = [];
  const switches = [];
  let index, effect, poll;
  const react = {
    useRef(initial) { return hooks[index++] ??= { current: initial }; },
    useState(initial) {
      const state = react.useRef(initial);
      return [state.current, next => { state.current = typeof next === "function" ? next(state.current) : next; }];
    },
    useEffect(callback) { effect = callback; },
    useCallback(callback) { return callback; },
  };
  const jsx = (type, props) => {
    if (props.role === "switch") switches.push(props);
    return { type, props };
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, AbortController, AbortSignal, document: { hidden: false },
    window: {
      setTimeout(callback) { callback(); }, setInterval(callback) { poll = callback; },
      clearTimeout() {}, clearInterval() {},
    },
    fetch(path, init) { return new Promise(resolve => requests.push({ path, init, resolve })); },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "lucide-react") return {};
      if (name === "./api.mjs") return api;
      throw new Error("Unexpected import " + name);
    },
  });
  function render() {
    index = 0;
    switches.length = 0;
    exports.default();
    return switches[0];
  }
  render();
  const cleanup = effect();
  return { render, poll, cleanup, requests };
}

function status(enabled) {
  return { id: "x", name: "X", enabled, savedEnabled: enabled, notices: [], task: { running: enabled, loops: [] } };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("a slow module read survives the next tick and polling resumes after completion", async () => {
  const { render, poll, cleanup, requests } = mount();
  poll();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.signal.aborted, false);
  requests[0].resolve(Response.json([status(true)]));
  await flush();
  assert.equal(render()["aria-checked"], true);
  poll();
  assert.equal(requests.length, 2);
  cleanup();
  assert.equal(requests[1].init.signal.aborted, true);
});

test("a switch cancels stale reads, excludes polls and requests confirmation after save", async () => {
  const { render, poll, cleanup, requests } = mount();
  requests[0].resolve(Response.json([status(true)]));
  await flush();
  poll();
  render().onClick();
  assert.equal(requests[1].init.signal.aborted, true);
  assert.equal(requests[2].init.method, "PUT");
  assert.deepEqual(JSON.parse(requests[2].init.body), { enabled: false });
  poll();
  assert.equal(requests.length, 3);
  requests[2].resolve(Response.json(status(false)));
  await flush();
  assert.equal(requests.length, 4);
  requests[1].resolve(Response.json([status(true)]));
  await flush();
  assert.equal(render()["aria-checked"], false);
  assert.equal(requests[3].init.signal.aborted, false);
  cleanup();
});
