/** A picture as the factory is sent it: a jpeg of at most `LONG_SIDE` pixels on its long side, made in the browser. */

const LONG_SIDE = 2000
const QUALITY = 0.85

/** A jpeg has no transparency and would turn what was clear black: it is laid on white, as a viewer shows it. */
function onWhite(context: CanvasRenderingContext2D, width: number, height: number): void {
  const picture = context.getImageData(0, 0, width, height)
  const pixels = picture.data
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = pixels[at + 3] ?? 255
    if (alpha === 255) continue
    for (let channel = at; channel < at + 3; channel++)
      pixels[channel] = ((pixels[channel] ?? 0) * alpha) / 255 + 255 - alpha
    pixels[at + 3] = 255
  }
  context.putImageData(picture, 0, 0)
}

/** The data URL of the shrunk picture; rejects for a file the browser cannot draw. */
export async function shrink(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('no 2d canvas')
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  onWhite(context, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', QUALITY)
}

/** The base64 of a data URL, as the upload takes it. */
export const base64Of = (dataUrl: string): string => dataUrl.slice(dataUrl.indexOf(',') + 1)

/**
 * The one rule for a ship's picture in a box of a fixed shape: one wider than 3:1 cut to fill it would show an empty
 * piece of its middle, so it stands whole on the muted ground, never drawn larger than its own pixels.
 */
export const isStrip = (picture: { naturalWidth: number; naturalHeight: number }): boolean =>
  picture.naturalWidth > 3 * picture.naturalHeight

export const STRIP_FIT = 'bg-muted object-scale-down'

export const pictureSrc = (sha: string): string => `/v1/threads/files/${sha}`
