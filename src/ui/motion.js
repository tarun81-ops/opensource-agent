import { animate, stagger, utils } from "animejs";

const calm = matchMedia("(prefers-reduced-motion: reduce)");
export const still = () => calm.matches || document.hidden;

/** Lets the parts of a page that was just opened come in one after the other. */
export function arrive(page) {
  if (still()) return;
  const parts = [...page.querySelectorAll(":scope > header > *, :scope > .hero > *, .stats > div, .sheet > li, .page > h2, .part, .live > *, form.send > *")].filter(part => part.checkVisibility()).slice(0, 24);
  if (!parts.length) return;
  utils.remove(parts);
  animate(parts, { opacity: [0, 1], y: [14, 0], duration: 520, delay: stagger(28), ease: "out(4)", onComplete: () => parts.forEach(tidy) });
}
const tidy = part => { part.style.opacity = part.style.transform = part.style.translate = ""; };

/** One new line in a list that is being watched. */
export function enter(lines) {
  if (still() || !lines.length) return;
  animate(lines, { opacity: [0, 1], x: [-10, 0], duration: 380, delay: stagger(40), ease: "out(3)", onComplete: () => lines.forEach(tidy) });
}

/** Whole numbers run up to their value. */
export function countUp(values) {
  if (still()) return;
  for (const value of values) {
    const end = Number(value.dataset.count), count = { now: 0 };
    if (end > 1) animate(count, { now: end, duration: 700, ease: "out(3)", onUpdate: () => { value.textContent = String(Math.round(count.now)); } });
  }
}

/** Runs once through all ticks of a dial, from one of them to both sides. */
export function ripple(ticks, from = 0) {
  if (still()) return;
  animate(ticks, { y2: [{ to: TICK.out + 10, duration: 160, ease: "out(2)" }, { to: TICK.out, duration: 620, ease: "outElastic(1, .5)" }], delay: stagger(9, { from }) });
}
export const settle = ticks => still() ? ticks.forEach(tick => tick.setAttribute("y2", TICK.out)) : animate(ticks, { y2: TICK.out, duration: 700, ease: "outElastic(1, .5)" });
export const stop = ticks => utils.remove(ticks);
export const TICK = { in: 112, out: 122 };
