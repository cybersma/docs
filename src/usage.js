const BLOCK_TTL_MS = 10 * 60 * 1000;
const ALLOW_TTL_MS = 10 * 60 * 1000;
const LIMITS_TTL_MS = 60 * 1000;
const FLUSH_THRESHOLD = 10;

class DocsUsageBuffer {
  constructor() {
    this.pending = new Map();
    this.blockedUntil = new Map();
    this.allowedUntil = new Map();
    this.unlimitedCache = new Map();
  }

  record(workspaceId, delta = {}) {
    if (!workspaceId || workspaceId === 'legacy') return;
    const prev = this.pending.get(workspaceId) || { requests: 0, cpuMs: 0, d1ReadRows: 0, d1WriteRows: 0, storageBytes: 0 };
    prev.requests += Number(delta.requests || 0);
    prev.cpuMs += Number(delta.cpuMs || 0);
    prev.d1ReadRows += Number(delta.d1ReadRows || 0);
    prev.d1WriteRows += Number(delta.d1WriteRows || 0);
    prev.storageBytes += Number(delta.storageBytes || 0);
    this.pending.set(workspaceId, prev);
  }

  isBlocked(workspaceId) {
    const until = this.blockedUntil.get(workspaceId) || 0;
    if (until > Date.now()) return true;
    if (until) this.blockedUntil.delete(workspaceId);
    return false;
  }

  async ensureAllowed(env, workspaceId) {
    if (!workspaceId || workspaceId === 'legacy') return true;
    if (this.isBlocked(workspaceId)) return false;
    if ((this.allowedUntil.get(workspaceId) || 0) > Date.now()) return true;

    const statusUrl = env.PLATFORM_USAGE_STATUS_URL;
    const token = env.PLATFORM_SSO_SERVICE_TOKEN || env.PORTAL_SERVICE_TOKEN;
    if (!statusUrl || !token) return true;
    try {
      const target = `${statusUrl}?workspaceId=${encodeURIComponent(workspaceId)}`;
      const fetcher = env.PLATFORM_SERVICE?.fetch
        ? (u, init) => env.PLATFORM_SERVICE.fetch(new Request(String(u), init))
        : fetch;
      const res = await fetcher(target, { method: 'GET', headers: { 'x-portal-service-token': token } });
      if (!res.ok) return true;
      const body = await res.json().catch(() => null);
      this.unlimitedCache.set(workspaceId, {
        value: Boolean(body?.unlimitedSaasLimits),
        expiresAt: Date.now() + LIMITS_TTL_MS,
      });
      if (body?.status === 'blocked' || body?.blocked === true) {
        this.blockedUntil.set(workspaceId, Date.now() + BLOCK_TTL_MS);
        this.allowedUntil.delete(workspaceId);
        return false;
      }
      this.allowedUntil.set(workspaceId, Date.now() + ALLOW_TTL_MS);
      return true;
    } catch {
      return true;
    }
  }

  async isUnlimitedSaasLimits(env, workspaceId) {
    if (!workspaceId || workspaceId === 'legacy') return false;
    const cached = this.unlimitedCache.get(workspaceId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const statusUrl = env.PLATFORM_USAGE_STATUS_URL;
    const token = env.PLATFORM_SSO_SERVICE_TOKEN || env.PORTAL_SERVICE_TOKEN;
    if (!statusUrl || !token) return false;
    try {
      const target = `${statusUrl}?workspaceId=${encodeURIComponent(workspaceId)}&productCode=docs`;
      const fetcher = env.PLATFORM_SERVICE?.fetch
        ? (u, init) => env.PLATFORM_SERVICE.fetch(new Request(String(u), init))
        : fetch;
      const res = await fetcher(target, { method: 'GET', headers: { 'x-portal-service-token': token } });
      if (!res.ok) return false;
      const body = await res.json().catch(() => null);
      const value = Boolean(body?.unlimitedSaasLimits);
      this.unlimitedCache.set(workspaceId, { value, expiresAt: Date.now() + LIMITS_TTL_MS });
      if (body?.status === 'blocked' || body?.blocked === true) {
        this.blockedUntil.set(workspaceId, Date.now() + BLOCK_TTL_MS);
        this.allowedUntil.delete(workspaceId);
      } else {
        this.blockedUntil.delete(workspaceId);
        this.allowedUntil.set(workspaceId, Date.now() + ALLOW_TTL_MS);
      }
      return value;
    } catch {
      return false;
    }
  }

  async maybeFlush(env, force = false) {
    const ingestUrl = env.PLATFORM_USAGE_INGEST_URL;
    const token = env.PLATFORM_SSO_SERVICE_TOKEN || env.PORTAL_SERVICE_TOKEN;
    if (!ingestUrl || !token || this.pending.size === 0) return;

    const entries = [...this.pending.entries()];
    const totalReq = entries.reduce((sum, [, v]) => sum + v.requests, 0);
    if (!force && totalReq < FLUSH_THRESHOLD) return;

    const fetcher = env.PLATFORM_SERVICE?.fetch
      ? (u, init) => env.PLATFORM_SERVICE.fetch(new Request(String(u), init))
      : fetch;

    for (const [workspaceId, delta] of entries) {
      this.pending.delete(workspaceId);
      try {
        const res = await fetcher(ingestUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-portal-service-token': token },
          body: JSON.stringify({
            workspaceId,
            productCode: 'docs',
            requests: delta.requests,
            cpuMs: delta.cpuMs,
            d1ReadRows: delta.d1ReadRows,
            d1WriteRows: delta.d1WriteRows,
            storageBytes: delta.storageBytes || 0,
          }),
        });
        if (res.status === 429) {
          this.blockedUntil.set(workspaceId, Date.now() + BLOCK_TTL_MS);
        } else if (res.ok) {
          const body = await res.json().catch(() => null);
          if (body?.guardrail === 'blocked' || body?.status === 'blocked') {
            this.blockedUntil.set(workspaceId, Date.now() + BLOCK_TTL_MS);
          } else {
            this.blockedUntil.delete(workspaceId);
            this.allowedUntil.set(workspaceId, Date.now() + ALLOW_TTL_MS);
          }
        }
      } catch {
        // Best-effort telemetry.
      }
    }
  }
}

export const sharedDocsUsage = new DocsUsageBuffer();
