const fs = require("node:fs");
const assert = require("node:assert/strict");

const root = "/opt/runners/task-runner-javascript/node_modules/.pnpm";
const oldPath =
  `${root}/ws@8.21.1_bufferutil@4.0.9_utf-8-validate@5.0.10/node_modules/ws`;
const newPath = `${root}/ws@8.23.1/node_modules/ws`;

assert.equal(require(`${oldPath}/package.json`).version, "8.21.1");
assert.equal(require(`${newPath}/package.json`).version, "8.23.1");
assert.equal(fs.realpathSync(oldPath), oldPath);
assert.equal(fs.realpathSync(newPath), newPath);

fs.rmSync(oldPath, { recursive: true });
fs.cpSync(newPath, oldPath, { recursive: true });

assert.equal(
  JSON.parse(fs.readFileSync(`${oldPath}/package.json`, "utf8")).version,
  "8.23.1",
);

const WebSocket = require(oldPath);
assert.equal(typeof WebSocket, "function");
assert.equal(typeof WebSocket.WebSocketServer, "function");

console.log("PASS: Runner WebSocket dependency updated");
