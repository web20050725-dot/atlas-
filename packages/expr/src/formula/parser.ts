import type { FormulaNode } from '../types';
import { ExprError } from '../types';

type TokenKind = 'identifier' | 'number' | 'string' | 'lparen' | 'rparen' | 'comma' | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  position: number;
}

const MAX_FORMULA_DEPTH = 50;

export function parseFormula(input: string): FormulaNode {
  if (typeof input !== 'string' || !input.trim()) {
    throw new ExprError('INVALID_FORMULA', '公式不能为空');
  }
  const tokens = tokenize(input);
  let index = 0;

  const next = (): Token => {
    const token = tokens[index];
    if (!token) throw new ExprError('INVALID_FORMULA', '公式意外结束');
    index += 1;
    return token;
  };

  const peek = (): Token => {
    const token = tokens[index];
    if (!token) throw new ExprError('INVALID_FORMULA', '公式意外结束');
    return token;
  };

  const parseExpression = (depth: number): FormulaNode => {
    if (depth > MAX_FORMULA_DEPTH) {
      throw new ExprError('FORMULA_TOO_DEEP', '公式嵌套过深');
    }
    const token = next();
    if (token.kind === 'number') {
      return { type: 'literal', value: token.value };
    }
    if (token.kind === 'string') {
      return { type: 'literal', value: token.value };
    }
    if (token.kind !== 'identifier') {
      throw new ExprError('INVALID_FORMULA', `公式在位置 ${token.position} 出现非法标记`);
    }

    const lower = token.value.toLowerCase();
    if (lower === 'true' || lower === 'false') {
      return { type: 'literal', value: lower === 'true' };
    }
    if (lower === 'null') {
      return { type: 'literal', value: null };
    }

    if (peek().kind !== 'lparen') {
      return { type: 'field', path: token.value };
    }
    next();
    const args: FormulaNode[] = [];
    if (peek().kind === 'rparen') {
      next();
      return { type: 'call', name: token.value, args };
    }
    while (true) {
      args.push(parseExpression(depth + 1));
      const separator = next();
      if (separator.kind === 'rparen') break;
      if (separator.kind !== 'comma') {
        throw new ExprError('INVALID_FORMULA', `公式函数参数在位置 ${separator.position} 非法`);
      }
      if (peek().kind === 'rparen') {
        throw new ExprError('INVALID_FORMULA', '公式函数参数不能以逗号结尾');
      }
    }
    return { type: 'call', name: token.value, args };
  };

  const expression = parseExpression(0);
  if (peek().kind !== 'eof') {
    throw new ExprError('INVALID_FORMULA', '公式存在多余内容');
  }
  return expression;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    const char = input[index];
    if (char === undefined) break;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === '(') {
      tokens.push({ kind: 'lparen', value: char, position: index });
      index += 1;
      continue;
    }
    if (char === ')') {
      tokens.push({ kind: 'rparen', value: char, position: index });
      index += 1;
      continue;
    }
    if (char === ',') {
      tokens.push({ kind: 'comma', value: char, position: index });
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      const { value, nextIndex } = readString(input, index, char);
      tokens.push({ kind: 'string', value, position: index });
      index = nextIndex;
      continue;
    }
    if (char === '-' || /\d/.test(char)) {
      const match = input.slice(index).match(/^-?\d+(?:\.\d+)?/);
      if (match) {
        tokens.push({ kind: 'number', value: match[0], position: index });
        index += match[0].length;
        continue;
      }
    }
    const identifier = input.slice(index).match(/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z0-9_$]+)*/);
    if (identifier) {
      tokens.push({ kind: 'identifier', value: identifier[0], position: index });
      index += identifier[0].length;
      continue;
    }
    throw new ExprError('INVALID_FORMULA', `公式在位置 ${index} 出现非法字符`);
  }

  tokens.push({ kind: 'eof', value: '', position: input.length });
  return tokens;
}

function readString(
  input: string,
  start: number,
  quote: string,
): { value: string; nextIndex: number } {
  let value = '';
  let index = start + 1;
  while (index < input.length) {
    const char = input[index];
    if (char === undefined) break;
    if (char === quote) return { value, nextIndex: index + 1 };
    if (char === '\\') {
      const escaped = input[index + 1];
      if (escaped === undefined) break;
      const escapedValue: Record<string, string> = {
        n: '\n',
        r: '\r',
        t: '\t',
        '\\': '\\',
        '"': '"',
        "'": "'",
      };
      value += escapedValue[escaped] ?? escaped;
      index += 2;
      continue;
    }
    value += char;
    index += 1;
  }
  throw new ExprError('INVALID_FORMULA', `公式字符串在位置 ${start} 未闭合`);
}
