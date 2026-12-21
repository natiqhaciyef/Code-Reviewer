import { EventEmitter } from 'node:events';
import { uid } from './util.js';

/** Small in-memory job queue; progress is broadcast to the UI over SSE. */
export class Jobs extends EventEmitter {
  constructor(concurrency = 2) {
    super(); this.concurrency = concurrency; this.list = []; this.queue = []; this.running = 0;
  }

  public(j) { const { fn, ...rest } = j; return rest; }

  add(kind, title, fn, meta = {}) {
    const job = { id: uid('j'), kind, title, status: 'queued', log: [], createdAt: new Date().toISOString(), ...meta, fn };
    this.list.unshift(job); this.list.length = Math.min(this.list.length, 200);
    this.queue.push(job); this.emitJob(job); this.pump();
    return this.public(job);
  }

  emitJob(job) { this.emit('event', { type: 'job', job: this.public(job) }); }

  pump() {
    while (this.running < this.concurrency && this.queue.length) {
      const job = this.queue.shift(); this.running++;
      job.status = 'running'; job.startedAt = new Date().toISOString(); this.emitJob(job);
      const progress = (msg) => { job.log.push(String(msg).slice(0, 500)); if (job.log.length > 50) job.log.shift(); this.emitJob(job); };
      Promise.resolve().then(() => job.fn(progress)).then((result) => {
        job.status = 'done'; job.result = result;
      }).catch((e) => {
        job.status = 'failed'; job.error = e.message; console.error(`[job ${job.kind}]`, e.message);
      }).finally(() => {
        job.finishedAt = new Date().toISOString(); this.running--; this.emitJob(job); this.pump();
      });
    }
  }

  all() { return this.list.map((j) => this.public(j)); }
}
