type Evaluate = (values: readonly number[]) => number;
const functions: Record<string, { min: number; max: number; apply: (...values: number[]) => number }> = {
  abs: { min: 1, max: 1, apply: Math.abs }, sqrt: { min: 1, max: 1, apply: Math.sqrt },
  sin: { min: 1, max: 1, apply: Math.sin }, cos: { min: 1, max: 1, apply: Math.cos }, tan: { min: 1, max: 1, apply: Math.tan },
  atan2: { min: 2, max: 2, apply: Math.atan2 }, pow: { min: 2, max: 2, apply: Math.pow },
  min: { min: 1, max: 26, apply: Math.min }, max: { min: 1, max: 26, apply: Math.max }, hypot: { min: 1, max: 26, apply: Math.hypot },
};

/** A small arithmetic grammar. Expressions cannot access JavaScript objects or execute code. */
export function compileExpression(expression: string, aliases: readonly string[]): Evaluate {
  if (!expression.trim() || expression.length > 2048) throw new Error('Enter a formula of at most 2,048 characters.');
  if (!aliases.length || aliases.length > 26 || aliases.some(alias => !/^[A-Z]$/.test(alias)) || new Set(aliases).size !== aliases.length) {
    throw new Error('Inputs must have unique names from A to Z.');
  }
  const tokens: string[] = [];
  const lexer = /\s*(?:(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z][A-Za-z0-9_]*|[()+\-*/%^,])/y;
  let offset = 0;
  while (offset < expression.trimEnd().length) {
    lexer.lastIndex = offset;
    const match = lexer.exec(expression);
    if (!match) throw new Error(`Unexpected character at position ${offset + 1}.`);
    tokens.push(match[0].trim()); offset = lexer.lastIndex;
    if (tokens.length > 512) throw new Error('Formula is too complex.');
  }
  let index = 0, depth = 0;
  const expect = (token: string) => { if (tokens[index++] !== token) throw new Error(`Expected “${token}”.`); };
  const binary = (left: Evaluate, right: Evaluate, op: string): Evaluate => values => {
    const a = left(values), b = right(values);
    switch (op) {
      case '+': return a + b; case '-': return a - b; case '*': return a * b;
      case '/': return a / b; case '%': return a % b; default: return a ** b;
    }
  };
  const parse = (minimum = 0): Evaluate => {
    if (++depth > 64) throw new Error('Formula is nested too deeply.');
    const token = tokens[index++];
    let left: Evaluate;
    if (token === '+' || token === '-') {
      const value = parse(3); left = token === '-' ? values => -value(values) : value;
    } else if (token === '(') { left = parse(); expect(')'); }
    else if (token && /^(?:\d|\.)/.test(token)) {
      const value = Number(token);
      if (!Number.isFinite(value)) throw new Error('Constants must be finite.');
      left = () => value;
    } else if (token === 'pi') left = () => Math.PI;
    else if (token && aliases.includes(token)) { const slot = aliases.indexOf(token); left = values => values[slot]; }
    else if (token && Object.hasOwn(functions, token)) {
      const fn = functions[token], args: Evaluate[] = [];
      expect('(');
      if (tokens[index] !== ')') {
        do { args.push(parse()); if (tokens[index] !== ',') break; index++; } while (index < tokens.length);
      }
      expect(')');
      if (args.length < fn.min || args.length > fn.max) throw new Error(`Invalid number of arguments for ${token}.`);
      left = values => fn.apply(...args.map(argument => argument(values)));
    } else throw new Error(`Unknown input or function: ${token ?? 'end of formula'}.`);
    const precedence: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 3 };
    while ((precedence[tokens[index]] ?? -1) >= minimum) {
      const op = tokens[index++], priority = precedence[op];
      left = binary(left, parse(priority + (op === '^' ? 0 : 1)), op);
    }
    depth--; return left;
  };
  const evaluate = parse();
  if (index !== tokens.length) throw new Error(`Unexpected token: ${tokens[index]}.`);
  return evaluate;
}
