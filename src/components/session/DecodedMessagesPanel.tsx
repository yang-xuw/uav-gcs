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

  const peer = useSessionStore(state => state.selectedPeerBySession[sessionId]);
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId]);
  const sourceKey = file ? sessionId : JSON.stringify([sessionId, generation, peer]);
  return parserId === 'mavlink' && !file
    ? <MavlinkDecodedPanel key={sourceKey} sessionId={sessionId} />
    : <GenericDecodedMessagesPanel key={sourceKey} sessionId={sessionId} />;
}
