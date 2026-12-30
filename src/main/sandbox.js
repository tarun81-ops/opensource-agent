import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { childEnv } from "./claude.js";
import { IMAGE, MAX_SERVICES, ranNothing, service } from "./kinds.js";
import { findProgram } from "./programs.js";
import { bytes, inGB, tooMany } from "./setups.js";

const LIMITS = ["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "4g", "--pids-limit", "512"];
// Installing system packages changes owners and users inside the container. The tests run without any of these rights.
const FOR_INSTALL = ["DAC_OVERRIDE", "CHOWN", "FOWNER", "SETUID", "SETGID"].flatMap(right => ["--cap-add", right]);
// The tests run as an ordinary user, as they do for the maintainers. The install gets the same home folder, so what it downloads is found again.
const USER = "1234";
const HOME = "/home/tester";
const BEFORE_INSTALL = `mkdir -p ${HOME} && echo "tester:x:${USER}:${USER}::${HOME}:/bin/sh" >> /etc/passwd && echo "tester:x:${USER}:" >> /etc/group && sed -i "s#^\\(root:.*\\):/root:#\\1:${HOME}:#" /etc/passwd`;
const AFTER_INSTALL = `chown -R ${USER}:${USER} /work ${HOME} && for folder in /go /usr/local/cargo /usr/local/bundle; do if [ -d $folder ]; then chmod -R a+rwX $folder; fi; done`;
const MINUTES = 15;
const INSTALL_MINUTES = 30;
const SERVICE_SECONDS = 120;
const ANSWER_SECONDS = 60;
const SAVED = "contributions-ready-";
const KEPT = 50_000;
const NOT_RUNNING = "Docker is not running. Start Docker, then try again.";
const NO_ANSWER = "Docker does not answer. Open Docker Desktop, wait until it says it is running, then try again.";
const COPY = "echo 'Copying the project into its container' && cp -rf --preserve=mode,links,timestamps /src/. /work/ && export SETUPTOOLS_SCM_PRETEND_VERSION=1.0.0 CI=true";

export function shorten(text, size = 6000) {
  return text.length > size ? text.slice(-size) : text;
}

export const canRun = ({ image, services = [] }) => IMAGE.test(image) && services.length <= MAX_SERVICES && services.every(item => service(item));

const stopWork = message => Object.assign(new Error(message), { stop: true });

function docker(args, signal, print) {
  return new Promise((resolve, reject) => {
    const child = spawn(findProgram("docker"), args, { env: childEnv(), windowsHide: true, signal });
    let output = "";
    const add = text => {
      output = shorten(output + text, KEPT);
      print?.(text);
    };
    child.stdout.setEncoding("utf8").on("data", add);
    child.stderr.setEncoding("utf8").on("data", add);
    child.on("error", reject).on("close", code => resolve({ code, output }));
  });
}

/** Runs a project's own code in Docker. It gets a read-only copy of the project and nothing else from this computer. */
export class Sandbox {
  constructor(run = docker, print, step, store) {
    Object.assign(this, { run, print, step, store });
  }

  /** Docker Desktop can accept a question while it starts and never answer it. */
  async #ask(...args) {
    const limit = AbortSignal.timeout(ANSWER_SECONDS * 1000);
    try {
      return await this.#docker(args, limit);
    } catch (error) {
      if (limit.aborted) throw stopWork(NO_ANSWER);
      throw error;
    }
  }

  async #ready() {
    const { code, output } = await this.#ask("info", "--format", "{{.NCPU}}");
    if (code !== 0) throw stopWork(NOT_RUNNING);
    this.processors = Number(/^\d+$/m.exec(output)?.[0]) || 1;
  }

  async #docker(args, signal, print) {
    try {
      return await this.run(args, signal, print);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === "ENOENT") throw stopWork("Docker is not installed. It is needed to run a project's tests safely.");
      throw error;
    }
  }

  async #start({ name, source, image, options = [], script, values = [], keep = false, minutes = MINUTES, signal }) {
    const container = `${name}-run`;
    const processors = Math.min(this.processors ?? 1, Math.max(2, Math.floor((this.processors ?? 1) / 2)));
    const limit = AbortSignal.timeout(minutes * 60_000);
    // Not interruptible: Docker would still make the container after this side had stopped waiting for it.
    const made = await this.#docker([
      "create", "--name", container, ...LIMITS, "--cpus", String(processors), ...options, "--mount", `type=bind,src=${source},dst=/src,readonly`,
      "--workdir", "/work", "--env", `HOME=${HOME}`, image, "sh", "-c", script, "sh", ...values,
    ]);
    try {
      signal?.throwIfAborted();
      if (made.code !== 0) throw stopWork(`Docker could not start the tests. ${made.output.trim().slice(-200)}`);
      const { code, output } = await this.#docker(["start", "--attach", container], signal ? AbortSignal.any([signal, limit]) : limit, this.print);
      return { passed: code === 0, output: shorten(output), empty: output.length < KEPT && ranNothing(output) };
    } catch (error) {
      signal?.throwIfAborted();
      if (limit.aborted) return { passed: false, output: `Stopped after ${minutes} minutes.` };
      throw error;
    } finally {
      if (!keep || signal?.aborted) await this.#docker(["rm", "-f", "-v", container]);
    }
  }

  async #pull(image, signal) {
    if ((await this.#docker(["image", "inspect", image], signal)).code === 0) return;
    this.step?.(`Downloading ${image}, only this first time`);
    const { code, output } = await this.#docker(["pull", image], signal, this.print);
    if (code !== 0) throw stopWork(`Docker could not download ${image}. ${output.trim().slice(-200)}`);
  }

  /** Starts the databases the tests need. They share one network that reaches nothing else, so the tests find them on localhost. */
  async #serve(name, services, signal) {
    const network = index => index ? `container:${name}-service-0` : "none";
    for (const [index, { image, user, settings, ready }] of services.entries()) {
      const container = `${name}-service-${index}`;
      const { code, output } = await this.#docker([
        "run", "--detach", "--name", container, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "2g", "--pids-limit", "512",
        "--user", user, "--network", network(index), ...settings.flatMap(setting => ["--env", setting]), image,
      ]);
      signal?.throwIfAborted();
      if (code !== 0) throw stopWork(`Docker could not start ${image}. ${output.trim().slice(-200)}`);
      const end = Date.now() + SERVICE_SECONDS * 1000;
      while ((await this.#docker(["exec", container, ...ready], signal)).code !== 0) {
        if (Date.now() > end) throw new Error(`${image} did not start. ${(await this.#docker(["logs", "--tail", "20", container])).output.trim().slice(-600)}`);
        await wait(1000, undefined, { signal });
      }
    }
    return services.length ? `container:${name}-service-0` : "none";
  }

  /** Installs what the project needs, with internet, and keeps the result as a local image. */
  async prepare(name, source, plan, signal) {
    if (!canRun(plan)) throw new Error("This kind of project cannot be tested here yet");
    await this.#ready();
    signal?.throwIfAborted();
    for (const image of [plan.image, ...(plan.services ?? []).map(item => item.image)]) await this.#pull(image, signal);
    this.step?.("Installing what the tests need");
    await this.#docker(["rm", "-f", "-v", `${name}-run`]);
    const result = await this.#start({ name, source, image: plan.image, options: [...FOR_INSTALL, "--env", "npm_config_loglevel=http"], script: `${BEFORE_INSTALL} && ${COPY} && ${plan.install || "true"} && echo "Installed. Setting file rights for the tests" && ${AFTER_INSTALL}`, keep: true, minutes: INSTALL_MINUTES, signal });
    try {
      if (result.passed) {
        this.step?.("Saving what was installed");
        this.print?.("Docker shows no progress while it saves. A large project can take a few minutes.\nThe result is kept, so the next issue in this version of the project skips the install.\n");
        const { code, output } = await this.#docker(["commit", `${name}-run`, name]);
        if (code !== 0) throw stopWork(`Docker could not keep the test setup. ${output.trim().slice(-200)}`);
      }
    } finally {
      await this.#docker(["rm", "-f", "-v", `${name}-run`]);
    }
    signal?.throwIfAborted();
    return result;
  }

  async test(name, source, plan, removed = [], signal) {
    const script = `${COPY} && for file; do rm -f -- "$file"; done && set -- && ${plan.test}`;
    const services = (plan.services ?? []).map(service);
    try {
      const network = await this.#serve(name, services, signal);
      return await this.#start({ name, source, image: name, options: ["--network", network, "--user", USER], script, values: removed, signal });
    } finally {
      if (services.length) await this.#docker(["rm", "-f", "-v", ...services.map((_, index) => `${name}-service-${index}`)]);
    }
  }

  /** Keeps a proven setup for the next issue in the same version of the project, so it is not installed again. */
  async save(image, key, name) {
    const { code } = await this.#docker(["tag", image, `${SAVED}${key}`]);
    if (code !== 0) return;
    this.store?.useSetup(key, name);
    const large = (await this.makeRoom().catch(() => [])).find(setup => setup.key === key);
    if (large) this.print?.(`This setup takes ${inGB(large.size)}, more than your limit of ${this.store.settings.setupLimit} GB, so it is not kept for the next issue.\n`);
  }

  async reuse(image, key, name) {
    await this.#ready();
    const found = (await this.#docker(["tag", `${SAVED}${key}`, image])).code === 0;
    if (found) this.store?.useSetup(key, name);
    return found;
  }

  /** The saved setups. The size leaves out what a setup shares with other images, because deleting it would not free that. */
  async setups() {
    const mine = new RegExp(`^${SAVED}([0-9a-f]{32}) (\\S+) (\\S+ \\S+ \\S+)`);
    const { code, output } = await this.#ask("images", "--no-trunc", "--format", "{{.Repository}} {{.ID}} {{.CreatedAt}}");
    if (code !== 0) throw stopWork(NOT_RUNNING);
    const found = output.split("\n").map(line => mine.exec(line)).filter(Boolean);
    if (!found.length) return [];
    const measured = await this.#ask("system", "df", "--verbose", "--format", "{{json .Images}}");
    if (measured.code !== 0) throw new Error("Docker could not measure the saved setups");
    const sizes = new Map(JSON.parse(measured.output).map(({ ID, UniqueSize }) => [ID, UniqueSize]));
    return found.map(([, key, id, made]) => {
      const { name = "", used = Date.parse(made) || 0 } = this.store?.setups[key] ?? {};
      return { key, name, used, size: bytes(sizes.get(id)) };
    }).sort((a, b) => b.used - a.used);
  }

  /** Deletes the setups unused for longest until the rest fit the limit in Settings. */
  async makeRoom() {
    const setups = await this.setups();
    const kept = new Set(setups.map(({ key }) => key));
    this.store.forgetSetups(Object.keys(this.store.setups).filter(key => !kept.has(key)));
    return this.#delete(tooMany(setups, this.store.settings.setupLimit * 1e9));
  }

  async deleteSetups() {
    return (await this.#delete(await this.setups())).length;
  }

  /** Without force, so Docker keeps an image that a container still uses. */
  async #delete(setups) {
    const gone = [];
    for (const setup of setups) if ((await this.#docker(["image", "rm", `${SAVED}${setup.key}`])).code === 0) gone.push(setup);
    this.store?.forgetSetups(gone.map(({ key }) => key));
    return gone;
  }

  /** Clears what a crash may have left behind. Only this app uses these names. */
  async clean() {
    const mine = /^contributions-[0-9a-f-]{36}(-run|-service-\d)?$/;
    const names = async (...args) => {
      const { code, output } = await this.#ask(...args);
      return code === 0 ? output.split("\n").filter(name => mine.test(name)) : [];
    };
    const containers = await names("ps", "-a", "--format", "{{.Names}}");
    if (containers.length) await this.#docker(["rm", "-f", "-v", ...containers]);
    const images = await names("images", "--format", "{{.Repository}}");
    if (images.length) await this.#docker(["image", "rm", "-f", ...images]);
  }

  async remove(name) {
    await this.#docker(["image", "rm", "-f", name]);
  }
}
