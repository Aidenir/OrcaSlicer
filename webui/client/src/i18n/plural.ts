// Compiles a gettext Plural-Forms expression, such as
// "(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<12 || n%100>14) ? 1 : 2)",
// into a function. A small parser of the C subset gettext uses, so catalogs are never eval'd.

export type PluralRule = (n: number) => number;

type Node = (n: number) => number;

const TOKEN = /\s*(n|\d+|==|!=|<=|>=|&&|\|\||[-+*/%<>!?:()])/y;

const BINARY: Record<string, { precedence: number; apply: (a: number, b: number) => number }> = {
  '||': { precedence: 1, apply: (a, b) => +(a !== 0 || b !== 0) },
  '&&': { precedence: 2, apply: (a, b) => +(a !== 0 && b !== 0) },
  '==': { precedence: 3, apply: (a, b) => +(a === b) },
  '!=': { precedence: 3, apply: (a, b) => +(a !== b) },
  '<': { precedence: 4, apply: (a, b) => +(a < b) },
  '>': { precedence: 4, apply: (a, b) => +(a > b) },
  '<=': { precedence: 4, apply: (a, b) => +(a <= b) },
  '>=': { precedence: 4, apply: (a, b) => +(a >= b) },
  '+': { precedence: 5, apply: (a, b) => a + b },
  '-': { precedence: 5, apply: (a, b) => a - b },
  '*': { precedence: 6, apply: (a, b) => a * b },
  '/': { precedence: 6, apply: (a, b) => (b === 0 ? 0 : Math.trunc(a / b)) },
  '%': { precedence: 6, apply: (a, b) => (b === 0 ? 0 : a % b) },
};

function tokenize(expression: string): string[] {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < expression.length) {
    if (/^\s*$/.test(expression.slice(TOKEN.lastIndex))) break;
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(expression);
    if (!match) throw new SyntaxError(`Unexpected character in plural expression at ${start}: ${expression}`);
    tokens.push(match[1]!);
  }
  return tokens;
}

export function compilePlural(expression: string): PluralRule {
  const tokens = tokenize(expression);
  let pos = 0;

  const peek = () => tokens[pos];
  const take = (expected?: string) => {
    const token = tokens[pos];
    if (token === undefined || (expected !== undefined && token !== expected)) {
      throw new SyntaxError(`Expected ${expected ?? 'a token'} in plural expression: ${expression}`);
    }
    pos++;
    return token;
  };

  // conditional := binary(1) ['?' conditional ':' conditional]
  const conditional = (): Node => {
    const test = binary(1);
    if (peek() !== '?') return test;
    take('?');
    const yes = conditional();
    take(':');
    const no = conditional();
    return (n) => (test(n) !== 0 ? yes(n) : no(n));
  };

  const binary = (minPrecedence: number): Node => {
    let left = unary();
    for (;;) {
      const op = BINARY[peek() ?? ''];
      if (!op || op.precedence < minPrecedence) return left;
      take();
      const right = binary(op.precedence + 1);
      const l = left;
      left = (n) => op.apply(l(n), right(n));
    }
  };

  const unary = (): Node => {
    const token = take();
    if (token === '!') {
      const operand = unary();
      return (n) => +(operand(n) === 0);
    }
    if (token === '-') {
      const operand = unary();
      return (n) => -operand(n);
    }
    if (token === '(') {
      const inner = conditional();
      take(')');
      return inner;
    }
    if (token === 'n') return (n) => n;
    if (/^\d+$/.test(token)) {
      const value = Number(token);
      return () => value;
    }
    throw new SyntaxError(`Unexpected ${token} in plural expression: ${expression}`);
  };

  const rule = conditional();
  if (pos !== tokens.length)
    throw new SyntaxError(`Trailing ${tokens[pos]} in plural expression: ${expression}`);
  return (n) => rule(Math.abs(Math.trunc(n)));
}
