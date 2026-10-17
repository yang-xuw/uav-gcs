import type { MouseEvent } from 'react';
import { displayFieldPath } from '../../../models/fieldNames';
import type { DecodedMessage, SessionMessageQueryRequest } from '../../../models/session';
import { copyText, openContextMenu } from '../../../services/contextMenu';
import { querySessionMessage } from '../../../services/SessionBridge';
import { useContextMenuStore, type ContextMenuItem } from '../../../store/useContextMenuStore';
import { useSessionStore } from '../../../store/useSessionStore';
import { showToast } from '../../../store/useToastStore';

export function messageJsonMenuItem(message: DecodedMessage, label = 'Copy current message JSON'): ContextMenuItem {
  return {
    id: 'copy', label, action: () => copyText(JSON.stringify({
      ...message,
      fields: message.fields.map(field => ({ ...field, key: displayFieldPath(message, field.key) })),
    }, null, 2)),
  };
}

export function openMessageCopyMenu(
  event: MouseEvent<HTMLElement>, source: DecodedMessage | SessionMessageQueryRequest, ready = true,
): void {
  if ('fields' in source) {
    openContextMenu(event, event.currentTarget, [messageJsonMenuItem(source, 'Copy message JSON')]);
    return;
  }
  const unavailable = (label: string): ContextMenuItem => ({ id: 'copy', label, disabled: true, action: () => { } });
  const id = openContextMenu(event, event.currentTarget, [unavailable(ready ? 'Loading message…' : 'Message history unavailable')]);
  if (!ready) return;
  const currentMenu = () => {
    const menu = useContextMenuStore.getState().menu;
    return menu?.id === id && menu.owner.isConnected ? menu : null;
  };
  // Read before enabling Copy, so clipboard access happens directly in the user's click.
  void querySessionMessage(source).then(response => {
    const menu = currentMenu();
    if (!menu) return;
    const state = useSessionStore.getState();
    if (!state.sessionsById[source.sessionId] || (state.sessionGenerationById[source.sessionId] ?? 0) !== source.generation) {
      throw new Error('The session has changed. Open the message menu again.');
    }
    useContextMenuStore.getState().open({ ...menu, items: [messageJsonMenuItem(response.message, 'Copy message JSON')] });
  }).catch(error => {
    const menu = currentMenu();
    if (!menu) return;
    useContextMenuStore.getState().open({ ...menu, items: [unavailable('Message unavailable')] });
    showToast({ tone: 'error', title: 'Could not read message', message: error instanceof Error ? error.message : String(error) });
  });
}
