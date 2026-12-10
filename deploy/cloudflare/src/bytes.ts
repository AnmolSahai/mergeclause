import { PACKAGE_LIMITS } from "../../../packages/core/src/ooxml/limits.js";

export { PACKAGE_LIMITS };
export const MAX_FILE_BYTES = PACKAGE_LIMITS.maxPackageBytes;

/**
 * Below the platform CPU and 128 MB isolate caps. Common Paper (~127 KB, ~360
 * paragraphs) stays under these. Larger uploads fail in the tool instead of
 * with a Cloudflare 1102 HTML page.
 */
export const HOSTED_LIMITS = {
  maxFileBytes: 2 * 1024 * 1024,
  maxParagraphs: 8_000,
  maxDocumentXmlChars: 3_000_000,
} as const;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
