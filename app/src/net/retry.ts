/** A phone's line can drop for a moment: the address is asked for again, after 1, 2 and 4 seconds, before the page gives up. */
const WAITS = [1_000, 2_000, 4_000] as const;

export async function fetchAgain(address: string): Promise<Response> {
  for (const wait of WAITS) {
    try {
      return await fetch(address);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return fetch(address);
}
