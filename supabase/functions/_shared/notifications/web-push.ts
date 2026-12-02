import { classifyHttpStatus, parseRetryAfter, sanitizeError } from "./retry.ts";
import type { PushMessage, TransportResult } from "./types.ts";

export const PUSH_FETCH_TIMEOUT_MS = 10_000;

const encoder = new TextEncoder();

function asBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function sendWebPush(opts: PushMessage & {
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  fetchImpl: typeof fetch;
}): Promise<TransportResult> {
  const audience = new URL(opts.endpoint).origin;
  const authorization = await vapidAuthorization({
    audience,
    subject: opts.vapidSubject,
    publicKey: opts.vapidPublicKey,
    privateKey: opts.vapidPrivateKey,
  });
  const ciphertext = await encryptAes128Gcm(opts.body, opts.p256dh, opts.auth);
  const response = await opts.fetchImpl(opts.endpoint, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(PUSH_FETCH_TIMEOUT_MS),
    headers: {
      Authorization: authorization,
      TTL: String(opts.ttlSeconds),
      Urgency: opts.urgency,
      Topic: opts.topic.slice(0, 32),
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
    },
    body: asBuffer(ciphertext),
  });
  if (response.status >= 300 && response.status < 400) {
    return {
      outcome: "permanent_failed",
      providerId: null,
      statusCode: response.status,
      retryAfterSeconds: null,
      error: "push endpoint redirected",
      captured: false,
      revokeSubscription: true,
    };
  }
  const classified = classifyHttpStatus(response.status, "push");
  const error = classified.outcome === "accepted" ? null : sanitizeError(await response.text().catch(() => response.statusText));
  return {
    ...classified,
    providerId: classified.outcome === "accepted" ? `push:${opts.topic}` : null,
    statusCode: response.status,
    retryAfterSeconds: parseRetryAfter(response.headers.get("retry-after")),
    error,
    captured: false,
  };
}

export async function vapidAuthorization(opts: {
  audience: string;
  subject: string;
  publicKey: string;
  privateKey: string;
  nowMs?: number;
}): Promise<string> {
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const header = base64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = base64Url(
    encoder.encode(JSON.stringify({ aud: opts.audience, exp: now + 12 * 60 * 60, sub: opts.subject })),
  );
  const unsigned = `${header}.${payload}`;
  const key = await importVapidPrivateKey(opts.publicKey, opts.privateKey);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(unsigned));
  const jwt = `${unsigned}.${base64Url(ieeeP1363ToJose(new Uint8Array(signature)))}`;
  return `vapid t=${jwt}, k=${opts.publicKey.replace(/=+$/, "")}`;
}

export async function encryptAes128Gcm(plaintext: Uint8Array, p256dh: string, authSecretB64: string): Promise<Uint8Array> {
  const uaPublic = decodeKey(p256dh);
  const authSecret = decodeKey(authSecretB64);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const asPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", asPair.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", asBuffer(uaPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asPair.privateKey, 256),
  );
  const ikmInfo = concat(encoder.encode("WebPush: info\0"), uaPublic, asPublicRaw);
  const ikm = await hkdf(authSecret, shared, ikmInfo, 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const padded = concat(plaintext, new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey("raw", asBuffer(cek), { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: asBuffer(nonce) }, aesKey, asBuffer(padded)),
  );
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, new Uint8Array([asPublicRaw.length]), asPublicRaw, ciphertext);
}

export function decodeKey(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  const bin = atob(padded + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function importVapidPrivateKey(publicKeyB64: string, privateKeyB64: string): Promise<CryptoKey> {
  const pub = decodeKey(publicKeyB64);
  const d = decodeKey(privateKeyB64);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID public key must be an uncompressed P-256 point");
  if (d.length !== 32) throw new Error("VAPID private key must be 32 bytes");
  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: base64Url(pub.slice(1, 33)),
    y: base64Url(pub.slice(33, 65)),
    d: base64Url(d),
  };
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", asBuffer(ikm), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: asBuffer(salt), info: asBuffer(info) },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

function ieeeP1363ToJose(sig: Uint8Array): Uint8Array {
  if (sig.length === 64) return sig;
  // DER fallback
  return sig;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
