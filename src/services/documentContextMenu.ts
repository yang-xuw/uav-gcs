import type { MouseEvent } from 'react';
import { openContextMenu } from './contextMenu';
import { revealDocumentLocation } from './SessionBridge';

/** `sendToComputer` adds an entry that sends the document over LAN Transfer. */
export function openDocumentContextMenu(event: MouseEvent<HTMLElement>, path: string, sendToComputer?: () => void): void {
  openContextMenu(event, event.currentTarget, [
    { id: 'open-file-location', label: 'Open file location', action: () => revealDocumentLocation(path) },
    ...(sendToComputer ? [{ id: 'send-to-computer', label: 'Send to computer…', action: sendToComputer }] : []),
  ]);
}
