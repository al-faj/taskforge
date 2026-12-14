const fs = require("node:fs");
const assert = require("node:assert/strict");

const path =
  "/opt/runners/task-runner-javascript/dist/js-task-runner/js-task-runner.js";

let source = fs.readFileSync(path, "utf8");

const pattern =
  /(\(0, node_vm_1\.createContext\)\(\{\n[\s\S]*?)(^ {8}\}\);)/gm;

const matches = [...source.matchAll(pattern)];

assert.equal(
  matches.length,
  2,
  `Expected exactly 2 VM contexts, found ${matches.length}`
);

for (const match of matches) {
  assert.ok(match[1].includes("__isExecutionContext: true"));
  assert.ok(!match[1].includes("codeGeneration"));
}

source = source.replace(
  pattern,
  "$1        }, { codeGeneration: { strings: false, wasm: false } });"
);

assert.equal(
  (source.match(/codeGeneration: \{ strings: false, wasm: false \}/g) || []).length,
  2
);

fs.writeFileSync(path, source);

console.log("PASS: Both VM contexts hardened");
