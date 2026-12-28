import type { Code, Construct, State, Token } from "micromark-util-types";
import temml from "temml";

declare module "micromark-util-types" {
  interface TokenTypeMap { replyMath: "replyMath"; replyMathData: "replyMathData" }
}

// Tokenize before Markdown consumes backslashes, subscripts or stars. Code spans and
// fences consume their own contents, so these constructs never see them.
const formula: Construct = {
  tokenize(effects, ok, nok) {
    let slash = false, display = false, length = 0, last: Code = null, open = false;
    // Markdown wants a line ending in a token of its own, also in the middle of a formula.
    const take = (c: Code) => { if (!open) { effects.enter("replyMathData"); open = true; } effects.consume(c); };
    const shut = () => { if (open) { effects.exit("replyMathData"); open = false; } };
    const space = (c: Code) => c === 32 || (c !== null && c < 0);
    const finish: State = c => {
      if (!length || (!slash && !display && (space(last) || (c !== null && c >= 48 && c <= 57)))) return nok(c);
      shut();
      effects.exit("replyMath");
      return ok(c);
    };
    const body: State = c => {
      if (c === null || length > 8192 || (!display && c < -2)) return nok(c);
      if (c < -2) {
        shut();
        effects.enter("lineEnding");
        effects.consume(c);
        effects.exit("lineEnding");
        length++;
        last = c;
        return body;
      }
      if (!slash && c === 36) {
        take(c);
        if (!display) return finish;
        return next => {
          if (next !== 36) return nok(next);
          take(next);
          return finish;
        };
      }
      if (c === 92) {
        take(c);
        return next => {
          if (next === null) return nok(next);
          if (next < -2) return body(next);
          take(next);
          if (slash && next === (display ? 93 : 41)) return finish;
          length += 2;
          last = next;
          return body;
        };
      }
      length++;
      last = c;
      take(c);
      return body;
    };
    return c => {
      if (c === null) return nok(c);
      effects.enter("replyMath");
      slash = c === 92;
      take(c);
      return next => {
        if (slash && next !== 40 && next !== 91) return nok(next);
        if (next === null || (!slash && space(next))) return nok(next);
        display = slash ? next === 91 : next === 36;
        if (!slash && !display) return body(next);
        take(next);
        return body;
      };
    };
  },
};

interface Context {
  sliceSerialize(token: Token): string;
  enter(node: object, token: Token): void;
  exit(token: Token): void;
}

export function replyMath(this: { data(): object }) {
  const data = this.data() as Record<string, unknown>;
  const syntax = (data.micromarkExtensions ??= []) as unknown[];
  const nodes = (data.fromMarkdownExtensions ??= []) as unknown[];
  syntax.push({ text: { 36: formula, 92: formula } });
  nodes.push({
    enter: { replyMath(this: Context, token: Token) {
      const value = this.sliceSerialize(token);
      this.enter({ type: "inlineCode", value, data: { hName: "span", hProperties: { "data-formula": value } } }, token);
    } },
    exit: { replyMath(this: Context, token: Token) { this.exit(token); } },
  });
}

export function Formula({ source }: { source: string }) {
  const block = source.startsWith("$$") || source.startsWith("\\[");
  const width = block || source.startsWith("\\") ? 2 : 1;
  try {
    const math = temml.renderToString(source.slice(width, -width), {
      errorColor: "var(--invalid-formula)", displayMode: block, throwOnError: true, trust: false, maxExpand: 500, maxSize: [20, 20],
    });
    // Unknown commands are marked by Temml even with throwOnError.
    if (math.includes("var(--invalid-formula)")) return <>{source}</>;
    // The message copy action
    // uses the original Markdown, and selecting a formula copies its delimiters too.
    return <span className={block ? "cl-conv-formula-block" : "cl-conv-formula"}
      onCopy={event => {
        const selection = window.getSelection();
        if (selection?.anchorNode && (!event.currentTarget.contains(selection.anchorNode) || !event.currentTarget.contains(selection.focusNode))) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", source);
      }}
      dangerouslySetInnerHTML={{ __html: math }} />;
  } catch {
    return <>{source}</>;
  }
}
