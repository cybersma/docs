export const SESSION_COOKIE_NAME = 'docs_session';
export const EMPLOYEE_COOKIE_NAME = 'docs_employee_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input) {
  const padded = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
  const full = padded.padEnd(Math.ceil(padded.length / 4) * 4, '=');
  const binary = atob(full);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function safeEqual(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

export async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(input)));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signSession(payload, secret) {
  const body = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  return `${body}.${bytesToBase64Url(sig)}`;
}

export async function verifySessionToken(token, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!token || !secret) return null;
  const parts = String(token).split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  try {
    const key = await importHmacKey(secret);
    const ok = await crypto.subtle.verify('HMAC', key, base64UrlToBytes(sig), encoder.encode(body));
    if (!ok) return null;
    const payload = JSON.parse(decoder.decode(base64UrlToBytes(body)));
    if (!payload || typeof payload !== 'object' || !payload.workspaceId || !payload.userId) return null;
    if (Number(payload.exp || 0) <= nowSec) return null;
    return payload;
  } catch {
    return null;
  }
}

export function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  const match = header.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  return match ? match.slice(name.length + 1) : '';
}

export function randomOtpCode() {
  const buf = new Uint32Array(1);
  const limit = 4_294_000_000;
  let value;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return String(value % 1_000_000).padStart(6, '0');
}

export function buildCookie(name, token, maxAge = SESSION_TTL_SECONDS) {
  return `${name}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearCookie(name) {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function buildSessionCookie(token, maxAge = SESSION_TTL_SECONDS) {
  return buildCookie(SESSION_COOKIE_NAME, token, maxAge);
}

export function clearSessionCookie() {
  return clearCookie(SESSION_COOKIE_NAME);
}

export function buildEmployeeCookie(token, maxAge = SESSION_TTL_SECONDS) {
  return buildCookie(EMPLOYEE_COOKIE_NAME, token, maxAge);
}

export function clearEmployeeCookie() {
  return clearCookie(EMPLOYEE_COOKIE_NAME);
}

export function slugify(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'page';
}
