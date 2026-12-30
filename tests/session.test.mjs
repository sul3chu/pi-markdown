import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Rendering while Pi replaces a session (/new) must not touch the invalidated ctx.
const agent = process.env.PI_TEST_AGENT;
const tuiPath = process.env.PI_TEST_TUI;
assert.ok(agent && tuiPath, 'Set PI_TEST_AGENT and PI_TEST_TUI to installed package directories');
const { loadExtensions } = await import(pathToFileURL(path.join(agent, 'dist/core/extensions/loader.js')));
const { ExtensionRunner } = await import(pathToFileURL(path.join(agent, 'dist/core/extensions/runner.js')));
const { Markdown } = await import(pathToFileURL(path.join(tuiPath, 'dist/index.js')));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const loaded = await loadExtensions([path.join(root, 'index.ts')], root);
assert.deepEqual(loaded.errors, []);

let colour = 41;
const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, root, {}, {});
// The runner does not re-read a theme getter, so liveness must come from the theme object:
// one stable object that follows whatever theme is active, like a proxy.
const uiTheme = { bg: (_name, text) => `\x1b[${colour}m${text}\x1b[49m`, fg: (_name, text) => text };
runner.setUIContext({ theme: uiTheme, notify() {} }, 'tui');
await runner.emit({ type: 'session_start', reason: 'startup' });

const identity = text => text;
const theme = Object.fromEntries(['codeBlock', 'codeBlockBorder'].map(name => [name, identity]));
// New source on every call, so no cached output can satisfy an assertion.
let renders = 0;
const render = () => new Markdown(`\`\`\`js\nuno ${++renders}\n\`\`\``, 0, 0, theme).render(40).join('\n');
assert.ok(render().includes('\x1b[41m'), 'panel uses the UI theme');
colour = 42;
assert.ok(render().includes('\x1b[42m'), 'theme changes stay live during the session');

const ctx = runner.createContext();
runner.invalidate();
assert.throws(() => ctx.ui, /stale/, 'ctx is invalidated');
assert.ok(render().includes('\x1b[42m'), 'renders during session replacement');
colour = 43;
assert.ok(render().includes('\x1b[43m'), 'theme changes stay live after invalidation');
console.log('PASS: live theme, rendering after ctx invalidation.');
