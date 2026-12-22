type Fn = (x: number) => number;
const functions = new Map<string, Fn>([
  ["sin", Math.sin], ["cos", Math.cos], ["tan", Math.tan], ["abs", Math.abs],
  ["log", Math.log], ["exp", Math.exp], ["sqrt", Math.sqrt],
]);

// Parse once per edit, sample many times. Only arithmetic and the listed unary
// functions are expressions. Division and domain errors leave gaps in the curve.
export function expression(source: string): Fn | undefined {
  if (source.length > 200) return;
  const tokens = source.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[a-z]+|\S/g) ?? [];
  let at = 0;
  function parse(min: number): Fn {
    const token = tokens[at++];
    if (!token) throw Error();
    let left: Fn;
    if (token === "x") left = x => x;
    else if (token === "pi") left = () => Math.PI;
    else if (token === "-" || token === "+") {
      const term = parse(3);
      left = x => token === "-" ? -term(x) : term(x);
    } else if (token === "(" || functions.has(token)) {
      const fn = functions.get(token);
      if (fn && tokens[at++] !== "(") throw Error();
      const inner = parse(1);
      if (tokens[at++] !== ")") throw Error();
      left = fn ? x => fn(inner(x)) : inner;
    } else if (Number.isFinite(Number(token))) left = () => Number(token);
    else throw Error();
    for (;;) {
      const op = tokens[at];
      const rank = op === "^" ? 3 : op === "*" || op === "/" ? 2 : op === "+" || op === "-" ? 1 : 0;
      if (rank < min) return left;
      at++;
      const a = left, b = parse(rank + (op === "^" ? 0 : 1));
      left = x => {
        const lhs = a(x), rhs = b(x);
        if (!Number.isFinite(lhs) || !Number.isFinite(rhs)) return NaN;
        return op === "^" ? lhs ** rhs : op === "*" ? lhs * rhs : op === "/" ? lhs / rhs : op === "+" ? lhs + rhs : lhs - rhs;
      };
    }
  }
  try {
    const fn = parse(1);
    return at === tokens.length ? fn : undefined;
  } catch {
    return;
  }
}

export function trajectory(speed: number, degrees: number) {
  const angle = degrees * Math.PI / 180;
  const rise = speed * Math.sin(angle);
  const duration = 2 * rise / 9.81;
  return { duration, distance: speed * Math.cos(angle) * duration, height: rise ** 2 / (2 * 9.81) };
}
