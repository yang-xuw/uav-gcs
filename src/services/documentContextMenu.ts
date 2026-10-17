import type { MouseEvent } from 'react';
import { openContextMenu } from './contextMenu';
import { revealDocumentLocation } from './SessionBridge';

export function openDocumentContextMenu(event: MouseEvent<HTMLElement>, path: string): void {
  openContextMenu(event, event.currentTarget, [{
    id: 'open-file-location',
    label: 'Open file location',
    action: () => revealDocumentLocation(path),
  }]);
}
