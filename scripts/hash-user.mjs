// يولّد أمر SQL لإنشاء مستخدم أو تغيير كلمة مروره (نفس خوارزمية الخادم: PBKDF2-SHA256، 100000 دورة)
// الاستخدام: node scripts/hash-user.mjs <username> <password> "<الاسم الظاهر>" <partner|investor> <sort_order>
import { webcrypto as crypto } from 'node:crypto';
const [username, password, display, role = 'partner', sort = '0'] = process.argv.slice(2);
if (!username || !password || !display) { console.error('usage: username password "display name" role sort'); process.exit(1); }
const hex = (b) => Buffer.from(b).toString('hex');
const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
console.log(`INSERT INTO users (id, username, display_name, role, sort_order, pw_salt, pw_hash) VALUES (${q(crypto.randomUUID())}, ${q(username)}, ${q(display)}, ${q(role)}, ${Number(sort)}, ${q(hex(salt))}, ${q(hex(bits))})
ON CONFLICT (username) DO UPDATE SET pw_salt = excluded.pw_salt, pw_hash = excluded.pw_hash, display_name = excluded.display_name, role = excluded.role, failed_logins = 0, locked_until = 0;`);
