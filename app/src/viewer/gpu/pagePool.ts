/** Points in a page. A node takes whole ones, anywhere: nothing is ever moved to make room. */
export const PAGE_POINTS = 1024;

/** Which pages of the GPU's buffers are free. The buffers ("banks") are added as they are needed. */
export class PagePool {
  private readonly free: number[] = [];
  private banks = 0;
  private taken = 0;

  constructor(
    readonly pagesPerBank: number,
    private readonly mostBanks: number,
    private readonly addBank: (bank: number) => void,
  ) {}

  get pages(): number {
    return this.taken;
  }

  /** The numbers of the pages for so many points, or null when there is no room. */
  take(points: number): Uint32Array | null {
    const wanted = Math.ceil(points / PAGE_POINTS);
    while (this.free.length < wanted) {
      if (this.banks === this.mostBanks) return null;
      const first = this.banks * this.pagesPerBank;
      this.addBank(this.banks++);
      // The last is taken first: pages that follow each other are written at once.
      for (let page = first + this.pagesPerBank - 1; page >= first; page--)
        this.free.push(page);
    }
    this.taken += wanted;
    return Uint32Array.from({ length: wanted }, () => this.free.pop()!);
  }

  give(pages: Uint32Array): void {
    this.taken -= pages.length;
    for (let i = pages.length - 1; i >= 0; i--) this.free.push(pages[i]!);
  }
}
