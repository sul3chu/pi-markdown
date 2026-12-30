import { Markdown, Marked, TuiAltScreen, visibleWidth, wrapTextWithAnsi, truncateToWidth } from '@earendil-works/pi-tui';
import { getMarkdownTheme, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { renderCodePanel } from './render.mjs';
import { codeIndexAt, collectCode, decor, patchSelection } from './interaction.mjs';

// Pi currently exposes no public hook for replacing built-in Markdown layout or selection.
// This small adapter is deliberately isolated and tested against Pi 1.12.0.
const key = Symbol.for('pi-markdown.adapter.v2');

/** Same theme with a marked quote bar, so that selections skip it. */
function quoteTheme(theme: any) {
  if (theme.piMarkdownQuote) return theme;
  const styled = Object.create(theme);
  styled.piMarkdownQuote = true;
  styled.quoteBorder = (text: string) => decor(theme.quoteBorder(text.replace('│', '▎')));
  return styled;
}

/** Source of the code block at a rendered row, or undefined. */
function codeAt(markdown: any, width: number, row: number): string | undefined {
  const index = codeIndexAt(markdown.render(width), row);
  if (index < 0) return undefined;
  // Pi may have released its parsed tokens, so parse again with a fresh component.
  const { text, paddingX, paddingY, theme, defaultTextStyle, options } = markdown;
  const copy = new Markdown(text, paddingX, paddingY, theme, defaultTextStyle, options) as any;
  copy.render(width);
  const code = collectCode(copy.cachedTokens?.deref()?.tokens)[index];
  // Pi replaces tabs with spaces before parsing; recover them from the original source.
  const source = text.includes('\t') ? collectCode(new Marked().lexer(text))[index] : undefined;
  return source?.replace(/\t/g, '   ') === code ? source : code;
}

export default function (pi: ExtensionAPI) {
  const proto = Markdown.prototype as any;
  const screen = TuiAltScreen?.prototype as any;
  let state = proto[key];
  if (!state) {
    if (typeof proto.renderToken !== 'function' || typeof proto.render !== 'function') {
      pi.on('session_start', (_event, ctx) => ctx.ui.notify('Pi Markdown: unsupported Pi renderer; using default rendering.', 'warning'));
      return;
    }
    state = { enabled: true, style: 'panel', epoch: 0, originalToken: proto.renderToken, originalRender: proto.render, originalMouse: proto.handleMouse };
    Object.defineProperty(proto, key, { value: state });
    proto.render = function (width: number) {
      if (this.piMarkdownEpoch !== state.epoch) {
        this.invalidate();
        this.piMarkdownEpoch = state.epoch;
      }
      return state.originalRender.call(this, width);
    };
    proto.renderToken = function (token: any, width: number, nextType?: string, ...rest: any[]) {
      const original = (value: any, theme = this.theme) => {
        const previous = this.theme;
        this.theme = theme;
        try {
          return state.originalToken.call(this, value, width, nextType, ...rest);
        } finally {
          this.theme = previous;
        }
      };
      if (!state.enabled) return original(token);
      if (token?.type === 'code' && typeof this.theme?.codeBlockBorder === 'function') {
        const panel = renderCodePanel(token, width, this.theme, state.getTheme?.(), { visibleWidth, wrapTextWithAnsi, truncateToWidth }, nextType, state.style);
        if (panel) return panel;
      }
      if (token?.type === 'blockquote') return original(token, quoteTheme(this.theme));
      // Pi prints "###" before small headings; show them as plain headings instead.
      if (token?.type === 'heading' && token.depth > 2) return original({ ...token, depth: 2 });
      return original(token);
    };
    // A click without dragging copies the block; Pi keeps drags for text selection.
    proto.handleMouse = function (event: any) {
      const handled = state.originalMouse?.call(this, event);
      if (handled || !state.enabled || !state.tui || event.type !== 'click' || event.button !== 'left' || event.clickCount > 1) return handled;
      const code = codeAt(this, event.width, event.y);
      if (!code) return undefined;
      void state.tui.copyTextToClipboard(code);
      return { handled: true };
    };
    const methods = ['getSelectionColumns', 'getActiveSelectionText', 'handleMouseEvent', 'copyTextToClipboard'];
    if (screen && methods.every(name => typeof screen[name] === 'function')) {
      patchSelection(screen, Object.fromEntries(methods.map(name => [name, screen[name]])), state, visibleWidth);
    } else {
      pi.on('session_start', (_event, ctx) => ctx.ui.notify('Pi Markdown: this Pi version does not support clean selection or click to copy.', 'warning'));
    }
  }
  pi.on('session_start', (_event, ctx) => {
    // Pi still renders while replacing a session, when ctx is stale. Keep ui and read its theme on each render.
    const ui = ctx.ui;
    state.getTheme = () => ui.theme;
    state.epoch++;
  });
  pi.registerCommand('pi-md', {
    description: 'Activa o desactiva el estilo Markdown: on | off',
    handler: async (args, ctx) => {
      const action = args.trim().toLowerCase();
      if (action !== 'on' && action !== 'off') {
        ctx.ui.notify(`Pi MD: ${state.enabled ? 'on' : 'off'}, estilo ${state.style}. Usa /pi-md on | off.`, 'info');
        return;
      }
      state.enabled = action === 'on';
      state.epoch++;
      ctx.ui.notify(`Pi MD ${action} · ${state.style}`, 'info');
    }
  });
  pi.registerCommand('pi-md-style', {
    description: 'Elige estilo: simple, panel o rail; sin argumentos abre el selector',
    handler: async (args, ctx) => {
      const options = [
        'simple — solo fondo y colores',
        'panel — marco completo y etiqueta de lenguaje (predeterminado)',
        'rail — barra lateral y etiqueta de lenguaje',
      ].map(option => (option.startsWith(`${state.style} `) ? '✓ ' : '  ') + option);
      let style = args.trim().toLowerCase();
      if (!style) {
        const selected = await ctx.ui.select(`Pi MD · estilo actual: ${state.style}`, options);
        if (!selected) return;
        style = selected.slice(2).split(' — ')[0];
      }
      if (!['simple', 'panel', 'rail'].includes(style)) {
        ctx.ui.notify('Usa /pi-md-style simple | panel | rail, o /pi-md-style para elegir.', 'warning');
        return;
      }
      state.style = style;
      state.epoch++;
      ctx.ui.notify(`Pi MD · ${style}${state.enabled ? '' : ' (desactivado; usa /pi-md on)'}`, 'info');
    }
  });
  pi.registerCommand('markdown-style', {
    description: 'Code panel style: on, off, or demo (session only)',
    handler: async (args, ctx) => {
      const action = args.trim().toLowerCase();
      if (action === 'on' || action === 'off') {
        state.enabled = action === 'on';
        state.epoch++;
        ctx.ui.notify(`Pi Markdown ${action}.`, 'info');
      } else if (action === 'demo') {
        pi.sendMessage({ customType: 'pi-markdown-demo', display: true, content: '# Pi Markdown\n\nCode stays inside the terminal.\n\n```python\nname = "mundo"\nprint(f"Hola, {name}")\n```\n\n```bash\ncurl -I <url> -d "{message: \'mi testing...\'}"\n```\n\n> Original source and syntax highlighting are preserved.' });
      } else ctx.ui.notify('Use /markdown-style on | off | demo', 'info');
    }
  });
  // Custom messages need an explicit Markdown component to share the same renderer.
  pi.registerMessageRenderer('pi-markdown-demo', (message, _options, theme) => {
    const source = typeof message.content === 'string' ? message.content : '';
    return new Markdown(source, 1, 1, getMarkdownTheme());
  });
}



