/**
 * Store-and-forward buffer: append-only JSONL segments in <dataDir>/buffer.
 *
 * Every sample and event gets the next gateway sequence number. Rows stay on disk until the API
 * acknowledges them (ackSeq); then whole segments are deleted. Caps: 7 days and 500 MB by default;
 * above them the oldest segment is dropped and counted (droppedRows).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveSample, PlcEvent } from '@technician/api-contract';

export type Row = ({ t: 's' } & LiveSample) | ({ t: 'e' } & PlcEvent);
type NewRow = ({ t: 's' } & Omit<LiveSample, 'seq'>) | ({ t: 'e' } & Omit<PlcEvent, 'seq'>);

interface Segment {
  file: string;
  firstSeq: number;
  lastSeq: number;
  count: number;
  bytes: number;
  /** Wall-clock ms of the last append (from mtime after restart). */
  lastAt: number;
}

export interface StoreOptions {
  dir: string;
  maxBytes?: number;
  maxAgeMs?: number;
  /** Rotate the open segment at this size (default 4 MB). */
  segmentBytes?: number;
}

export class SampleStore {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly maxAgeMs: number;
  private readonly segmentBytes: number;
  private segments: Segment[] = [];
  private pending: Row[] = [];
  private nextSeq = 1;
  ackedSeq = 0;
  droppedRows = 0;
  private cache?: { file: string; bytes: number; rows: Row[] };

  constructor(opts: StoreOptions) {
    this.dir = join(opts.dir, 'buffer');
    this.maxBytes = opts.maxBytes ?? 500 * 1024 * 1024;
    this.maxAgeMs = opts.maxAgeMs ?? 7 * 24 * 3600 * 1000;
    this.segmentBytes = opts.segmentBytes ?? 4 * 1024 * 1024;
    mkdirSync(this.dir, { recursive: true });
    this.load();
  }

  private statePath() {
    return join(this.dir, 'state.json');
  }

  private load() {
    if (existsSync(this.statePath())) {
      try {
        const s = JSON.parse(readFileSync(this.statePath(), 'utf8'));
        this.ackedSeq = Number(s.ackedSeq) || 0;
        this.droppedRows = Number(s.droppedRows) || 0;
        this.nextSeq = Math.max(this.nextSeq, (Number(s.lastSeq) || 0) + 1);
      } catch {
        /* corrupt state: start from segments */
      }
    }
    const files = readdirSync(this.dir).filter((f) => /^seg-\d+\.jsonl$/.test(f)).sort();
    for (const f of files) {
      const path = join(this.dir, f);
      const rows = this.parse(path);
      if (!rows.length) {
        rmSync(path, { force: true });
        continue;
      }
      const st = statSync(path);
      this.segments.push({ file: path, firstSeq: rows[0].seq, lastSeq: rows[rows.length - 1].seq, count: rows.length, bytes: st.size, lastAt: st.mtimeMs });
    }
    const last = this.segments[this.segments.length - 1];
    if (last) this.nextSeq = Math.max(this.nextSeq, last.lastSeq + 1);
    this.nextSeq = Math.max(this.nextSeq, this.ackedSeq + 1);
  }

  private parse(path: string): Row[] {
    const out: Row[] = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* torn last line after a crash: skip */
      }
    }
    return out;
  }

  private saveState() {
    writeFileSync(this.statePath(), JSON.stringify({ ackedSeq: this.ackedSeq, droppedRows: this.droppedRows, lastSeq: this.nextSeq - 1 }));
  }

  /** Assign the next sequence number and queue the row (written on flush()). */
  add(row: NewRow): Row {
    const r = { ...row, seq: this.nextSeq++ } as Row;
    this.pending.push(r);
    if (this.pending.length >= 1000) this.flush();
    return r;
  }

  /** Append queued rows to the open segment. */
  flush() {
    if (!this.pending.length) return;
    let seg = this.segments[this.segments.length - 1];
    if (!seg || seg.bytes >= this.segmentBytes) {
      const first = this.pending[0].seq;
      seg = { file: join(this.dir, `seg-${String(first).padStart(12, '0')}.jsonl`), firstSeq: first, lastSeq: first, count: 0, bytes: 0, lastAt: Date.now() };
      this.segments.push(seg);
    }
    const text = this.pending.map((r) => JSON.stringify(r)).join('\n') + '\n';
    appendFileSync(seg.file, text);
    seg.bytes += Buffer.byteLength(text);
    seg.count += this.pending.length;
    seg.lastSeq = this.pending[this.pending.length - 1].seq;
    seg.lastAt = Date.now();
    this.pending = [];
    this.saveState();
    this.enforceCaps();
  }

  private enforceCaps() {
    const now = Date.now();
    let total = this.segments.reduce((a, s) => a + s.bytes, 0);
    while (this.segments.length > 1 && (total > this.maxBytes || now - this.segments[0].lastAt > this.maxAgeMs)) {
      const s = this.segments.shift()!;
      total -= s.bytes;
      const unacked = s.lastSeq > this.ackedSeq ? Math.min(s.count, s.lastSeq - this.ackedSeq) : 0;
      this.droppedRows += unacked;
      rmSync(s.file, { force: true });
      if (this.cache?.file === s.file) this.cache = undefined;
    }
    this.saveState();
  }

  /** Oldest unacknowledged rows, at most `limit`. */
  unacked(limit = 5000): Row[] {
    this.flush();
    const out: Row[] = [];
    for (const s of this.segments) {
      if (s.lastSeq <= this.ackedSeq) continue;
      let rows: Row[];
      if (this.cache && this.cache.file === s.file && this.cache.bytes === s.bytes) rows = this.cache.rows;
      else {
        rows = this.parse(s.file);
        this.cache = { file: s.file, bytes: s.bytes, rows };
      }
      for (const r of rows) {
        if (r.seq <= this.ackedSeq) continue;
        out.push(r);
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  /** The API stored everything up to ackSeq: drop fully delivered segments. */
  ack(ackSeq: number) {
    if (!(ackSeq > this.ackedSeq)) return;
    this.ackedSeq = Math.min(ackSeq, this.nextSeq - 1);
    while (this.segments.length && this.segments[0].lastSeq <= this.ackedSeq) {
      const s = this.segments.shift()!;
      rmSync(s.file, { force: true });
      if (this.cache?.file === s.file) this.cache = undefined;
    }
    this.saveState();
  }

  /** Rows buffered and not yet acknowledged. */
  backlog(): number {
    let n = this.pending.length;
    for (const s of this.segments) {
      if (s.lastSeq <= this.ackedSeq) continue;
      n += s.firstSeq > this.ackedSeq ? s.count : s.lastSeq - this.ackedSeq;
    }
    return n;
  }

  get lastSeq() {
    return this.nextSeq - 1;
  }

  bytes(): number {
    return this.segments.reduce((a, s) => a + s.bytes, 0);
  }
}
