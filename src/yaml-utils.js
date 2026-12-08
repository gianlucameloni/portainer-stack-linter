import { Lexer, parseAllDocuments } from 'yaml';

/** Parse a single-document YAML file. Merge keys (`<<`) are honoured, as Compose does. */
export function parse(text) {
  const docs = parseAllDocuments(text, { merge: true, prettyErrors: true });
  if (docs.length > 1) {
    const error = new Error('Only a single YAML document is supported.');
    error.pos = [docs[1].range[0]];
    return { doc: docs[0], errors: [error] };
  }
  const doc = docs[0];
  return { doc, errors: doc?.errors ?? [] };
}

/** Every comment in the file, sorted, so two versions can be checked for losses. */
export function comments(text) {
  return [...new Lexer().lex(text)]
    .filter((token) => token.startsWith('#'))
    .map((token) => token.trimEnd())
    .sort();
}

/** True when every comment of `before` is still present in `after`. */
export function keepsComments(before, after) {
  const remaining = comments(after);
  return comments(before).every((comment) => {
    const index = remaining.indexOf(comment);
    if (index === -1) return false;
    remaining.splice(index, 1);
    return true;
  });
}

/** Apply `[start, end, replacement]` edits to a string. Ranges must not overlap. */
export function applyEdits(text, edits) {
  return [...edits]
    .sort((a, b) => b[0] - a[0])
    .reduce((out, [start, end, value]) => out.slice(0, start) + value + out.slice(end), text);
}
