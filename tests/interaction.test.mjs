import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Drives Pi's real fullscreen screen with a fake terminal: drags and clicks are SGR mouse sequences.
const agent = process.env.PI_TEST_AGENT;
const tuiPath = process.env.PI_TEST_TUI;
assert.ok(agent && tuiPath, 'Set PI_TEST_AGENT and PI_TEST_TUI to installed package directories');
const { loadExtensions } = await import(pathToFileURL(path.join(agent, 'dist/core/extensions/loader.js')));
const { Markdown, TuiAltScreen, stripTerminalSequences, visibleWidth } = await import(pathToFileURL(path.join(tuiPath, 'dist/index.js')));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const loaded = await loadExtensions([path.join(root, 'index.ts')], root);
assert.deepEqual(loaded.errors, []);
const state = Markdown.prototype[Symbol.for('pi-markdown.adapter.v2')];
state.getTheme = () => ({
  bg: (_name, text) => '\x1b[48;5;235m' + text + '\x1b[49m',
  fg: (_name, text) => '\x1b[36m' + text + '\x1b[39m',
});
const colour = code => text => `\x1b[${code}m${text}\x1b[0m`;
const theme = Object.fromEntries(['heading', 'link', 'linkUrl', 'code', 'codeBlock', 'codeBlockBorder', 'quote', 'quoteBorder', 'hr', 'listBullet', 'bold', 'italic', 'underline', 'strikethrough'].map(name => [name, colour(33)]));
theme.highlightCode = text => text.split('\n').map(colour(32));

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function open(source, style = 'rail', columns = 60) {
  state.style = style;
  state.epoch++;
  let input;
  const copied = [];
  const terminal = new Proxy({ columns, rows: 40, write() {}, start(onInput) { input = onInput; } }, {
    get: (target, name) => name in target ? target[name] : () => {},
  });
  const tui = new TuiAltScreen(terminal, undefined, undefined, { copySelection: async text => { copied.push(text); return true; } });
  const markdown = new Markdown(source, 1, 0, theme);
  tui.addChild(markdown);
  tui.start();
  tui.requestRender(true);
  await wait(40);
  assert.ok(input, 'terminal started');
  const rows = () => tui.previousScreen.map(stripTerminalSequences);
  const mouse = (button, x, y, end = 'M') => input(`\x1b[<${button};${x + 1};${y + 1}${end}`);
  return {
    copied, tui, rows,
    find: text => { const y = rows().findIndex(line => line.includes(text)); assert.ok(y >= 0, `on screen: ${text}`); return { x: rows()[y].indexOf(text), y }; },
    async drag(from, to) {
      mouse(0, from.x, from.y); mouse(32, to.x, to.y);
      await wait(30);
      const painted = tui.previousScreen.map(line => (line.match(/\x1b\[7m[\s\S]*?\x1b\[27m/g) ?? []).map(stripTerminalSequences).join(''));
      mouse(0, to.x, to.y, 'm');
      await wait(10);
      return painted;
    },
    async click(point) { mouse(0, point.x, point.y); mouse(0, point.x, point.y, 'm'); await wait(10); },
    close() { tui.stop(); },
  };
}

const quote = await open('> esto es un ejemplo.\n> \n> > anidada');
assert.ok(quote.rows()[0].includes('▎ esto es un ejemplo.'));
let painted = await quote.drag({ x: 0, y: 0 }, { x: 59, y: 0 });
assert.deepEqual(quote.copied, ['esto es un ejemplo.'], 'quote bar is not copied');
assert.ok(painted[0].startsWith('esto') && !painted.join('').includes('▎'), 'quote bar is not highlighted');
await quote.drag({ x: 0, y: 0 }, { x: 59, y: 2 });
assert.equal(quote.copied[1], 'esto es un ejemplo.\n\nanidada', 'nested bars are skipped');
await quote.click(quote.find('ejemplo'));
assert.equal(quote.copied.length, 2, 'clicking text copies nothing');
quote.close();

const code = 'def f():\n    return "│ ok"\n\nprint(f())';
const other = 'make:\n\techo hi';
const source = `Antes\n\n\`\`\`python\n${code}\n\`\`\`\n\nMedio\n\n- item\n\n  \`\`\`bash\n  echo lista\n  \`\`\`\n\n> \`\`\`\n> en cita\n> \`\`\`\n\n\`\`\`python\n${code}\n\`\`\`\n\n\`\`\`make\n${other}\n\`\`\`\n\nFinal`;
for (const style of ['rail', 'panel', 'simple']) {
  const view = await open(source, style);
  assert.ok(view.tui.previousScreen.every(line => visibleWidth(line) <= 60), `${style}: bounded width`);
  assert.equal(view.rows().join('\n').includes('copiar'), style !== 'simple', `${style}: action label`);
  // Located first: Pi's own "Copied!" notice briefly covers the top right corner.
  const label = style === 'simple' ? undefined : view.find('copiar');
  painted = await view.drag({ x: 0, y: view.find('Antes').y }, { x: 59, y: view.find('Medio').y });
  // Undecorated lines keep Pi's own one-column margin.
  const margin = style === 'simple' ? ' ' : '';
  const body = code.split('\n').map(line => line && margin + line).join('\n');
  assert.equal(view.copied.pop(), ` Antes\n\n${body}\n\n Medio`, `${style}: only content is copied`);
  assert.ok(!/[▎╭╮╰╯]|copiar/.test(painted.join('')), `${style}: only content is highlighted`);
  const targets = [['def f()', code], ['echo hi', other], ['echo lista', 'echo lista'], ['en cita', 'en cita']];
  for (const [text, expected] of targets) {
    await view.click(view.find(text));
    assert.equal(view.copied.pop(), expected, `${style}: click copies the original block`);
  }
  // Identical blocks share Pi's render cache; the last one must still resolve.
  const last = view.rows().map((line, y) => line.includes('print(f())') ? y : -1).filter(y => y >= 0).pop();
  await view.click({ x: 8, y: last });
  assert.equal(view.copied.pop(), code, `${style}: repeated block`);
  if (label) {
    await view.click(label);
    assert.equal(view.copied.pop(), code, `${style}: label copies the block`);
  }
  await view.click(view.find('Final'));
  assert.equal(view.copied.length, 0, `${style}: text outside a block copies nothing`);
  view.close();
}

const narrow = await open('```js\n' + 'palabra '.repeat(12).trim() + '\n```', 'rail', 24);
assert.ok(narrow.tui.previousScreen.every(line => visibleWidth(line) <= 24));
await narrow.click(narrow.find('palabra'));
assert.equal(narrow.copied.pop(), 'palabra '.repeat(12).trim(), 'wrapped code is copied unwrapped');
narrow.close();

const off = await open('```js\nuno\n```');
state.enabled = false; state.epoch++;
off.tui.requestRender(true);
await wait(40);
await off.click(off.find('uno'));
assert.equal(off.copied.length, 0, 'disabled: Pi default behaviour');
state.enabled = true;
off.close();

const heading = new Markdown('### Título\n\ntexto', 0, 0, theme).render(30).map(stripTerminalSequences);
assert.ok(heading[0].startsWith('Título'), 'no ### in headings');
console.log('PASS: clean selection, highlight, click to copy, nested and repeated blocks, tabs, wrapping, on/off.');
process.exit(0);
