const $ = (id) => document.getElementById(id);
const input = $('input');
let latest = 0;
let timer;

function show(messages) {
  $('messages').replaceChildren(
    ...messages.map(({ type, text }) => {
      const item = document.createElement('li');
      item.className = type;
      item.textContent = text;
      return item;
    }),
  );
}

function reset(status) {
  $('stack').value = '';
  $('env').value = '';
  $('status').textContent = status;
  show([]);
}

async function run() {
  clearTimeout(timer);
  const request = ++latest;
  if (!input.value.trim()) return reset('Paste a stack to lint and format it.');
  $('status').textContent = 'Linting…';

  let response;
  let result;
  try {
    response = await fetch('api/lint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stack: input.value }),
    });
    result = await response.json();
  } catch {
    result = { error: 'The server could not be reached.' };
  }
  if (request !== latest) return; // a newer run has superseded this one

  if (!response?.ok) {
    reset('Failed.');
    return show([{ type: 'error', text: result.error }]);
  }

  $('stack').value = result.stack;
  $('env').value = result.env;
  const count = result.issues.length;
  $('status').textContent = count ? `Done, ${count} issue(s) need your attention.` : 'Done, no remaining issues.';
  show([
    ...result.warnings.map((text) => ({ type: 'warning', text })),
    ...result.issues.map((i) => ({ type: i.type, text: `Line ${i.line}: ${i.message} (${i.rule})` })),
  ]);
}

async function copy(button) {
  const field = $(button.dataset.copy);
  try {
    await navigator.clipboard.writeText(field.value);
  } catch {
    // The Clipboard API is unavailable over plain HTTP, common on home servers.
    field.select();
    document.execCommand('copy');
  }
  button.textContent = 'Copied';
  setTimeout(() => (button.textContent = 'Copy'), 1500);
}

input.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(run, 600);
});
input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) run();
});
$('run').addEventListener('click', run);
$('clear').addEventListener('click', () => {
  input.value = '';
  run();
  input.focus();
});
document.querySelectorAll('[data-copy]').forEach((button) => button.addEventListener('click', () => copy(button)));
