/** As the archive has it, or the points that were decoded from it: see compact.ts. */
type Form = "laz" | "points";
export type Stored = {
  readonly form: Form;
  readonly bytes: Uint8Array<ArrayBuffer>;
};
type Kept = {
  readonly cache: Cache;
  readonly url: string;
  readonly form: Form;
};
type Generation = {
  readonly name: string;
  readonly cache: Cache;
  bytes: number;
};

/** The file and the place in it, the number of bytes and their form: the index is made from the names alone. */
const urlOf = (address: string, offset: number, { form, bytes }: Stored) =>
  `${address}?node=${offset}&bytes=${bytes.length}&form=${form}`;
const keyOf = (address: string, offset: number) => `${address} ${offset}`;

/** Older ones were "nodes <worker> of <count> <half>". */
const PREFIX = "nodes v2 ";

/** Those of older versions, and of as many workers as there were before. */
async function clearOthers(name: string): Promise<void> {
  const count = name.replace(/^.* of /, " of ");
  for (const old of await caches.keys()) {
    if (
      old.startsWith("nodes ") &&
      !(old.startsWith(PREFIX) && old.replace(/ \d$/, "").endsWith(count))
    )
      await caches.delete(old);
  }
}

/**
 * Nodes that have been downloaded, in the browser's storage. The line is what a
 * country waits for, and people come back to where they were. Each worker has two
 * halves: when one is full, the other is emptied and goes on. Without storage, or
 * without room in it, nothing is kept and nothing is said.
 */
export class NodeCache {
  private readonly kept = new Map<string, Kept>();
  private writing: Promise<unknown> = Promise.resolve();

  private constructor(
    private generations: readonly [current: Generation, older: Generation],
    private readonly mostBytes: number,
  ) {}

  /** `name`: of the worker. `mostBytes`: of each half. */
  static async open(
    name: string,
    mostBytes: number,
  ): Promise<NodeCache | null> {
    try {
      await clearOthers(name);
      const open = async (half: number): Promise<Generation> => ({
        name: `${PREFIX}${name} ${half}`,
        cache: await caches.open(`${PREFIX}${name} ${half}`),
        bytes: 0,
      });
      const result = new NodeCache(
        await Promise.all([open(0), open(1)]),
        mostBytes,
      );
      for (const generation of result.generations)
        for (const { url } of await generation.cache.keys())
          result.note(generation, url);
      // The fuller one is the older: the other took its place.
      if (
        result.generations[0].bytes > result.generations[1].bytes &&
        result.generations[1].bytes > 0
      )
        result.swap();
      return result;
    } catch {
      return null;
    }
  }

  async read(address: string, offset: number): Promise<Stored | null> {
    const found = this.kept.get(keyOf(address, offset));
    if (!found) return null;
    try {
      const answer = await found.cache.match(found.url);
      const bytes = answer && new Uint8Array(await answer.arrayBuffer());
      const stored = bytes && { form: found.form, bytes };
      if (stored && found.url === urlOf(address, offset, stored)) return stored;
    } catch {
      /* as if it were not there */
    }
    this.kept.delete(keyOf(address, offset));
    return null;
  }

  /** One after the other: a half that is full is full for all of them. */
  write(address: string, offset: number, stored: Stored): Promise<void> {
    const written = this.writing.then(() =>
      this.writeNow(address, offset, stored),
    );
    this.writing = written;
    return written;
  }

  private async writeNow(
    address: string,
    offset: number,
    stored: Stored,
  ): Promise<void> {
    try {
      if (this.generations[0].bytes + stored.bytes.length > this.mostBytes)
        await this.startAnother();
      const [current] = this.generations;
      const url = urlOf(address, offset, stored);
      await current.cache.put(url, new Response(stored.bytes));
      this.note(current, url);
    } catch {
      /* no room: it is downloaded again */
    }
  }

  private async startAnother(): Promise<void> {
    const [, older] = this.generations;
    for (const [key, { cache }] of this.kept)
      if (cache === older.cache) this.kept.delete(key);
    await caches.delete(older.name);
    this.generations = [
      { name: older.name, cache: await caches.open(older.name), bytes: 0 },
      this.generations[0],
    ];
  }

  private swap(): void {
    this.generations = [this.generations[1], this.generations[0]];
  }

  private note(generation: Generation, url: string): void {
    const { origin, pathname, searchParams } = new URL(url);
    generation.bytes += Number(searchParams.get("bytes"));
    const key = keyOf(origin + pathname, Number(searchParams.get("node")));
    const form = searchParams.get("form") === "points" ? "points" : "laz";
    // A node can be there twice: as it came, when it was given up, and decoded later.
    if (form === "points" || this.kept.get(key)?.form !== "points")
      this.kept.set(key, { cache: generation.cache, url, form });
  }
}
