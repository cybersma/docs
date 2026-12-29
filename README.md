# CyberSMA Docs — IT Wiki, SOP & Runbook

Nền tảng Wiki kỹ thuật, SOP vận hành và Runbook xử lý sự cố cho đội ngũ IT trên **CyberSMA Shared D1 (`cybersma-saas-shared`)**.

## Kiến trúc
- **Worker:** `cybersma-docs`
- **Database:** `cybersma-saas-shared` (prefix `docs_`, `migrations_table = "docs_d1_migrations"`)
- **Domain:** `https://docs-<workspace-slug>.cybersma.org` (proxy qua `cybersma-platform` Service Binding `DOCS_SERVICE`)
- **SSO:** CyberSMA Platform SSO (`owner`/`admin` → `SUPER_ADMIN`, `operator` → `ADMIN`, `viewer` → `VIEWER`).
- **Tích hợp chéo:**
  - Portal lifecycle: `GET/POST /api/integrations/portal/{health,lifecycle,snapshot,restore,destroy}`
  - Cross-SaaS search cho **CyberSMA Desk** & **Pulse**: `GET /api/integrations/portal/search?workspaceId=...&q=...&visibility=public|all`

## Kiểm thử & Triển khai
```bash
npm run check:shared-d1
npm test
npm run migrate:remote
npm run deploy
```

## Secrets bắt buộc
- `DOCS_SESSION_SECRET`
- `PORTAL_SERVICE_TOKEN`
- `PLATFORM_SSO_SERVICE_TOKEN`
