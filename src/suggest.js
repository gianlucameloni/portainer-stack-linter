// dclint says that a service has an unknown key, but not which one.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { isMap } from 'yaml';

// The schema is not part of dclint's exports, so locate it next to its package.json.
const root = dirname(createRequire(import.meta.url).resolve('dclint/package.json'));
const schema = JSON.parse(readFileSync(join(root, 'schemas/compose.schema.json'), 'utf8'));
const SERVICE_KEYS = Object.keys(schema.definitions.service.properties);
const MAX_TYPOS = 3;

/** Levenshtein distance. */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** @returns {string[]} one message per key of `service` that Compose does not know */
export function unknownServiceKeys(doc, service) {
  const map = doc.getIn(['services', service], true);
  if (!isMap(map)) return [];
  return map.items
    .map((pair) => String(pair.key?.source))
    .filter((key) => key !== '<<' && !key.startsWith('x-') && !SERVICE_KEYS.includes(key))
    .map((key) => {
      const [best] = SERVICE_KEYS.map((known) => [distance(key, known), known]).sort((a, b) => a[0] - b[0]);
      const hint = best[0] <= Math.min(MAX_TYPOS, key.length - 2) ? ` Did you mean "${best[1]}"?` : '';
      return `services.${service}: unknown key "${key}".${hint}`;
    });
}
