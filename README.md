# CyberSMA Docs — IT Wiki, SOP & Runbook

Nền tảng Wiki kỹ thuật, SOP vận hành, Runbook xử lý sự cố và **kho Biểu mẫu & File mẫu nội bộ** cho đội ngũ IT trên **CyberSMA Shared D1 (`cybersma-saas-shared`)** + **Cloudflare R2 (`cybersma-docs-files`)**.

> **Định vị kênh:** CyberSMA Docs là **kênh nội bộ** (khác với `cybersma-company-sites` vốn phục vụ website công khai của doanh nghiệp). Riêng kho **Biểu mẫu & File mẫu (`docs_files`)** bắt buộc đăng nhập CyberSMA SSO — không cho phép truy cập ẩn danh.

## Kiến trúc
- **Worker:** `cybersma-docs`
- **Database:** `cybersma-saas-shared` (prefix `docs_`, `migrations_table = "docs_d1_migrations"`)
- **Object Storage:** R2 bucket `cybersma-docs-files` (binding `DOCS_FILES`) — lưu file mẫu theo key `docs/<workspace_id>/<file_id>/v<version>-<filename>`
- **Domain:** `https://docs-<workspace-slug>.cybersma.org` (proxy qua `cybersma-platform` Service Binding `DOCS_SERVICE`)
- **SSO:** CyberSMA Platform SSO (`owner`/`admin` → `SUPER_ADMIN`, `operator` → `ADMIN`, `viewer` → `VIEWER`).
- **Tích hợp chéo:**
  - Portal lifecycle: `GET/POST /api/integrations/portal/{health,lifecycle,snapshot,restore,destroy}` (khi `destroy` sẽ dọn cả object R2 thuộc workspace)
  - Cross-SaaS search cho **CyberSMA Desk** & **Pulse**: `GET /api/integrations/portal/search?workspaceId=...&q=...&visibility=public|all`

## Chuẩn bị trước khi deploy lần đầu
Tạo R2 bucket (chỉ chạy 1 lần trên tài khoản Cloudflare):
```bash
npx wrangler r2 bucket create cybersma-docs-files
```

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
