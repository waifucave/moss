// A message followed while the bot writes it: its words are read out of the tool call as the model writes the call (`input_json_delta`), so the person sees each
// bubble when it is whole and not all of them at the end. Only the top-level `body` of the call's JSON, and the message it answers (`replyTo`, asked for
// before the words), or `text` and `reply_to` as they were called before; whatever else stands in it is passed over.
export class WordsOfCall {
  #raw = "";
  #at = 0;
  #depth = 0;
  /** Inside a string: a key's, the text's, or any other one. */
  #in: "key" | "text" | "reply" | "other" | undefined;
  #key = "";
  #afterColon = false;

  /** The message it says it answers. */
  replyTo: string | undefined;
  /** The message's text is written to its end. */
  whole = false;

  /** More of the call's JSON: what the message's text gains by it. */
  push(json: string): string {
    this.#raw += json;
    let out = "";
    for (; this.#at < this.#raw.length; this.#at++) {
      const c = this.#raw[this.#at]!;
      if (this.#in === undefined) {
        if (c === "\"") { this.#in = this.#depth !== 1 ? "other" : !this.#afterColon ? "key" : this.#key === "body" || this.#key === "text" ? "text" : this.#key === "replyTo" || this.#key === "reply_to" ? "reply" : "other"; if (this.#in === "key") this.#key = ""; }
        else if (c === "{" || c === "[") this.#depth++;
        else if (c === "}" || c === "]") this.#depth--;
        else if (this.#depth === 1 && c === ":") this.#afterColon = true;
        else if (this.#depth === 1 && c === ",") this.#afterColon = false;
        continue;
      }
      if (c === "\"") { if (this.#in === "text") this.whole = true; this.#in = undefined; continue; }
      let said = c;
      if (c === "\\") {
        // An escape that isn't whole yet waits for the rest, and so does the first half of a pair.
        const m = /^\\(?:u([0-9a-fA-F]{4})|([^u]))/.exec(this.#raw.slice(this.#at, this.#at + 6));
        if (m === null) break;
        said = m[1] === undefined ? ESCAPES[m[2]!] ?? m[2]! : String.fromCharCode(Number.parseInt(m[1], 16));
        this.#at += m[0].length - 1;
      }
      if (this.#in === "text") out += said; else if (this.#in === "key") this.#key += said; else if (this.#in === "reply") this.replyTo = (this.replyTo ?? "") + said;
    }
    // Read to here: only what waits is kept.
    this.#raw = this.#raw.slice(this.#at);
    this.#at = 0;
    return this.#whole(out);
  }

  #half = "";
  /** Never half of a pair (an emoji written as two escapes). */
  #whole(text: string): string {
    const all = this.#half + text;
    this.#half = /[\ud800-\udbff]$/.test(all) ? all.slice(-1) : "";
    return this.#half === "" ? all : all.slice(0, -1);
  }
}
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };
