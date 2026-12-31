import { createHash, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { blocker } from "./kinds.js";
import { canRun, shorten } from "./sandbox.js";
import { besides, findPart, partOf, setupFiles } from "./parts.js";
import { readRules } from "./rules.js";
import { study } from "./study.js";

const RETRIES = 2;
const PLAN_RETRIES = 2;
const KEYS = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{36}|\bgithub_pat_\w{40}|\bAKIA[A-Z0-9]{16}\b|\bsk-ant-[\w-]{20}|\bxox[abp]-[\w-]{20}/;
const AUTOMATION = /^(\.github\/(workflows|actions)\/|\.gitlab-ci|\.circleci\/|\.husky\/|\.pre-commit-config|\.git(modules|attributes)$)/;
const TEST_SETUP = /(^|\/)(conftest\.py|pytest\.ini|tox\.ini|noxfile\.py|setup\.cfg|pyproject\.toml|package\.json|Makefile|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle-wrapper\.properties|gradlew|Cargo\.toml|Gemfile|Rakefile|\.rspec|composer\.json|phpunit\.xml(\.dist)?|[^/]+\.(csproj|fsproj|slnx?|runsettings)|Directory\.Build\.(props|targets)|mix\.exs|CMakeLists\.txt|(jest|vitest|vite|playwright|karma|babel)\.config\.\w+|\.mocharc\.\w+)$/;
const MAX_FILES = 15;
const MAX_CHANGE = 60_000;
const ROOM = 240_000;

export function effort({ ease }) {
  if (ease >= 8) return { model: "sonnet", requests: 20 };
  return ease >= 4 ? { model: "sonnet", requests: 40 } : { model: "opus", requests: 100, thorough: true };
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
  const skips = /-DskipTests|-Dmaven\.test\.(skip|failure\.ignore)|-x test\b|\bmake (-\w*[ik]|--(ignore-errors|keep-going))|--no-run\b|--passWithNoTests|--collect-only/.test(test);
  return Boolean(test.trim()) && !hides(test) && !skips && !oldCode;
}

async function withExport(copies, repo, use, version) {
  const source = await copies.export(repo, version);
  try {
    return await use(source);
  } finally {
    await rm(source, { recursive: true, force: true });
  }
}

/** The same version of a project with the same steps gives the same setup. */
const setupKey = (repo, version, { image, install, test, services }) =>
  createHash("sha256").update(JSON.stringify([repo, version, image, install, test, services])).digest("hex").slice(0, 32);

const planName = (repo, part) => part ? `${repo}/${part}` : repo;
const inPart = (part, plan) => part ? { ...plan, install: `cd "${part}" && ${plan.install || "true"}`, test: `cd "${part}" && ${plan.test}` } : plan;

/** What the person must know when the tests of one project do not cover the whole change. */
const unproven = (tracked, files, part) => {
  const others = besides(tracked, files, part);
  return others.length ? `Only the tests of ${part} ran. This fix also changes ${others.join(", ")}, so check that by hand.` : undefined;
};

export const branchOf = issue => `fix/issue-${issue.number}`;

/**
 * One agent understands and fixes the issue. It ends as fixed, or as stuck with the reason.
 * remember gets how far it is. Given back as issue.progress, the work goes on from there.
 */
export async function solve({ issue, copies, sandbox, claude, plans, log, print, signal, room = ROOM, remember = () => {} }) {
  const { repo } = issue;
  const image = `contributions-${randomUUID()}`;
  const stuck = (problem, extra = {}) => ({ status: "stuck", fix: { problem, ...extra } });
  const left = issue.progress && await copies.unfinished(repo, branchOf(issue), issue.progress.base) ? issue.progress : undefined;
  log(left ? "Continuing the fix where it stopped" : "Getting a fresh copy", 0);
  const folder = left ? copies.folder(repo) : await copies.start(repo, branchOf(issue), signal, print);
  const inCopy = use => withExport(copies, repo, use);
  const version = await copies.head(repo);
  const baseline = async (plan, name) => {
    const key = setupKey(repo, version, plan);
    if (canRun(plan) && await sandbox.reuse(image, key, name)) return void log("Using the setup saved from an earlier issue, already tested", 0);
    return await install(plan) ?? void await sandbox.save(image, key, name);
  };
  // Always the code before the change, because a fix can turn out to belong to another part.
  const install = plan => withExport(copies, repo, async source => {
    const ready = await sandbox.prepare(image, source, plan, signal);
    if (!ready.passed) return stuck("What the project needs could not be installed, so its tests cannot run.", { output: `$ ${plan.install}\n${ready.output}` });
    log("Running the tests before the change", 0);
    let before = await sandbox.test(image, source, plan, [], signal);
    if (!before.passed) {
      log("Running the tests once more, in case one of them only fails sometimes", 0);
      before = await sandbox.test(image, source, plan, [], signal);
    }
    if (before.empty) return stuck("The test command finished without running any test.", { output: `$ ${plan.test}\n${before.output}` });
    if (!before.passed) return stuck("The project's tests already fail before any change, so a fix cannot be proven.", { output: `$ ${plan.test}\n${before.output}` });
  }, version);
  // The hint comes first, because only the start of a long text is searched.
  const told = issue.hint ? { ...issue, body: `${issue.hint}\n${issue.body}` } : issue;
  /** Finds a way to test one part of the project that works before the change. Gives the plan, or the reason there is none. */
  const settle = async (tracked, part, written) => {
    const free = written ? "" : ", so no tokens were used";
    const never = blocker(tracked, part);
    if (never) return stuck(`This project cannot be tested here${free}. ${never}`);
    const name = planName(repo, part);
    if (plans[name]?.cannot && !issue.retry) return stuck(`${plans[name].cannot} This was found on an earlier issue${free}. Try again to look once more.`, { output: plans[name].output });
    if (plans[name]?.cannot) delete plans[name];
    const cannot = result => {
      plans[name] = { cannot: result.fix.problem, output: result.fix.output };
      return result;
    };
    let plan = plans[name], failed = plan && await baseline(plan, name);
    if (!plan || failed) {
      delete plans[name];
      const setup = await setupFiles(copies, repo, tracked, part, issue.guide);
      const tries = [];
      for (let attempt = 0; attempt <= PLAN_RETRIES; attempt++) {
        log(attempt ? `Correcting how the project is installed and tested, try ${attempt} of ${PLAN_RETRIES}` : "Finding out how the project is tested", 0);
        const answer = await claude.plan({ folder: part || ".", files: setup, hint: issue.hint, tries: [...tries] });
        if (!answer.possible) return cannot(stuck(`The project's tests cannot run here. ${answer.reason ?? ""}`.trim(), failed ? { output: failed.fix.output } : {}));
        plan = inPart(part, answer);
        if (!canRun(plan)) failed = stuck("This kind of project cannot be tested here yet.", { output: `${[plan.image, ...(plan.services ?? []).map(item => item.image)].join(", ")} is not something the app may run.` });
        else if (!isSound(plan)) failed = stuck("Claude did not find a reliable way to run this project's tests.", { output: `$ ${plan.install}\n$ ${plan.test}\nThe test command could hide a failure, or tests an installed copy of the old code.` });
        else failed = await baseline(plan, name);
        if (!failed) break;
        tries.push({ image: answer.image, install: answer.install, test: answer.test, services: answer.services, problem: failed.fix.problem, output: shorten(failed.fix.output, 4000) });
        await sandbox.remove(image).catch(() => {});
      }
    }
    if (failed) return cannot(failed);
    plans[name] = plan;
    return { plan };
  };
  try {
    const tracked = await copies.tracked(repo);
    const start = left ? [] : (await copies.places(repo, searchWords(told))).split("\n");
    let part = left?.part ?? findPart(tracked, told, start);
    let { plan, ...failed } = await settle(tracked, part, Boolean(left));
    if (!plan) return failed;

    const { model, requests, thorough } = effort(issue);
    let rules = await readRules(copies, repo, tracked, part);
    if (rules.files.length) log(`Reading the project's rules: ${rules.files.join(", ")}`, 0);
    let at = left ?? { base: version, part, session: randomUUID(), attempt: 0, problems: "" };
    const note = changes => remember(at = { ...at, ...changes });
    const ask = more => claude.fix({ issue, folder, session: at.session, model, requests, rules, tests: plan.test, problems: at.problems, thorough, ...more });
    const begin = async places => {
      if (thorough) log("Going through the whole project first, because this issue is hard", 1);
      const known = thorough ? await study(copies, repo, part, room) : undefined;
      if (!thorough) log("Reading the code and writing a fix", 1);
      return ask({ places: shorten(places.slice(0, 40).map(line => line.slice(0, 200)).join("\n")), known });
    };
    const goOn = async () => {
      log("Claude continues the fix where it stopped", 1);
      try {
        return await ask({ continued: true });
      } catch (error) {
        if (!error.lost) throw error;
        await copies.goTo(repo, branchOf(issue), at.base);
        note({ session: randomUUID(), attempt: 0, problems: "" });
        return begin((await copies.places(repo, searchWords(told))).split("\n"));
      }
    };
    let continued = Boolean(left), reason = "";
    for (; at.attempt <= RETRIES; note({ attempt: at.attempt + 1, written: undefined })) {
      let answer = at.written;
      if (!answer) {
        note({});
        if (continued) answer = await goOn();
        else if (!at.attempt) answer = await begin(start);
        else {
          log(`Correcting the fix, try ${at.attempt} of ${RETRIES}`, 1);
          answer = await ask();
        }
        const { solved, cause, summary } = answer;
        if (solved) note({ written: { solved, cause, summary } });
      }
      continued = false;
      const change = await copies.change(repo);
      if (!answer.solved) return stuck(`Claude could not solve it. ${answer.summary}`, { cause: answer.cause });

      let found = problemsIn(change);
      reason = found.join(" ");
      if (!found.length && part && !change.files.some(file => file.startsWith(`${part}/`))) {
        const right = partOf(tracked, change.files);
        if (!right) return stuck(`The fix changes ${change.files.slice(0, 3).join(", ")}, which belongs to no part of the project that has tests, so it is not proven.`, { cause: answer.cause });
        log(`The fix belongs in ${right}, so the tests of that part are used`, 0);
        await sandbox.remove(image).catch(() => {});
        const { plan: next, ...problem } = await settle(tracked, right, true);
        if (!next) return stuck(`Claude wrote a fix in ${right}, but it is not proven. ${problem.fix.problem}`, { cause: answer.cause, output: problem.fix.output });
        part = right;
        plan = next;
        note({ part });
        rules = await readRules(copies, repo, tracked, part);
      }
      if (!found.length) {
        log("Running the project's tests", 2);
        const after = await inCopy(source => sandbox.test(image, source, plan, change.removed, signal));
        if (!after.passed) {
          reason = "The project's tests fail with this change.";
          found = [`${reason}\n${after.output}`];
        }
      }
      if (!found.length) {
        log("Checking the finished change", 3);
        const review = await claude.review({ issue, change: change.diff, rules });
        if (review.ok) {
          const saved = await copies.keep(repo, review.title || issue.title);
          return { status: "fixed", fix: { ...saved, part, rules: rules.files, files: change.files, cause: answer.cause, summary: answer.summary, tests: plan.test, title: review.title, text: review.text, notes: review.notes, note: unproven(tracked, change.files, part) } };
        }
        found = review.problems.length ? review.problems : ["The final check was not satisfied."];
        reason = found.join(" ");
      }
      at = { ...at, problems: found.join("\n") };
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

/** Proves a fix again after the person rejected parts of it. If that fails, the whole fix stays as it was. */
export async function recheck({ issue, copies, sandbox, claude, plans, log, signal }) {
  const { repo, fix, keep } = issue;
  const image = `contributions-${randomUUID()}`;
  const plan = plans[planName(repo, fix.part)];
  const unchanged = note => ({ status: "fixed", keep: undefined, fix: { ...fix, note } });
  if (!plan?.test) return unchanged("The way to run this project's tests is no longer known, so the parts could not be checked on their own.");
  let done = false;
  try {
    log("Getting the project ready", 0);
    await copies.goTo(repo, branchOf(issue), fix.base);
    const ready = await sandbox.reuse(image, setupKey(repo, fix.base, plan), planName(repo, fix.part)) || (await withExport(copies, repo, source => sandbox.prepare(image, source, plan, signal))).passed;
    if (!ready) return unchanged("What the project needs could not be installed, so the parts could not be checked on their own.");
    log("Leaving out the parts you rejected", 1);
    await copies.applyParts(repo, fix, keep);
    const change = await copies.change(repo);
    const found = problemsIn(change);
    if (found.length) return unchanged(`The parts you kept do not work on their own. ${found.join(" ")}`);
    log("Running the project's tests", 2);
    const after = await withExport(copies, repo, source => sandbox.test(image, source, plan, change.removed, signal));
    if (!after.passed) return unchanged("The project's tests fail with only the parts you kept, so nothing was removed.");
    log("Checking the finished change", 3);
    const rules = await readRules(copies, repo, await copies.tracked(repo), fix.part);
    const review = await claude.review({ issue, change: change.diff, rules });
    if (!review.ok) return unchanged(`The final check was not satisfied with only the parts you kept. ${review.problems.join(" ")}`.trim());
    const saved = await copies.keep(repo, review.title || issue.title);
    const all = (await copies.parts(repo, fix)).length;
    done = true;
    return { status: "fixed", keep: undefined, fix: { ...fix, ...saved, rules: rules.files, files: change.files, title: review.title, text: review.text, notes: review.notes, note: unproven(await copies.tracked(repo), change.files, fix.part), rejected: (fix.rejected ?? 0) + all - keep.length } };
  } catch (error) {
    signal?.throwIfAborted();
    if (error.stop) throw error;
    return unchanged(`The parts you kept could not be checked. ${error.message}`);
  } finally {
    if (!done) await copies.goTo(repo, branchOf(issue), fix.commit).catch(() => {});
    await sandbox.remove(image).catch(() => {});
  }
}
