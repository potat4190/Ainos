// Password rules, after NIST SP 800-63B: length counts, composition rules
// don't, and a password from a list of the most common ones is refused, as is
// one made of the username or a run of one character. Listeners keep the 8 to
// 200 characters they always had (validateCredentials in server/auth.js).
// Catalog admins (ADMIN_USER_IDS), whose admin mode can show and change what
// every listener sees, need 15 or more: a new password shorter than that is
// refused, and admin mode (server/admin.js) won't turn on with one.
import { HttpError } from './http.js';

export const ADMIN_MIN_LENGTH = 15;

// The most common passwords of 8 characters or more (shorter ones are refused
// anyway), from public breach lists, and the obvious ones for a worship app.
const COMMON = new Set(`
password password1 password12 password123 password1234 passw0rd p@ssw0rd p@ssword pa55word passwort
12345678 123456789 1234567890 0123456789 12341234 11111111 00000000 22222222 55555555 66666666 77777777 88888888 99999999
87654321 98765432 123123123 147258369 159753258 741852963 123qweasd 1q2w3e4r 1q2w3e4r5t 1qaz2wsx 1qazxsw2 q1w2e3r4 q1w2e3r4t5
qwertyui qwertyuiop qwerty12 qwerty123 qwerty1234 asdfghjk asdfghjkl zxcvbnm1 zxcvbnm123 abcd1234 abc12345 abcdefgh a1b2c3d4
iloveyou iloveyou1 iloveyou2 sunshine sunshine1 princess princess1 football football1 baseball baseball1 basketball
welcome1 welcome123 letmein1 letmein123 trustno1 superman batman123 starwars whatever computer internet
michelle jennifer jessica1 charlie1 jordan23 liverpool chelsea1 arsenal1 manchester
dragon12 monkey12 master12 shadow12 freedom1 football123 summer2024 summer2025 winter2025 spring2025 autumn2025
admin123 admin1234 administrator changeme changeme1 default1 secret123 letmein! password!
jesus123 jesuschrist jesuslovesme jesusislord jesussaves hallelujah halleluja praisethelord praisegod godisgood
godislove blessed1 blessing faithful christian worship1 worship123 amazinggrace gloryglory holyspirit
ainos123 ainosadmin ainos-admin ainospassword
`.trim().split(/\s+/));

const lower = (s) => String(s).toLowerCase();

/**
 * What is wrong with a new password, or null.
 * → { code, message } — code is common_password, password_has_username or
 *   weak_admin_password (an admin's shorter than ADMIN_MIN_LENGTH).
 */
export function passwordProblem(password, { username = '', admin = false } = {}) {
  const p = lower(password);
  if (COMMON.has(p) || COMMON.has(p.replace(/[\d!@#$%^&*._-]+$/, '')) || /^(.)\1+$/.test(p)) {
    return { code: 'common_password', message: 'That password is too common. Choose a longer, less usual one.' };
  }
  const name = lower(username).trim();
  if (name.length >= 3 && p.includes(name)) {
    return { code: 'password_has_username', message: 'Your password can’t contain your username.' };
  }
  if (admin && [...String(password)].length < ADMIN_MIN_LENGTH) {
    return { code: 'weak_admin_password', message: `Catalog admins need a password of at least ${ADMIN_MIN_LENGTH} characters.` };
  }
  return null;
}

/** Throws 400 with the problem's code when a new password breaks the rules. */
export function assertGoodPassword(password, opts) {
  const problem = passwordProblem(password, opts);
  if (problem) throw new HttpError(400, problem.message, problem.code);
}
