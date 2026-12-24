# HunterBOSbrowser

**خادم MCP للتحكم في المتصفح بدون رأس مع حل تلقائي مدمج لـ CAPTCHA (12 نوع)**

HunterBOSbrowser هو خادم MCP (Model Context Protocol) مكتوب بـ Node.js يستخدم Playwright للتحكم في متصفح Chromium بدون رأس (headless)، مع حل تلقائي مدمج لجميع أنواع CAPTCHA المدعومة من ohmycaptcha.

## المزايا

- ✅ **حل تلقائي لـ 12 نوع CAPTCHA:**
  - reCAPTCHA v3 (6 أنواع)
  - reCAPTCHA v2 (3 أنواع)
  - hCaptcha (1 نوع)
  - Cloudflare Turnstile (2 نوع)

- ✅ **تحكم كامل في المتصفح عبر MCP:**
  - التنقل إلى URLs
  - أخذ لقطات شاشة
  - استخراج المحتوى
  - حل CAPTCHA

- ✅ **محسّن لـ Render free tier:**
  - استخدام ذاكرة منخفض (512MB RAM)
  - بدء سريع
  - صورة Docker محسّنة

- ✅ **أمان مدمج:**
  - حماية SSRF
  - فحص robots.txt
  - تحديد معدل الطلبات
  - مصادقة Bearer token

## المتطلبات

- Node.js 20+
- npm 10+
- Docker (للنشر على Render)

## التثبيت المحلي

```bash
# استنساخ المستودع
git clone https://github.com/RaafetDev/HunterBOSbrowser.git
cd HunterBOSbrowser

# تثبيت الاعتمادات
npm install

# تثبيت متصفح Playwright
npx playwright install chromium

# نسخ ملف البيئة
cp .env.example .env

# تعديل .env وإضافة MCP_API_KEY
# MCP_API_KEY=your-secret-key-here

# البناء
npm run build

# التشغيل
npm start
```

## متغيرات البيئة

| المتغير | الوصف | الافتراضي |
|---------|-------|-----------|
| `PORT` | منفذ الخادم | `10000` |
| `HOST` | عنوان الاستماع | `0.0.0.0` |
| `MCP_API_KEY` | مفتاح المصادقة (مطلوب للنشر العام) | - |
| `BROWSER_HEADLESS` | تشغيل المتصفح بدون رأس | `true` |
| `BROWSER_TIMEOUT` | مهلة المتصفح (ثوانٍ) | `30` |
| `CAPTCHA_RETRIES` | عدد المحاولات لحل CAPTCHA | `3` |
| `CAPTCHA_TIMEOUT` | مهلة حل CAPTCHA (ثوانٍ) | `30` |
| `ALLOW_PRIVATE_NETWORKS` | السماح بالشبكات الخاصة | `false` |
| `ROBOTS_POLICY` | سياسة robots.txt (off/warn/enforce) | `warn` |
| `RATE_LIMIT_PER_MINUTE` | تحديد معدل الطلبات | `120` |

## النشر على Render

### الطريقة 1: استخدام Blueprint

1. ادفع المستودع إلى GitHub
2. في لوحة تحكم Render: **New → Blueprint**
3. اربط المستودع
4. أضف `MCP_API_KEY` في لوحة التحكم
5. انتظر حتى ينتهي البناء

### الطريقة 2: استخدام Render CLI

```bash
# تثبيت Render CLI
npm install -g render-cli

# تسجيل الدخول
render login

# نشر Blueprint
render blueprints apply render.yaml
```

### الطريقة 3: إنشاء خدمة يدوياً

1. في لوحة تحكم Render: **New → Web Service**
2. اربط مستودع GitHub
3. اختر **Docker** runtime
4. أضف متغيرات البيئة:
   - `MCP_API_KEY` (مطلوب)
   - `BROWSER_HEADLESS=true`
   - `BROWSER_TIMEOUT=30`
5. انقر **Deploy**

## استخدام MCP

### نقطة النهاية

- **MCP endpoint:** `https://<service>.onrender.com/mcp`
- **Health check:** `https://<service>.onrender.com/health`

### المصادقة

جميع الطلبات تتطلب مصادقة Bearer token:

```bash
curl -X POST https://<service>.onrender.com/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <MCP_API_KEY>" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list"
  }'
```

### الأدوات المتاحة

#### 1. `browser_navigate`

التنقل إلى URL واستخراج المحتوى:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "browser_navigate",
    "arguments": {
      "url": "https://example.com"
    }
  }
}
```

#### 2. `browser_screenshot`

أخذ لقطة شاشة:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "browser_screenshot",
    "arguments": {
      "url": "https://example.com",
      "fullPage": true
    }
  }
}
```

#### 3. `captcha_solve`

حل CAPTCHA (يدعم 12 نوع):

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "captcha_solve",
    "arguments": {
      "type": "RecaptchaV3TaskProxyless",
      "websiteURL": "https://example.com",
      "websiteKey": "6LcR_okUAAAAAPYrPe-HK_0RULO1aZM15ENyM-Mf",
      "pageAction": "homepage"
    }
  }
}
```

### أنواع CAPTCHA المدعومة

| النوع | الوصف |
|-------|-------|
| `RecaptchaV3TaskProxyless` | reCAPTCHA v3 عادي |
| `RecaptchaV3TaskProxylessM1` | reCAPTCHA v3 M1 |
| `RecaptchaV3TaskProxylessM1S7` | reCAPTCHA v3 M1 S7 |
| `RecaptchaV3TaskProxylessM1S9` | reCAPTCHA v3 M1 S9 |
| `RecaptchaV3EnterpriseTask` | reCAPTCHA v3 Enterprise |
| `RecaptchaV3EnterpriseTaskM1` | reCAPTCHA v3 Enterprise M1 |
| `NoCaptchaTaskProxyless` | reCAPTCHA v2 عادي |
| `RecaptchaV2TaskProxyless` | reCAPTCHA v2 proxyless |
| `RecaptchaV2EnterpriseTaskProxyless` | reCAPTCHA v2 Enterprise |
| `HCaptchaTaskProxyless` | hCaptcha |
| `TurnstileTaskProxyless` | Cloudflare Turnstile |
| `TurnstileTaskProxylessM1` | Cloudflare Turnstile M1 |

## إعداد عميل MCP

```json
{
  "mcpServers": {
    "hunterbosbrowser": {
      "type": "http",
      "url": "https://<service>.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_API_KEY>"
      }
    }
  }
}
```

## قيود Render free tier

- **الذاكرة:** 512MB RAM (كافي لتشغيل متصفح واحد)
- **CPU:** 0.1 CPU (بطيء لكن يعمل)
- **الخمول:** تنطفئ الخدمة بعد 15 دقيقة خمول
- **البدء البارد:** حوالي دقيقة واحدة
- **نظام الملفات:** مؤقت (ephemeral) - الحالة تُفقد عند إعادة التشغيل
- **ساعات مجانية:** 750 ساعة شهرياً

## الأمان والمسؤولية

⚠️ **تحذير مهم:**

- هذا المشروع مخصص لأغراض البحث والتعليم فقط
- أنت تتحمل المسؤولية الكاملة عن استخدامك
- يجب احترام شروط خدمة المواقع المستهدفة
- لا تستخدم هذا المشروع لانتهاك حقوق الآخرين

## الترخيص

MIT License - راجع ملف [LICENSE](LICENSE) للتفاصيل

## المساهمة

المساهمات مرحب بها! يرجى:

1. عمل Fork للمستودع
2. إنشاء فرع للميزة الجديدة
3.提交 التغييرات
4. فتح Pull Request

## الدعم

للدعم والاستفسارات:

- افتح Issue في GitHub
- راجع التوثيق في [ohmycaptcha](https://github.com/shenhao-stu/ohmycaptcha)

---

**ملاحظة:** هذا المشروع مبني على تقنيات ohmycaptcha ومخصص للاستخدام الشخصي والتعليمي.
