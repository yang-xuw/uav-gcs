import type { RawFrameEvent } from '../../../models/session';

export function rawFrameKey(frame: RawFrameEvent): string {
  return JSON.stringify([frame.frameId, frame.timestampMs]);
}

export function rawFramesText(frames: Iterable<RawFrameEvent>, mode: 'text' | 'hex'): string {
  return Array.from(frames, frame => mode === 'hex' ? frame.hexPreview : frame.textPreview ?? '')
    .join(mode === 'hex' ? '\n' : '');
}

/** Copy payload cells only, joining visual wraps without adding source newlines. */
export function selectedConsoleText(owner: HTMLElement): string | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const output: string[] = [];
  for (let index = 0; index < selection.rangeCount; index++) {
    const range = selection.getRangeAt(index);
    if (!owner.contains(range.startContainer) || !owner.contains(range.endContainer)) return null;
    let text = '';
    let selected = false;
    for (const cell of owner.querySelectorAll<HTMLElement>('[data-console-payload]')) {
      if (!range.intersectsNode(cell)) continue;
      const part = document.createRange();
      part.selectNodeContents(cell);
      if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
      if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
      if (selected && cell.dataset.consoleLineStart === 'true') text += '\n';
      text += part.toString();
      selected = true;
    }
    if (selected) output.push(text);
  }
  return output.length ? output.join('\n') : null;
}
