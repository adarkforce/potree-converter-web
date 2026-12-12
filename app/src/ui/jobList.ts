import { el } from "./dom.js";

export type Job = {
  /** `fraction` null: not started yet. */
  show(step: string, fraction: number | null): void;
  fail(message: string): void;
  remove(): void;
};

const SVG = "http://www.w3.org/2000/svg";
const RADIUS = 44;
const ROUND = 2 * Math.PI * RADIUS;
/** Dots inside the ring, that light up one after another: a small cloud being sorted. */
const DOTS = 12;

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Readonly<Record<string, string | number>>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes))
    element.setAttribute(name, String(value));
  return element;
}

/** A ring that fills as the work goes on, or turns while its end is not known. */
function loader(): {
  readonly element: HTMLElement;
  set(fraction: number | null): void;
} {
  const arc = svg("circle", {
    class: "arc",
    cx: 50,
    cy: 50,
    r: RADIUS,
    "stroke-dasharray": ROUND,
    "stroke-dashoffset": ROUND * 0.75,
  });
  const ring = svg("svg", { viewBox: "0 0 100 100", "aria-hidden": "true" });
  ring.append(
    svg("circle", { class: "track", cx: 50, cy: 50, r: RADIUS }),
    arc,
  );
  const dots = el(
    "div",
    { class: "dots", "aria-hidden": "true" },
    ...Array.from({ length: DOTS }, (_, i) => {
      const dot = el("i");
      dot.style.animationDelay = `${((i * 7) % DOTS) * 0.11}s`;
      return dot;
    }),
  );
  const element = el("div", { class: "loader waiting" }, ring, dots);
  return {
    element,
    set: (fraction) => {
      element.classList.toggle("waiting", fraction === null);
      arc.setAttribute(
        "stroke-dashoffset",
        String(fraction === null ? ROUND * 0.75 : ROUND * (1 - fraction)),
      );
    },
  };
}

/** The files being converted, over the picture, and those that could not be. */
export class JobList {
  constructor(private readonly list: HTMLElement) {}

  add(name: string, onCancel: () => void): Job {
    const ring = loader();
    const bar = el("progress", { max: 1, "aria-label": name });
    const step = el("span", {}, "Getting ready");
    const cancel = el(
      "button",
      { type: "button", class: "quiet", onclick: onCancel },
      "Cancel",
    );
    const row = el(
      "li",
      { class: "job" },
      ring.element,
      el("strong", {}, name),
      step,
      bar,
      cancel,
    );
    this.list.append(row);
    return {
      show: (text, fraction) => {
        step.textContent =
          fraction === null ? text : `${text}, ${Math.round(fraction * 100)}%`;
        ring.set(fraction);
        if (fraction === null) bar.removeAttribute("value");
        else bar.value = fraction;
      },
      fail: (message) => {
        const close = el(
          "button",
          { type: "button", class: "quiet", onclick: () => row.remove() },
          "Close",
        );
        row.classList.add("failed");
        row.replaceChildren(
          el("strong", {}, name),
          el("p", { role: "alert" }, message),
          close,
        );
      },
      remove: () => row.remove(),
    };
  }
}
