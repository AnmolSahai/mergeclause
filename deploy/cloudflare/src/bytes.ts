import { MergeclauseError } from "../../../packages/core/src/errors.js";
import { PACKAGE_LIMITS } from "../../../packages/core/src/ooxml/limits.js";

export { PACKAGE_LIMITS };
export const MAX_FILE_BYTES = PACKAGE_LIMITS.maxPackageBytes;

/**
 * Largest .docx this process kept under the Workers free 10 ms CPU budget.
 * A diff of a 3,339 byte file had p90 wall time 5.4 ms. The next step, 3,814
 * bytes, reached 10.3 ms. Merges are not included: a one-clause merge was
 * already 8–15 ms, and the 126,859 byte Common Paper merge was about 200 ms.
 */
export const FREE_CPU_MAX_FILE_BYTES = 2048;
export const PAID_CPU_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const PAID_CPU_MAX_PARAGRAPHS = 8_000;
export const PAID_CPU_MAX_DOCUMENT_XML_CHARS = 3_000_000;

export const FREE_MERGE_MESSAGE =
  "A three-way merge does not fit in the Cloudflare Workers free CPU budget (10 ms). Even a one-clause merge measured about 8–15 ms on Node, and the 126,859 byte Common Paper merge measured about 200 ms. Set WORKERS_PAID_CPU=true on a Workers Paid account, or run mergeclause locally.";

export function paidCpuEnabled(env: object): boolean {
  const value = (env as { WORKERS_PAID_CPU?: unknown }).WORKERS_PAID_CPU;
  return value === "true";
}

export function assertFileCpuBudget(name: string, byteLength: number, paidCpu: boolean): void {
  const limit = paidCpu ? PAID_CPU_MAX_FILE_BYTES : FREE_CPU_MAX_FILE_BYTES;
  if (byteLength <= limit) return;
  const why = paidCpu
    ? `${name} is ${byteLength} bytes; the hosted server accepts up to ${limit} bytes per file. Run mergeclause locally for a larger contract.`
    : `${name} is ${byteLength} bytes. On the Cloudflare Workers free CPU budget (10 ms) this server parses files up to ${limit} bytes and stops before the platform kills the request. The 126,859 byte Common Paper file measured about 200 ms. Set WORKERS_PAID_CPU=true on a Workers Paid account, or run mergeclause locally.`;
  throw new MergeclauseError(why, 3, "usage");
}

export function assertMergeCpuBudget(paidCpu: boolean): void {
  if (!paidCpu) throw new MergeclauseError(FREE_MERGE_MESSAGE, 3, "usage");
}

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
