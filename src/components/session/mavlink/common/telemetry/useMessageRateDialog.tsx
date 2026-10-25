import { useState } from 'react';
import type { DecodedMessage } from '../../../../../models/session';
import type { MessageRateTarget } from '../../../../../models/mavlink/messageInterval';
import { messageRateTarget, messageRateUnavailable } from '../../../../../services/mavlink/messageIntervals';
import type { ContextMenuItem } from '../../../../../store/useContextMenuStore';
import MessageRateDialog from './MessageRateDialog';

export function useMessageRateDialog() {
  const [target, setTarget] = useState<MessageRateTarget | null>(null);
  const menuItem = (message: DecodedMessage): ContextMenuItem | null => {
    const captured = messageRateTarget(message);
    return captured ? {
      id: 'message-rate', label: 'Set message rate…', separatorBefore: true,
      disabled: Boolean(messageRateUnavailable(captured)),
      action: () => setTarget(captured),
    } : null;
  };
  return { menuItem, dialog: target ? <MessageRateDialog target={target} onClose={() => setTarget(null)} /> : null };
}
