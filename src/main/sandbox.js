import { spawn } from "node:child_process";
import { childEnv } from "./claude.js";
import { findProgram } from "./programs.js";

export const IMAGE = /^(python:3\.(9|1\d)|node:(20|22|24|26))(-slim)?$/;
// DAC_OVERRIDE only lets the container read and replace files inside its own copy.
const LIMITS = ["--cap-drop", "ALL", "--cap-add", "DAC_OVERRIDE", "--security-opt", "no-new-privileges", "--memory", "4g", "--cpus", "2", "--pids-limit", "512"];
// Installing system packages changes owners and users inside the container. The tests themselves run without these.
const FOR_INSTALL = ["CHOWN", "FOWNER", "SETUID", "SETGID"].flatMap(right => ["--cap-add", right]);
const MINUTES = 15;
const INSTALL_MINUTES = 30;
const NOT_RUNNING = "Docker is not running. Start Docker, then try again.";
const COPY = "cp -r --preserve=mode,links,timestamps /src/. /work/ && export SETUPTOOLS_SCM_PRETEND_VERSION=1.0.0";

export function shorten(text, size = 6000) {
  return text.length > size ? text.slice(-size) : text;
}

const stopWork = message => Object.assign(new Error(message), { stop: true });

function docker(args, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(findProgram("docker"), args, { env: childEnv(), windowsHide: true, signal });
    let output = "";
    const add = text => { output = shorten(output + text, 50_000); };
    child.stdout.setEncoding("utf8").on("data", add);
    child.stderr.setEncoding("utf8").on("data", add);
    child.on("error", reject).on("close", code => resolve({ code, output }));
  });
}

/** Runs a project's own code in Docker. It gets a read-only copy of the project and nothing else from this computer. */
export class Sandbox {
  constructor(run = docker) {
    this.run = run;
  }

  async #docker(args, signal) {
    try {
      return await this.run(args, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === "ENOENT") throw stopWork("Docker is not installed. It is needed to run a project's tests safely.");
      throw error;
    }
  }

  async #start({ name, source, image, options = [], script, values = [], keep = false, minutes = MINUTES, signal }) {
    const container = `${name}-run`;
    const limit = AbortSignal.timeout(minutes * 60_000);
    // Not interruptible: Docker would still make the container after this side had stopped waiting for it.
    const made = await this.#docker([
      "create", "--name", container, ...LIMITS, ...options, "--mount", `type=bind,src=${source},dst=/src,readonly`,
      "--workdir", "/work", image, "sh", "-c", script, "sh", ...values,
    ]);
    try {
      signal?.throwIfAborted();
      if (made.code !== 0) throw stopWork(`Docker could not start the tests. ${made.output.trim().slice(-200)}`);
      const { code, output } = await this.#docker(["start", "--attach", container], signal ? AbortSignal.any([signal, limit]) : limit);
      return { passed: code === 0, output: shorten(output) };
    } catch (error) {
      signal?.throwIfAborted();
      if (limit.aborted) return { passed: false, output: `Stopped after ${minutes} minutes.` };
      throw error;
    } finally {
      if (!keep || signal?.aborted) await this.#docker(["rm", "-f", container]);
    }
  }

  /** Installs what the project needs, with internet, and keeps the result as a local image. */
  async prepare(name, source, plan, signal) {
    if (!IMAGE.test(plan.image)) throw new Error("This kind of project cannot be tested here yet");
    if ((await this.#docker(["info"], signal)).code !== 0) throw stopWork(NOT_RUNNING);
    if ((await this.#docker(["image", "inspect", plan.image], signal)).code !== 0) {
      const { code, output } = await this.#docker(["pull", "--quiet", plan.image], signal);
      if (code !== 0) throw stopWork(`Docker could not download ${plan.image}. ${output.trim().slice(-200)}`);
    }
    await this.#docker(["rm", "-f", `${name}-run`]);
    const result = await this.#start({ name, source, image: plan.image, options: FOR_INSTALL, script: `${COPY} && ${plan.install}`, keep: true, minutes: INSTALL_MINUTES, signal });
    try {
      if (result.passed) {
        const { code, output } = await this.#docker(["commit", `${name}-run`, name]);
        if (code !== 0) throw stopWork(`Docker could not keep the test setup. ${output.trim().slice(-200)}`);
      }
    } finally {
      await this.#docker(["rm", "-f", `${name}-run`]);
    }
    signal?.throwIfAborted();
    return result;
  }

  async test(name, source, plan, removed = [], signal) {
    const script = `${COPY} && for file; do rm -f -- "$file"; done && set -- && ${plan.test}`;
    return this.#start({ name, source, image: name, options: ["--network", "none"], script, values: removed, signal });
  }

  /** Clears what a crash may have left behind. Only this app uses these names. */
  async clean() {
    const mine = /^contributions-[0-9a-f-]{36}(-run)?$/;
    const names = async (...args) => {
      const { code, output } = await this.#docker(args);
      return code === 0 ? output.split("\n").filter(name => mine.test(name)) : [];
    };
    const containers = await names("ps", "-a", "--format", "{{.Names}}");
    if (containers.length) await this.#docker(["rm", "-f", ...containers]);
    const images = await names("images", "--format", "{{.Repository}}");
    if (images.length) await this.#docker(["image", "rm", "-f", ...images]);
  }

  async remove(name) {
    await this.#docker(["image", "rm", "-f", name]);
  }
}
