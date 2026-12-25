# نواچت

## ساختار
    server.js          سرور، دیتابیس، ربات
    public/index.html  رابط کاربری
    test.js            تست خودکار (npm test)
    package.json

## متغیرهای محیطی Railway
| نام | الزامی | توضیح |
|---|---|---|
| TELEGRAM_BOT_TOKEN | بله | توکن از @BotFather |
| OWNER_TELEGRAM_ID | بله | آیدی عددی مالک |
| OWNER_PHONE | خیر | پیش‌فرض +2480975 |
| DATA_DIR | خیر | اگر Volume وصل باشد خودکار تشخیص داده می‌شود (مثلاً /data) |
| PORT | خیر | خود Railway تنظیم می‌کند |

## دیپلوی
1. فایل‌ها را در یک ریپوی گیت‌هاب بریزید و در Railway گزینه Deploy from GitHub را بزنید.
2. به سرویس یک Volume با مسیر /data وصل کنید (بدون آن داده‌ها با هر دیپلوی پاک می‌شوند).
3. متغیرها را وارد کنید و از Settings > Networking دامنه بسازید.
4. فقط یک نمونه (replica) اجرا کنید.
5. بلافاصله در ربات /start بزنید، کد را در کادر کد وارد کنید و پایین صفحه «ورود مالک» را بزنید.
   بعد از آن مالک با «ورود عادی» وارد می‌شود.

## ساخت ZIP
    zip -r nova-chat.zip . -x "node_modules/*" "data/*" ".env"

## اجرای محلی
متغیرها را در ترمینال تنظیم کنید، سپس: npm install && npm start
