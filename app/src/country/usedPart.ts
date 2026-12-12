/**
 * How much of a COPC node to ask for in the first read: the layers that are drawn come first in it, the others after.
 * A first read that is short costs a second one, a round trip later; one that is long costs bytes. Learnt for each survey
 * on the page, from what all the workers found, so that the first nodes of every worker gain from it.
 */

/** The nodes that the estimate remembers. */
const SEEN = 16;
/** Above the largest part that was needed among them. */
const MARGIN = 0.03;
/**
 * Before any node of a survey has come. Measured: AHN4 tiles need 0.76, the overviews 0.62-0.69, Swiss nodes about 0.8.
 * Not more, and not whole nodes: the first nodes are all asked for at once, on a line that is full, so what they over-read
 * delays the first picture (on /?country=netherlands, 0.85 and whole small nodes did not bring it sooner).
 */
const FIRST_PART = 0.8;

/** The parts that the last nodes of one survey needed. */
export class UsedPart {
  /** `survey`: its number among those of the page, which the workers send back with what a node needed. */
  constructor(readonly survey = 0) {}
  private readonly seen = new Float32Array(SEEN);
  private count = 0;
  private largest = 0;

  /** The part of a node to ask for first. */
  partFor(): number {
    return this.count === 0 ? FIRST_PART : Math.min(1, this.largest + MARGIN);
  }

  /** A node of this survey needed this part of its bytes. */
  note(part: number): void {
    if (!(part > 0 && part <= 1)) return;
    this.seen[this.count % SEEN] = part;
    this.count += 1;
    let largest = 0;
    for (let i = Math.min(this.count, SEEN) - 1; i >= 0; i--)
      largest = Math.max(largest, this.seen[i]!);
    this.largest = largest;
  }
}

/** The estimates of the surveys of a cloud. A survey is the files in one folder, with one kind of points. */
export class UsedParts {
  private readonly bySurvey = new Map<string, UsedPart>();
  private readonly byFile = new WeakMap<object, UsedPart>();
  private readonly all: UsedPart[] = [];

  /** By its number: a node that nobody waits for any more still tells what it needed. */
  at(survey: number): UsedPart | undefined {
    return this.all[survey];
  }

  /** `addresses`: the file's, as the source has them, before they are turned to spread the reads. */
  of(
    file: object,
    addresses: readonly string[],
    format: number,
    recordBytes: number,
  ): UsedPart {
    const known = this.byFile.get(file);
    if (known) return known;
    const address = addresses[0] ?? "";
    const survey = `${address.slice(0, address.lastIndexOf("/") + 1)} ${format} ${recordBytes}`;
    let used = this.bySurvey.get(survey);
    if (!used) {
      used = new UsedPart(this.all.length);
      this.all.push(used);
      this.bySurvey.set(survey, used);
    }
    this.byFile.set(file, used);
    return used;
  }
}
