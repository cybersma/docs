// Internal Employee OTP authentication for CyberSMA Docs.
// Uses centralized PLATFORM_SERVICE endpoints:
//   - GET  /api/internal/it-asset/directory  (verify ACTIVE employee in IT Asset)
//   - GET  /api/internal/mail/status         (check shared M365 Graph availability)
//   - POST /api/internal/mail/send           (send 6-digit OTP email)
// Uses dedicated cookie `docs_employee_session` so employees only see `public` + `published`
// docs and can NEVER access internal runbooks, drafts, R2 files, or editor APIs.

import {
  EMPLOYEE_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  buildEmployeeCookie,
  clearEmployeeCookie,
  randomOtpCode,
  readCookie,
  safeEqual,
  sha256Hex,
  signSession,
  verifySessionToken,
} from './crypto.js';

export const OTP_TTL_SECONDS = 600;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_REQUESTS_PER_WINDOW = 5;
export const OTP_RATE_WINDOW_SECONDS = 900;
export const OTP_MAX_ATTEMPTS = 5;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase().slice(0, 160);
}

export function isValidEmail(email) {
  return EMAIL_RE.test(email);
}

export function maskEmail(email) {
  const [local, domain] = String(email || '').split('@');
  if (!local || !domain) return String(email || '');
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}${'*'.repeat(Math.max(1, Math.min(4, local.length - head.length)))}@${domain}`;
}

async function hashOtp(workspaceId, email, code, secret) {
  return sha256Hex(`docs-otp:${workspaceId}:${email}:${code}:${secret}`);
}

function platformFetcher(env, fetchImpl = fetch) {
  if (env.PLATFORM_SERVICE?.fetch) {
    return (url, init = {}) => env.PLATFORM_SERVICE.fetch(new Request(String(url), init));
  }
  return fetchImpl;
}

function platformToken(env) {
  return env.PLATFORM_SSO_SERVICE_TOKEN || env.PORTAL_SERVICE_TOKEN || '';
}

export async function isPlatformMailConfigured(env, { fetchImpl = fetch } = {}) {
  const token = platformToken(env);
  if (!token || (!env.PLATFORM_SERVICE?.fetch && !env.PLATFORM_MAIL_STATUS_URL)) return false;
  try {
    const url = env.PLATFORM_MAIL_STATUS_URL || 'https://cybersma.org/api/internal/mail/status';
    const res = await platformFetcher(env, fetchImpl)(url, {
      method: 'GET',
      headers: { 'x-portal-service-token': token },
    });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return data?.configured === true;
  } catch {
    return false;
  }
}

export async function sendPlatformOtpEmail(env, { to, code, fullName, siteTitle, workspaceSlug }, { fetchImpl = fetch } = {}) {
  const token = platformToken(env);
  if (!token) throw Object.assign(new Error('Chưa cấu hình kết nối CyberSMA Platform mail.'), { status: 503 });
  const safeName = escapeHtml(fullName || 'anh/chị');
  const safeTitle = escapeHtml(siteTitle || 'IT Knowledge Base');
  const hostText = escapeHtml(workspaceSlug ? `docs-${workspaceSlug}.cybersma.org` : 'CyberSMA Docs');
  const safeCode = escapeHtml(code);
  const subject = `[${siteTitle || 'CyberSMA Docs'}] Mã xác thực OTP: ${code}`;
  const text = [
    `Xin chào ${fullName || 'anh/chị'},`,
    '',
    `Mã OTP đăng nhập ${siteTitle || 'IT Knowledge Base'} (${workspaceSlug ? `docs-${workspaceSlug}.cybersma.org` : 'CyberSMA Docs'}) của bạn là: ${code}`,
    'Mã có hiệu lực trong 10 phút và chỉ dùng một lần.',
    '',
    '— CyberSMA Docs',
  ].join('\n');
  const html = `
<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #dfe5f0;border-radius:12px;color:#152238;background:#ffffff">
  <div style="font-size:13px;font-weight:700;color:#2563eb;text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px">CyberSMA Docs</div>
  <h2 style="margin:0 0 12px;font-size:20px">${safeTitle}</h2>
  <p style="margin:0 0 14px;font-size:14px;line-height:1.5">Xin chào <strong>${safeName}</strong>,</p>
  <p style="margin:0 0 14px;font-size:14px;line-height:1.5">Đây là mã OTP một lần để xem tài liệu hướng dẫn nội bộ (<code>${hostText}</code>):</p>
  <div style="margin:18px 0;padding:16px;text-align:center;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;font-size:32px;font-weight:800;letter-spacing:8px;color:#1d4ed8">${safeCode}</div>
  <p style="margin:0 0 10px;font-size:13px;color:#61718a">Mã có hiệu lực trong <strong>10 phút</strong>. Không chia sẻ mã này cho người khác.</p>
  <p style="margin:0;font-size:12px;color:#94a3b8">Nếu bạn không yêu cầu đăng nhập, vui lòng bỏ qua email này.</p>
</div>`.trim();

  const url = env.PLATFORM_MAIL_URL || 'https://cybersma.org/api/internal/mail/send';
  const res = await platformFetcher(env, fetchImpl)(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-portal-service-token': token,
    },
    body: JSON.stringify({
      to,
      toName: fullName || to,
      subject,
      text,
      html,
      product: 'docs',
      purpose: 'otp',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.ok !== true) {
    throw Object.assign(new Error(data?.message || data?.error || `Gửi OTP thất bại (HTTP ${res.status}).`), { status: res.status || 502 });
  }
  return { ok: true, provider: data.provider || 'm365_graph' };
}

export async function getEmployeeSession(request, env, expectedWorkspaceId = '') {
  const secret = env.DOCS_SESSION_SECRET;
  if (!secret) return null;
  const token = readCookie(request, EMPLOYEE_COOKIE_NAME);
  const payload = await verifySessionToken(token, secret);
  if (!payload || payload.typ !== 'employee') return null;
  if (expectedWorkspaceId && payload.workspaceId !== expectedWorkspaceId) return null;
  return payload;
}

export function publicEmployeeProfile(session) {
  if (!session) return { authenticated: false, employee: null };
  return {
    authenticated: true,
    employee: {
      id: session.userId,
      employeeId: session.employeeId || '',
      username: session.username || '',
      fullName: session.fullName || session.email,
      email: session.email,
      department: session.department || '',
      jobTitle: session.jobTitle || '',
    },
  };
}

export async function verifyActiveEmployee(env, workspaceId, email, { fetchImpl = fetch } = {}) {
  const token = platformToken(env);
  if (!token || (!env.PLATFORM_SERVICE?.fetch && !env.PLATFORM_DIRECTORY_URL)) {
    return {
      ok: false,
      status: 503,
      error: 'Chưa cấu hình kết nối CyberSMA Platform để đối chiếu nhân viên IT Asset.',
    };
  }
  try {
    const baseUrl = env.PLATFORM_DIRECTORY_URL || 'https://cybersma.org/api/internal/it-asset/directory';
    const target = new URL(baseUrl);
    target.searchParams.set('workspaceId', workspaceId);
    target.searchParams.set('q', email);
    const res = await platformFetcher(env, fetchImpl)(target.toString(), {
      method: 'GET',
      headers: { 'x-portal-service-token': token },
    });
    if (!res.ok) {
      return {
        ok: false,
        status: 503,
        error: 'Không thể kết nối IT Asset để xác minh danh sách nhân viên. Vui lòng thử lại sau.',
      };
    }
    const body = await res.json().catch(() => null);
    const match = (body?.employees || []).find(emp => normalizeEmail(emp?.email) === email);
    if (!match) {
      return {
        ok: false,
        status: 403,
        error: 'Email này không có trong danh sách nhân viên trên IT Asset. Chỉ nhân viên nội bộ mới được truy cập Docs.',
      };
    }
    const empStatus = String(match.status || 'ACTIVE').trim().toUpperCase();
    if (empStatus !== 'ACTIVE') {
      return {
        ok: false,
        status: 403,
        error: 'Hồ sơ nhân viên này hiện không hoạt động trên IT Asset. Vui lòng liên hệ IT.',
      };
    }
    return {
      ok: true,
      employee: {
        id: String(match.id || email),
        employeeId: String(match.employeeId || ''),
        username: String(match.username || ''),
        fullName: String(match.fullName || email).trim(),
        email,
        department: String(match.department || ''),
        jobTitle: String(match.jobTitle || ''),
      },
    };
  } catch {
    return {
      ok: false,
      status: 503,
      error: 'Không thể kết nối IT Asset để xác minh nhân viên.',
    };
  }
}

export async function requestEmployeeOtp(env, ws, rawEmail, { fetchImpl = fetch, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    return { ok: false, status: 400, error: 'Vui lòng nhập email công ty hợp lệ.' };
  }
  if (!env.DOCS_SESSION_SECRET) {
    return { ok: false, status: 503, error: 'DOCS_SESSION_SECRET chưa được cấu hình.' };
  }

  const check = await verifyActiveEmployee(env, ws.workspaceId, email, { fetchImpl });
  if (!check.ok) return check;

  const recentRes = await env.DB.prepare(
    'SELECT id, created_at FROM docs_otp_codes WHERE workspace_id = ? AND email = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 10',
  ).bind(ws.workspaceId, email, nowSec - OTP_RATE_WINDOW_SECONDS).all();
  const recent = recentRes?.results || [];
  if (recent.length > 0) {
    const waitSec = OTP_RESEND_COOLDOWN_SECONDS - (nowSec - Number(recent[0].created_at || 0));
    if (waitSec > 0) {
      return {
        ok: false,
        status: 429,
        error: `Vui lòng đợi ${waitSec} giây trước khi gửi lại mã OTP.`,
        retryAfterSeconds: waitSec,
      };
    }
  }
  if (recent.length >= OTP_MAX_REQUESTS_PER_WINDOW) {
    return { ok: false, status: 429, error: 'Bạn đã yêu cầu OTP quá nhiều lần. Vui lòng thử lại sau 15 phút.' };
  }

  const code = randomOtpCode();
  const codeHash = await hashOtp(ws.workspaceId, email, code, env.DOCS_SESSION_SECRET);
  const otpId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('UPDATE docs_otp_codes SET consumed_at = ? WHERE workspace_id = ? AND email = ? AND consumed_at IS NULL')
      .bind(nowSec, ws.workspaceId, email),
    env.DB.prepare(`INSERT INTO docs_otp_codes
      (workspace_id, id, email, code_hash, attempts, expires_at, consumed_at, created_at)
      VALUES (?, ?, ?, ?, 0, ?, NULL, ?)`)
      .bind(ws.workspaceId, otpId, email, codeHash, nowSec + OTP_TTL_SECONDS, nowSec),
  ]);

  try {
    const mailResult = await sendPlatformOtpEmail(env, {
      to: email,
      code,
      fullName: check.employee.fullName,
      siteTitle: ws.siteTitle,
      workspaceSlug: ws.workspaceSlug,
    }, { fetchImpl });
    return {
      ok: true,
      status: 200,
      email: maskEmail(email),
      expiresInSeconds: OTP_TTL_SECONDS,
      cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      provider: mailResult.provider,
    };
  } catch (err) {
    await env.DB.prepare('UPDATE docs_otp_codes SET consumed_at = ? WHERE workspace_id = ? AND id = ?')
      .bind(nowSec, ws.workspaceId, otpId).run();
    return { ok: false, status: err?.status || 502, error: err?.message || 'Không thể gửi email OTP lúc này.' };
  }
}

export async function verifyEmployeeOtp(env, ws, rawEmail, rawCode, { fetchImpl = fetch, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const email = normalizeEmail(rawEmail);
  const code = String(rawCode || '').trim().replace(/\s+/g, '');
  if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
    return { ok: false, status: 400, error: 'Vui lòng nhập email hợp lệ và mã OTP gồm 6 chữ số.' };
  }
  if (!env.DOCS_SESSION_SECRET) {
    return { ok: false, status: 503, error: 'DOCS_SESSION_SECRET chưa được cấu hình.' };
  }

  const row = await env.DB.prepare(
    'SELECT * FROM docs_otp_codes WHERE workspace_id = ? AND email = ? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1',
  ).bind(ws.workspaceId, email).first();
  if (!row || Number(row.expires_at || 0) <= nowSec) {
    return { ok: false, status: 401, error: 'Mã OTP không tồn tại hoặc đã hết hạn. Vui lòng yêu cầu mã mới.' };
  }
  const attempts = Number(row.attempts || 0);
  if (attempts >= OTP_MAX_ATTEMPTS) {
    return { ok: false, status: 429, error: 'Bạn đã nhập sai OTP quá 5 lần. Vui lòng yêu cầu mã mới.' };
  }

  const expectedHash = await hashOtp(ws.workspaceId, email, code, env.DOCS_SESSION_SECRET);
  if (!safeEqual(expectedHash, String(row.code_hash || ''))) {
    const nextAttempts = attempts + 1;
    await env.DB.prepare(
      nextAttempts >= OTP_MAX_ATTEMPTS
        ? 'UPDATE docs_otp_codes SET attempts = ?, consumed_at = ? WHERE workspace_id = ? AND id = ?'
        : 'UPDATE docs_otp_codes SET attempts = ? WHERE workspace_id = ? AND id = ?',
    ).bind(...(nextAttempts >= OTP_MAX_ATTEMPTS ? [nextAttempts, nowSec, ws.workspaceId, row.id] : [nextAttempts, ws.workspaceId, row.id])).run();
    return {
      ok: false,
      status: 401,
      error: nextAttempts >= OTP_MAX_ATTEMPTS
        ? 'Mã OTP đã bị khóa do nhập sai 5 lần. Vui lòng yêu cầu mã mới.'
        : `Mã OTP không đúng. Còn ${OTP_MAX_ATTEMPTS - nextAttempts} lần thử.`,
    };
  }

  const check = await verifyActiveEmployee(env, ws.workspaceId, email, { fetchImpl });
  if (!check.ok) return check;

  await env.DB.prepare('UPDATE docs_otp_codes SET consumed_at = ? WHERE workspace_id = ? AND id = ?')
    .bind(nowSec, ws.workspaceId, row.id).run();

  const emp = check.employee;
  const session = {
    typ: 'employee',
    workspaceId: ws.workspaceId,
    workspaceSlug: ws.workspaceSlug || '',
    userId: emp.id,
    employeeId: emp.employeeId,
    username: emp.username,
    fullName: emp.fullName,
    email: emp.email,
    department: emp.department,
    jobTitle: emp.jobTitle,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const token = await signSession(session, env.DOCS_SESSION_SECRET);
  return {
    ok: true,
    status: 200,
    employee: emp,
    setCookie: buildEmployeeCookie(token),
  };
}

export function clearEmployeeSessionResponse() {
  return new Response(JSON.stringify({ authenticated: false, employee: null }), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'set-cookie': clearEmployeeCookie(),
    },
  });
}
