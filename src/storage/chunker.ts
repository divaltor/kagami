const CHAR_NEWLINE = 10;
const CHAR_SLASH = 47;
const CHAR_COMMA = 44;
const MAX_TEXT_CHUNKS = 100;
const DEFAULT_MAX_CHUNK_BYTES = 100_000;
const BASE64_SLICE_SIZE = 32_768;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_SLICE_SIZE) {
    const slice = bytes.subarray(i, i + BASE64_SLICE_SIZE);
    binary += String.fromCodePoint(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const binary = atob(encoded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.codePointAt(i) ?? 0;
  }
  return bytes;
}

export function computeMaxPieceSize(customChunkSize: number): number {
  if (customChunkSize > 0) return customChunkSize * 1024 * 100 + 1024 * 100;
  return DEFAULT_MAX_CHUNK_BYTES;
}

function splitStringSafely(source: string, maxLength: number): string[] {
  if (source.length <= maxLength) return [source];
  const chunks: string[] = [];
  let start = 0;
  while (start < source.length) {
    let end = Math.min(start + maxLength, source.length);
    if (end < source.length) {
      const codeUnit = source.codePointAt(end - 1) ?? 0;
      if (codeUnit > 0xff_ff) end++;
    }
    chunks.push(source.slice(start, end));
    start = end;
  }
  return chunks;
}

function splitTextByNewline(text: string, minChunkSize: number): string[] {
  const parts: string[] = [];
  let buf = "";
  let prev = 0;
  while (prev < text.length) {
    const idx = text.indexOf("\n", prev);
    if (idx === -1) {
      buf += text.slice(prev);
      break;
    }
    buf += text.slice(prev, idx + 1);
    if (buf.length > minChunkSize) {
      parts.push(buf);
      buf = "";
    }
    prev = idx + 1;
  }
  if (buf.length > 0) parts.push(buf);
  return parts;
}

export function splitTextChunks(text: string, maxPieceSize: number, minChunkSize: number): string[] {
  if (text.length === 0) return [];
  let effectiveMin = Math.max(1, minChunkSize);
  while (text.length / effectiveMin > MAX_TEXT_CHUNKS) {
    effectiveMin += Math.max(1, minChunkSize);
  }
  const result: string[] = [];
  for (const segment of splitTextByNewline(text, effectiveMin)) {
    for (const piece of splitStringSafely(segment, maxPieceSize)) {
      if (piece.length > 0) result.push(piece);
    }
  }
  return result;
}

function computeBinaryMinSize(byteLength: number, isJson: boolean): number {
  const clamped = Math.max(isJson ? 100 : 100_000, Math.min(100_000_000, byteLength));
  let step = 1;
  let value = clamped;
  while (value > 10) {
    value /= 12.5;
    step++;
  }
  return Math.floor(10 ** (step - 1));
}

function pickBinaryDelimiter(filename: string): number {
  if (filename.endsWith(".pdf")) return CHAR_SLASH;
  if (filename.endsWith(".json")) return CHAR_COMMA;
  return 0;
}

export function splitBinaryChunks(bytes: Uint8Array, maxPieceSize: number, filename: string): string[] {
  if (bytes.byteLength === 0) return [];
  const delimiter = pickBinaryDelimiter(filename);
  const minSize = computeBinaryMinSize(bytes.byteLength, filename.endsWith(".json"));

  const result: string[] = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    const searchStart = offset + minSize;
    const defaultEnd = Math.min(offset + maxPieceSize, bytes.byteLength);
    let idx = searchStart < bytes.byteLength ? bytes.indexOf(delimiter, searchStart) : -1;
    if (idx === -1 && searchStart < bytes.byteLength) idx = bytes.indexOf(CHAR_NEWLINE, searchStart);
    const end = idx === -1 ? defaultEnd : Math.min(idx, defaultEnd);
    result.push(bytesToBase64(bytes.subarray(offset, end)));
    offset = end;
  }
  return result;
}
