import { animate, stagger, utils } from "animejs";

const calm = matchMedia("(prefers-reduced-motion: reduce)");
export const still = () => calm.matches || document.hidden;

/** Lets the parts of a page that was just opened come in one after the other. */
export function arrive(page) {
  if (still()) return;
  const parts = [...page.querySelectorAll(":scope > header > *, :scope > .hero > *, .stats > div, .sheet > li, .page > h2, .part, .live > *, form.send > *")].filter(part => part.checkVisibility()).slice(0, 24);
  if (!parts.length) return;
  utils.remove(parts);
  animate(parts, { opacity: [0, 1], y: [10, 0], duration: 420, delay: stagger(22), ease: "out(4)", onComplete: () => parts.forEach(tidy) });
}
const tidy = part => { part.style.opacity = part.style.transform = part.style.translate = ""; };

/** One new line in a list that is being watched. */
export function enter(lines) {
  if (still() || !lines.length) return;
  animate(lines, { opacity: [0, 1], x: [-10, 0], duration: 380, delay: stagger(40), ease: "out(3)", onComplete: () => lines.forEach(tidy) });
}

const rows = place => [...place.querySelectorAll(".sheet > [data-row]")];
let opening = false;

/** A page that is just being opened shows its rows by itself, so nothing should move to a new place there. */
export function opened(draw) {
  opening = true;
  try { draw(); } finally { opening = false; }
}

/** Call before a list is drawn again, and the answer after it: rows glide to their new place, and new rows come in. */
export function moving(place) {
  const before = still() || opening || !place.checkVisibility() ? [] : rows(place);
  const places = new Map(before.map(row => [row.dataset.row, row.getBoundingClientRect().top]));
  return () => {
    if (!places.size) return;
    let fresh = 0;
    for (const row of rows(place).slice(0, 40)) {
      const from = places.get(row.dataset.row), way = from - row.getBoundingClientRect().top;
      if (Math.abs(way) < 1) continue;
      if (Math.abs(way) < 500) row.animate({ translate: [`0 ${way}px`, "0 0"] }, { duration: 420, easing: "cubic-bezier(.16, 1, .3, 1)" });
      else row.animate({ opacity: [0, 1], translate: ["0 10px", "0 0"] }, { duration: 320, delay: Math.min(fresh++, 12) * 22, easing: "cubic-bezier(.16, 1, .3, 1)", fill: "backwards" });
    }
  };
}

export function rise(element) {
  if (!still()) element.animate({ opacity: [0, 1], translate: ["0 8px", "0 0"] }, { duration: 300, easing: "cubic-bezier(.16, 1, .3, 1)" });
}
export function bump(element) {
  if (!still()) element.animate({ scale: [1, 1.35, 1] }, { duration: 420, easing: "ease-out" });
}

/** The ticks of the dial fly out from a point when something was achieved. */
export function cheer(element) {
  if (still() || !element?.checkVisibility()) return;
  const { left, top, width, height } = element.getBoundingClientRect();
  const sparks = document.createElement("div");
  sparks.className = "sparks";
  sparks.setAttribute("aria-hidden", "true");
  sparks.style.left = `${left + Math.min(width, 320) / 2}px`;
  sparks.style.top = `${top + height / 2}px`;
  const ticks = Array.from({ length: 32 }, (_, index) => {
    const tick = document.createElement("i");
    tick.style.background = `var(--s${index % 4})`;
    sparks.append(tick);
    return tick;
  });
  document.body.append(sparks);
  const flights = ticks.map((tick, index) => {
    const turn = index * 360 / ticks.length, far = 90 + index * 37 % 70;
    return tick.animate({ transform: [`rotate(${turn}deg) translateY(-20px) scaleY(.2)`, `rotate(${turn}deg) translateY(-${far}px) scaleY(1)`, `rotate(${turn}deg) translateY(-${far + 26}px) scaleY(0)`] }, { duration: 760 + index * 53 % 240, easing: "cubic-bezier(.16, 1, .3, 1)", fill: "both" }).finished;
  });
  Promise.allSettled(flights).then(() => sparks.remove());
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
