import type { DecodedMessage } from './session';

/** Parser keys use one-based dotted indices. Keep their identity stable for saved plots. */
export function displayFieldName(key: string): string {
  return key.replace(/(^|\.)([1-9]\d*)(?=\.|$)/g, (_match, _separator: string, index: string) => `[${Number(index) - 1}]`);
}

export function localFieldKey(message: Pick<DecodedMessage, 'messageKey' | 'messageName' | 'peerId'>, key: string): string {
  const peerPrefix = message.peerId ? `peer:${message.peerId}:` : '';
  const unscoped = peerPrefix && message.messageKey.startsWith(peerPrefix)
    ? message.messageKey.slice(peerPrefix.length) : message.messageKey;
  for (const prefix of [message.messageKey, unscoped, message.messageName]) {
    if (key.startsWith(`${prefix}.`)) return key.slice(prefix.length + 1);
  }
  return key;
}

export function displayFieldPath(message: DecodedMessage, key: string): string {
  const name = displayFieldName(localFieldKey(message, key));
  return `${message.messageKey}${name.startsWith('[') ? '' : '.'}${name}`;
}
