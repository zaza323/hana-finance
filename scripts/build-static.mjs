// يضمّن ملفات الواجهة (public/) داخل الـ Worker كي لا يحتاج النشر رفع ملفات منفصلة
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'application/javascript; charset=utf-8', svg: 'image/svg+xml', txt: 'text/plain; charset=utf-8' };
const files = {};
for (const name of readdirSync('public')) {
  const ext = name.split('.').pop();
  if (!TYPES[ext]) continue;
  const body = readFileSync(`public/${name}`, 'utf8');
  files['/' + name] = { type: TYPES[ext], body, etag: '"' + createHash('sha1').update(body).digest('hex').slice(0, 16) + '"' };
}
writeFileSync('src/static-files.js', '// مُولَّد تلقائياً من scripts/build-static.mjs — لا تعدّله يدوياً\nexport default ' + JSON.stringify(files) + ';\n');
console.log('static files:', Object.keys(files).join(', '));
