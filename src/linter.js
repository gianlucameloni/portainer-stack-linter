// Thin wrapper around dclint (https://github.com/zavoloklom/docker-compose-linter),
// which only works on files. It is only ever given the stack after secrets are removed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DCLinter } from 'dclint';

const linter = new DCLinter({ rules: {}, quiet: false, debug: false, exclude: [] });

function withFile(text, action) {
  const dir = mkdtempSync(join(tmpdir(), 'stack-'));
  const file = join(dir, 'compose.yml');
  try {
    writeFileSync(file, text);
    return action(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const lint = (text) =>
  withFile(text, (file) =>
    linter.lintFiles([file], false).flatMap((result) =>
      result.messages.map(({ rule, type, message, line }) => ({ rule, type, message, line })),
    ),
  );

export const fix = (text) =>
  withFile(text, (file) => {
    linter.fixFiles([file], false, false);
    return readFileSync(file, 'utf8');
  });
