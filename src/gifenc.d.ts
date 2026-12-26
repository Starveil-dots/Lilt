declare module 'gifenc' {
  type Palette = number[][]
  export function GIFEncoder(options: { auto: boolean }): {
    reset: () => void
    writeHeader: () => void
    finish: () => void
    bytes: () => Uint8Array
    writeFrame: (
      buffer: Uint8Array,
      w: number,
      h: number,
      opts: {
        palette: Palette
        first: boolean
        transparent: boolean
        transparentIndex: number
        delay: number
        dispose: number
        repeat: number
      },
    ) => void
  }
  export function quantize(buffer: Uint8ClampedArray, max: number, options: Record<string, unknown>): Palette
  export function applyPalette(buffer: Uint8ClampedArray, palette: Palette, format: string): Uint8Array
}
