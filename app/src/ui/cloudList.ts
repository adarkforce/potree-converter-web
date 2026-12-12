import type { StoredOctree } from "potree-converter-web";
import { el } from "./dom.js";
import {
  formatBytes,
  formatDuration,
  formatMillions,
  withoutExtension,
} from "./format.js";

type CloudActions = {
  readonly open: (octree: StoredOctree) => void;
  readonly save: (
    octree: StoredOctree,
    onProgress: (progress: number) => void,
  ) => Promise<void>;
  readonly remove: (octree: StoredOctree) => void;
};

/** The octrees stored on this computer. The one on screen can be saved elsewhere or deleted. */
export function renderClouds(
  list: HTMLElement,
  octrees: readonly StoredOctree[],
  openId: string | null,
  durations: ReadonlyMap<string, number>,
  actions: CloudActions,
): void {
  const focused = list.contains(document.activeElement)
    ? (document.activeElement as HTMLElement).dataset.id
    : undefined;
  list.replaceChildren(
    ...octrees.map((octree) => {
      const isOpen = octree.id === openId;
      const duration = durations.get(octree.id);
      const details = [
        `${formatMillions(octree.points)} points`,
        formatBytes(octree.files.reduce((sum, file) => sum + file.size, 0)),
      ];
      const open = el(
        "button",
        {
          type: "button",
          class: "cloud",
          "data-id": octree.id,
          "aria-current": isOpen ? "true" : undefined,
          title: octree.sourceName,
          onclick: () => actions.open(octree),
        },
        el("strong", {}, withoutExtension(octree.sourceName)),
        el("span", {}, details.join(", ")),
        ...(duration === undefined
          ? []
          : [el("span", {}, `Converted in ${formatDuration(duration)}`)]),
      );
      return el(
        "li",
        {},
        open,
        ...(isOpen ? [actionsFor(octree, actions)] : []),
      );
    }),
  );
  // The list was rebuilt: the keyboard stays where it was.
  if (focused)
    list.querySelector<HTMLElement>(`[data-id="${focused}"]`)?.focus();
}

function actionsFor(octree: StoredOctree, actions: CloudActions): HTMLElement {
  const save = el(
    "button",
    { type: "button", class: "quiet" },
    "Save the octree",
  );
  save.addEventListener("click", async () => {
    save.disabled = true;
    save.textContent = "Saving…";
    try {
      await actions.save(octree, (progress) => {
        save.textContent = `Saving, ${Math.round(progress * 100)}%`;
      });
    } finally {
      save.disabled = false;
      save.textContent = "Save the octree";
    }
  });
  return el(
    "div",
    { class: "row" },
    save,
    el(
      "button",
      { type: "button", class: "quiet", onclick: () => actions.remove(octree) },
      "Delete",
    ),
  );
}
