import { isMap } from 'yaml';
import { extractVariables, formatEnv } from './extract.js';
import { fix, lint } from './linter.js';
import { repairIndentation } from './repair.js';
import { unknownServiceKeys } from './suggest.js';
import { transplant } from './transplant.js';
import { keepsComments, parse } from './yaml-utils.js';

export class StackError extends Error {}

const indentOf = (line) => line.length - line.trimStart().length;
const isComment = (line) => line.trimStart().startsWith('#');

/**
 * The YAML printer can indent a comment into the block above it. Where a comment lined up
 * with the line below it in the input, keep it that way.
 */
function realignComments(input, output) {
  const nextIndent = (lines, i) => {
    const next = lines.slice(i + 1).find((line) => line.trim() !== '' && !isComment(line));
    return next === undefined ? 0 : indentOf(next);
  };
  const before = input.split('\n');
  const aligned = before.flatMap((line, i) => (isComment(line) ? [indentOf(line) === nextIndent(before, i)] : []));

  let seen = 0;
  return output
    .split('\n')
    .map((line, i, all) => {
      if (!isComment(line)) return line;
      return aligned[seen++] ? ' '.repeat(nextIndent(all, i)) + line.trimStart() : line;
    })
    .join('\n');
}

/** Normalise indentation and spacing, unless that would cost a comment. */
function format(text) {
  const formatted = parse(text).doc.toString({
    indent: 2,
    indentSeq: true,
    lineWidth: 0,
    flowCollectionPadding: false,
  });
  return keepsComments(text, formatted) ? realignComments(text, formatted) : text;
}

/** @returns {string|null} the stack with dclint's fixes, or null if they cannot be applied */
function applyFixes(stack) {
  try {
    const fixed = fix(stack);
    return fixed === stack ? stack : transplant(stack, fixed);
  } catch {
    return null; // dclint throws when reordering would move an alias above its anchor
  }
}

/** Turn dclint's validator output into `services.web: reason`. */
function describeInvalid({ message }, doc) {
  const match = /instancePath="([^"]*)".*message="(?:Validation error: )?(.*)"\.$/.exec(message);
  if (!match) return message;
  const path = match[1].slice(1).replaceAll('/', '.') || 'top level';
  if (match[2] !== 'must NOT have additional properties') return `${path}: ${match[2]}`;
  const service = /^\/services\/([^/]+)$/.exec(match[1])?.[1];
  const named = service ? unknownServiceKeys(doc, service) : [];
  return named.join('\n') || `${path}: contains a key that Compose does not allow`;
}

/** repair indentation → extract variables → format → lint and fix */
export function processStack(input) {
  if (typeof input !== 'string' || input.trim() === '') throw new StackError('Paste a stack first.');

  const repaired = repairIndentation(input);
  if (repaired.error) throw new StackError(`This is not valid YAML.\n${repaired.error}`);
  if (!isMap(parse(repaired.text).doc.contents)) {
    throw new StackError('A stack must be a YAML mapping with a "services" section.');
  }

  let extracted;
  try {
    extracted = extractVariables(repaired.text);
    parse(extracted.text).doc.toJS(); // surfaces unresolved aliases
  } catch (error) {
    throw new StackError(`This stack cannot be processed: ${error.message}`);
  }

  const warnings = [...extracted.warnings];
  if (repaired.repairs.length) {
    warnings.unshift(`Invalid indentation repaired on line(s) ${repaired.repairs.join(', ')}. Please check the result.`);
  }

  let stack = format(extracted.text);
  const result = applyFixes(stack);
  if (result === null) {
    warnings.push('Automatic fixes were skipped because they could not be applied without breaking the stack.');
  } else {
    stack = result;
  }

  const issues = lint(stack);
  // An invalid stack would be rejected on deploy, so hand nothing back. Best-practice findings do not block.
  const invalid = issues.filter((issue) => issue.rule.startsWith('invalid-'));
  if (invalid.length) {
    const { doc } = parse(stack);
    const reasons = invalid.map((issue) => describeInvalid(issue, doc));
    if (repaired.repairs.length) reasons.push(`Indentation was also repaired on line(s) ${repaired.repairs.join(', ')}.`);
    throw new StackError(`This is not a valid Compose stack.\n${reasons.join('\n')}`);
  }

  return { stack, env: formatEnv(extracted.env), warnings, issues };
}
