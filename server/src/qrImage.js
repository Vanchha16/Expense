// Reads a QR code out of a picture (JPEG or PNG). Used when you send your own bank QR to the Telegram bot.
// The decoders are loaded only when a picture arrives, so they never slow down the rest of the app.

const isPng = (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpeg = (b) => b[0] === 0xff && b[1] === 0xd8;

/** Returns the text of the first QR code found in the image bytes, or null. */
export async function decodeQrFromImage(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 100 || bytes.length > 12 * 1024 * 1024) return null;
  let img;
  if (isJpeg(bytes)) {
    const { default: jpeg } = await import('jpeg-js');
    img = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 256 });
  } else if (isPng(bytes)) {
    const { PNG } = await import('pngjs');
    img = PNG.sync.read(Buffer.from(bytes));
  } else return null;
  const { default: jsQR } = await import('jsqr');
  const hit = jsQR(new Uint8ClampedArray(img.data), img.width, img.height, { inversionAttempts: 'attemptBoth' });
  return hit?.data || null;
}
