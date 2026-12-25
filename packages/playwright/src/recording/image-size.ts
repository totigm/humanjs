/** Width and height in pixels. */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

const PNG_SIGNATURE = 0x89504e47;
const JPEG_START = 0xffd8;

/** Whether a JPEG marker starts a frame header. Three in the range mean something else. */
const isFrameHeader = (marker: number): boolean =>
  marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker);

/** The size of a PNG or a JPEG, read from its header, or undefined when it says none. */
export function imageSize(image: Buffer): ImageSize | undefined {
  if (image.length < 24) return undefined;
  if (image.readUInt32BE(0) === PNG_SIGNATURE) {
    return { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
  }
  if (image.readUInt16BE(0) !== JPEG_START) return undefined;
  // A list of segments, each with its length. The one that starts the picture
  // comes before the picture itself, so this reads a few of them at most.
  let at = 2;
  while (at + 9 <= image.length) {
    if (isFrameHeader(image.readUInt16BE(at))) {
      return { height: image.readUInt16BE(at + 5), width: image.readUInt16BE(at + 7) };
    }
    at += 2 + image.readUInt16BE(at + 2);
  }
  return undefined;
}
