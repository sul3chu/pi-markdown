/**
 * Zero-width markers. SGR 10 selects the default font, so repeating it changes nothing on screen,
 * but the markers stay in the rendered line and tell decoration apart from content.
 */
const DECOR_ON = '\x1b[10;10m';
const DECOR_OFF = '\x1b[10;10;10m';
const CODE_START = '\x1b[10;10;10;10m';
const CODE_END = '\x1b[10;10;10;10;10m';
const FRAME = '\x1b[10;10;10;10;10;10m';

/** Mark text that must never be selected or copied. */
export const decor = text => DECOR_ON + text + DECOR_OFF;

/** Mark a whole row, such as a label or border, that is not part of the content. */
export const frame = text => FRAME + text;

/** Mark the first and last line of a rendered code block. */
export function markCode(lines) {
  if (!lines.length) return lines;
  lines[0] = CODE_START + lines[0];
  lines[lines.length - 1] += CODE_END;
  return lines;
}

/** Selectable columns of a line, or undefined when it has no decoration. */
export function contentColumns(line, visibleWidth) {
  if (line.includes(FRAME)) return { start: 0, end: 0, frame: true };
  if (!line.includes(DECOR_ON)) return undefined;
  let start = 0, end = Infinity, column = 0, hasContent = false, inDecor = false;
  for (const part of line.split(/(\x1b\[10;10(?:;10)?m)/)) {
    if (part === DECOR_ON) { inDecor = true; continue; }
    if (part === DECOR_OFF) { inDecor = false; continue; }
    const width = visibleWidth(part);
    if (!width) continue;
    if (inDecor) {
      if (hasContent) { end = column; break; }
      start = column + width;
    } else if (part.replace(/\x1b\[[0-9;]*m/g, '').trim()) hasContent = true;
    column += width;
  }
  return { start, end };
}

/** Position of the code block that covers a rendered line, or -1. */
export function codeIndexAt(lines, row) {
  let index = -1, open = false;
  for (let y = 0; y <= row && y < lines.length; y++) {
    if (lines[y].includes(CODE_START)) { index++; open = true; }
    if (y === row) return open ? index : -1;
    if (lines[y].includes(CODE_END)) open = false;
  }
  return -1;
}

/** Text of every code block, in document order, including those inside lists and quotes. */
export function collectCode(tokens, found = []) {
  for (const token of tokens ?? []) {
    if (token.type === 'code') found.push(token.text);
    else if (token.type === 'list') token.items.forEach(item => collectCode(item.tokens, found));
    else if (token.type === 'blockquote') collectCode(token.tokens, found);
  }
  return found;
}

/** Keep decoration out of fullscreen selections: both the highlight and the copied text. */
export function patchSelection(proto, original, state, visibleWidth) {
  proto.getSelectionColumns = function (line, row, selection, ...rest) {
    const columns = original.getSelectionColumns.call(this, line, row, selection, ...rest);
    const content = state.enabled ? contentColumns(line, visibleWidth) : undefined;
    if (!content) return columns;
    if (content.frame) {
      state.decorRows?.add(row - selection.start.row);
      return { start: columns.start, end: columns.start };
    }
    const start = Math.max(columns.start, content.start);
    return { start, end: Math.max(start, Math.min(columns.end, content.end)) };
  };
  proto.getActiveSelectionText = function () {
    state.decorRows = new Set();
    try {
      const text = original.getActiveSelectionText.call(this);
      if (!text || !state.decorRows.size) return text;
      // Pi returns one text line per selected row; drop rows such as frames and labels.
      return text.split('\n').filter((_line, index) => !state.decorRows.has(index)).join('\n') || undefined;
    } finally {
      state.decorRows = undefined;
    }
  };
  proto.handleMouseEvent = function (event) {
    state.tui = this;
    return original.handleMouseEvent.call(this, event);
  };
}
