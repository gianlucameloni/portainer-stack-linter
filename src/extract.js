// Replace environment values and bind-mount sources with ${VARIABLES}.
// Only the affected scalars are rewritten; the rest of the file is left byte for byte.
import { isAlias, isMap, isScalar, isSeq, visit } from 'yaml';
import { applyEdits, parse } from './yaml-utils.js';

const INTERPOLATION = /(?<!\$)(?:\$\$)*\$(?:\{([A-Za-z_]\w*)([^}]*)\}|([A-Za-z_]\w*))/g;

const references = (value) =>
  [...value.matchAll(INTERPOLATION)].map((match) => ({
    name: match[1] ?? match[3],
    fallback: /^:?-(.*)$/.exec(match[2] ?? '')?.[1] ?? '',
  }));

const toVarName = (raw) => {
  const name = raw.toUpperCase().replace(/[^A-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return /^\d/.test(name) ? `_${name}` : name || 'VALUE';
};

const unquote = (value) => /^(['"])(.*)\1$/.exec(value)?.[2] ?? value;

const scalarText = (node) =>
  node.type === 'PLAIN' && typeof node.value !== 'string' ? node.source : String(node.value);

/** Split `source:target[:mode]` on colons that are not part of `${...}` or a drive letter. */
function splitVolume(spec) {
  const parts = [''];
  let depth = 0;
  for (let i = 0; i < spec.length; i++) {
    if (spec[i] === '$' && spec[i + 1] === '{') depth++;
    if (spec[i] === '}' && depth) depth--;
    const driveLetter = parts.at(-1).length === 1 && /[A-Za-z]/.test(parts.at(-1)) && spec[i + 1] === '\\';
    if (spec[i] === ':' && !depth && !driveLetter) parts.push('');
    else parts[parts.length - 1] += spec[i];
  }
  return parts;
}

const isHostPath = (source) => /^(\/|\.{1,2}(\/|$)|~|[A-Za-z]:\\)/.test(source);

function volumeVarName(service, target) {
  const base = target.replace(/\/+$/, '').split('/').pop() || 'root';
  const isFile =
    (/.\.[A-Za-z0-9]{1,5}$/.test(base) && !base.endsWith('.d')) ||
    /.file$/i.test(base) ||
    ['localtime', 'timezone', 'hosts', 'passwd', 'group'].includes(base);
  return toVarName(`${service}_${base}${isFile ? '' : '_DIR'}`);
}

// With merge support enabled the parser represents `<<` as a symbol, so compare the source.
const isMergeKey = (pair) => pair.key?.source === '<<';

/** @returns {{ text: string, env: {name: string, value: string}[], warnings: string[] }} */
export function extractVariables(text) {
  const { doc } = parse(text);
  const services = doc.get('services', true);
  const warnings = [];
  const edits = [];
  const variables = new Map(); // name -> value, for values taken out of the file
  const order = []; // names, in the order they should be listed
  const referenced = new Map(); // names the user already wrote as ${...}
  const visited = new Set();

  visit(doc, {
    Scalar(_, node) {
      if (typeof node.value !== 'string') return;
      for (const { name, fallback } of references(node.value)) {
        if (!referenced.get(name)) referenced.set(name, fallback);
      }
    },
  });

  const list = (name) => {
    if (!order.includes(name)) order.push(name);
  };

  function define(preferred, value, service) {
    const candidates = [preferred, toVarName(`${service}_${preferred}`)];
    for (let i = 2; ; i++) {
      const name = candidates.shift() ?? toVarName(`${service}_${preferred}_${i}`);
      if (!referenced.has(name) && (!variables.has(name) || variables.get(name) === value)) {
        variables.set(name, value);
        list(name);
        return name;
      }
    }
  }

  function replace(node, value, inFlow) {
    const needsQuotes = inFlow || /(:\s|\s#)/.test(value);
    edits.push([node.range[0], node.range[1], needsQuotes ? JSON.stringify(value) : value]);
  }

  const resolve = (node) => (isAlias(node) ? node.resolve(doc) : node);

  /** Look a key up on a mapping, following `<<` merges. */
  function lookup(map, key) {
    if (!isMap(map)) return [];
    const own = map.items.find((pair) => String(pair.key) === key);
    if (own) return [resolve(own.value)];
    return map.items
      .filter(isMergeKey)
      .flatMap((pair) => (isSeq(pair.value) ? pair.value.items : [pair.value]))
      .flatMap((merged) => lookup(resolve(merged), key));
  }

  /** True the first time only: anchored blocks may be shared by several services. */
  const firstVisit = (node) => !visited.has(node) && Boolean(visited.add(node));

  /** Returns true if the literal was left alone because it is already variable-based. */
  function keepExisting(value) {
    const refs = references(value);
    refs.forEach(({ name }) => list(name));
    return refs.length > 0;
  }

  function environmentValue(service, key, raw, node, render, inFlow) {
    if (keepExisting(raw) || raw === '') return;
    if (raw.includes('\n')) {
      warnings.push(`${service}: "${key}" is multi-line and was left in the stack.`);
      return;
    }
    const name = define(toVarName(key), raw.replace(/\$\$/g, '$'), service);
    replace(node, render(`\${${name}}`), inFlow);
  }

  function environment(service, node) {
    if (!node || !firstVisit(node)) return;
    if (isSeq(node)) {
      for (const item of node.items) {
        if (!isScalar(item) || typeof item.value !== 'string') continue;
        const split = item.value.indexOf('=');
        if (split < 1) continue; // `- NAME` passes the variable through already
        const key = item.value.slice(0, split);
        const raw = unquote(item.value.slice(split + 1));
        environmentValue(service, key, raw, item, (ref) => `${key}=${ref}`, node.flow);
      }
    } else if (isMap(node)) {
      for (const pair of node.items) {
        if (isMergeKey(pair)) {
          const merged = isSeq(pair.value) ? pair.value.items : [pair.value];
          merged.forEach((item) => environment(service, resolve(item)));
        } else if (isScalar(pair.value) && pair.value.value !== null) {
          const raw = scalarText(pair.value);
          environmentValue(service, String(pair.key), raw, pair.value, (ref) => ref, node.flow);
        }
      }
    }
  }

  function bindSource(service, source, target) {
    if (keepExisting(source) || !isHostPath(source)) return null; // named volume
    const value = source.replace(/\$\$/g, '$');
    const existing = [...variables].find(([name, v]) => v === value && name.endsWith(volumeSuffix(target)));
    const name = existing?.[0] ?? define(volumeVarName(service, target), value, service);
    list(name);
    return `\${${name}}`;
  }

  // The same host path mounted at the same place by two services shares one variable.
  const volumeSuffix = (target) => volumeVarName('x', target).slice(1);

  function volumes(service, node) {
    if (!isSeq(node) || !firstVisit(node)) return;
    for (const item of node.items) {
      if (isScalar(item) && typeof item.value === 'string') {
        const [source, target, ...mode] = splitVolume(item.value);
        if (target === undefined) continue; // anonymous volume
        const ref = bindSource(service, source, target);
        if (ref) replace(item, [ref, target, ...mode].join(':'), node.flow);
      } else if (isMap(item)) {
        const source = item.get('source', true);
        const target = item.get('target');
        if (!isScalar(source) || !target) continue;
        if (item.get('type') !== 'bind' && !isHostPath(String(source.value))) continue;
        const ref = bindSource(service, String(source.value), String(target));
        if (ref) replace(source, ref, item.flow || node.flow);
      }
    }
  }

  if (isMap(services)) {
    const entries = services.items.map((pair) => [String(pair.key), resolve(pair.value)]);
    for (const [service, definition] of entries) {
      lookup(definition, 'environment').forEach((node) => environment(service, node));
    }
    for (const [service, definition] of entries) {
      lookup(definition, 'volumes').forEach((node) => volumes(service, node));
    }
  }

  for (const name of referenced.keys()) list(name);

  return {
    text: applyEdits(text, edits),
    env: order.map((name) => ({ name, value: variables.get(name) ?? referenced.get(name) ?? '' })),
    warnings,
  };
}

/** Render variables for Portainer's "Advanced mode" environment editor. */
export function formatEnv(env) {
  return env
    .map(({ name, value }) => {
      const quote = /^\s|\s$|\s#|^['"]/.test(value);
      const quoted = value.includes("'") ? JSON.stringify(value) : `'${value}'`;
      return `${name}=${quote ? quoted : value}`;
    })
    .join('\n');
}
