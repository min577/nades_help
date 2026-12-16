declare module 'utif' {
  export interface IFD {
    width: number;
    height: number;
    [k: string]: unknown;
  }
  export function decode(buf: ArrayBuffer): IFD[];
  export function decodeImage(buf: ArrayBuffer, ifd: IFD): void;
  export function toRGBA8(ifd: IFD): Uint8Array;
}
