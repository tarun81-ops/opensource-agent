import { setTimeout as sleep } from "node:timers/promises";

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

export function isRepo(name) {
  return typeof name === "string" && NAME.test(name);
}

export function parseRepo(text) {
  const link = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)([^/\s]+\/[^/\s?#]+)(?:[/?#]\S*)?$/i.exec(text.trim());
  const name = (link ? link[1] : text.trim()).replace(/\.git$/, "");
  return isRepo(name) ? name : null;
}

function refusal(status, text) {
  let said = "";
  try {
    const { message, errors = [] } = JSON.parse(text);
    said = [message, ...errors.map(error => error.message)].filter(Boolean).join(". ").slice(0, 300);
  } catch {}
  return status === 401 ? "GitHub did not accept the sign-in" : `GitHub did not allow this. ${said}`.trim();
}

export class GitHub {
  constructor({ token, fetch = globalThis.fetch, wait, signal, maxBytes = 20_000_000 } = {}) {
    Object.assign(this, { token, fetch, signal, maxBytes });
    this.wait = wait ?? (ms => sleep(ms, undefined, { signal }));
  }

  async #get(url, headers = {}, method = "GET", body) {
    const timeout = AbortSignal.timeout(30_000);
    const signal = this.signal ? AbortSignal.any([this.signal, timeout]) : timeout;
    const response = await this.fetch(url, { headers: { "User-Agent": "contributions-app", ...headers }, method, body, signal, redirect: headers.Authorization ? "error" : "follow" });
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > this.maxBytes) throw new Error("GitHub sent a response that is too large");
      chunks.push(chunk);
    }
    return { response, text: Buffer.concat(chunks).toString("utf8") };
  }

  async #api(path, method, content) {
    const headers = { Accept: "application/vnd.github+json", ...(content && { "Content-Type": "application/json" }) };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    for (let attempt = 0; ; attempt++) {
      const { response, text } = await this.#get(`https://api.github.com/${path}`, headers, method, content && JSON.stringify(content));
      if (response.ok) return JSON.parse(text);
      const after = Number(response.headers.get("retry-after"));
      const spent = response.headers.get("x-ratelimit-remaining") === "0";
      if (!(after || spent || response.status === 429) || attempt === 2) {
        const reason = { 401: "GitHub did not accept the sign-in", 404: "not found on GitHub", 422: "not found on GitHub, or it is private" };
        if (method === "POST") throw Object.assign(new Error(refusal(response.status, text)), { status: response.status });
        throw Object.assign(new Error(reason[response.status] ?? `GitHub answered with error ${response.status}`), { status: response.status });
      }
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000 - Date.now();
      await this.wait(Math.min(Math.max(after ? after * 1000 : reset, 1000), 90_000));
    }
  }

  me() {
    if (!this.token) throw new Error("Sign in to GitHub first");
    return this.#api("user");
  }

  async graphql(query, variables) {
    const { data, errors } = await this.#api("graphql", "POST", { query, variables });
    if (!data) throw new Error(`GitHub could not answer. ${errors?.[0]?.message ?? ""}`.trim());
    return data;
  }

  repo = repo => this.#api(`repos/${repo}`);
  issue = (repo, number) => this.#api(`repos/${repo}/issues/${number}`);
  fork = repo => this.#api(`repos/${repo}/forks`, "POST", { default_branch_only: true });
  pullsFrom = (repo, head) => this.#api(`repos/${repo}/pulls?${new URLSearchParams({ head, state: "all" })}`);
  openPull = (repo, pull) => this.#api(`repos/${repo}/pulls`, "POST", pull);

  search(query, page = 1, size = 100, sort = "created") {
    return this.#api(`search/issues?${new URLSearchParams({ q: query, sort, per_page: size, page })}`);
  }

  async count(query) {
    return (await this.search(query, 1, 1)).total_count;
  }

  /** Forks have no issues of their own, so the work is found in the project that was copied. */
  async original(repo) {
    try {
      const { full_name, fork, source } = await this.#api(`repos/${repo}`);
      const name = fork ? source?.full_name : full_name;
      if (!isRepo(name)) throw new Error("GitHub sent a project name that cannot be used");
      return { name, fork: Boolean(fork) };
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  /** What happened in an issue, with the pull requests that name it. */
  async timeline(repo, number) {
    const events = [];
    for (let page = 1; page <= 5; page++) {
      const found = await this.#api(`repos/${repo}/issues/${number}/timeline?per_page=100&page=${page}`);
      if (!Array.isArray(found)) break;
      events.push(...found);
      if (found.length < 100) break;
    }
    return events;
  }

  async searchAll(query, pages = 10, sort) {
    const items = [];
    for (let page = 1; page <= pages; page++) {
      const result = await this.search(query, page, 100, sort);
      items.push(...result.items);
      if (result.items.length < 100) break;
    }
    return items;
  }

  async file(repo, path) {
    const { response, text } = await this.#get(`https://raw.githubusercontent.com/${repo}/HEAD/${encodeURI(path)}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub answered with error ${response.status}`);
    return text;
  }
}
