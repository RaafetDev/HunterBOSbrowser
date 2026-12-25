# HunterBOSbrowser — Daytona MCP Edition (v2.0.0)

**متصفح Chromium يعمل داخل حاوية Daytona خاصة، دون سيرفر MCP خاص به — التحكم يتم مباشرة من Daytona MCP.**

هذه النسخة (الفرع `daytona-mcp`) تحوّل HunterBOSbrowser من خادم MCP عام يستمع على منفذ HTTP إلى **عامل متصفح (browser worker) يعمل داخل Daytona Sandbox خاص**:

- لا يوجد `POST /mcp` عام ولا منفذ منشور ولا `MCP_API_KEY` للدخول.
- توجد daemon محلية تستمع فقط على `127.0.0.1:37421` داخل الحاوية.
- تتحكم بها من **Daytona MCP** عبر أداة `execute_command` بتشغيل CLI المحلي `hb`.
- الحاوية خاصة (`public: false`) ومبنية مباشرة من `Dockerfile`، ويُولَّد توكن التحكم المحلي عشوائياً عند أول تشغيل ولا يُخزَّن في الصورة.

> النسخة القديمة (خادم MCP المستقل v1.1.0) باقية على الفرع `master`. هذه النسخة الجديدة على الفرع `daytona-mcp`.

---

## المعمارية

```text
Agent / OpenCode / Claude / Codex
        │
        │  Daytona MCP (execute_command / files / processes)
        ▼
┌─────────────────────────────────────────────────────┐
│ Daytona Private Sandbox (container)                 │
│  execute_command:  hb tool browser_navigate '{...}'    │
│        │                                            │
│        ▼  127.0.0.1:37421 (loopback + local token)  │
│  HunterBOSbrowser daemon (Node 22 + Playwright)     │
│        │                                            │
│        ▼                                            │
│  Chromium headless (12 نوع CAPTCHA + 45 أداة)       │
└─────────────────────────────────────────────────────┘
```

- **بدون سيرفر MCP:** لا نضيف Express/MCP transport ولا نفتح منفذًا عامًا.
- **Daytona MCP هو لوحة التحكم:** أدوات مثل `execute_command` و`file_upload` و`file_download` و`list_files` تدير الحاوية.
- **CLI `hb`:** واجهة بسيطة داخل الحاوية ترسل أوامر الأدوات إلى الـ daemon المحلي وتطبع JSON.
- **نفس أدوات v1:** 45 أداة متصفح (تنقّل، لقطات شاشة، استخراج بيانات، شبكة، CSP، جلسات) + `captcha_solve`.

---

## النشر على Daytona

### 1) المتطلبات

- Daytona CLI v0 مثبت (`daytona-v0`) أو استخدام REST API.
- مفتاح Daytona API يُصدَّر في البيئة:

```bash
export DAYTONA_API_KEY="dtn_..."
export DAYTONA_API_URL="https://app.daytona.io/api"
```

### 2) إنشاء Sandbox خاص مباشرة من Dockerfile

```bash
daytona-v0 create \
  -f ./Dockerfile \
  -c . \
  --name hunterbosbrowser \
  --auto-stop 0 \
  --auto-delete -1 \
  --cpu 2 --memory 4 --disk 8
```

- **لا تستخدم `--public`**: الحاوية تبقى خاصة.
- `--auto-stop 0` يمنع إيقاف الحاوية تلقائيًا أثناء الخمول، و`--auto-delete -1` يمنع حذفها.
- الصورة مبنية على `mcr.microsoft.com/playwright:v1.66.1-noble` (Node 22 + Chromium + مكتبات النظام) وتُنشئ مستخدمًا غير جذري `hb` وأمر `hb` في `/usr/local/bin/hb`.
- إن كان مفتاح API يملك صلاحية `write:snapshots` يمكن بدلاً من ذلك إنشاء Snapshot عبر `daytona-v0 snapshot create` ثم `daytona-v0 create --snapshot <name>`؛ المفتاح الحالي يملك `write:sandboxes` فقط لذلك المسار المباشر أعلاه هو المستخدم.
- **على Windows** شغّل أمر الإنشاء من WSL أو Linux/macOS (CLI الخاص بـ Windows v0 يرفع مسارات سيئة في سياق البناء؛ نجح الإنشاء من WSL).

### 3) التحقق والتشغيل

Daytona يستبدل `CMD` الخاص بالحاوية بأمر الإبقاء على قيد الحياة، لذلك **أمر `hb` يشغّل الـ daemon المحلي تلقائيًا عند أول استخدام** (detached) ثم يتصل به:

```bash
daytona-v0 exec <sandbox-id> -- hb health
```

بعد أول أمر يعمل الـ daemon في الخلفية على `127.0.0.1:37421` وتُكتب سجلاته في `/tmp/hunterbos-daemon.log`. إذا أُعيد تشغيل الـ Sandbox تُعاد العملية تلقائيًا عند أول أمر `hb` تالٍ.

مثال فحص الصحة:

```json
{
  "status": "ok",
  "app": "HunterBOSbrowser",
  "version": "2.0.0",
  "edition": "daytona-mcp",
  "runtime": "daytona-private-sandbox",
  "control": { "host": "127.0.0.1", "port": 37421, "loopbackOnly": true },
  "browser": { "ready": true, "activeSessions": 0 },
  "toolCount": 45
}
```

---

## التحكم عبر Daytona MCP

### إعداد MCP (محلي عبر Daytona CLI)

أضف خادم Daytona MCP في إعدادات العميل. لـ OpenCode:

```json
{
  "mcp": {
    "daytona": {
      "type": "local",
      "command": ["daytona-v0", "mcp", "start"],
      "environment": {
        "DAYTONA_API_KEY": "dtn_...",
        "DAYTONA_API_URL": "https://app.daytona.io/api"
      },
      "enabled": true
    }
  }
}
```

مثال عام (Claude/Cursor/Codex):

```json
{
  "mcpServers": {
    "daytona": {
      "command": "daytona-v0",
      "args": ["mcp", "start"],
      "env": {
        "DAYTONA_API_KEY": "dtn_...",
        "DAYTONA_API_URL": "https://app.daytona.io/api"
      }
    }
  }
}
```

بعد الاتصال استخدم أداة `execute_command` مع رقم الـ Sandbox:

```json
{
  "id": "<sandbox-id>",
  "command": "hb tool browser_navigate '{\"url\":\"https://github.com\",\"sessionId\":\"main\"}'"
}
```

مخطط `execute_command` في CLI المحلي `daytona-v0` 0.244.0 هو `{ "id": "...", "command": "..." }` (تم التحقق منه عبر `tools/list`). بعض الإصدارات أو الخوادم البعيدة قد تسمي الأداة `sandbox_exec` أو تغلف الحقول داخل `request`؛ استخدم دائمًا مخطط الأداة الذي يعرضه خادم Daytona MCP لديك.

### استخدام CLI `hb` داخل الحاوية

```bash
# فحص الحالة
hb health

# قائمة الأدوات
hb tools --names

# ملاحة وحفظ الجلسة
hb tool browser_navigate '{"url":"https://example.com","sessionId":"main"}'
# اختصار:
hb nav https://example.com main

# قراءة نص الصفحة من نفس الجلسة
hb tool browser_get_text '{"sessionId":"main"}'

# تنفيذ JavaScript
hb tool browser_evaluate '{"sessionId":"main","script":"document.title"}'

# التقاط لقطة شاشة (تُرجع base64)
hb tool browser_screenshot '{"url":"https://example.com","sessionId":"main","fullPage":false}'

# لصق وسائط من ملف أو stdin
hb tool browser_fill_form @args.json
echo '{"sessionId":"main","selector":"input[name=q]"}' | hb tool browser_hover -

# حل CAPTCHA
hb tool captcha_solve '{
  "type":"RecaptchaV3TaskProxyless",
  "websiteURL":"https://example.com",
  "websiteKey":"6Lc...",
  "pageAction":"homepage"
}'
```

- كل نتيجة تُطبع JSON مع `ok` / `isError`، ورمز الخروج يكون غير صفري عند فشل الأداة.
- `--raw` يطبع استجابة الـ daemon كاملة.
- الـ daemon يحتفظ بجلسات المتصفح (cookies/context) حسب `sessionId`، مع تنظيف الجلسات الخاملة تلقائيًا (`SESSION_TTL_SEC`) وحد أقصى (`MAX_SESSIONS`).

### إعداد بديل: Daytona Remote MCP

```json
{
  "mcpServers": {
    "daytona": {
      "type": "http",
      "url": "https://mcp.daytona.com/mcp?sandbox=<sandbox-id>",
      "headers": {
        "Authorization": "Bearer dtn_..."
      }
    }
  }
}
```

> ملاحظة: الخادم البعيد قد يتطلب مفتاح Project API أو OAuth حسب حسابك؛ إذا أعاد `401` استخدم خادم Daytona MCP المحلي (`daytona-v0 mcp start`) الموضح أعلاه.

---

## الأدوات المدعومة (45 أداة)

- **التنقل والصفحة:** `browser_navigate`, `browser_back`, `browser_forward`, `browser_reload`, `browser_wait_for_navigation`.
- **اللقطات والاستخراج:** `browser_screenshot`, `browser_get_html`, `browser_get_text`, `browser_extract_text`, `browser_extract_html`, `browser_extract_attribute`, `browser_scrape_links`, `browser_scrape_images`, `browser_scrape_tables`, `browser_scrape_list`, `browser_scrape_meta`, `browser_scrape_structured`.
- **التفاعل:** `browser_click`, `browser_type`, `browser_fill_form`, `browser_select`, `browser_hover`, `browser_scroll`, `browser_wait_for_selector`, `browser_wait_for_timeout`, `browser_press_key`, `browser_drag_and_drop`, `browser_interact`, `browser_evaluate`.
- **الكوكيز والجلسات:** `browser_get_cookies`, `browser_set_cookie`, `browser_clear_cookies`, `browser_get_page_info`.
- **الشبكة:** `browser_monitor_network`, `browser_get_requests`, `browser_get_responses`, `browser_intercept_request`.
- **إعداد البيئة:** `browser_set_viewport`, `browser_set_user_agent`, `browser_enable_geolocation`, `browser_set_timezone`.
- **CSP:** `browser_analyze_csp`, `browser_bypass_csp`, `browser_remove_csp`.
- **CAPTCHA:** `captcha_solve` (12 نوعًا: reCAPTCHA v2/v3/Enterprise، hCaptcha، Turnstile).

---

## متغيرات البيئة

| المتغير | الوصف | الافتراضي |
|---|---|---|
| `CONTROL_HOST` | عنوان استماع الـ daemon المحلي (يُفضّل أن يبقى loopback) | `127.0.0.1` |
| `CONTROL_PORT` | منفذ الـ daemon المحلي داخل الحاوية | `37421` |
| `CONTROL_TOKEN` | توكن صريح (اختياري) بدلاً من ملف التوكن | - |
| `CONTROL_TOKEN_FILE` | مسار ملف التوكن المحلي (يُنشأ تلقائيًا) | `<cwd>/.hunterbos/control-token` |
| `PREWARM_BROWSER` | تشغيل Chromium عند إقلاع الـ daemon | `true` |
| `BROWSER_HEADLESS` | تشغيل Chromium بدون واجهة | `true` |
| `BROWSER_TIMEOUT` | مهلة التنقل/التشغيل (ثانية) | `30` |
| `BROWSER_EXECUTABLE_PATH` | مسار Chromium مخصص (اختياري) | - |
| `CAPTCHA_RETRIES` | عدد محاولات حل CAPTCHA | `3` |
| `CAPTCHA_TIMEOUT` | مهلة حل CAPTCHA (ثانية) | `30` |
| `ALLOW_PRIVATE_NETWORKS` | السماح بالوصول إلى الشبكات الخاصة (SSRF) | `false` |
| `ALLOWED_HOSTS` | قائمة نطاقات مسموحة مفصولة بفواصل (اختياري) | - |
| `ROBOTS_POLICY` | سياسة robots.txt: `off` / `warn` / `enforce` | `warn` |
| `MAX_CONCURRENT_TASKS` | الحد الأقصى للمهام المتزامنة | `2` |
| `SESSION_TTL_SEC` | عمر جلسة المتصفح الخاملة (ثانية) | `900` |
| `MAX_SESSIONS` | الحد الأقصى لعدد الجلسات | `32` |
| `TASK_TTL_SEC` | عمر المهام غير المتزامنة (ثانية) | `600` |
| `LOG_LEVEL` | مستوى السجلات | `info` |
| `HB_DAEMON_LOG` | مسار سجل تشغيل الـ daemon التلقائي من `hb` | `/tmp/hunterbos-daemon.log` |

> **ملاحظة شبكة Daytona:** الحسابات في Tier 1/2 تقيّد الخروج عبر الجدار الناري إلى الخدمات الأساسية فقط (GitHub وnpm وPyPI ومزودي النماذج...). في هذا الوضع تفشل زيارة مواقع عامة مثل `example.com` بـ `ERR_CONNECTION_RESET`، بينما تعمل زيارة `https://github.com` بشكل طبيعي. لفتح الإنترنت الكامل للحاوية يلزم ترقية المؤسسة إلى Tier 3+ أو ضبط سياسة الشبكة على مستوى المؤسسة، أو تمرير `outboundProxyUrl` عند إنشاء الـ Sandbox.

---

## التشغيل المحلي (بدون Daytona)

```bash
npm ci
npx playwright install chromium   # إن لم يكن Chromium مثبتًا
npm run build

# نافذة 1: تشغيل الـ daemon المحلي
npm start

# نافذة 2: استخدام CLI
node dist/cli.js health
node dist/cli.js nav https://example.com main
node dist/cli.js tool browser_get_text '{"sessionId":"main"}'
```

أو عبر Docker محليًا:

```bash
docker build -t hunterbosbrowser:2.0.0 .
docker run -d --name hunterbosbrowser hunterbosbrowser:2.0.0
docker exec hunterbosbrowser hb health
docker exec hunterbosbrowser hb nav https://example.com main
```

لا يوجد `-p` أو منفذ منشور: التحكم يمر عبر `docker exec` أو Daytona MCP `execute_command` فقط.

---

## الأمان

- الحاوية خاصة افتراضيًا ولا تنشر أي منفذ.
- الـ daemon يستمع على `127.0.0.1` فقط، ويرفض الربط على عنوان غير loopback إلا عند `ALLOW_REMOTE_CONTROL=true` صراحةً.
- توكن محلي عشوائي 256-bit يُكتب بصلاحيات `0600` عند أول تشغيل.
- فحص SSRF لعناوين IPv4/IPv6 الخاصة وloopback وmetadata.
- لا تضع مفاتيح Daytona API أو غيرها داخل الـ Dockerfile أو الـ Snapshot؛ مرّر `DAYTONA_API_KEY` فقط إلى عميل MCP على جهازك الموثوق.
- استخدم HunterBOSbrowser وفق شروط المواقع التي تزورها وسياساتها؛ ميزة حل CAPTCHA مسؤولية المستخدم.

---

## البنية

```text
src/
  index.ts     # نقطة تشغيل daemon المحلي (loopback فقط)
  control.ts   # خادم HTTP محلي على 127.0.0.1 مع توكن
  cli.ts       # أمر hb للتحكم من Daytona MCP execute_command
  tools.ts     # 45 أداة متصفح + captcha_solve
  browser.ts   # إدارة Playwright/Chromium والجلسات
  security.ts  # SSRF + robots + rate limiter
  solvers/     # حلول CAPTCHA
Dockerfile     # صورة خاصة متعددة المراحل (Node 22 + Chromium)
```

## الترخيص

MIT License.
