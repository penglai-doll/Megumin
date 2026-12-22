export type Point = { x: number; y: number };
export type Size = { w: number; h: number };

export function devicePoint(
  client: Point,
  box: Pick<DOMRect, 'width' | 'height' | 'left' | 'top'>,
  source: Size,
  device: Size
): Point | null {
  const scale = Math.min(box.width / source.w, box.height / source.h);
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const u = (client.x - box.left - (box.width - source.w * scale) / 2) / (source.w * scale);
  const v = (client.y - box.top - (box.height - source.h * scale) / 2) / (source.h * scale);
  if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
  return { x: Math.floor(u * device.w), y: Math.floor(v * device.h) };
}

type Touch = Point & { phase: 'down' | 'move' | 'up' | 'cancel' };

/** Older systems have no CANCEL. Each scroll step releases itself. */
export class ScrollSteps {
  private origin: Point;
  private target: Point;
  private busy = false;
  private stopped = false;
  private finished = false;
  private readonly swipe: (a: Point, b: Point) => Promise<void>;
  started = false;

  constructor(origin: Point, swipe: (a: Point, b: Point) => Promise<void>) {
    this.origin = this.target = origin;
    this.swipe = swipe;
  }

  update(point: Point, finished = false) {
    this.target = point;
    this.finished = finished;
    this.flush();
  }

  cancel() {
    this.stopped = true;
  }

  private flush() {
    if (this.busy || this.stopped) return;
    const a = this.origin;
    const b = this.target;
    if (Math.hypot(a.x - b.x, a.y - b.y) < (this.finished ? 20 : 72)) return;
    this.started = this.busy = true;
    this.origin = b;
    void this.swipe(a, b).then(() => {
      this.busy = false;
      this.flush();
    }, () => this.cancel());
  }
}

/** One outstanding command, the newest move, and at most one mandatory release. */
export class TouchQueue {
  private busy = false;
  private last: Point | null = null;
  private move?: Touch;
  private release?: Touch;
  private readonly send: (event: Touch) => void;

  constructor(send: (event: Touch) => void) {
    this.send = send;
  }

  start(p: Point) {
    if (this.last || this.busy) return false;
    this.last = p;
    this.busy = true;
    this.send({ ...p, phase: 'down' });
    return true;
  }

  update(p: Point) {
    if (!this.last || this.release || (p.x === this.last.x && p.y === this.last.y)) return;
    this.last = p;
    this.move = { ...p, phase: 'move' };
    this.flush();
  }

  finish(p: Point | null) {
    if (!this.last || this.release) return;
    if (!p) this.move = undefined;
    this.release = { ...(p ?? this.last), phase: p ? 'up' : 'cancel' };
    this.flush();
  }

  acknowledge() {
    this.busy = false;
    this.flush();
  }

  private flush() {
    if (this.busy) return;
    const next = this.move ?? this.release;
    if (!next) return;
    if (next === this.release) {
      this.release = undefined;
      this.last = null;
    }
    this.move = undefined;
    this.busy = true;
    this.send(next);
  }
}

/** Keep decoding independently coded stills one at a time, replacing queued stale packets. */
export class LatestStill<T> {
  private pending?: T;
  private running = false;
  private closed = false;
  private readonly decode: (packet: T) => Promise<void>;

  constructor(decode: (packet: T) => Promise<void>) {
    this.decode = decode;
  }

  enqueue(packet: T) {
    if (this.closed) return false;
    const replaced = this.pending !== undefined;
    this.pending = packet;
    if (!this.running) void this.drain();
    return replaced;
  }

  close() {
    this.closed = true;
    this.pending = undefined;
  }

  private async drain() {
    this.running = true;
    try {
      while (this.pending !== undefined) {
        const packet = this.pending;
        this.pending = undefined;
        await this.decode(packet);
      }
    } finally {
      this.running = false;
    }
  }
}
