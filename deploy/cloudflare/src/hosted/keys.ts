const API_KEY_PREFIX = "mc_live_";
const API_KEY_PATTERN = /^mc_live_[A-Za-z0-9_-]{43}$/u;

export function isApiKey(token: string): boolean {
  return API_KEY_PATTERN.test(token);
}

export function mintApiKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `${API_KEY_PREFIX}${base64Url(bytes)}`;
}

export function keyPrefix(apiKey: string): string {
  return apiKey.slice(0, 16);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}
