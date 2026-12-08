// dclint's fixer loses comments and blank lines when it reorders keys. Instead of using its
// text, apply the changes it made (order, removed keys, quoting) to our own copy.
import { isDeepStrictEqual } from 'node:util';
import { isMap, isScalar, isSeq } from 'yaml';
import { applyEdits, comments, keepsComments, parse } from './yaml-utils.js';

const isBlank = (line) => line.trim() === '';
const isComment = (line) => line.trimStart().startsWith('#');
const indentOf = (line) => line.length - line.trimStart().length;
const findPair = (map, key) => map.items.find((pair) => String(pair.key) === String(key));

function quotingEdits(node, target, targetText, edits) {
  if (isMap(node) && isMap(target)) {
    for (const pair of node.items) {
      const other = findPair(target, pair.key);
      if (other) quotingEdits(pair.value, other.value, targetText, edits);
    }
  } else if (isSeq(node) && isSeq(target) && node.items.length === target.items.length) {
    node.items.forEach((item, i) => quotingEdits(item, target.items[i], targetText, edits));
  } else if (isScalar(node) && isScalar(target)) {
    if (node.type !== target.type && String(node.value) === String(target.value)) {
      edits.push([node.range[0], node.range[1], targetText.slice(target.range[0], target.range[1])]);
    }
  }
}

/** Reorder the block mapping `map`, which occupies `lines[start, end)`, to match `target`. */
function reorder(context, map, target, start, end, isRoot) {
  const { lines, position } = context;
  const unchanged = lines.slice(start, end);
  if (!isMap(map) || !isMap(target) || map.flow || map.items.length === 0) return unchanged;

  const keys = map.items.map((pair) => position(pair.key.range[0]));
  if (keys.some(({ line, column }) => indentOf(lines[line]) !== column)) return unchanged;
  const column = keys[0].column;

  // Each entry starts with the comments written directly above its key.
  const starts = keys.map(({ line }, i) => {
    const floor = i === 0 ? start : keys[i - 1].line + 1;
    let first = line;
    while (
      first > floor &&
      (isBlank(lines[first - 1]) || (isComment(lines[first - 1]) && indentOf(lines[first - 1]) <= column))
    ) {
      first--;
    }
    while (isBlank(lines[first])) first++;
    return first;
  });
  if (isRoot) starts[0] = keys[0].line; // comments at the top of the file stay there

  let suffixStart = end;
  const blocks = map.items.map((pair, i) => {
    const limit = starts[i + 1] ?? end;
    let stop = limit;
    while (stop > keys[i].line + 1) {
      const line = lines[stop - 1];
      const closing = i === map.items.length - 1 && isComment(line) && indentOf(line) <= column;
      if (!isBlank(line) && !closing) break;
      stop--;
    }
    if (i === map.items.length - 1) suffixStart = stop;

    const other = findPair(target, pair.key);
    const head = lines.slice(starts[i], keys[i].line + 1);
    const nested = isMap(pair.value) && !pair.value.flow && position(pair.value.range[0]).line > keys[i].line;
    const body = nested
      ? reorder(context, pair.value, other?.value, keys[i].line + 1, stop, false)
      : lines.slice(keys[i].line + 1, stop);

    return {
      lines: [...head, ...body],
      comments: comments(lines.slice(starts[i], stop).join('\n')).map((c) => ' '.repeat(column) + c),
      gap: i === map.items.length - 1 ? [] : lines.slice(stop, limit),
      rank: target.items.findIndex((p) => String(p.key) === String(pair.key)),
    };
  });

  const kept = blocks.filter((block) => block.rank !== -1).sort((a, b) => a.rank - b.rank);
  const removed = blocks.filter((block) => block.rank === -1);
  return [
    ...lines.slice(start, starts[0]),
    ...removed.flatMap((block) => block.comments),
    // Blank lines belong to a position in the file, not to the entry that moves.
    ...kept.flatMap((block, i) => [...block.lines, ...(i < kept.length - 1 ? blocks[i].gap : [])]),
    ...lines.slice(suffixStart, end),
  ];
}

/**
 * @param {string} text our formatted stack
 * @param {string} fixed the same stack after `dclint --fix`
 * @returns {string|null} `text` with dclint's changes, or null if that cannot be done safely
 */
export function transplant(text, fixed) {
  const target = parse(fixed);
  const source = parse(text);
  if (target.errors.length || source.errors.length) return null;

  const edits = [];
  quotingEdits(source.doc.contents, target.doc.contents, fixed, edits);
  const quoted = applyEdits(text, edits);

  const { doc, errors } = parse(quoted);
  if (errors.length) return null;
  const lines = quoted.replace(/\n+$/, '').split('\n');
  const offsets = [0];
  for (const line of lines) offsets.push(offsets.at(-1) + line.length + 1);
  const position = (offset) => {
    const line = offsets.findLastIndex((begin) => begin <= offset);
    return { line, column: offset - offsets[line] };
  };

  const result = `${reorder({ lines, position }, doc.contents, target.doc.contents, 0, lines.length, true).join('\n')}\n`;

  const output = parse(result);
  if (output.errors.length || !keepsComments(text, result)) return null;
  try {
    return isDeepStrictEqual(output.doc.toJS(), target.doc.toJS()) ? result : null;
  } catch {
    return null; // e.g. an alias that now precedes its anchor
  }
}
