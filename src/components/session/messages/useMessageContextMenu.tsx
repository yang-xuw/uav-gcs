import { useState, type MouseEvent } from 'react';
import { displayFieldName, displayFieldPath, localFieldKey } from '../../../models/fieldNames';
import type { DecodedMessage } from '../../../models/session';
import { copyText, openContextMenu } from '../../../services/contextMenu';
import type { ContextMenuItem } from '../../../store/useContextMenuStore';
import { useSessionStore } from '../../../store/useSessionStore';
import AddMessageFieldDialog from './AddMessageFieldDialog';
import { messageJsonMenuItem } from './messageCopyMenu';
import { messageFieldChannel, type MessagePlotRequest } from './messagePlot';
import { useMessageRateDialog } from '../mavlink/common/telemetry/useMessageRateDialog';

export function useMessageContextMenu(message: DecodedMessage | null, timestampUs?: number) {
  const [plotRequest, setPlotRequest] = useState<MessagePlotRequest | null>(null);
  const rateDialog = useMessageRateDialog();
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (!message || !(event.target instanceof HTMLElement)) return;
    if (event.target.closest('input, textarea, button, a, summary, [contenteditable="true"], [role="dialog"]')) return;
    const row = event.target.closest<HTMLElement>('[data-message-field-key]');
    const field = message.fields.find(item => item.key === row?.dataset.messageFieldKey);
    const items: ContextMenuItem[] = [];
    if (field) {
      const name = displayFieldName(localFieldKey(message, field.key));
      const value = typeof field.value === 'string' ? field.value : JSON.stringify(field.value);
      items.push(
        { id: 'copy', label: 'Copy value', action: () => copyText(value) },
        { id: 'copy-field-path', label: 'Copy field path', action: () => copyText(displayFieldPath(message, field.key)) },
        { id: 'copy-name-value', label: 'Copy name and value', action: () => copyText(`${name}: ${value}${field.kind === 'number' && field.unit ? ` ${field.unit}` : ''}`) },
      );
      const channel = messageFieldChannel(message, field);
      if (channel) {
        const generation = useSessionStore.getState().sessionGenerationById[message.sessionId] ?? 0;
        const metaTime = message.meta?.timestampUs;
        const time = timestampUs ?? (metaTime != null && Number.isFinite(Number(metaTime)) ? Number(metaTime) : undefined);
        items.push({
          id: 'add-to-chart', label: 'Add to chart…', separatorBefore: true,
          action: () => setPlotRequest({ message, field, channel, generation, timestampUs: time })
        });
      }
    } else {
      items.push(messageJsonMenuItem(message));
      const rate = rateDialog.menuItem(message);
      if (rate) items.push(rate);
    }
    openContextMenu(event, row ?? event.currentTarget, items);
  };
  return {
    onContextMenu,
    dialogs: <>{plotRequest ? <AddMessageFieldDialog request={plotRequest} onClose={() => setPlotRequest(null)} /> : null}{rateDialog.dialog}</>,
  };
}
