// Linters need parseable YAML, so mis-indented lines are repaired first.
import { parse } from './yaml-utils.js';

const MAX_REPAIRS = 50;
// Every attempt re-parses the file, so very large broken files are only reported.
const MAX_REPAIR_LINES = 1500;

const indentOf = (line) => line.length - line.trimStart().length;
const isContent = (line) => line.trim() !== '' && !line.trimStart().startsWith('#');

function firstError(text) {
  const { errors } = parse(text);
  if (errors.length === 0) return null;
  const offset = errors[0].pos[0];
  return { line: text.slice(0, offset).split('\n').length - 1, message: errors[0].message };
}

/** Move line `index`, together with its more deeply indented children, to `indent`. */
function reindent(lines, index, indent) {
  const original = indentOf(lines[index]);
  const delta = indent - original;
  const out = [...lines];
  out[index] = ' '.repeat(indent) + lines[index].trimStart();
  for (let i = index + 1; i < lines.length; i++) {
    if (!isContent(lines[i])) continue;
    if (indentOf(lines[i]) <= original) break;
    out[i] = ' '.repeat(Math.max(0, indentOf(lines[i]) + delta)) + lines[i].trimStart();
  }
  return out;
}

/** Try the indent levels already in use around the error, closest first. */
function repairOnce(lines, error) {
  // The parser can report a problem on the line after the one that caused it.
  const suspects = [error.line, error.line - 1, error.line + 1].filter(
    (i) => i > 0 && i < lines.length && isContent(lines[i]),
  );

  let best = null;
  for (const index of suspects) {
    const current = indentOf(lines[index]);
    const levels = new Set(lines.slice(0, index).filter(isContent).map(indentOf));
    const previous = lines.slice(0, index).findLast(isContent);
    if (previous) levels.add(indentOf(previous) + 2);
    levels.delete(current);

    for (const level of [...levels].sort((a, b) => Math.abs(a - current) - Math.abs(b - current))) {
      const candidate = reindent(lines, index, level);
      const next = firstError(candidate.join('\n'));
      const progress = next ? next.line : Infinity;
      if (progress > error.line && (!best || progress > best.progress)) {
        best = { lines: candidate, index, progress };
      }
      if (best?.progress === Infinity) return best;
    }
  }
  return best;
}

/**
 * @returns {{ text: string, repairs: number[], error: string|null }}
 * `repairs` holds the 1-based numbers of the lines that were re-indented.
 */
export function repairIndentation(input) {
  const source = input.replace(/\r\n?/g, '\n');
  const initial = firstError(source);
  if (!initial) return { text: source, repairs: [], error: null };
  if (source.split('\n').length > MAX_REPAIR_LINES) return { text: source, repairs: [], error: initial.message };

  // Tabs are never valid indentation in YAML.
  let lines = source.split('\n').map((line) => line.replace(/^[ \t]+/, (ws) => ws.replace(/\t/g, '  ')));
  const repairs = new Set(
    source.split('\n').flatMap((line, i) => (/^ *\t/.test(line) ? [i + 1] : [])),
  );

  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
    const error = firstError(lines.join('\n'));
    if (!error) return { text: lines.join('\n'), repairs: [...repairs].sort((a, b) => a - b), error: null };
    const fixed = repairOnce(lines, error);
    if (!fixed) break;
    lines = fixed.lines;
    repairs.add(fixed.index + 1);
  }
  return { text: source, repairs: [], error: initial.message };
}
