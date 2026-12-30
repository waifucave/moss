import { kitText } from "./kit-text";

/** Writes `text` to the clipboard and says whether it was written: a Copy says "Copied" only then. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** What a Copy says when nothing was written. */
export const notCopied = (): string => kitText("moss.kit.not_copied");
