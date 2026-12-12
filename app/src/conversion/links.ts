/** What a link in this page's own address asks for: /?file=<address> is converted, /?octree=<address> is shown as it is. */
export type Asked = {
  readonly kind: "file" | "octree";
  readonly address: string;
};

const WEB: ReadonlySet<string> = new Set(["http:", "https:"]);
const THIS_COMPUTER: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

/** From what somebody pasted. Throws, with a message for that person, when it is not a link to the web. */
export function askedBy(text: string): Asked {
  const trimmed = text.trim();
  const url = URL.canParse(trimmed) ? new URL(trimmed) : null;
  if (!url || !WEB.has(url.protocol))
    throw new Error("This is not a link. It has to begin with https://");
  // A page on https may not read from http, except from this computer, and most servers have both.
  if (location.protocol === "https:" && !THIS_COMPUTER.has(url.hostname))
    url.protocol = "https:";
  return {
    kind: url.pathname.endsWith("/metadata.json") ? "octree" : "file",
    address: url.href,
  };
}

/** A page of its own for each link: which sites a page may read from follows from its address (connect.js). */
export function pageOf({ kind, address }: Asked): string {
  return `${location.pathname}?${new URLSearchParams({ [kind]: address })}`;
}

/** What a server says about a file before sending it, null where it says nothing. */
export type Version = {
  readonly bytes: number | null;
  readonly modified: string | null;
};
export type Known = Version & { readonly id: string };

/** Other applications may be on the same origin, as on GitHub Pages. */
const KEY = "potree-converter-web:links";
/** Of the links opened last. */
const REMEMBERED = 50;

/** The octree that was made from this link, and the version of the file it was made from. */
export function knownFrom(address: string): Known | null {
  return remembered().find(([link]) => link === address)?.[1] ?? null;
}

export function sameVersion(one: Version, other: Version): boolean {
  return one.bytes === other.bytes && one.modified === other.modified;
}

export function remember(address: string, version: Version, id: string): void {
  const others = remembered().filter(([link]) => link !== address);
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify(
        [[address, { ...version, id }], ...others].slice(0, REMEMBERED),
      ),
    );
  } catch {
    // Without it the file is downloaded again, and found converted.
  }
}

function remembered(): readonly (readonly [address: string, known: Known])[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}
