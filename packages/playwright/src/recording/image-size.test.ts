import { describe, expect, it } from 'vitest';
import { imageSize } from './image-size';

const png = (width: number, height: number): Buffer => {
  const header = Buffer.alloc(24);
  header.write('\x89PNG\r\n\x1a\n', 'latin1');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
};

/** A JPEG up to its frame header, after a segment to be skipped. */
const jpeg = (width: number, height: number, marker = 0xc0): Buffer => {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...new Array<number>(14).fill(0)];
  const size = [height >> 8, height & 255, width >> 8, width & 255];
  return Buffer.from([0xff, 0xd8, ...app0, 0xff, marker, 0x00, 0x0b, 8, ...size, 0, 0, 0, 0]);
};

describe('imageSize', () => {
  it('reads both formats a capture uses', () => {
    expect(imageSize(png(1920, 1081))).toEqual({ width: 1920, height: 1081 });
    expect(imageSize(jpeg(375, 667))).toEqual({ width: 375, height: 667 });
    expect(imageSize(jpeg(375, 667, 0xc2))).toEqual({ width: 375, height: 667 });
  });

  it('says nothing about what is not an image, or not all there', () => {
    for (const data of ['', 'picture 1', 'a longer text that is certainly not an image']) {
      expect(imageSize(Buffer.from(data))).toBeUndefined();
    }
    expect(imageSize(jpeg(375, 667).subarray(0, 24))).toBeUndefined();
  });
});
