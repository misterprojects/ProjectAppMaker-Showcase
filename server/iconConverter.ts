import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import png2icons from 'png2icons';

export const FREEDESKTOP_ICON_SIZES = [16, 32, 48, 64, 128, 256, 512] as const;

export interface PngValidationResult {
  valid: boolean;
  width: number;
  height: number;
  error?: string;
}

export interface IconPreparationResult {
  valid: boolean;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  sourceFormat: 'png' | 'jpeg' | 'unknown';
  converted: boolean;
  normalizedPng?: Buffer;
  previewDataUrl?: string;
  error?: string;
}

export interface GeneratedIconBundle {
  sourcePng: Buffer;
  ico: Buffer;
  icns: Buffer;
  linuxPngs: { size: number; path: string; buffer: Buffer }[];
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function isPngBuffer(buffer: Buffer): boolean {
  return buffer.length >= 24 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
}

function isJpegBuffer(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function centerCropAndResizeRgba(
  srcData: Uint8Array | Buffer,
  srcWidth: number,
  srcHeight: number,
  targetSize: number
): Buffer {
  // Center-crop rectangular uploads into a square so app icons never distort
  const cropSide = Math.min(srcWidth, srcHeight);
  const offsetX = Math.floor((srcWidth - cropSide) / 2);
  const offsetY = Math.floor((srcHeight - cropSide) / 2);
  const dst = new PNG({ width: targetSize, height: targetSize });

  if (cropSide < targetSize) {
    // Smooth bilinear interpolation when upscaling smaller source images
    const scale = cropSide > 1 ? (cropSide - 1) / Math.max(1, targetSize - 1) : 0;
    for (let y = 0; y < targetSize; y++) {
      const fy = y * scale;
      const y0 = Math.floor(fy);
      const y1 = Math.min(cropSide - 1, y0 + 1);
      const wy = fy - y0;

      for (let x = 0; x < targetSize; x++) {
        const fx = x * scale;
        const x0 = Math.floor(fx);
        const x1 = Math.min(cropSide - 1, x0 + 1);
        const wx = fx - x0;

        const i00 = (srcWidth * (offsetY + y0) + (offsetX + x0)) * 4;
        const i10 = (srcWidth * (offsetY + y0) + (offsetX + x1)) * 4;
        const i01 = (srcWidth * (offsetY + y1) + (offsetX + x0)) * 4;
        const i11 = (srcWidth * (offsetY + y1) + (offsetX + x1)) * 4;

        const w00 = (1 - wx) * (1 - wy);
        const w10 = wx * (1 - wy);
        const w01 = (1 - wx) * wy;
        const w11 = wx * wy;

        const dstIdx = (targetSize * y + x) * 4;
        const a00 = srcData[i00 + 3] / 255;
        const a10 = srcData[i10 + 3] / 255;
        const a01 = srcData[i01 + 3] / 255;
        const a11 = srcData[i11 + 3] / 255;

        const alpha = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
        if (alpha > 0.001) {
          const r =
            (srcData[i00] * a00 * w00 +
              srcData[i10] * a10 * w10 +
              srcData[i01] * a01 * w01 +
              srcData[i11] * a11 * w11) /
            alpha;
          const g =
            (srcData[i00 + 1] * a00 * w00 +
              srcData[i10 + 1] * a10 * w10 +
              srcData[i01 + 1] * a01 * w01 +
              srcData[i11 + 1] * a11 * w11) /
            alpha;
          const b =
            (srcData[i00 + 2] * a00 * w00 +
              srcData[i10 + 2] * a10 * w10 +
              srcData[i01 + 2] * a01 * w01 +
              srcData[i11 + 2] * a11 * w11) /
            alpha;
          dst.data[dstIdx] = Math.min(255, Math.round(r));
          dst.data[dstIdx + 1] = Math.min(255, Math.round(g));
          dst.data[dstIdx + 2] = Math.min(255, Math.round(b));
          dst.data[dstIdx + 3] = Math.min(255, Math.round(alpha * 255));
        } else {
          dst.data[dstIdx] = 0;
          dst.data[dstIdx + 1] = 0;
          dst.data[dstIdx + 2] = 0;
          dst.data[dstIdx + 3] = 0;
        }
      }
    }
    return PNG.sync.write(dst);
  }

  // Area-averaging downscale
  const ratio = cropSide / targetSize;
  for (let y = 0; y < targetSize; y++) {
    const srcY0 = offsetY + Math.floor(y * ratio);
    const srcY1 = Math.min(offsetY + cropSide - 1, offsetY + Math.floor((y + 1) * ratio));
    for (let x = 0; x < targetSize; x++) {
      const srcX0 = offsetX + Math.floor(x * ratio);
      const srcX1 = Math.min(offsetX + cropSide - 1, offsetX + Math.floor((x + 1) * ratio));

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;

      for (let sy = srcY0; sy <= srcY1; sy++) {
        for (let sx = srcX0; sx <= srcX1; sx++) {
          const idx = (srcWidth * sy + sx) * 4;
          const alpha = srcData[idx + 3];
          r += srcData[idx] * (alpha / 255);
          g += srcData[idx + 1] * (alpha / 255);
          b += srcData[idx + 2] * (alpha / 255);
          a += alpha;
          count++;
        }
      }

      const dstIdx = (targetSize * y + x) * 4;
      const avgA = count > 0 ? a / count : 0;
      if (avgA > 0) {
        const factor = 255 / avgA;
        dst.data[dstIdx] = Math.min(255, Math.round((r / count) * factor));
        dst.data[dstIdx + 1] = Math.min(255, Math.round((g / count) * factor));
        dst.data[dstIdx + 2] = Math.min(255, Math.round((b / count) * factor));
        dst.data[dstIdx + 3] = Math.round(avgA);
      } else {
        dst.data[dstIdx] = 0;
        dst.data[dstIdx + 1] = 0;
        dst.data[dstIdx + 2] = 0;
        dst.data[dstIdx + 3] = 0;
      }
    }
  }

  return PNG.sync.write(dst);
}

function resizePngRgba(src: PNG, targetSize: number): Buffer {
  return centerCropAndResizeRgba(src.data, src.width, src.height, targetSize);
}

export function prepareIconToRecommendedPng(
  buffer: Buffer,
  targetSize = 512
): IconPreparationResult {
  if (!buffer || buffer.length < 16) {
    return {
      valid: false,
      width: 0,
      height: 0,
      sourceWidth: 0,
      sourceHeight: 0,
      sourceFormat: 'unknown',
      converted: false,
      error: 'Uploaded file is empty or not a supported image.',
    };
  }

  let sourceFormat: 'png' | 'jpeg' | 'unknown' = 'unknown';
  let sourceWidth = 0;
  let sourceHeight = 0;
  let rgbaData: Uint8Array | Buffer;

  if (isPngBuffer(buffer)) {
    sourceFormat = 'png';
    try {
      const parsed = PNG.sync.read(buffer);
      sourceWidth = parsed.width;
      sourceHeight = parsed.height;
      rgbaData = parsed.data;
    } catch {
      return {
        valid: false,
        width: 0,
        height: 0,
        sourceWidth: 0,
        sourceHeight: 0,
        sourceFormat,
        converted: false,
        error: 'Could not decode PNG image data.',
      };
    }
  } else if (isJpegBuffer(buffer)) {
    sourceFormat = 'jpeg';
    try {
      const decoded = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });
      sourceWidth = decoded.width;
      sourceHeight = decoded.height;
      rgbaData = decoded.data;
    } catch {
      return {
        valid: false,
        width: 0,
        height: 0,
        sourceWidth: 0,
        sourceHeight: 0,
        sourceFormat,
        converted: false,
        error: 'Could not decode JPG/JPEG image data.',
      };
    }
  } else {
    return {
      valid: false,
      width: 0,
      height: 0,
      sourceWidth: 0,
      sourceHeight: 0,
      sourceFormat: 'unknown',
      converted: false,
      error: 'Please choose a valid .png, .jpg, or .jpeg image file.',
    };
  }

  if (sourceWidth < 32 || sourceHeight < 32) {
    return {
      valid: false,
      width: targetSize,
      height: targetSize,
      sourceWidth,
      sourceHeight,
      sourceFormat,
      converted: false,
      error: `Image is too small (${sourceWidth}×${sourceHeight}px). Minimum 32×32px required to convert to a ${targetSize}×${targetSize}px app icon.`,
    };
  }

  if (sourceWidth > 16384 || sourceHeight > 16384) {
    return {
      valid: false,
      width: targetSize,
      height: targetSize,
      sourceWidth,
      sourceHeight,
      sourceFormat,
      converted: false,
      error: 'Image dimensions exceed the 16384×16384px safety limit.',
    };
  }

  const alreadyRecommended =
    sourceFormat === 'png' && sourceWidth === targetSize && sourceHeight === targetSize;
  const normalizedPng = alreadyRecommended
    ? buffer
    : centerCropAndResizeRgba(rgbaData, sourceWidth, sourceHeight, targetSize);

  return {
    valid: true,
    width: targetSize,
    height: targetSize,
    sourceWidth,
    sourceHeight,
    sourceFormat,
    converted: !alreadyRecommended,
    normalizedPng,
    previewDataUrl: `data:image/png;base64,${normalizedPng.toString('base64')}`,
  };
}

export function validatePngBuffer(buffer: Buffer, minSize = 512): PngValidationResult {
  if (!buffer || buffer.length < 24) {
    return { valid: false, width: 0, height: 0, error: 'File is not a valid PNG image.' };
  }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { valid: false, width: 0, height: 0, error: 'Invalid PNG header signature.' };
  }
  try {
    const parsed = PNG.sync.read(buffer);
    if (parsed.width < minSize || parsed.height < minSize) {
      return {
        valid: false,
        width: parsed.width,
        height: parsed.height,
        error: `Icon must be at least ${minSize}×${minSize}px (received ${parsed.width}×${parsed.height}px).`,
      };
    }
    return { valid: true, width: parsed.width, height: parsed.height };
  } catch {
    return { valid: false, width: 0, height: 0, error: 'Could not decode PNG image data.' };
  }
}

/**
 * Generates a crisp 512x512 rounded-square PNG emblem in pure JS
 * when the user has not uploaded a custom icon yet.
 */
export function createDefaultAppIconPng(size = 512): Buffer {
  const png = new PNG({ width: size, height: size });
  const pad = size * 0.06;
  const radius = size * 0.22;
  const innerSize = size - pad * 2;

  const isInsideRoundedRect = (x: number, y: number, rx: number, ry: number, rw: number, rh: number, r: number): boolean => {
    const cx = Math.max(rx + r, Math.min(x, rx + rw - r));
    const cy = Math.max(ry + r, Math.min(y, ry + rh - r));
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= r * r;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (size * y + x) * 4;
      const inOuter = isInsideRoundedRect(x, y, pad, pad, innerSize, innerSize, radius);
      if (!inOuter) {
        png.data[idx] = 0;
        png.data[idx + 1] = 0;
        png.data[idx + 2] = 0;
        png.data[idx + 3] = 0;
        continue;
      }

      // Subtle diagonal blueprint gradient (#1A56DB -> #0F2F7A)
      const t = (x + y) / (size * 2);
      let r = Math.round(26 + (15 - 26) * t);
      let g = Math.round(86 + (47 - 86) * t);
      let b = Math.round(219 + (122 - 219) * t);

      // Subtle inner app window frame
      const fx = size * 0.24;
      const fy = size * 0.27;
      const fw = size * 0.52;
      const fh = size * 0.46;
      const inFrame = isInsideRoundedRect(x, y, fx, fy, fw, fh, size * 0.06);
      const inFrameInner = isInsideRoundedRect(x, y, fx + size * 0.04, fy + size * 0.11, fw - size * 0.08, fh - size * 0.15, size * 0.03);

      // Window header bar accent
      if (inFrame && !inFrameInner) {
        r = 255;
        g = 255;
        b = 255;
      } else if (inFrameInner) {
        // Crisp light inner desktop canvas
        r = 232;
        g = 240;
        b = 254;

        // Centered geometric downward package chevron inside the window
        const nx = (x - size * 0.5) / (size * 0.14);
        const ny = (y - size * 0.55) / (size * 0.14);
        const inStem = Math.abs(nx) < 0.22 && ny > -0.78 && ny < 0.22;
        const inHead = ny >= 0.05 && ny < 0.65 && Math.abs(nx) < (0.65 - ny) * 1.15;
        const inTray = Math.abs(nx) < 0.72 && ny > 0.68 && ny < 0.9;
        if (inStem || inHead || inTray) {
          r = 26;
          g = 86;
          b = 219;
        }
      }

      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }

  return PNG.sync.write(png);
}

export function generateIconBundle(rawPngBuffer: Buffer): GeneratedIconBundle {
  const sourcePng = rawPngBuffer;
  const parsed = PNG.sync.read(sourcePng);

  // Normalize to 512x512 square PNG first for reliable ICO/ICNS conversion
  const base512 =
    parsed.width === 512 && parsed.height === 512
      ? sourcePng
      : resizePngRgba(parsed, 512);

  const icoOutput = png2icons.createICO(base512, png2icons.BILINEAR, 0, true, true);
  const icnsOutput = png2icons.createICNS(base512, png2icons.BILINEAR, 0);

  if (!icoOutput) {
    throw new Error('Failed to generate Windows .ico file from PNG.');
  }
  if (!icnsOutput) {
    throw new Error('Failed to generate macOS .icns file from PNG.');
  }

  const linuxPngs = FREEDESKTOP_ICON_SIZES.map((size) => {
    const buffer = size === 512 ? base512 : resizePngRgba(parsed, size);
    return {
      size,
      path: `build-resources/icons/${size}x${size}.png`,
      buffer,
    };
  });

  return {
    sourcePng: base512,
    ico: Buffer.from(icoOutput),
    icns: Buffer.from(icnsOutput),
    linuxPngs,
  };
}
