import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { shorten } from "./sandbox.js";

const RETRIES = 2;
const PLAN_FILES = [
  "pyproject.toml", "setup.cfg", "tox.ini", "noxfile.py", "requirements-dev.txt", "requirements/tests.txt", "package.json", "Makefile",
  "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "uv.lock",
  ".github/workflows/test.yml", ".github/workflows/tests.yml", ".github/workflows/tests.yaml", ".github/workflows/ci.yml",
];
const KEYS = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{36}|\bgithub_pat_\w{40}|\bAKIA[A-Z0-9]{16}\b|\bsk-ant-[\w-]{20}|\bxox[abp]-[\w-]{20}/;
const AUTOMATION = /^(\.github\/(workflows|actions)\/|\.gitlab-ci|\.circleci\/|\.husky\/|\.pre-commit-config|\.git(modules|attributes)$)/;
const TEST_SETUP = /(^|\/)(conftest\.py|pytest\.ini|tox\.ini|noxfile\.py|setup\.cfg|pyproject\.toml|package\.json|Makefile|(jest|vitest|vite|playwright|karma|babel)\.config\.\w+|\.mocharc\.\w+)$/;
const MAX_FILES = 15;
const MAX_CHANGE = 60_000;

export function effort({ ease }) {
  if (ease >= 8) return { model: "sonnet", requests: 20 };
  return ease >= 4 ? { model: "sonnet", requests: 40 } : { model: "opus", requests: 60 };
}

/** Names that are likely to appear in the code, so the Solver does not have to look for a place to start. */
export function searchWords({ title, body }) {
  const text = `${title}\n${body}`.slice(0, 20_000);
  const found = [
    ...[...text.matchAll(/`([^`\n]{3,60})`/g)].map(match => match[1].replace(/\(.*$/, "").trim()),
    ...(text.match(/\b[\w-]+(\/[\w.-]+)+\.\w{1,4}\b/g) ?? []),
    ...(text.match(/\b[a-z]+(_[a-z0-9]+)+\b|\b[A-Z]\w+(Error|Exception|Warning)\b/g) ?? []),
  ];
  const words = [...new Set(found)].filter(word => word.length > 2 && !/\s/.test(word));
  return words.filter(word => !words.some(other => other !== word && other.endsWith(`/${word}`))).slice(0, 12);
}

export function problemsIn({ diff, files }) {
  const problems = [];
  if (!files.length) problems.push("Nothing was changed.");
  if (files.length > MAX_FILES) problems.push(`${files.length} files were changed. Keep the change to what the issue needs.`);
  if (diff.length > MAX_CHANGE) problems.push("The change is too long to check properly. Make it smaller.");
  if (/^Binary files /m.test(diff)) problems.push("A binary file was changed. Leave binary files alone.");
  if (KEYS.test(diff)) problems.push("The change contains something that looks like a password or key.");
  const automation = files.filter(file => AUTOMATION.test(file));
  if (automation.length) problems.push(`These automation files must not change: ${automation.join(", ")}`);
  const setup = files.filter(file => TEST_SETUP.test(file));
  if (setup.length) problems.push(`These files decide how the tests run and must not change: ${setup.join(", ")}`);
  return problems;
}

/** A plan must not be able to hide a failing test, or test an installed copy of the old code. */
export function isSound({ install, test }) {
  const hides = command => /[|;`\n]|(^|[^&])&([^&]|$)/.test(command);
  const oldCode = /\bpip3? install\b/.test(install) && /\s\.(\[|\s|\/|$)/.test(install) && !/\s(-e|--editable)\b/.test(install);
  return Boolean(test.trim()) && !hides(test) && !oldCode;
}

async function planFiles(copies, repo, guide) {
  const files = {};
  for (const path of [...PLAN_FILES, guide].filter(Boolean)) {
    const file = await copies.read(repo, path).catch(() => null);
    if (file) files[path] = file.text.slice(0, /lock/.test(path) ? 100 : 6000);
  }
  return files;
}

/** One agent understands and fixes the issue. It ends as fixed, or as stuck with the reason. */
export async function solve({ issue, copies, sandbox, claude, plans, log, signal }) {
  const { repo } = issue;
  const image = `contributions-${randomUUID()}`;
  const stuck = (problem, extra = {}) => ({ status: "stuck", fix: { problem, ...extra } });
  log("Getting a fresh copy");
  const folder = await copies.start(repo, `fix/issue-${issue.number}`);
  const inCopy = async use => {
    const source = await copies.export(repo);
    try {
      return await use(source);
    } finally {
      await rm(source, { recursive: true, force: true });
    }
  };
  const baseline = plan => inCopy(async source => {
    log("Installing what the tests need");
    const ready = await sandbox.prepare(image, source, plan, signal);
    if (!ready.passed) return stuck("What the project needs could not be installed, so its tests cannot run.", { output: ready.output });
    log("Running the tests before the change");
    const before = await sandbox.test(image, source, plan, [], signal);
    if (!before.passed) return stuck("The project's tests already fail before any change, so a fix cannot be proven.", { output: before.output });
  });
  try {
    let plan, failed;
    for (const remembered of plans[repo] ? [plans[repo], null] : [null]) {
      plan = remembered;
      if (!plan) {
        log("Finding out how the project is tested");
        plan = await claude.plan(await planFiles(copies, repo, issue.guide));
        if (!plan.possible) return stuck(`The project's tests cannot run here. ${plan.reason ?? ""}`.trim());
        if (!isSound(plan)) return stuck("Claude did not find a reliable way to run this project's tests.", { output: `${plan.install}\n${plan.test}` });
      }
      failed = await baseline(plan);
      if (!failed) break;
      delete plans[repo];
    }
    if (failed) return failed;
    plans[repo] = plan;

    const { model, requests } = effort(issue);
    const session = randomUUID();
    const places = shorten((await copies.search(repo, searchWords(issue))).split("\n").slice(0, 40).map(line => line.slice(0, 200)).join("\n"));
    const guide = issue.guide ? (await copies.read(repo, issue.guide).catch(() => ({ text: "" }))).text.slice(0, 6000) : "";
    let problems = "", reason = "";
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      log(attempt ? `Correcting the fix, try ${attempt} of ${RETRIES}` : "Reading the code and writing a fix");
      const answer = await claude.fix({ issue, folder, session, model, requests, places, guide, tests: plan.test, problems });
      const change = await copies.change(repo);
      if (!answer.solved) return stuck(`Claude could not solve it. ${answer.summary}`, { cause: answer.cause });

      let found = problemsIn(change);
      reason = found.join(" ");
      if (!found.length) {
        log("Running the project's tests");
        const after = await inCopy(source => sandbox.test(image, source, plan, change.removed, signal));
        if (!after.passed) {
          reason = "The project's tests fail with this change.";
          found = [`${reason}\n${after.output}`];
        }
      }
      if (!found.length) {
        log("Checking the finished change");
        const review = await claude.review({ issue, change: change.diff, guide });
        if (review.ok) {
          const saved = await copies.keep(repo, review.title || issue.title);
          return { status: "fixed", fix: { ...saved, files: change.files, cause: answer.cause, summary: answer.summary, tests: plan.test, title: review.title, text: review.text } };
        }
        found = review.problems.length ? review.problems : ["The final check was not satisfied."];
        reason = found.join(" ");
      }
      problems = found.join("\n");
    }
    return stuck(`It stopped after ${RETRIES} corrections. ${reason}`);
  } catch (error) {
    signal?.throwIfAborted();
    if (error.stop) throw error;
    return stuck(error.message);
  } finally {
    await sandbox.remove(image).catch(() => {});
  }
}
