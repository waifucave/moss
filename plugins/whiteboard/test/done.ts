import { act, waitFor } from "@testing-library/react";
import { settle } from "@waifucave/moss-plugin-sdk/ui/testing";

/** Once a page is done with what was begun. Opening, saving and refreshing hash the file off this thread, for as long as a busy machine takes; the page
 *  says it is busy, and is locked, until then. A fixed number of turns of the loop isn't long enough there. */
export async function done(): Promise<void> {
  await act(() => settle());
  await waitFor(() => { if (document.querySelector("[data-busy]") !== null) throw new Error("the page is still busy"); }, { timeout: 4_000 });
  await act(() => settle());
}
