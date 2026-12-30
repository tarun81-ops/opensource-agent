const MAX_RECORDS = 2000;
const amount = value => Number.isFinite(value) && value > 0 ? value : 0;

/** One run of Claude: writing a fix, checking its parts again, or rating issues. */
export function record(records, { id = "", kind, repo = "", number = 0, title = "", at = Date.now(), tokens, cost, time, steps, limit, billed = false, result }) {
  if (!amount(tokens)) return records;
  return [...records, { id, kind, repo, number, title, at, tokens, cost: amount(cost), time: amount(time), steps: amount(steps), limit: amount(limit), billed, result }].slice(-MAX_RECORDS);
}

/** Adds up the runs of each issue, the most expensive first. Rating is one line, because it is shared by many issues. */
export function summary(records, since = 0) {
  const groups = new Map();
  for (const run of records) {
    if (run.at < since) continue;
    const key = run.kind === "rate" ? "" : run.kind === "chat" ? `chat ${run.repo}` : run.id;
    const group = groups.get(key) ?? { ...run, id: key, runs: 0, tokens: 0, cost: 0, time: 0, steps: 0, limit: 0, billed: 0 };
    for (const name of ["tokens", "cost", "time", "steps", "limit"]) group[name] += run[name];
    if (run.billed) group.billed += run.cost;
    group.runs++;
    group.result = run.result;
    groups.set(key, group);
  }
  const rows = [...groups.values()].sort((a, b) => b.tokens - a.tokens);
  const sum = name => rows.reduce((total, row) => total + row[name], 0);
  return { rows, tokens: sum("tokens"), cost: sum("cost"), billed: sum("billed"), fixes: rows.filter(row => row.result === "fixed").length };
}

export const monthStart = (now = new Date()) => new Date(now.getFullYear(), now.getMonth(), 1).getTime();
