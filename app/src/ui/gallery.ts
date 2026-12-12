import {
  COUNTRIES,
  SAMPLES,
  type Sample,
  type CountrySample,
} from "../samples.js";
import { el } from "./dom.js";
import { formatBytes, formatCount, formatMillions } from "./format.js";

export function renderGallery(
  list: HTMLElement,
  onChoose: (sample: Sample) => void,
): void {
  // A link: the page may read from another site only when its own address says so.
  const countries = COUNTRIES.map(({ id, title, points, files, source }) =>
    el(
      "li",
      {},
      el(
        "a",
        { href: `?country=${id}`, class: "sample", "data-country": id },
        thumbnail(id),
        el("strong", {}, title),
        el("span", {}, describe({ points, files })),
        el("span", {}, source),
      ),
    ),
  );
  list.replaceChildren(
    ...countries,
    ...SAMPLES.map((sample) =>
      el(
        "li",
        {},
        el(
          "button",
          {
            type: "button",
            class: "sample",
            "data-sample": sample.id,
            onclick: () => onChoose(sample),
          },
          thumbnail(sample.id),
          el("strong", {}, sample.title),
          el(
            "span",
            {},
            `${formatMillions(sample.points)} points, ${formatBytes(sample.bytes)}`,
          ),
          el("span", {}, sample.source),
        ),
      ),
    ),
  );
}

/** What is open, and the way to some places in it. */
export function renderCountry(
  section: HTMLElement,
  country: CountrySample | null,
  onChoose: (place: CountrySample["places"][number]) => void,
): void {
  section.hidden = country === null;
  if (!country) return section.replaceChildren();
  section.replaceChildren(
    el("h2", {}, country.title),
    el(
      "p",
      {},
      describe(country),
      ". ",
      el(
        "a",
        { href: country.sourceLink, target: "_blank", rel: "noopener" },
        country.source,
      ),
      ...(country.terms
        ? [
            " (",
            el(
              "a",
              { href: country.terms, target: "_blank", rel: "noopener" },
              "terms",
            ),
            ")",
          ]
        : []),
    ),
    el(
      "div",
      { class: "places" },
      ...country.places.map((place) =>
        el(
          "button",
          { type: "button", onclick: () => onChoose(place) },
          place.name,
        ),
      ),
    ),
  );
}

function thumbnail(id: string): HTMLImageElement {
  return el("img", {
    src: `${import.meta.env.BASE_URL}samples/thumbs/${id}.jpg`,
    alt: "",
    width: 480,
    height: 300,
  });
}

function describe({
  points,
  files,
}: Pick<CountrySample, "points" | "files">): string {
  return `${Math.round(points / 1e9)} billion points in ${formatCount(files)} files`;
}
