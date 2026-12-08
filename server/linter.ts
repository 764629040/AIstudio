/**
 * 16-审核.md 代码级机械校验器（TypeScript 类型包装，底层共享 server/linter-core.mjs）
 */
import {
  runStepLintCore,
  selectLatestFilesByLogicalUnit,
  parseMarkdownTables,
  FORBIDDEN_EMOTIONS,
  RELATIVE_DIRS,
  EMPTY_BUZZWORDS,
} from './linter-core.mjs';

export interface LintIssue {
  code: string;
  loc: string;
  fieldName?: string;
  excerpt: string;
  problem: string;
  fix: string;
  impact: string;
}

export interface LintReport {
  step: string;
  passed: boolean;
  started?: boolean;
  issues: LintIssue[];
  checkedFiles?: string[];
}

export type S7Protocol = 'doubao-five-part' | 'compact';

export function runStepLint(params: {
  step: string;
  filePath: string;
  content: string;
  rootOk: boolean;
  strictPrimary?: boolean;
  s7Protocol?: S7Protocol;
}): LintReport {
  return runStepLintCore(params) as LintReport;
}

export function pickLatestLogicalUnitFiles<T extends { name: string; rel: string; ext: string; mtime?: number }>(
  files: T[],
  step: string,
): T[] {
  return selectLatestFilesByLogicalUnit(files, step) as T[];
}

export { parseMarkdownTables, FORBIDDEN_EMOTIONS, RELATIVE_DIRS, EMPTY_BUZZWORDS };
