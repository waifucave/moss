import { spyOn } from "bun:test";
import * as math from "../client/math";

/** Only this reply's Markdown reader throws. Include its words in the error to test the log. */
export function breakMarkdown(...texts: string[]) {
  const real = math.replyMath;
  return spyOn(math, "replyMath").mockImplementation(function (this: ThisParameterType<typeof real>) {
    real.call(this);
    return (_tree: unknown, file: { value: string }) => {
      if (texts.includes(file.value)) throw new RangeError(file.value);
    };
  });
}
