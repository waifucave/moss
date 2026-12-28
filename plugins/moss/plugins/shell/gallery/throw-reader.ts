// Only in the two reply-catch pictures. Fail in the reader, before React has made any of the blocks.
import { replyMath as read } from "../../conversation/client/math";
export { Formula } from "../../conversation/client/math";

export const sample = "**Monday, north bed**\n\nThe first beans have sprouted. Two spots near the gate are still empty.\nCheck again on Thursday.";
export function replyMath(this: ThisParameterType<typeof read>) {
  read.call(this);
  return (_tree: unknown, file: { value: string }) => {
    if (file.value === sample) throw new RangeError(sample);
  };
}
