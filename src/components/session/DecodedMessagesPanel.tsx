import { useSessionStore } from '../../store/useSessionStore';
import MavlinkDecodedPanel from './mavlink/common/MavlinkDecodedPanel';
import GenericDecodedMessagesPanel from './messages/GenericDecodedMessagesPanel';

interface Props {
  sessionId: string;
}
export default function DecodedMessagesPanel({ sessionId }: Props) {
  const parserId = useSessionStore(
    (state) => state.sessionsById[sessionId]?.parser.id ?? null,
  );
  const file = useSessionStore(state => state.sessionsById[sessionId]?.transport.kind === 'file');

  return parserId === 'mavlink' && !file
    ? <MavlinkDecodedPanel sessionId={sessionId} />
    : <GenericDecodedMessagesPanel sessionId={sessionId} />;
}
