import { extractTenantDocsSlug } from './auth.js';

const DEMO_NOW = 1798500000; // Fixed timestamp for consistent demo data.

const DEMO_FOLDERS = [
  { id: 'folder-emp', name: 'Hướng dẫn nhân viên', slug: 'huong-dan-nhan-vien', parentId: null, visibility: 'public', sortOrder: 1 },
  { id: 'folder-sop', name: 'SOP Vận hành IT', slug: 'sop-van-hanh-it', parentId: null, visibility: 'internal', sortOrder: 2 },
  { id: 'folder-runbook', name: 'Runbook Sự cố', slug: 'runbook-su-co', parentId: null, visibility: 'internal', sortOrder: 3 },
  { id: 'folder-forms', name: 'Quy định & Chính sách', slug: 'quy-dinh-chinh-sach', parentId: null, visibility: 'internal', sortOrder: 4 },
];

const DEMO_PAGES = [
  {
    id: 'page-vpn',
    folderId: 'folder-emp',
    slug: 'huong-dan-ket-noi-vpn-cong-ty',
    title: 'Hướng dẫn kết nối VPN công ty',
    summary: 'Cài đặt và cấu hình WireGuard / FortiClient để truy cập hệ thống nội bộ an toàn khi làm việc từ xa.',
    visibility: 'public',
    status: 'published',
    version: 3,
    tags: ['vpn', 'remote', 'bao-mat'],
    assetRefs: ['VPN-SG-01', 'FW-HCM-01'],
    updatedBy: 'Nguyễn Minh (IT Ops)',
    createdAt: DEMO_NOW - 86400 * 30,
    updatedAt: DEMO_NOW - 3600 * 6,
    contentMd: `# Hướng dẫn kết nối VPN công ty

> Chỉ sử dụng VPN khi làm việc ngoài văn phòng hoặc khi truy cập máy chủ/hệ thống nội bộ (\`10.20.0.0/16\`).

## 1. Tải ứng dụng VPN
- Windows / macOS: Cài đặt **WireGuard Client** từ trang chính thức hoặc tải profile do IT cấp qua email.
- Tuyệt đối không chia sẻ file cấu hình \`.conf\` cho người khác.

## 2. Kiểm tra kết nối sau khi bật VPN
Chạy lệnh nhanh (hoặc tải script \`check-vpn-health.sh\` ở mục file mẫu bên dưới):

\`\`\`bash
ping -c 3 10.20.0.10
nslookup intranet.company.local 10.20.0.2
\`\`\`

## 3. Lỗi thường gặp
- **Không bắt tay được (No handshake):** kiểm tra mạng Wi-Fi khách có chặn UDP cổng \`51820\` không, thử chuyển sang 4G/hotspot.
- **Kết nối được nhưng không vào được web nội bộ:** ngắt và bật lại tunnel, sau đó mở ticket trên **CyberSMA Desk**.`,
  },
  {
    id: 'page-onboarding-laptop',
    folderId: 'folder-emp',
    slug: 'quy-trinh-cap-phat-ban-giao-laptop',
    title: 'Quy trình cấp phát & bàn giao Laptop nhân viên mới',
    summary: 'Luồng chuẩn từ đề nghị cấp máy, cài đặt bảo mật đầu cuối đến ký biên bản bàn giao và cập nhật IT Asset.',
    visibility: 'public',
    status: 'published',
    version: 2,
    tags: ['onboarding', 'laptop', 'it-asset'],
    assetRefs: ['Dell Latitude 5440', 'MacBook Air M3'],
    updatedBy: 'Trần Lan (IT Support)',
    createdAt: DEMO_NOW - 86400 * 24,
    updatedAt: DEMO_NOW - 3600 * 14,
    contentMd: `# Quy trình cấp phát & bàn giao Laptop

Tài liệu chuẩn áp dụng cho toàn bộ nhân sự mới (Onboarding) và đổi máy định kỳ.

\`\`\`mermaid
flowchart LR
  A["HR gửi đề nghị"] --> B["IT xuất kho trên IT Asset"]
  B --> C["Cài OS + EDR + VPN"]
  C --> D["Ký biên bản bàn giao"]
  D --> E["Hoàn tất Onboarding"]
\`\`\`

## Các bước thực hiện
- **Bước 1:** Quản lý hoặc HR tải **Đơn đề nghị cấp phát Laptop** bên dưới, điền cấu hình theo vị trí.
- **Bước 2:** IT kiểm tra tồn kho trên **CyberSMA IT Asset** và chuẩn bị máy theo \`checklist-onboarding-it.csv\`.
- **Bước 3:** Nhân viên kiểm tra ngoại quan, sạc, cấu hình và ký **Mẫu biên bản bàn giao thiết bị**.
- **Bước 4:** IT chuyển trạng thái thiết bị sang **Đang sử dụng** kèm mã nhân viên trên hệ thống.

> Thời gian xử lý tiêu chuẩn: **1–2 ngày làm việc** trước ngày nhân sự nhận việc.`,
  },
  {
    id: 'page-email-2fa',
    folderId: 'folder-emp',
    slug: 'thiet-lap-email-va-bao-mat-2fa',
    title: 'Thiết lập Email công ty & Bảo mật 2FA',
    summary: 'Hướng dẫn đăng nhập email lần đầu, đổi mật khẩu mạnh và bật xác thực hai lớp (Authenticator).',
    visibility: 'public',
    status: 'published',
    version: 2,
    tags: ['email', 'mfa', '2fa', 'bao-mat'],
    assetRefs: ['GW-WORKSPACE'],
    updatedBy: 'Nguyễn Minh (IT Ops)',
    createdAt: DEMO_NOW - 86400 * 20,
    updatedAt: DEMO_NOW - 86400 * 2,
    contentMd: `# Thiết lập Email công ty & Bảo mật 2FA

## Yêu cầu bắt buộc
- Đổi mật khẩu mặc định ngay trong lần đăng nhập đầu tiên (tối thiểu **12 ký tự**, gồm chữ hoa, chữ thường, số và ký tự đặc biệt).
- Bật **Xác thực 2 bước (2FA)** bằng ứng dụng **Google Authenticator** hoặc **Microsoft Authenticator**.

## Lưu ý bảo mật
- Không gửi mã OTP qua Zalo/Telegram hoặc đọc mã cho bất kỳ ai.
- Khi mất điện thoại, liên hệ trực tiếp bộ phận IT để reset 2FA sau khi xác minh danh tính.`,
  },
  {
    id: 'page-runbook-firewall',
    folderId: 'folder-runbook',
    slug: 'runbook-su-co-mat-ket-noi-firewall-wan',
    title: 'Runbook xử lý sự cố mất kết nối Firewall / WAN',
    summary: 'Quy trình cô lập lỗi đường truyền WAN, kiểm tra failover và khôi phục dịch vụ trong vòng 15 phút.',
    visibility: 'internal',
    status: 'published',
    version: 4,
    tags: ['runbook', 'firewall', 'wan', 'su-co'],
    assetRefs: ['FW-HCM-01', 'FW-HCM-02', 'SW-CORE-01'],
    updatedBy: 'Lê Hoàng (SysAdmin)',
    createdAt: DEMO_NOW - 86400 * 40,
    updatedAt: DEMO_NOW - 3600 * 3,
    contentMd: `# Runbook: Mất kết nối Firewall / WAN (P1)

> **Mức độ:** P1 (Ảnh hưởng toàn văn phòng) · **Mục tiêu khôi phục (RTO):** 15 phút.

## Sơ đồ kiểm tra nhanh
\`\`\`mermaid
flowchart TD
  A["Alert từ CyberSMA Pulse"] --> B{"Ping Gateway WAN1?"}
  B -- "Lỗi" --> C["Chuyển traffic sang WAN2 (Backup)"]
  B -- "OK" --> D["Kiểm tra HA / CPU Firewall"]
  C --> E["Mở ticket nhà mạng ISP"]
  D --> F["Khởi động lại tiến trình VPN/NAT nếu treo"]
\`\`\`

## Lệnh chẩn đoán nhanh
\`\`\`bash
get system status
get system performance status
execute ping 1.1.1.1
diagnose sys session stat
\`\`\`

## Checklist sau sự cố
- Xác nhận **CyberSMA Pulse** báo toàn bộ dịch vụ \`UP\` liên tục 10 phút.
- Ghi nhận nguyên nhân gốc (RCA) và cập nhật lịch sử xử lý vào bài viết này.`,
  },
  {
    id: 'page-sop-backup',
    folderId: 'folder-sop',
    slug: 'sop-sao-luu-va-khoi-phuc-du-lieu-3-2-1',
    title: 'SOP sao lưu & khôi phục dữ liệu hàng tuần (3-2-1)',
    summary: 'Lịch backup tự động, kiểm thử restore định kỳ và tiêu chuẩn lưu trữ theo nguyên tắc 3-2-1.',
    visibility: 'internal',
    status: 'published',
    version: 2,
    tags: ['sop', 'backup', 'dr', 'database'],
    assetRefs: ['NAS-HCM-01', 'R2-ARCHIVE'],
    updatedBy: 'Lê Hoàng (SysAdmin)',
    createdAt: DEMO_NOW - 86400 * 18,
    updatedAt: DEMO_NOW - 86400 * 1,
    contentMd: `# SOP Sao lưu & Khôi phục dữ liệu (3-2-1)

## Nguyên tắc bắt buộc
- **3 bản sao** dữ liệu (1 bản production + 2 bản backup).
- **2 loại phương tiện lưu trữ** khác nhau (NAS nội bộ + Cloud Object Storage R2).
- **1 bản lưu offsite** tách biệt hoàn toàn khỏi văn phòng chính.

## Lịch kiểm thử Restore
- Hàng tuần (Thứ 6, 15:00): chọn ngẫu nhiên 1 bản snapshot D1/SQL và khôi phục lên môi trường staging.
- Ghi nhận kết quả vào biểu mẫu audit và lưu tối thiểu **12 tháng**.`,
  },
  {
    id: 'page-policy-assets',
    folderId: 'folder-forms',
    slug: 'quy-dinh-su-dung-tai-san-cntt',
    title: 'Quy định sử dụng tài sản CNTT & thiết bị đầu cuối',
    summary: 'Các nguyên tắc bảo quản thiết bị, cài đặt phần mềm bản quyền và trách nhiệm khi bàn giao nghỉ việc.',
    visibility: 'internal',
    status: 'published',
    version: 1,
    tags: ['policy', 'quy-dinh', 'it-asset'],
    assetRefs: ['IT-POLICY-2026'],
    updatedBy: 'Ban An ninh thông tin',
    createdAt: DEMO_NOW - 86400 * 12,
    updatedAt: DEMO_NOW - 86400 * 4,
    contentMd: `# Quy định sử dụng tài sản CNTT

- Thiết bị công ty cấp chỉ phục vụ công việc chuyên môn.
- Không tự ý cài phần mềm không rõ nguồn gốc, bẻ khóa hoặc tắt phần mềm bảo vệ đầu cuối (EDR/Antivirus).
- Khi thiết bị hư hỏng hoặc thất lạc, thông báo cho IT trong vòng **2 giờ** để khóa truy cập từ xa.

Xem bản đầy đủ tại file **Quy định sử dụng tài sản CNTT** đính kèm bên dưới.`,
  },
];

const DEMO_REVISIONS = new Map([
  ['page-vpn', [
    { id: 'rev-vpn-3', version: 3, title: 'Hướng dẫn kết nối VPN công ty', edited_by: 'Nguyễn Minh (IT Ops)', created_at: DEMO_NOW - 3600 * 6 },
    { id: 'rev-vpn-2', version: 2, title: 'Hướng dẫn cài WireGuard VPN', edited_by: 'Nguyễn Minh (IT Ops)', created_at: DEMO_NOW - 86400 * 10 },
    { id: 'rev-vpn-1', version: 1, title: 'Tài liệu VPN nội bộ (nháp)', edited_by: 'Trần Lan (IT Support)', created_at: DEMO_NOW - 86400 * 30 },
  ]],
  ['page-onboarding-laptop', [
    { id: 'rev-ob-2', version: 2, title: 'Quy trình cấp phát & bàn giao Laptop nhân viên mới', edited_by: 'Trần Lan (IT Support)', created_at: DEMO_NOW - 3600 * 14 },
    { id: 'rev-ob-1', version: 1, title: 'Quy trình cấp Laptop', edited_by: 'Trần Lan (IT Support)', created_at: DEMO_NOW - 86400 * 24 },
  ]],
  ['page-runbook-firewall', [
    { id: 'rev-fw-4', version: 4, title: 'Runbook xử lý sự cố mất kết nối Firewall / WAN', edited_by: 'Lê Hoàng (SysAdmin)', created_at: DEMO_NOW - 3600 * 3 },
    { id: 'rev-fw-3', version: 3, title: 'Runbook mất mạng WAN (bổ sung lệnh FortiOS)', edited_by: 'Lê Hoàng (SysAdmin)', created_at: DEMO_NOW - 86400 * 12 },
  ]],
]);

const DEMO_FILES = [
  {
    id: 'file-laptop-request',
    folderId: 'folder-forms',
    pageId: 'page-onboarding-laptop',
    title: 'Đơn đề nghị cấp phát Laptop',
    description: 'Biểu mẫu chuẩn cho HR / Quản lý điền thông tin nhân sự mới và cấu hình thiết bị cần cấp.',
    category: 'form',
    fileName: 'don-de-nghi-cap-laptop.txt',
    mimeType: 'text/plain; charset=utf-8',
    tags: ['hr', 'laptop', 'onboarding'],
    version: 2,
    downloadCount: 42,
    uploadedBy: 'Trần Lan (IT Support)',
    createdAt: DEMO_NOW - 86400 * 22,
    updatedAt: DEMO_NOW - 86400 * 2,
    content: `DON DE NGHI CAP PHAT LAPTOP (MAU DEMO - CYBERSMA DOCS)
======================================================
1. Ho va ten nhan vien: ..............................
2. Phong ban / Chuc danh: ............................
3. Email cong ty du kien: ............................
4. Ngay nhan viec: ....... / ....... / 2026
5. Loai may de xuat: [ ] Van phong  [ ] Ky thuat/Dev  [ ] Thiet ke
6. Phu kien di kem: [ ] Sac  [ ] Chuot  [ ] Balo  [ ] Adapter Type-C
7. Quan ly truc tiep duyet: ..........................
8. IT xac nhan xuat kho (Ma IT Asset): ...............
`,
  },
  {
    id: 'file-onboarding-checklist',
    folderId: 'folder-sop',
    pageId: 'page-onboarding-laptop',
    title: 'Checklist Onboarding IT',
    description: 'File CSV danh sách kiểm tra từng bước cài đặt máy, email, VPN, phân quyền trước khi bàn giao.',
    category: 'template',
    fileName: 'checklist-onboarding-it.csv',
    mimeType: 'text/csv; charset=utf-8',
    tags: ['onboarding', 'checklist', 'it-ops'],
    version: 3,
    downloadCount: 68,
    uploadedBy: 'Nguyễn Minh (IT Ops)',
    createdAt: DEMO_NOW - 86400 * 20,
    updatedAt: DEMO_NOW - 3600 * 12,
    content: `STT,Hang muc,Nguoi thuc hien,Trang thai,Ghi chu
1,Cap ma tai san tren CyberSMA IT Asset,IT Support,Chua lam,Ghi Serial & ngay bao hanh
2,Cai he dieu hanh & cap nhat ban va bao mat,IT Support,Chua lam,Windows 11 Pro / macOS
3,Bat ma hoa o cung (BitLocker / FileVault),IT Support,Chua lam,Luu recovery key vao vault
4,Cai EDR / Antivirus va cap nhat agent,IT Support,Chua lam,Kiem tra online tren console
5,Tao email cong ty & huong dan bat 2FA,IT Admin,Chua lam,Gui OTP qua kenh an toan
6,Cap profile VPN WireGuard va test ket noi,IT Admin,Chua lam,Chay check-vpn-health.sh
7,Ky bien ban ban giao thiet bi,Nhan vien & IT,Chua lam,Luu ban scan vao ho so
`,
  },
  {
    id: 'file-handover-form',
    folderId: 'folder-forms',
    pageId: 'page-onboarding-laptop',
    title: 'Mẫu biên bản bàn giao thiết bị',
    description: 'Biên bản bàn giao tài sản CNTT có đầy đủ mục Serial, phụ kiện, tình trạng ngoại quan và chữ ký hai bên.',
    category: 'form',
    fileName: 'mau-bien-ban-ban-giao-thiet-bi.md',
    mimeType: 'text/markdown; charset=utf-8',
    tags: ['ban-giao', 'tai-san', 'bieu-mau'],
    version: 1,
    downloadCount: 35,
    uploadedBy: 'Trần Lan (IT Support)',
    createdAt: DEMO_NOW - 86400 * 18,
    updatedAt: DEMO_NOW - 86400 * 5,
    content: `# BIÊN BẢN BÀN GIAO THIẾT BỊ CNTT (MẪU DEMO)

- **Ngày bàn giao:** ____ / ____ / 2026
- **Bên giao (IT):** _______________________
- **Bên nhận (Nhân viên):** _______________________ · **Phòng ban:** _______________________

| STT | Loại thiết bị | Model | Số Serial | Mã IT Asset | Tình trạng |
| --- | --- | --- | --- | --- | --- |
| 1 | Laptop | Dell Latitude 5440 | SN-XXXXXXX | AST-0012 | Mới 100% |
| 2 | Sạc + Cáp | 65W Type-C | — | — | Đầy đủ |

Bên nhận cam kết bảo quản và sử dụng thiết bị theo đúng **Quy định sử dụng tài sản CNTT**.

**Đại diện IT** &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; **Người nhận thiết bị**
`,
  },
  {
    id: 'file-it-policy',
    folderId: 'folder-forms',
    pageId: 'page-policy-assets',
    title: 'Quy định sử dụng tài sản CNTT',
    description: 'Bản tổng hợp các quy tắc bảo mật thiết bị đầu cuối, phần mềm bản quyền và xử lý sự cố mất máy.',
    category: 'policy',
    fileName: 'quy-dinh-su-dung-tai-san-cntt.md',
    mimeType: 'text/markdown; charset=utf-8',
    tags: ['policy', 'security', 'asset'],
    version: 1,
    downloadCount: 27,
    uploadedBy: 'Ban An ninh thông tin',
    createdAt: DEMO_NOW - 86400 * 12,
    updatedAt: DEMO_NOW - 86400 * 4,
    content: `# QUY ĐỊNH SỬ DỤNG TÀI SẢN CNTT (DEMO)

1. Thiết bị được cấp là tài sản của công ty, chỉ dùng cho công việc.
2. Bắt buộc đặt mật khẩu màn hình tự khóa sau 5 phút không thao tác.
3. Nghiêm cấm gỡ bỏ hoặc vô hiệu hóa công cụ bảo vệ đầu cuối (EDR/Antivirus).
4. Thông báo ngay cho IT khi có dấu hiệu thất lạc, hỏng hóc hoặc nghi ngờ mã độc.
`,
  },
  {
    id: 'file-vpn-script',
    folderId: 'folder-runbook',
    pageId: 'page-vpn',
    title: 'Script kiểm tra kết nối VPN & DNS',
    description: 'Shell script chẩn đoán nhanh gateway VPN, phân giải DNS nội bộ và độ trễ mạng.',
    category: 'script',
    fileName: 'check-vpn-health.sh',
    mimeType: 'text/x-shellscript; charset=utf-8',
    tags: ['vpn', 'script', 'dns', 'debug'],
    version: 2,
    downloadCount: 54,
    uploadedBy: 'Lê Hoàng (SysAdmin)',
    createdAt: DEMO_NOW - 86400 * 15,
    updatedAt: DEMO_NOW - 3600 * 18,
    content: `#!/usr/bin/env bash
# CyberSMA Docs Demo — Script kiem tra nhanh ket noi VPN & DNS noi bo
set -euo pipefail

GATEWAY="10.20.0.10"
DNS_SERVER="10.20.0.2"
INTERNAL_HOST="intranet.company.local"

echo "[1/3] Ping VPN gateway ($GATEWAY)..."
ping -c 3 "$GATEWAY"

echo "[2/3] Kiem tra DNS noi bo ($DNS_SERVER)..."
nslookup "$INTERNAL_HOST" "$DNS_SERVER" || true

echo "[3/3] Kiem tra ket noi internet qua tunnel..."
curl -sI --max-time 5 https://cybersma.org | head -n 1 || true
echo "Hoan tat kiem tra."
`,
  },
];

const encoder = new TextEncoder();

function demoJson(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function mapDemoPageSummary(page) {
  return {
    id: page.id,
    folderId: page.folderId,
    slug: page.slug,
    title: page.title,
    summary: page.summary,
    visibility: page.visibility,
    status: page.status,
    version: page.version,
    tags: page.tags,
    assetRefs: page.assetRefs,
    updatedBy: page.updatedBy,
    updatedAt: page.updatedAt,
  };
}

function mapDemoFile(file) {
  const byteLength = encoder.encode(file.content).byteLength;
  return {
    id: file.id,
    folderId: file.folderId,
    pageId: file.pageId,
    title: file.title,
    description: file.description,
    category: file.category,
    fileName: file.fileName,
    mimeType: file.mimeType,
    sizeBytes: byteLength,
    sha256: '',
    tags: file.tags,
    version: file.version,
    downloadCount: file.downloadCount,
    uploadedBy: file.uploadedBy,
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
    downloadUrl: `/api/files/${encodeURIComponent(file.id)}/download`,
  };
}

export function isDemoDocsRequest(request) {
  return extractTenantDocsSlug(request) === 'demo';
}

export function handleDemoRequest(request) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === '/__docs_access' || path === '/__docs_sso_callback') {
    return Response.redirect(`${new URL('/', url).toString()}`, 302);
  }

  if (path === '/api/public/info' && method === 'GET') {
    return demoJson({
      siteTitle: 'IT Knowledge Base (Demo)',
      workspaceSlug: 'demo',
      authMode: 'demo',
      demoMode: true,
      mailConfigured: true,
    });
  }

  if (path === '/api/auth/me' && method === 'GET') {
    return demoJson({
      authenticated: true,
      demoMode: true,
      userId: 'demo-user',
      email: 'demo@cybersma.org',
      name: 'Khách xem Demo',
      workspaceId: 'demo',
      workspaceSlug: 'demo',
      workspaceRole: 'viewer',
      role: 'DEMO · CHỈ XEM',
      canEdit: false,
    });
  }

  if (path === '/api/public/auth/me' && method === 'GET') {
    return demoJson({ authenticated: false, employee: null });
  }

  if ((path === '/api/auth/logout' || path === '/api/public/auth/logout') && method === 'POST') {
    return demoJson({ authenticated: false, demoMode: true });
  }

  if (path === '/api/tree' && method === 'GET') {
    return demoJson({
      siteTitle: 'IT Knowledge Base (Demo)',
      workspaceSlug: 'demo',
      authenticated: true,
      demoMode: true,
      canEdit: false,
      folders: DEMO_FOLDERS,
      pages: DEMO_PAGES.map(mapDemoPageSummary),
    });
  }

  if (path === '/api/search' && method === 'GET') {
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') || 20)));
    const items = q
      ? DEMO_PAGES.filter(p =>
        `${p.title} ${p.summary} ${p.contentMd} ${p.tags.join(' ')} ${p.assetRefs.join(' ')}`
          .toLowerCase()
          .includes(q))
      : DEMO_PAGES;
    return demoJson({ items: items.slice(0, limit).map(mapDemoPageSummary) });
  }

  const revMatch = /^\/api\/pages\/([^/]+)\/revisions$/.exec(path);
  if (revMatch && method === 'GET') {
    const key = decodeURIComponent(revMatch[1]);
    const page = DEMO_PAGES.find(p => p.id === key || p.slug === key);
    if (!page) return demoJson({ error: 'Không tìm thấy trang demo.' }, 404);
    const revs = DEMO_REVISIONS.get(page.id) || [
      { id: `rev-${page.id}-1`, version: page.version, title: page.title, edited_by: page.updatedBy, created_at: page.updatedAt },
    ];
    return demoJson({ revisions: revs, demoMode: true });
  }

  const pageMatch = /^\/api\/pages\/([^/]+)$/.exec(path);
  if (pageMatch && method === 'GET') {
    const key = decodeURIComponent(pageMatch[1]);
    const page = DEMO_PAGES.find(p => p.id === key || p.slug === key);
    if (!page) return demoJson({ error: 'Không tìm thấy tài liệu demo.' }, 404);
    const attachments = DEMO_FILES.filter(f => f.pageId === page.id).map(mapDemoFile);
    return demoJson({
      page: {
        ...mapDemoPageSummary(page),
        contentMd: page.contentMd,
        createdAt: page.createdAt,
        attachments,
      },
    });
  }

  if (path === '/api/files' && method === 'GET') {
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const folderId = String(url.searchParams.get('folderId') || '').trim();
    const pageId = String(url.searchParams.get('pageId') || '').trim();
    const category = String(url.searchParams.get('category') || '').trim().toLowerCase();
    const files = DEMO_FILES.filter(f => {
      if (folderId && f.folderId !== folderId) return false;
      if (pageId && f.pageId !== pageId) return false;
      if (category && f.category !== category) return false;
      if (q && !`${f.title} ${f.description} ${f.fileName} ${f.tags.join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    }).map(mapDemoFile);
    return demoJson({ files });
  }

  const dlMatch = /^\/api\/files\/([^/]+)\/download$/.exec(path);
  if (dlMatch && method === 'GET') {
    const id = decodeURIComponent(dlMatch[1]);
    const file = DEMO_FILES.find(f => f.id === id);
    if (!file) return demoJson({ error: 'Không tìm thấy file mẫu demo.' }, 404);
    return new Response(encoder.encode(file.content), {
      status: 200,
      headers: {
        'content-type': file.mimeType,
        'content-disposition': `attachment; filename="${file.fileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'public, max-age=300',
      },
    });
  }

  if (path.startsWith('/api/')) {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return demoJson({
        error: 'Chế độ Demo chỉ hỗ trợ xem và tải file mẫu. Hãy triển khai CyberSMA Docs riêng trong Portal để chỉnh sửa.',
        errorCode: 'DEMO_READ_ONLY',
      }, 403);
    }
    return demoJson({ error: 'Not found' }, 404);
  }

  return null;
}
