// The page's half of output flow control (the shell side is `Flow` in pty.rs): the shell may have about 1 MB of
// output sent and not yet acknowledged. Output is acknowledged when the terminal has parsed it, so a program that
// prints faster than the page can draw is slowed down instead of piling up in memory.
// A hidden or minimised page parses only about once a minute: then output is acknowledged on arrival (an agent must
// not stall for it), but only while less than `backlog` bytes wait in the terminal, so a runaway program is slowed
// there instead of queueing gigabytes that freeze the app for minutes after the window comes back.
export class OutputFlow {
  private drawn = 0; // parsed, acknowledgement not sent yet (sent in blocks of 32 KB)
  private pending = 0; // given to the terminal, not parsed yet
  private unacked = 0; // of those, bytes the shell side still waits for an ack of
  private epoch = 0;

  private readonly send: (bytes: number) => boolean; // false = can't send yet (the shell isn't started): keep counting
  private readonly hidden: () => boolean;
  private readonly backlog: number;

  constructor(send: (bytes: number) => boolean, hidden: () => boolean, backlog = 32 * 1024 * 1024) {
    this.send = send;
    this.hidden = hidden;
    this.backlog = backlog;
  }

  private ack(k: number) {
    this.drawn += k;
    if (this.drawn >= 32768 && this.send(this.drawn)) this.drawn = 0;
  }

  /** `n` bytes arrived. Call the returned function when the terminal has parsed them. */
  arrive(n: number): () => void {
    const epoch = this.epoch;
    const early = this.hidden() && this.pending < this.backlog;
    this.pending += n;
    if (early) this.ack(n);
    else this.unacked += n;
    return () => {
      this.pending -= n;
      if (!early && epoch === this.epoch) { this.unacked -= n; this.ack(n); }
    };
  }

  /** The page was just hidden: what the shell side still waits for must not wait for a throttled page. */
  becameHidden() {
    if (!this.unacked) return;
    const k = this.unacked;
    this.unacked = 0;
    this.epoch++;
    this.ack(k);
  }
}
