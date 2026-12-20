// Encoder/decoder base64 murni JS yang aman untuk potongan besar (tanpa
// String.fromCharCode.apply dengan argumen sangat banyak yang bisa
// melempar RangeError di WebView lama).

const TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (!len) return "";
  const parts: string[] = [];
  let chunk = "";
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunk +=
      TABLE[(n >> 18) & 63] +
      TABLE[(n >> 12) & 63] +
      TABLE[(n >> 6) & 63] +
      TABLE[n & 63];
    if (chunk.length >= 16384) {
      parts.push(chunk);
      chunk = "";
    }
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    chunk += TABLE[(n >> 18) & 63] + TABLE[(n >> 12) & 63] + "==";
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    chunk += TABLE[(n >> 18) & 63] + TABLE[(n >> 12) & 63] + TABLE[(n >> 6) & 63] + "=";
  }
  if (chunk) parts.push(chunk);
  return parts.join("");
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
  if (!clean) return new Uint8Array(0);
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
