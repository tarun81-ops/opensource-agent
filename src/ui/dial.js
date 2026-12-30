import { make } from "./dom.js";
import { ripple, settle, still, stop, TICK } from "./motion.js";

const TICKS = 120;
const SPACE = "http://www.w3.org/2000/svg";
const draw = (name, values, ...children) => {
  const element = document.createElementNS(SPACE, name);
  for (const [key, value] of Object.entries(values)) element.setAttribute(key, value);
  element.append(...children);
  return element;
};
const point = (radius, degrees) => [Math.sin(degrees * Math.PI / 180) * radius, -Math.cos(degrees * Math.PI / 180) * radius].map(value => value.toFixed(2)).join(" ");
const arc = (radius, from, to) => `M${point(radius, from)}A${radius} ${radius} 0 0 1 ${point(radius, to)}`;

/** The app's instrument: one coloured arc for each stage of a fix, and a ring of ticks that counts the seconds. */
export class Dial {
  constructor(...middle) {
    this.arcs = [0, 1, 2, 3].map(index => draw("path", { d: arc(144, index * 90 + 2.5, index * 90 + 87.5), pathLength: 1, class: `arc s${index}` }));
    const tracks = this.arcs.map((_, index) => draw("path", { d: arc(144, index * 90 + 2.5, index * 90 + 87.5), class: "track" }));
    this.ticks = Array.from({ length: TICKS }, (_, index) => draw("line", { y1: TICK.in, y2: TICK.out, transform: `rotate(${index * 360 / TICKS + 180})` }));
    this.svg = draw("svg", { viewBox: "-160 -160 320 320", "aria-hidden": "true" }, draw("circle", { r: 98, class: "rim" }), draw("g", { class: "ticks" }, ...this.ticks), ...tracks, ...this.arcs);
    this.element = make("div", { className: "dial" }, this.svg, make("div", { className: "middle" }, ...middle));
    this.element.addEventListener("pointermove", event => this.#feel(event));
    this.element.addEventListener("pointerleave", () => settle(this.ticks));
    this.element.addEventListener("click", () => ripple(this.ticks, this.near ?? 0));
  }

  /** The ticks near the pointer reach out to it. */
  #feel({ clientX, clientY }) {
    if (still()) return;
    const box = this.svg.getBoundingClientRect();
    const angle = Math.atan2(clientX - box.x - box.width / 2, box.y + box.height / 2 - clientY) / Math.PI / 2 * TICKS;
    this.near = Math.round(angle + TICKS) % TICKS;
    stop(this.ticks);
    this.ticks.forEach((tick, index) => {
      const away = Math.abs((index - angle + TICKS * 1.5) % TICKS - TICKS / 2);
      tick.setAttribute("y2", TICK.out + 12 * Math.exp(-((away / 5) ** 2)));
    });
  }

  /** stage is the one being worked on, or undefined when nothing runs. seconds lights up the ring once a minute. */
  set({ stage, seconds = 0, busy = false, done = false }) {
    this.arcs.forEach((part, index) => {
      part.classList.toggle("on", done || index <= stage);
      part.classList.toggle("now", !done && index === stage);
    });
    this.element.dataset.stage = stage ?? "";
    this.element.classList.toggle("busy", busy);
    const lit = Math.floor(seconds % 60 / 60 * TICKS);
    this.ticks.forEach((tick, index) => tick.classList.toggle("lit", index < lit));
  }

  wave() {
    ripple(this.ticks, 0);
  }
}
