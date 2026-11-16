# نظام إدارة التمويل والمصروفات والأرباح

موقع وقاعدة بيانات مستقلان بالكامل على **Cloudflare** (مجاني، ولا يتوقف عند عدم الاستخدام):
- **Cloudflare Worker** (`src/worker.js`): يخدم الواجهة، ويتولى تسجيل الدخول والصلاحيات والحسابات.
- **Cloudflare D1** (`hana-finance-db`): قاعدة البيانات (`schema.sql`).
- **الواجهة** (`public/`): عربية RTL، متوافقة مع الجوال والوضع الليلي.

الرابط: https://hana-finance.mhmdza34.workers.dev

## الحماية (على الخادم)
- المتصفح لا يصل لقاعدة البيانات مباشرة؛ كل الطلبات تمر عبر الـ Worker الذي يتحقق من الجلسة والصلاحية.
- كلمات المرور مشفّرة (PBKDF2-SHA256، 100,000 دورة)، والجلسة في كوكي `HttpOnly; Secure; SameSite=Strict`.
- قفل مؤقت (15 دقيقة) بعد 8 محاولات دخول خاطئة.
- `my_transactions` يعيد تفاصيل المستخدم نفسه فقط؛ `timeline` يعيد للجميع التاريخ والقيمة فقط بأسماء مجهولة («العميل 1»، «مصروف»).
- الإضافة والتعديل والحذف وتسجيل الدفع: للشريك على بياناته فقط. هناء للاطلاع فقط.

## قواعد الحساب
- صافي الربح = الإيرادات − المصروفات
- حصة هناء = صافي الربح × النسبة (افتراضياً 15%، وصفر عند الخسارة)
- المتبقي للشريك = صافي الربح − حصة هناء
- المتبقي المستحق لهناء = حصتها الإجمالية − مجموع ما تم تحويله

تغيير النسبة أو قاعدة الخسارة:
```bash
npx wrangler d1 execute hana-finance-db --remote --command "UPDATE settings SET share_rate = 0.20, zero_share_on_loss = 1 WHERE id = 1"
```

## التطوير والنشر
```bash
npm install
npx wrangler login          # مرة واحدة
npm run deploy              # نشر الموقع
```
تشغيل محلي: `npx wrangler d1 execute hana-finance-db --local --file=schema.sql` ثم `npm run dev`.

## إدارة المستخدمين
إنشاء مستخدم أو إعادة تعيين كلمة مروره:
```bash
node scripts/hash-user.mjs wedad 'NewPassword123' 'وداد' partner 2 > user.sql
npx wrangler d1 execute hana-finance-db --remote --file=user.sql && rm user.sql
```
ويمكن لكل مستخدم تغيير كلمة مروره من زر «كلمة المرور» داخل الموقع.
