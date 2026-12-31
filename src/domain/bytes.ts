export * as Bytes from "@/domain/bytes";

const BASE64_SLICE_SIZE = 32_768;

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_SLICE_SIZE) {
    binary += String.fromCodePoint(...bytes.subarray(i, i + BASE64_SLICE_SIZE));
  }
  return btoa(binary);
}

export function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(encoded), (char) => char.codePointAt(0) ?? 0);
}
