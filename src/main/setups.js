const UNITS = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };

export function bytes(text) {
  const [, number, unit] = /^([\d.]+)\s?(B|kB|MB|GB|TB)$/.exec(text) ?? [];
  if (!unit) throw new Error(`Docker gave a size that is not known: ${text}`);
  return Math.round(Number(number) * UNITS[unit]);
}

export const inGB = size => `${Number((size / 1e9).toFixed(1))} GB`;

/** The setups that have to go to stay within the limit: those that never fit, then the ones unused for longest. */
export function tooMany(setups, limit) {
  const gone = setups.filter(({ size }) => size > limit);
  const rest = setups.filter(({ size }) => size <= limit).sort((a, b) => a.used - b.used);
  let total = rest.reduce((sum, { size }) => sum + size, 0);
  while (total > limit) {
    total -= rest[0].size;
    gone.push(rest.shift());
  }
  return gone;
}
