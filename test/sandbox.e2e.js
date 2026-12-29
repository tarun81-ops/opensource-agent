// Needs Docker. Runs hostile "project" commands to see that they really are contained.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox } from "../src/main/sandbox.js";

process.env.SECRET_FOR_TEST = "TOPSECRET";
const source = mkdtempSync(join(tmpdir(), "sandbox-"));
writeFileSync(join(source, "keep.txt"), "original");
writeFileSync(join(source, "gone.txt"), "x");
writeFileSync(join(source, "read-only.txt"), "x", { mode: 0o444 });
chmodSync(source, 0o755);
const sandbox = new Sandbox();
const name = `contributions-check-${process.pid}`;
const plan = { image: "python:3.13-slim", install: "echo ready > /opt/installed", test: "" };
const run = (test, removed, signal) => sandbox.test(name, source, { ...plan, test }, removed, signal);

try {
  assert.ok((await sandbox.prepare(name, source, plan)).passed);
  assert.ok((await run("grep -q ready /opt/installed && test -f keep.txt")).passed, "the install is kept");
  assert.equal((await run("exit 1")).passed, false);
  assert.ok((await run("test ! -e gone.txt", ["gone.txt"])).passed, "deleted files are gone");
  assert.equal((await run("echo bad > /src/keep.txt")).passed, false, "the copy is read-only");
  assert.equal(readFileSync(join(source, "keep.txt"), "utf8"), "original");
  const net = await run(`python -c "import socket; socket.create_connection(('1.1.1.1', 443), 5)"`);
  assert.equal(net.passed, false, "no internet");
  assert.match(net.output, /unreachable/i);
  assert.ok(!(await run("env; cat /proc/1/environ")).output.includes("TOPSECRET"), "no variables from this computer");
  assert.equal((await run("mount -t tmpfs none /mnt")).passed, false, "no extra rights");
  assert.ok((await run("test ! -e /var/run/docker.sock")).passed);
  assert.equal((await run("echo x >> read-only.txt")).passed, false, "file rights hold, as for an ordinary user");
  const withRedis = { ...plan, services: [{ image: "redis:7", settings: [] }], test: `python -c "import socket; s = socket.create_connection(('localhost', 6379), 5); s.send(b'PING\\r\\n'); assert b'PONG' in s.recv(9)" && ! python -c "import socket; socket.create_connection(('1.1.1.1', 443), 5)"` };
  execFileSync("docker", ["pull", "--quiet", "redis:7"]);
  const served = await sandbox.test(name, source, withRedis);
  assert.ok(served.passed, `a database is reachable and the internet is not: ${served.output}`);
  await assert.rejects(run("sleep 60", [], AbortSignal.timeout(2000)));
  const left = execFileSync("docker", ["ps", "-aq", "--filter", `name=${name}`], { encoding: "utf8" });
  assert.equal(left.trim(), "", "pausing stops the container");
  assert.ok(!existsSync(join(source, "x")));
  console.log("Sandbox test passed");
} finally {
  await sandbox.remove(name);
}
