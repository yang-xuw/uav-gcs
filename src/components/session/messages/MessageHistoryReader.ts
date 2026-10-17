import type { SessionMessageQueryRequest, SessionMessageQueryResponse } from '../../../models/session';
import { LatestRequestQueue, type RequestResult } from '../../../services/LatestRequestQueue';
import { querySessionMessage } from '../../../services/SessionBridge';

export class MessageHistoryReader {
  private queue = new LatestRequestQueue(querySessionMessage);
  private source: string | undefined;

  request(
    request: SessionMessageQueryRequest,
    complete: (result: RequestResult<SessionMessageQueryResponse>, latest: boolean) => void,
  ): void {
    const source = JSON.stringify([request.sessionId, request.generation, request.messageKey]);
    if (source !== this.source) {
      this.queue.cancel();
      this.source = source;
    }
    this.queue.request(request, complete);
  }

  cancel(): void {
    this.queue.cancel();
  }
}
