import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFormula } from '../src/formula/parser';
import { ExprError } from '../src/types';

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const fullPath = join(directory, entry);
    return statSync(fullPath).isDirectory()
      ? sourceFiles(fullPath)
      : fullPath.endsWith('.ts')
        ? [fullPath]
        : [];
  });
}

describe('expr 安全边界', () => {
  it('源码不使用 eval / new Function / Function 构造器', () => {
    const files = sourceFiles(join(process.cwd(), 'src'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/\beval\s*\(/);
      expect(source, file).not.toMatch(/\bnew\s+Function\b/);
      expect(source, file).not.toMatch(/\bFunction\s*\(/);
    }
  });

  it('拒绝过深的公式嵌套', () => {
    let formula = '1';
    for (let index = 0; index < 52; index += 1) {
      formula = `ADD(${formula}, 1)`;
    }
    expect(() => parseFormula(formula)).toThrow(ExprError);
  });
});
