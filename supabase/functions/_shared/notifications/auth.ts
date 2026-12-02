export function timingSafeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const len = Math.max(a.length, b.length);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < len; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export function workerAuthorized(request: Request, workerSecret: string): boolean {
  if (!workerSecret) return false;
  const headerSecret = request.headers.get("x-notification-worker-secret") ?? "";
  const auth = request.headers.get("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  return timingSafeEqual(headerSecret, workerSecret) || timingSafeEqual(bearer, workerSecret);
}

export async function hmacSha256Base64(secret: Uint8Array, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    secret.buffer.slice(secret.byteOffset, secret.byteOffset + secret.byteLength) as ArrayBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

/** Resend/Svix webhook: `v1,<base64 hmac>` over `${id}.${timestamp}.${body}`. */
export async function verifySvixSignature(opts: {
  secret: string;
  body: string;
  id: string;
  timestamp: string;
  signatureHeader: string;
  nowMs?: number;
  maxSkewMs?: number;
}): Promise<boolean> {
  const now = opts.nowMs ?? Date.now();
  const maxSkew = opts.maxSkewMs ?? 5 * 60 * 1000;
  const timestampMs = opts.timestamp.length <= 12 ? Number(opts.timestamp) * 1000 : Number(opts.timestamp);
  if (!Number.isFinite(timestampMs) || Math.abs(now - timestampMs) > maxSkew) return false;

  const rawSecret = decodeSvixSecret(opts.secret);
  const signed = `${opts.id}.${opts.timestamp}.${opts.body}`;
  const expected = await hmacSha256Base64(rawSecret, signed);
  const candidates = opts.signatureHeader
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.startsWith("v1,"))
    .map((part) => part.slice(3));
  return candidates.some((got) => timingSafeEqual(got, expected));
}

function decodeSvixSecret(secret: string): Uint8Array {
  const trimmed = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  try {
    const bin = atob(trimmed);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return new TextEncoder().encode(secret);
  }
}
