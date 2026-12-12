import type { Display, ViewerState } from "../viewer/cloudViewer.js";
import {
  describeClass,
  ELEVATION_STOPS,
  INTENSITY_STOPS,
  RETURN_COLOURS,
  toCss,
  type ColourMode,
} from "../viewer/appearance/colours.js";
import { byId, el } from "./dom.js";
import { formatMillions, formatValue } from "./format.js";

const MODE_NAMES: Readonly<Record<ColourMode, string>> = {
  rgb: "Colour of the scan",
  elevation: "Elevation",
  intensity: "Intensity",
  classification: "Classification",
  returns: "Returns",
};

/** The controls that change how the cloud is drawn, and the legend of its colours. */
export class DisplayPanel {
  private readonly colour = byId<HTMLSelectElement>("colour");
  private readonly size = byId<HTMLInputElement>("point-size");
  private readonly budget = byId<HTMLInputElement>("point-budget");
  private readonly budgetValue = byId<HTMLOutputElement>("point-budget-value");
  private readonly automatic = byId<HTMLButtonElement>(
    "point-budget-automatic",
  );
  private readonly lighting = byId<HTMLInputElement>("eye-dome-lighting");
  private readonly legend = byId("legend");
  private legendShown = "";

  constructor(private readonly onChange: (display: Display) => void) {
    for (const control of [this.colour, this.size, this.lighting])
      control.addEventListener("input", () => this.changed());
    this.budget.addEventListener("input", () => this.setAutomatic(false));
    this.automatic.addEventListener("click", () => {
      this.setAutomatic(true);
      this.budget.focus();
    });
  }

  /** Offers the colours a new cloud has, starting from the first. */
  offer(modes: readonly ColourMode[]): void {
    this.colour.replaceChildren(
      ...modes.map((mode) => el("option", { value: mode }, MODE_NAMES[mode])),
    );
    this.changed();
  }

  show(state: ViewerState): void {
    // Where the slider ends: what this device has memory for.
    const most = String(Math.floor(state.mostPoints / 250_000) / 4);
    if (this.budget.max !== most) this.budget.max = most;
    this.showBudget(state.points);
    this.showLegend(state);
  }

  private showLegend(state: ViewerState): void {
    const { colour } = this.display();
    const key = JSON.stringify([
      colour,
      state.elevation,
      state.intensity,
      state.classes,
    ]);
    if (key === this.legendShown) return;
    this.legendShown = key;
    this.legend.replaceChildren(...legendFor(colour, state));
  }

  private display(): Display {
    return {
      colour: this.colour.value as ColourMode,
      pointSize: this.size.valueAsNumber,
      points: this.automatic.hidden ? null : this.budget.valueAsNumber * 1e6,
      eyeDomeLighting: this.lighting.checked,
    };
  }

  private changed(): void {
    this.onChange(this.display());
  }

  /** The way back is only there for whoever has moved the slider. */
  private setAutomatic(automatic: boolean): void {
    this.automatic.hidden = automatic;
    if (!automatic) this.showBudget(this.budget.valueAsNumber * 1e6);
    this.changed();
  }

  private showBudget(points: number): void {
    const text = formatMillions(points);
    if (text === this.budgetValue.textContent) return;
    this.budgetValue.textContent = text;
    this.budget.valueAsNumber = points / 1e6;
  }
}

function legendFor(colour: ColourMode, state: ViewerState): HTMLElement[] {
  switch (colour) {
    case "rgb":
      return [];
    case "elevation":
      return scale(toCss(ELEVATION_STOPS), state.elevation);
    case "intensity":
      return scale(toCss(INTENSITY_STOPS), state.intensity);
    case "classification":
      return [swatches(state.classes.map(describeClass))];
    case "returns":
      return [swatches(RETURN_COLOURS)];
  }
}

function scale(
  gradient: string,
  [low, high]: readonly [number, number],
): HTMLElement[] {
  const bar = el("div", { class: "scale" });
  bar.style.background = gradient;
  return [
    bar,
    el(
      "div",
      { class: "row" },
      el("span", {}, formatValue(low, high - low)),
      el("span", {}, formatValue(high, high - low)),
    ),
  ];
}

function swatches(
  entries: readonly { readonly name: string; readonly hex: string }[],
): HTMLElement {
  return el(
    "ul",
    { class: "swatches" },
    ...entries.map(({ name, hex }) => {
      const swatch = el("i", {});
      swatch.style.background = hex;
      return el("li", {}, swatch, name);
    }),
  );
}
