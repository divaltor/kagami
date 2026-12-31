import { Bytes } from "@/domain/bytes";

export * as Chunker from "@/storage/chunker";

const CHAR_NEWLINE = 10;
const CHAR_SLASH = 47;
const CHAR_COMMA = 44;
const MAX_TEXT_CHUNKS = 100;
const DEFAULT_MAX_CHUNK_BYTES = 100_000;

export function maxPieceSize(customChunkSize: number): number {
  return customChunkSize > 0 ? customChunkSize * 1024 * 100 + 1024 * 100 : DEFAULT_MAX_CHUNK_BYTES;
}

export function splitText(text: string, maxPiece: number, minChunkSize: number): string[] {
  if (text.length === 0) return [];
  let effectiveMin = Math.max(1, minChunkSize);
  while (text.length / effectiveMin > MAX_TEXT_CHUNKS) effectiveMin += Math.max(1, minChunkSize);
  return splitByNewline(text, effectiveMin)
    .flatMap((segment) => splitSafely(segment, maxPiece))
    .filter((piece) => piece.length > 0);
}

export function splitBinary(bytes: Uint8Array, maxPiece: number, filename: string): string[] {
  const delimiter = binaryDelimiter(filename);
  const minSize = binaryMinSize(bytes.byteLength, filename.endsWith(".json"));
  const result: string[] = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    const searchStart = offset + minSize;
    const defaultEnd = Math.min(offset + maxPiece, bytes.byteLength);
    let idx = searchStart < bytes.byteLength ? bytes.indexOf(delimiter, searchStart) : -1;
    if (idx === -1 && searchStart < bytes.byteLength) idx = bytes.indexOf(CHAR_NEWLINE, searchStart);
    const end = idx === -1 ? defaultEnd : Math.min(idx, defaultEnd);
    result.push(Bytes.toBase64(bytes.subarray(offset, end)));
    offset = end;
  }
  return result;
}

function splitSafely(source: string, maxLength: number): string[] {
  if (source.length <= maxLength) return [source];
  const chunks: string[] = [];
  let start = 0;
  while (start < source.length) {
    let end = Math.min(start + maxLength, source.length);
    if (end < source.length && (source.codePointAt(end - 1) ?? 0) > 0xff_ff) end++;
    chunks.push(source.slice(start, end));
    start = end;
  }
  return chunks;
}

function splitByNewline(text: string, minChunkSize: number): string[] {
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

function binaryDelimiter(filename: string): number {
  if (filename.endsWith(".pdf")) return CHAR_SLASH;
  if (filename.endsWith(".json")) return CHAR_COMMA;
  return 0;
}

function binaryMinSize(byteLength: number, isJson: boolean): number {
  let value = Math.max(isJson ? 100 : 100_000, Math.min(100_000_000, byteLength));
  let step = 1;
  while (value > 10) {
    value /= 12.5;
    step++;
  }
  return Math.floor(10 ** (step - 1));
}
