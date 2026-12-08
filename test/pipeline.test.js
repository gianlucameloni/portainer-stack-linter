import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse as parseYaml } from 'yaml';
import { processStack, StackError } from '../src/pipeline.js';
import { comments } from '../src/yaml-utils.js';

const lines = (...rows) => `${rows.join('\n')}\n`;

test('converts the reference caddy stack', () => {
  const input = lines(
    'name: caddy',
    '',
    'services:',
    '  caddy:',
    '    image: caddybuilds/caddy-cloudflare:2.11.4',
    '      environment:',
    "      - CLOUDFLARE_API_TOKEN='My-API-Token'",
    "      - CLOUDFLARE_EMAIL='my-email'",
    '      - HOMELAB_DOMAIN=${HOMELAB_DOMAIN}',
    '    container_name: caddy',
    '    volumes:',
    '      - /mnt/appdata/caddyfile:/etc/caddy/Caddyfile',
    '      - /mnt/appdata/caddyfile/date:/data',
    '      - ${CADDY_CONFIG_DIR}:/config',
    '    networks:',
    '      proxy-net: {}',
    '      br0:',
    '        ipv4_address: 192.168.1.21',
    '    extra_hosts:',
    '      - "host.docker.internal:host-gateway"',
    '    restart: unless-stopped',
    '    user: 99:100',
    '',
    'networks:',
    '  proxy-net:',
    '    external: true',
    '  br0:',
    '    external: true',
  );
  const result = processStack(input);

  assert.equal(
    result.stack,
    lines(
      'name: caddy',
      '',
      'services:',
      '  caddy:',
      '    image: caddybuilds/caddy-cloudflare:2.11.4',
      '    container_name: caddy',
      '    volumes:',
      '      - ${CADDY_CADDYFILE}:/etc/caddy/Caddyfile',
      '      - ${CADDY_DATA_DIR}:/data',
      '      - ${CADDY_CONFIG_DIR}:/config',
      '    environment:',
      '      - CLOUDFLARE_API_TOKEN=${CLOUDFLARE_API_TOKEN}',
      '      - CLOUDFLARE_EMAIL=${CLOUDFLARE_EMAIL}',
      '      - HOMELAB_DOMAIN=${HOMELAB_DOMAIN}',
      '    networks:',
      '      proxy-net: {}',
      '      br0:',
      '        ipv4_address: 192.168.1.21',
      '    extra_hosts:',
      '      - "host.docker.internal:host-gateway"',
      '    restart: unless-stopped',
      '    user: 99:100',
      '',
      'networks:',
      '  proxy-net:',
      '    external: true',
      '  br0:',
      '    external: true',
    ),
  );
  assert.equal(
    result.env,
    [
      'CLOUDFLARE_API_TOKEN=My-API-Token',
      'CLOUDFLARE_EMAIL=my-email',
      'HOMELAB_DOMAIN=',
      'CADDY_CADDYFILE=/mnt/appdata/caddyfile',
      'CADDY_DATA_DIR=/mnt/appdata/caddyfile/date',
      'CADDY_CONFIG_DIR=',
    ].join('\n'),
  );
  assert.match(result.warnings[0], /line\(s\) 6\./);
});

test('keeps every comment while reordering', () => {
  const input = lines(
    '# header',
    'version: "3" # obsolete',
    'services:',
    '  # about zeta',
    '  zeta:',
    '    # about restart',
    '    restart: always',
    '    image: a:1 # pinned',
    '    environment:',
    '      # first variable',
    '      TOKEN: abc # secret',
    '',
    '  # about alpha',
    '  alpha:',
    '    # about image',
    '    image: b:1',
    '    # end of alpha',
    '',
    '# about networks',
    'networks:',
    '  # about net',
    '  net:',
    '    external: true',
    'name: demo',
    '# the end',
  );
  const { stack, env } = processStack(input);

  assert.deepEqual(comments(stack), comments(input));
  assert.ok(stack.startsWith('# header\n'), stack);
  assert.match(stack, /\n# about networks\nnetworks:/);
  assert.ok(stack.indexOf('name: demo') < stack.indexOf('services:'), stack);
  assert.ok(stack.indexOf('  # about alpha\n  alpha:') < stack.indexOf('  # about zeta\n  zeta:'), stack);
  assert.match(stack, / {4}# about restart\n {4}restart: always/);
  assert.match(stack, /TOKEN: \$\{TOKEN\} # secret/);
  assert.ok(!stack.includes('version:'), stack);
  assert.equal(env, 'TOKEN=abc');
});

test('never leaves an extracted value in the stack', () => {
  const { stack, env } = processStack(
    lines(
      'services:',
      '  db:',
      '    image: postgres:17',
      '    environment: ["POSTGRES_PASSWORD=pa$$word", "discovery.type=single-node"]',
    ),
  );
  assert.ok(!stack.includes('word'), stack);
  assert.equal(env, 'POSTGRES_PASSWORD=pa$word\nDISCOVERY_TYPE=single-node');
  assert.deepEqual(parseYaml(stack).services.db.environment, [
    'POSTGRES_PASSWORD=${POSTGRES_PASSWORD}',
    'discovery.type=${DISCOVERY_TYPE}',
  ]);
});

test('gives clashing names a service prefix and shares identical values', () => {
  const { env } = processStack(
    lines(
      'services:',
      '  a:',
      '    image: a:1',
      '    environment:',
      '      TZ: Europe/Rome',
      '      PASSWORD: one',
      '  b:',
      '    image: b:1',
      '    environment:',
      '      TZ: Europe/Rome',
      '      PASSWORD: two',
    ),
  );
  assert.equal(env, 'TZ=Europe/Rome\nPASSWORD=one\nB_PASSWORD=two');
});

test('replaces bind mounts only, in short and long syntax', () => {
  const { stack, env } = processStack(
    lines(
      'services:',
      '  app:',
      '    image: app:1',
      '    volumes:',
      '      - dbdata:/var/lib/data',
      '      - ./conf:/etc/conf.d:ro',
      '      - /var/run/docker.sock:/var/run/docker.sock',
      '      - ${ROOT:-/srv}/media:/media',
      '      - type: bind',
      '        source: /srv/logs',
      '        target: /logs',
      'volumes:',
      '  dbdata: {}',
    ),
  );
  assert.match(stack, /- dbdata:\/var\/lib\/data/);
  assert.match(stack, /- \$\{APP_CONF_D_DIR\}:\/etc\/conf\.d:ro/);
  assert.match(stack, /source: \$\{APP_LOGS_DIR\}/);
  assert.equal(
    env,
    'APP_CONF_D_DIR=./conf\nAPP_DOCKER_SOCK=/var/run/docker.sock\nROOT=/srv\nAPP_LOGS_DIR=/srv/logs',
  );
});

test('handles anchored environment blocks shared between services', () => {
  const { stack, env } = processStack(
    lines(
      'x-env: &env',
      '  TZ: UTC',
      'services:',
      '  a:',
      '    image: a:1',
      '    environment: *env',
      '  b:',
      '    image: b:1',
      '    environment:',
      '      <<: *env',
      '      KEY: value',
    ),
  );
  assert.match(stack, /TZ: \$\{TZ\}/);
  assert.equal(env, 'TZ=UTC\nKEY=value');
});

test('extracts values from blocks merged into a service', () => {
  const { stack, env } = processStack(
    lines('x-defaults: &defaults', '  environment:', '    PASSWORD: hunter2', 'services:', '  a:', '    <<: *defaults', '    image: a:1'),
  );
  assert.ok(!stack.includes('hunter2'), stack);
  assert.equal(env, 'PASSWORD=hunter2');
});

test('skips fixes that would move an alias above its anchor', () => {
  const { stack, warnings } = processStack(lines('services:', '  b:', '    image: &image b:1', '  a:', '    image: *image'));
  assert.ok(stack.indexOf('  b:') < stack.indexOf('  a:'), stack);
  assert.match(warnings[0], /fixes were skipped/);
});

test('is stable when run on its own output', () => {
  const first = processStack(lines('services:', '  a:', '    restart: always', '    image: a:1', '    environment:', '      - X=1'));
  assert.equal(processStack(first.stack).stack, first.stack);
});

test('returns nothing for a stack that breaks the Compose schema', () => {
  assert.throws(
    () => processStack(lines('services:', '  a:', '    image: a:1', '    nonsense: true')),
    (error) => error instanceof StackError && /services\.a: unknown key "nonsense"\./.test(error.message),
  );
});

test('names a misspelled key and suggests the right one', () => {
  assert.throws(
    () => processStack(lines('services:', '  a:', '    image: a:1', '    environmdwwent:', '      - TOKEN=abc')),
    /unknown key "environmdwwent"\. Did you mean "environment"\?/,
  );
});

test('still returns output when there are only best-practice findings', () => {
  const { stack, issues } = processStack(lines('services:', '  a:', '    image: nginx', '    ports:', '      - 80:80'));
  assert.match(stack, /image: nginx/);
  assert.ok(issues.some((issue) => issue.type === 'error'));
});

test('rejects input that cannot be a stack', () => {
  for (const input of ['', 'just text', 'services:\n  a: "unterminated', undefined]) {
    assert.throws(() => processStack(input), StackError);
  }
});
