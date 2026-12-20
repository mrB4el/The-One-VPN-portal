export const edges = { logoRgba: 128, iconRgba: 32 } as const;
export type Asset = keyof typeof edges;
export type Pixels = Partial<Record<Asset, string>>;

function surface(edge: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = edge;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Missing canvas");
  return ctx;
}

// Decode a local PNG only. Draw the first frame onto a transparent square; no file metadata leaves the browser.
export async function readPixels(file: File, asset: Asset) {
  if (file.type !== "image/png" || file.size < 33 || file.size > 262144) throw Error("Invalid PNG");
  const head = new DataView(await file.slice(0, 24).arrayBuffer());
  if (head.getUint32(0) !== 0x89504e47 || head.getUint32(4) !== 0x0d0a1a0a ||
      head.getUint32(8) !== 13 || head.getUint32(12) !== 0x49484452) throw Error("Invalid PNG");
  const width = head.getUint32(16), height = head.getUint32(20);
  if (!width || !height || width > 2048 || height > 2048) throw Error("Invalid dimensions");
  const bitmap = await createImageBitmap(file);
  try {
    const edge = edges[asset];
    const ctx = surface(edge);
    const scale = edge / Math.max(bitmap.width, bitmap.height);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    ctx.drawImage(bitmap, Math.floor((edge-w)/2), Math.floor((edge-h)/2), w, h);
    const data = ctx.getImageData(0, 0, edge, edge).data;
    let raw = "";
    for (let i=0; i<data.length; i+=4096) raw += String.fromCharCode(...data.subarray(i,i+4096));
    return btoa(raw);
  } finally { bitmap.close(); }
}

export function pixelUrl(value: unknown, asset: Asset) {
  const edge = edges[asset];
  const bytes = edge * edge * 4;
  if (typeof value !== "string" || value.length !== Math.ceil(bytes/3)*4) throw Error("Invalid pixels");
  const raw = atob(value);
  if (raw.length !== bytes || btoa(raw) !== value) throw Error("Invalid pixels");
  const ctx = surface(edge);
  const img = ctx.createImageData(edge, edge);
  for (let i=0; i<bytes; i++) img.data[i] = raw.charCodeAt(i);
  ctx.putImageData(img, 0, 0);
  return ctx.canvas.toDataURL("image/png");
}
