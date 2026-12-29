import test from "node:test";
import assert from "node:assert/strict";
import { blocker, IMAGE, ranNothing, service } from "../src/main/kinds.js";
import { findPart } from "../src/main/parts.js";
import { canRun, Sandbox } from "../src/main/sandbox.js";
import { isSound } from "../src/main/solver.js";

const postgres = { image: "postgres:17", settings: ["POSTGRES_PASSWORD=x"] };

test("only official language images and databases may run", () => {
  for (const image of ["python:3.13-slim", "node:22", "golang:1.26", "rust:1.92", "maven:3-eclipse-temurin-21", "ruby:3.4", "php:8.4-cli", "composer:2.8", "mcr.microsoft.com/dotnet/sdk:10.0", "gcc:14", "elixir:1.18"]) assert.match(image, IMAGE);
  for (const image of ["evil/golang:1.26", "golang:1.26 --privileged", "python:latest", "x/python:3.13", "ruby:3.4\n"]) assert.doesNotMatch(image, IMAGE);
  assert.ok(service(postgres));
  assert.equal(service({ image: "postgres:17", settings: ["LD_PRELOAD=/x"] }), undefined);
  assert.equal(service({ image: "redis:7", settings: ["A=b"] }), undefined);
  assert.equal(canRun({ image: "golang:1.26", services: [postgres, { image: "evil/db", settings: [] }] }), false);
  assert.equal(canRun({ image: "golang:1.26", services: Array(4).fill(postgres) }), false);
});

test("projects that can never be tested here are found from their file names", () => {
  assert.match(blocker(["ProjectSettings/ProjectVersion.txt", "Assets/a.cs"]), /Unity/);
  assert.match(blocker(["app/build.gradle", "build.gradle", "app/src/main/AndroidManifest.xml"]), /Android/);
  assert.match(blocker(["App.xcodeproj/project.pbxproj", "App/Main.swift"]), /Mac/);
  assert.match(blocker(["README.md", "list.md"]), /no program code/);
  for (const paths of [["go.mod", "a.go"], ["calc.py"], ["Makefile", "a.c"], ["package.json", "android/build.gradle", "android/src/main/AndroidManifest.xml"], ["Package.swift", "App.xcodeproj/x"]]) assert.equal(blocker(paths), undefined);
  assert.equal(blocker(["docs/a.md", "sdk/go.mod"], "sdk"), undefined);
});

test("a run that found no tests proves nothing", () => {
  for (const output of ["?   \ta/b\t[no test files]\n", "ok  \ta/b\t0.01s [no tests to run]\n", "running 0 tests\n\ntest result: ok.", "[INFO] No tests to run.", "No tests found, exiting", "No test is available in x.dll", "0 runs, 0 assertions"]) assert.equal(ranNothing(output), true, output);
  for (const output of ["?   \ta/b\t[no test files]\nok  \ta/c\t0.2s\n", "ok  \ta/b\t(cached)\n?   \ta\t[no test files]", "running 3 tests\nrunning 0 tests\n", "Tests run: 12, Failures: 0\nNo tests to run", "807 passed in 3s", ""]) assert.equal(ranNothing(output), false, output);
});

test("test commands that skip tests are refused in every language", () => {
  for (const command of ["mvn test -DskipTests", "mvn test -Dmaven.test.failure.ignore=true", "make -k test", "./gradlew build -x test", "cargo test --no-run"]) assert.equal(isSound({ install: "", test: command }), false, command);
  for (const command of ["mvn -o test", "make test", "cargo test --offline", "go test ./..."]) assert.equal(isSound({ install: "", test: command }), true, command);
});

test("a .NET project is tested through its solution", () => {
  const paths = ["src/App.sln", "src/App/App.csproj", "src/App/Main.cs", "src/App.Tests/App.Tests.csproj", "web/package.json"];
  assert.equal(findPart(paths, { title: "Main fails", body: "" }, ["src/App/Main.cs:1:x"]), "src");
});

test("databases run without rights or internet, and are always removed", async () => {
  const calls = [];
  const sandbox = new Sandbox(async args => { calls.push(args.join(" ")); return { code: 0, output: "" }; });
  await sandbox.test("a", "/copy", { image: "golang:1.26", test: "go test", services: [postgres, { image: "redis:7", settings: [] }] });
  const [first, second] = calls.filter(call => call.startsWith("run "));
  assert.match(first, /--cap-drop ALL .*--user postgres --network none --env POSTGRES_PASSWORD=x postgres:17$/);
  assert.match(second, /--user redis --network container:a-service-0 redis:7$/);
  assert.match(calls.find(call => call.startsWith("create ")), /--network container:a-service-0 --user 1234 /);
  assert.equal(calls.at(-1), "rm -f -v a-service-0 a-service-1");
});
