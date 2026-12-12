import {
  deleteOctree,
  madeByThisConverter,
  listOctrees,
  requestPersistentStorage,
  type StoredOctree,
} from "potree-converter-web";
import { Conversions, type Converted } from "./conversion/conversions.js";
import { CountryFiles } from "./country/countryFiles.js";
import { removeAbandoned, versionNow } from "./conversion/download.js";
import { askedBy, knownFrom, pageOf, sameVersion } from "./conversion/links.js";
import {
  COUNTRIES,
  SAMPLES,
  type Sample,
  type CountrySample,
} from "./samples.js";
import { saveOctree } from "./saveOctree.js";
import "./styles.css";
import { renderClouds } from "./ui/cloudList.js";
import { DisplayPanel } from "./ui/displayPanel.js";
import { byId } from "./ui/dom.js";
import { acceptDroppedFiles } from "./ui/fileDrop.js";
import { formatBytes, formatPoints } from "./ui/format.js";
import { renderCountry, renderGallery } from "./ui/gallery.js";
import { JobList } from "./ui/jobList.js";
import { CloudViewer } from "./viewer/cloudViewer.js";
import type { StandardView } from "./viewer/camera/framing.js";
import {
  ServedFiles,
  StoredFiles,
  UnreadableOctree,
  type OctreeFiles,
} from "./viewer/octreeFiles.js";

const page = document.documentElement;
const message = byId("message");
const pointsShown = byId("points-shown");
const downloaded = byId("downloaded");
const status = byId("status");
const measureButton = byId<HTMLButtonElement>("measure");
const conversions = new Conversions(new JobList(byId("jobs")));
const durations = new Map<string, number>();
/** The stored cloud on screen, or the address of one that is not stored here. */
let openId: string | null = null;
/** This browser can convert and store clouds. Looking at one needs less. */
let canConvert = false;

/** Set by `start`, before anything can use it. */
let viewer: CloudViewer;
const displayPanel = new DisplayPanel((display) => viewer.setDisplay(display));

function createViewer(): Promise<CloudViewer> {
  return CloudViewer.create(byId("viewer"), {
    onState: (state) => {
      pointsShown.textContent = state.inTrouble
        ? "Waiting for the server"
        : `${formatPoints(state.pointsShown)} shown${state.isLacking ? ", some parts could not be read" : ""}`;
      pointsShown.toggleAttribute("data-loading", state.loading);
      page.classList.toggle("loading", state.loading);
      const trouble = state.inTrouble
        ? "The server is not answering. Trying again…"
        : state.isLacking
          ? "Some parts of the cloud could not be loaded."
          : "";
      if (status.textContent !== trouble) status.textContent = trouble;
      status.hidden = trouble === "";
      downloaded.textContent = state.bytesRead
        ? `${formatBytes(state.bytesRead)} downloaded`
        : "";
      displayPanel.show(state);
    },
    onLost: (reason) =>
      void attempt(async () => {
        await showSamples();
        throw reason;
      }),
  });
}

async function refreshClouds(): Promise<void> {
  if (!canConvert) return;
  const octrees = await listOctrees();
  byId("clouds-section").hidden = octrees.length === 0;
  renderClouds(byId("clouds"), octrees, openId, durations, {
    open: (octree) => void attempt(() => showStored(octree)),
    save: (octree, onProgress) => attempt(() => saveOctree(octree, onProgress)),
    remove: (octree) => void attempt(() => remove(octree)),
  });
}

/** Runs something the person asked for and says so when it does not work. */
async function attempt(action: () => Promise<void>): Promise<void> {
  message.textContent = "";
  try {
    await action();
  } catch (error) {
    message.textContent =
      error instanceof Error ? error.message : String(error);
  }
}

/** `unreadable` is what to say when the files are there and are not those of a cloud. Says nothing when something else was opened in the meantime. */
async function show(
  id: string,
  files: OctreeFiles,
  unreadable: string,
): Promise<void> {
  openId = id;
  renderCountry(byId("country"), null, () => {});
  const modes = await viewer.open(files).catch(async (cause: unknown) => {
    if (openId !== id) return [];
    await showSamples();
    throw cause instanceof UnreadableOctree
      ? cause
      : new Error(unreadable, { cause });
  });
  if (openId !== id) return;
  displayPanel.offer(modes);
  setMeasuring(false);
  page.classList.add("cloud-open");
  showPanel(false);
  await refreshClouds();
}

function showStored({ id }: StoredOctree): Promise<void> {
  return show(
    id,
    new StoredFiles(id),
    "This cloud could not be opened. It may have been deleted in another tab.",
  );
}

/** `drop`: when it will not be shown, it stops its workers. */
type Opening = { show(): Promise<void>; drop(): void };

/**
 * Starts what the page's address asks for and does not need the viewer: a country's list, a served cloud's metadata.
 * They come while the GPU is set up. What it returns shows them, once there is a viewer. Sets nothing else, so that
 * a browser that cannot draw still says why.
 */
function startOpening(asked: URLSearchParams): Opening | null {
  const address = asked.get("octree");
  if (address !== null) {
    const files = URL.canParse(address, location.href)
      ? new ServedFiles(address).prefetch()
      : null;
    return { show: () => showServed(address, files), drop: () => {} };
  }
  const name = asked.get("country");
  if (name === null) return null;
  const country = COUNTRIES.find(({ id }) => id === name);
  const files = country ? openCountry(country) : null;
  void files?.catch(() => {}); // showCountry says why, unless the viewer could not be made
  return {
    show: () => showCountry(name, files),
    drop: () =>
      void files?.then(
        (opened) => opened.close(),
        () => {},
      ),
  };
}

/** A cloud on a web server: /?octree=https://example.org/cloud/metadata.json */
async function showServed(
  address: string,
  files: ServedFiles | null = null,
): Promise<void> {
  if (!URL.canParse(address, location.href))
    throw new Error("The link to this cloud is not complete.");
  await show(
    address,
    files ?? new ServedFiles(address),
    "The address in this link is not that of a Potree 2 cloud.",
  );
}

function openCountry(country: CountrySample): Promise<CountryFiles> {
  return CountryFiles.open(
    `${import.meta.env.BASE_URL}countries/${country.id}.bin`,
    Math.min(6, Math.max(1, Math.floor(navigator.hardwareConcurrency / 2))),
  );
}

/** A whole country, read from the files that it is published in: /?country=netherlands. `opening`: its list, if already asked for. */
async function showCountry(
  asked: string,
  opening: Promise<CountryFiles> | null = null,
): Promise<void> {
  const country = COUNTRIES.find(({ id }) => id === asked);
  if (!country) throw new Error("This country is not here yet.");
  const id = `country ${country.id}`;
  openId = id;
  const files = await (opening ?? openCountry(country)).catch(
    (error: unknown) => {
      if (openId === id) openId = null;
      throw error;
    },
  );
  if (openId !== id) return files.close(); // something else was opened while the list was on its way
  await show(id, files, "This country could not be opened.");
  if (openId === id)
    renderCountry(byId("country"), country, ({ at, from }) => {
      viewer.flyTo(at, from);
      showPanel(false);
    });
}

/** On a phone, where the panel is not beside the picture but over it. */
function showPanel(open: boolean): void {
  page.classList.toggle("panel-open", open);
  byId("panel").setAttribute("aria-expanded", String(open));
  byId("panel").textContent = open ? "Close" : "Menu";
}
byId("panel").addEventListener("click", () =>
  showPanel(!page.classList.contains("panel-open")),
);

async function showSamples(): Promise<void> {
  openId = null;
  renderCountry(byId("country"), null, () => {});
  viewer.close();
  page.classList.remove("cloud-open");
  await refreshClouds();
}

async function remove(octree: StoredOctree): Promise<void> {
  if (
    !confirm(
      `Delete the octree of ${octree.sourceName}? The original file stays where it is.`,
    )
  )
    return;
  if (openId === octree.id) await showSamples();
  await deleteOctree(octree.id);
  await refreshClouds();
}

/** Shows what was converted, unless the person has opened something else in the meantime. `older` is shown when there is nothing new. */
async function showWhenDone(
  conversion: Promise<Converted | null>,
  older: StoredOctree | null = null,
): Promise<void> {
  const openBefore = openId;
  const converted = await conversion;
  if (!converted) {
    if (older && openId === openBefore) await showStored(older);
    return;
  }
  if (converted.milliseconds !== null)
    durations.set(converted.octree.id, converted.milliseconds);
  void requestPersistentStorage();
  if (openId === openBefore) await showStored(converted.octree);
  else await refreshClouds();
}

function convertFiles(files: readonly File[]): void {
  if (!canConvert) return; // dropped before the check, or where it failed
  for (const file of files)
    void attempt(() => showWhenDone(conversions.convertFile(file)));
}

async function openSample(sample: Sample): Promise<void> {
  const stored = (await listOctrees()).find(
    (octree) =>
      octree.sourceName === sample.file && octree.sourceBytes === sample.bytes,
  );
  await (stored && madeByThisConverter(stored)
    ? showStored(stored)
    : showWhenDone(conversions.convertSample(sample), stored ?? null));
}

/** A file on the web: /?file=https://example.org/scan.laz. Downloaded again only when it, or the converter, has changed. */
async function openLink(link: string): Promise<void> {
  const asked = askedBy(link);
  if (asked.kind === "octree") return location.replace(pageOf(asked));
  const { address } = asked;
  const known = knownFrom(address);
  const stored =
    known && (await listOctrees()).find(({ id }) => id === known.id);
  if (known && stored) {
    const openBefore = openId;
    const now = await versionNow(address);
    if (openId !== openBefore) return;
    if (
      now === null ||
      (sameVersion(now, known) && madeByThisConverter(stored))
    )
      return showStored(stored);
  }
  await showWhenDone(conversions.convertLink(address), stored ?? null);
}

function setMeasuring(measuring: boolean): void {
  measureButton.setAttribute("aria-pressed", String(measuring));
  viewer.setMeasuring(measuring);
}

function listen(): void {
  const input = byId<HTMLInputElement>("file");
  input.addEventListener("change", () => {
    convertFiles([...(input.files ?? [])]);
    input.value = "";
  });
  acceptDroppedFiles(convertFiles);
  byId<HTMLFormElement>("link-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void attempt(async () =>
      location.assign(pageOf(askedBy(byId<HTMLInputElement>("link").value))),
    );
  });
  byId("show-samples").addEventListener(
    "click",
    () => void attempt(showSamples),
  );
  measureButton.addEventListener("click", () =>
    setMeasuring(measureButton.getAttribute("aria-pressed") !== "true"),
  );
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    "[data-view]",
  )) {
    button.addEventListener("click", () =>
      viewer.goTo(button.dataset.view as StandardView),
    );
  }
  // Another tab may have converted or deleted something.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshClouds();
  });
  renderGallery(
    byId("samples"),
    (sample) => void attempt(() => openSample(sample)),
  );
}

async function start(): Promise<void> {
  const asked = new URLSearchParams(location.search);
  const opening = startOpening(asked);
  try {
    viewer = await createViewer();
  } catch {
    opening?.drop();
    return giveUp(
      "This browser cannot draw in 3D: WebGL 2 is missing or turned off.",
    );
  }
  Object.assign(window, { viewer });
  listen();
  if (opening) void attempt(opening.show);
  const support = await conversions.checkSupport();
  canConvert = support.ok;
  if (!support.ok) return cannotConvert(support.reason);
  // Until here a file would have been chosen, or a link sent, for nothing.
  for (const control of [
    byId<HTMLInputElement>("file"),
    byId("link-form").querySelector("button")!,
  ])
    control.disabled = false;
  await refreshClouds();
  void removeAbandoned();
  if (opening) return;
  const link = asked.get("file");
  if (link !== null) return openLink(link);
  const sample = SAMPLES.find(({ id }) => id === asked.get("sample"));
  if (sample) await openSample(sample);
}

/** Nothing can be shown. */
function giveUp(reason: string): void {
  page.classList.add("unsupported");
  tell(reason);
}

/** Octrees on a server can still be shown, countries among them. */
function cannotConvert(reason: string): void {
  page.classList.add("cannot-convert");
  tell(reason);
}

function tell(reason: string): void {
  if (openId === null && message.textContent === "")
    message.textContent = reason;
}

void attempt(start);
