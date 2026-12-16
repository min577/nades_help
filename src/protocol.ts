import type { AnalyzeParams } from './core/analyze';
import type { Measurement, ProfileResult } from './core/measure';
import type { ScaleBar } from './core/scalebar';
import type { ModelEstimate } from './core/fit';

export type Req =
  | { type: 'load'; id: string; file: File }
  | { type: 'analyze'; id: string; params: AnalyzeParams }
  | { type: 'click'; id: string; x: number; y: number }
  | { type: 'unload'; id: string };

export type Res =
  | { type: 'loaded'; id: string; w: number; h: number; bitmap: ImageBitmap; scaleBar: ScaleBar | null }
  | { type: 'progress'; id: string; stage: string; f: number }
  | { type: 'analyzed'; id: string; measurements: Measurement[]; paths: Array<Array<[number, number]>>; model: ModelEstimate; ms: number }
  | { type: 'clicked'; id: string; result: (ProfileResult & { cylPx?: number; ribPx?: number }) | null }
  | { type: 'error'; id: string; message: string };
