import { useSessionStore } from '../../store/useSessionStore';
import GenericDecodedMessagesPanel from './messages/GenericDecodedMessagesPanel';
import MavlinkDecodedPanel from './mavlink/MavlinkDecodedPanel';

interface Props {
  sessionId: string;
}
export default function DecodedMessagesPanel({ sessionId }: Props) {
  const parserId = useSessionStore(
    (state) => state.sessionsById[sessionId]?.parser.id ?? null,
  );

  return parserId === 'mavlink'
    ? <MavlinkDecodedPanel sessionId={sessionId} />
    : <GenericDecodedMessagesPanel sessionId={sessionId} />;
}
