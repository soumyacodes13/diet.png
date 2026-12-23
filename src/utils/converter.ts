import { encodeBMP, encodeICO, encodeSVG } from './customEncoders';

export interface Edits {
  scale: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  brightness: number;
  contrast: number;
}

export const defaults: Edits = { scale: 100, rotation: 0, flipX: false, flipY: false, brightness: 100, contrast: 100 };

export function filterFor(edits: Edits) {
  return `brightness(${edits.brightness}%) contrast(${edits.contrast}%)`;
}

export function outputSize(width: number, height: number, edits: Edits) {
  const w = Math.max(1, Math.round(width * edits.scale / 100));
  const h = Math.max(1, Math.round(height * edits.scale / 100));
  return edits.rotation % 180 === 0 ? { width: w, height: h } : { width: h, height: w };
}

export interface ConversionOptions {
  targetFormat: 'png' | 'jpeg' | 'webp' | 'bmp' | 'ico' | 'svg' | 'gif' | 'pdf';
  quality?: number;
  targetSizeKb?: number;
  edits?: Edits;
}

export interface ConversionResult {
  blob: Blob;
  fileName: string;
  url: string;
}

function quantize(ctx: CanvasRenderingContext2D, quality: number) {
  if (quality >= 100) return;
  const {width, height} = ctx.canvas;
  const pixels = ctx.getImageData(0, 0, width, height);
  const bits = quality >= 90 ? 6 : quality >= 75 ? 5 : quality >= 50 ? 4 : quality >= 25 ? 3 : 2;
  const mask = 255 << (8 - bits);
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data[i] &= mask;
    pixels.data[i+1] &= mask;
    pixels.data[i+2] &= mask;
  }
  ctx.putImageData(pixels, 0, 0);
}

async function fit(encode: (quality: number) => Promise<Blob>, limit: number) {
  let low = 1, high = 100;
  let best: Blob | undefined;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const blob = await encode(mid);
    if (blob.size <= limit) {
      best = blob;
      low = mid + 1;
    } else high = mid - 1;
  }
  if (!best) throw new Error('Cannot meet this size. Reduce the scale or increase the target KB.');
  return best;
}

export async function convertImage(file: File, options: ConversionOptions): Promise<ConversionResult> {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
    const {targetFormat: format, quality = 90, targetSizeKb, edits = defaults} = options;
    const size = outputSize(img.naturalWidth, img.naturalHeight, edits);
    const rotated = edits.rotation % 180 !== 0;
    const width = rotated ? size.height : size.width;
    const height = rotated ? size.width : size.height;
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (['jpeg','bmp','pdf'].includes(format)) {
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.save();
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.scale(edits.flipX ? -1 : 1, edits.flipY ? -1 : 1);
      ctx.rotate(edits.rotation * Math.PI / 180);
      if (edits.brightness !== 100 || edits.contrast !== 100) {
        if (!('filter' in ctx)) throw new Error('This browser cannot export brightness and contrast changes. Reset edits or use Chrome.');
        ctx.filter = filterFor(edits);
      }
      ctx.drawImage(img, -width / 2, -height / 2, width, height);
      ctx.restore();
    };
    if (format !== 'png' && format !== 'gif') draw();
    const raster = (type: string, q = 100) => new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image encoding failed')), type, q / 100);
    });
    const encode = async (q: number): Promise<Blob> => {
      if (format === 'pdf') {
        const { PDFDocument } = await import('pdf-lib');
        const pdf = await PDFDocument.create();
        const image = q === 100 && !targetSizeKb
          ? await pdf.embedPng(await (await raster('image/png')).arrayBuffer())
          : await pdf.embedJpg(await (await raster('image/jpeg', q)).arrayBuffer());
        pdf.addPage([canvas.width, canvas.height]).drawImage(image);
        return new Blob([Uint8Array.from(await pdf.save())], {type:'application/pdf'});
      }
      if (format === 'bmp') return encodeBMP(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height);
      if (format === 'ico') return encodeICO(await raster('image/png'),canvas.width,canvas.height);
      if (format === 'svg') return encodeSVG(await raster('image/png'),canvas.width,canvas.height);
      if (format === 'png' || format === 'gif') {
        draw();
        quantize(ctx, q);
      }
      return raster(`image/${format}`, q);
    };
    const blob = targetSizeKb && !['bmp','ico','svg'].includes(format)
      ? await fit(encode, targetSizeKb * 1024) : await encode(quality);
    const fileName = `${file.name.replace(/\.[^.]+$/, '')}.${format}`;
    return {blob, fileName, url: URL.createObjectURL(blob)};
  } finally {
    URL.revokeObjectURL(img.src);
  }
}
