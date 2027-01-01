export type Corner = { x: number; y: number };
export type Marker = { id: number; corners: Corner[]; hammingDistance: number };
export const AR: {
  Detector: new (config?: { dictionaryName?: string; maxHammingDistance?: number }) => { detect(image: { width: number; height: number; data: ArrayLike<number> }): Marker[] };
  Dictionary: new (name: string) => { codeList: unknown[]; generateSVG(id: number): string };
};
