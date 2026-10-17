export type RequestResult<T> =
  | { data: T; error?: never; }
  | { data?: never; error: string; };

interface PendingRequest<T, R> {
  request: T;
  epoch: number;
  sequence: number;
  receive: (result: RequestResult<R>, latest: boolean) => void;
}

/** One read at a time. Coalesce input within a frame without postponing active dragging. */
export class LatestRequestQueue<T, R> {
  private epoch = 0;
  private sequence = 0;
  private inFlight = false;
  private frame: number | null = null;
  private next: PendingRequest<T, R> | null = null;
  private read: (request: T) => Promise<R>;

  constructor(read: (request: T) => Promise<R>) {
    this.read = read;
  }

  request(request: T, receive: (result: RequestResult<R>, latest: boolean) => void): void {
    this.next = { request, receive, epoch: this.epoch, sequence: ++this.sequence };
    this.schedule();
  }

  cancel(): void {
    this.epoch++;
    this.next = null;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private schedule(): void {
    if (this.inFlight || this.frame !== null || !this.next) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      void this.readNext();
    });
  }

  private async readNext(): Promise<void> {
    const job = this.next;
    if (!job) return;
    this.next = null;
    this.inFlight = true;
    let result: RequestResult<R>;
    try {
      result = { data: await this.read(job.request) };
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) };
    }
    try {
      const latest = job.sequence === this.sequence;
      // A completed read remains useful during movement. Changing the source
      // invalidates it; a newer cursor alone must not starve the view.
      if (job.epoch === this.epoch && (result.data !== undefined || latest)) {
        job.receive(result, latest);
      }
    } finally {
      this.inFlight = false;
      this.schedule();
    }
  }
}
