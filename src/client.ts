import type { AnalyzeParams } from './core/analyze';
import type { ProfileResult } from './core/measure';
type Clicked = ProfileResult & { cylPx?: number; ribPx?: number };
import type { Req, Res } from './protocol';

type Loaded = Extract<Res, { type: 'loaded' }>;
type Analyzed = Extract<Res, { type: 'analyzed' }>;

/** Promise wrapper around the analysis worker. One pending request of each kind per image. */
export class AnalysisClient {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private progressCb = new Map<string, (stage: string, f: number) => void>();

  constructor() {
    this.worker.onmessage = (ev: MessageEvent<Res>) => {
      const m = ev.data;
      if (m.type === 'progress') {
        this.progressCb.get(m.id)?.(m.stage, m.f);
        return;
      }
      if (m.type === 'error') {
        for (const [k, p] of this.pending) {
          if (k.endsWith(':' + m.id)) {
            p.reject(new Error(m.message));
            this.pending.delete(k);
          }
        }
        return;
      }
      const key = m.type + ':' + m.id;
      const p = this.pending.get(key);
      if (p) {
        this.pending.delete(key);
        p.resolve(m);
      }
    };
  }

  private call<T>(key: string, req: Req): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.get(key)?.reject(new Error('superseded'));
      this.pending.set(key, { resolve, reject });
      this.worker.postMessage(req);
    });
  }

  load(id: string, file: File) {
    return this.call<Loaded>('loaded:' + id, { type: 'load', id, file });
  }

  analyze(id: string, params: AnalyzeParams, onProgress: (stage: string, f: number) => void) {
    this.progressCb.set(id, onProgress);
    return this.call<Analyzed>('analyzed:' + id, { type: 'analyze', id, params }).finally(() =>
      this.progressCb.delete(id),
    );
  }

  async click(id: string, x: number, y: number): Promise<Clicked | null> {
    const r = await this.call<Extract<Res, { type: 'clicked' }>>('clicked:' + id, { type: 'click', id, x, y });
    return r.result;
  }

  unload(id: string) {
    this.worker.postMessage({ type: 'unload', id } satisfies Req);
  }
}
