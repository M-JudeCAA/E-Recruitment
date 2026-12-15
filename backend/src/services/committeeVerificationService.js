// Members with a UCAA address sign in with their Microsoft account instead
// of a code (methodFor) - which carries UCAA's own multi-factor sign-in -
// on Internal Careers, where the candidate app registration's sign-in page
// is (shortlistCommitteeController linkFor). Where Microsoft sign-in isn't
// set up (development) they get a code like everyone else.
//
// Two-step sign-in for shortlisting committee members (UAT, 3 Dec 2026:
// "for system security, a two factor authentication for the short listing
// panel members"). Their private link is the first step - something they
// were sent - and a one-time code emailed to the member's address is the
// second. A correct code opens the link in that browser for SESSION_HOURS.
//
// The verified session is an HttpOnly cookie whose path is the member's own
// link (/api/shortlist-panel/<token>), so the browser sends it with every
// call the page makes - documents opened in a frame or image too - and
// with nothing else. It is signed with JWT_SECRET and bound to the member
// and to their current link: a new link (HR's "New link") or removing the
// member ends it. No token goes into a URL or into browser storage.
//
// Codes: CODE_DIGITS digits, valid CODE_MINUTES (1), MAX_ATTEMPTS (3) wrong tries
// before a new one is needed, one at most every RESEND_SECONDS. Only an
// HMAC of the code is kept.
const crypto = require('crypto');
const entra = require('./entraAuthService');

const CODE_DIGITS = 6;
const CODE_MINUTES = 1;
const MAX_ATTEMPTS = 3;
const RESEND_SECONDS = 60;
const SESSION_HOURS = 12;
const COOKIE = 'committee_session';

// Interview panelists (8 Dec 2026) sign in the same way, on their own links
// (/api/interview-panel/<token>). The scope keeps the two apart: a code or
// session made for one is no use on the other, even for equal row ids.
const SCOPES = {
  committee: { path: '/api/shortlist-panel/' },
  interview: { path: '/api/interview-panel/' },
  stage: { path: '/api/stage-panel/' } // cut-off stage assessors (15 Dec 2026)
};
const pathOf = (scope) => (SCOPES[scope] || SCOPES.committee).path;

const secret = () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');
  return process.env.JWT_SECRET;
};
const hmac = (value) => crypto.createHmac('sha256', secret()).update(value).digest('base64url');
const linkHash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 24);

function newCode() {
  return String(crypto.randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, '0');
}

// The stored form of a code - tied to the member, so one member's code is
// no use on another's link.
const codeHash = (memberId, code, scope = 'committee') => hmac(`${scope}-code:${memberId}:${code}`);

function sameHash(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** { code, data } - data is what to save on the member. */
function issueCode(member, now = new Date(), scope = 'committee') {
  const code = newCode();
  return {
    code,
    data: { codeHash: codeHash(member.id, code, scope), codeExpiresAt: new Date(now.getTime() + CODE_MINUTES * 60000), codeAttempts: 0, codeSentAt: now }
  };
}

/** Seconds until another code may be sent (0 = now). */
function resendWait(member, now = new Date()) {
  if (!member.codeSentAt) return 0;
  return Math.max(0, Math.ceil((new Date(member.codeSentAt).getTime() + RESEND_SECONDS * 1000 - now.getTime()) / 1000));
}

/**
 * Checks a code the member typed. Returns { ok } or { ok: false, reason:
 * 'none' | 'expired' | 'locked' | 'wrong', attemptsLeft }.
 */
function checkCode(member, input, now = new Date(), scope = 'committee') {
  const code = String(input || '').replace(/\s+/g, '');
  if (!member.codeHash || !member.codeExpiresAt) return { ok: false, reason: 'none' };
  if (new Date(member.codeExpiresAt) <= now) return { ok: false, reason: 'expired' };
  if ((member.codeAttempts || 0) >= MAX_ATTEMPTS) return { ok: false, reason: 'locked' };
  if (!/^\d+$/.test(code) || !sameHash(codeHash(member.id, code, scope), member.codeHash)) {
    return { ok: false, reason: 'wrong', attemptsLeft: Math.max(0, MAX_ATTEMPTS - (member.codeAttempts || 0) - 1) };
  }
  return { ok: true };
}

// --- the session cookie ---

function sessionValue(member, now = new Date(), scope = 'committee') {
  const body = Buffer.from(JSON.stringify({ m: member.id, l: linkHash(member.token), e: now.getTime() + SESSION_HOURS * 3600000 })).toString('base64url');
  return `${body}.${hmac(`${scope}-session:${body}`)}`;
}

function readCookie(req, name = COOKIE) {
  const header = req.headers?.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim());
  }
  return null;
}

/** Whether the request carries a valid session for this member and link. */
function isVerified(req, member, now = new Date(), scope = 'committee') {
  const value = readCookie(req);
  if (!value) return false;
  const [body, sig] = value.split('.');
  if (!body || !sig || !sameHash(hmac(`${scope}-session:${body}`), sig)) return false;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return s.m === member.id && s.l === linkHash(member.token) && Number(s.e) > now.getTime();
  } catch {
    return false;
  }
}

const isHttps = (req) => req.secure || req.get?.('x-forwarded-proto') === 'https' || process.env.NODE_ENV === 'production';

function cookieOptions(req, member, maxAgeSeconds, scope = 'committee') {
  return [
    `Path=${pathOf(scope)}${encodeURIComponent(member.token)}`,
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
    ...(isHttps(req) ? ['Secure'] : [])
  ].join('; ');
}

function setSession(req, res, member, now = new Date(), scope = 'committee') {
  res.setHeader('Set-Cookie', `${COOKIE}=${sessionValue(member, now, scope)}; ${cookieOptions(req, member, SESSION_HOURS * 3600, scope)}`);
}

function clearSession(req, res, member, scope = 'committee') {
  res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieOptions(req, member, 0, scope)}`);
}

const isUcaaEmail = (email) => entra.internalDomains().includes(String(email || '').split('@')[1]?.toLowerCase());

/** 'microsoft' for a UCAA address (when Microsoft sign-in is set up), else 'code'. */
function methodFor(member) {
  return isUcaaEmail(member.email) && entra.isConfigured('candidate') ? 'microsoft' : 'code';
}

// "j***@caa.co.ug" - says where the code went without showing the address.
function maskEmail(email) {
  const [local, domain] = String(email || '').split('@');
  if (!domain) return '';
  return `${local.slice(0, 1)}${'*'.repeat(Math.max(3, local.length - 1))}@${domain}`;
}

module.exports = {
  CODE_DIGITS, CODE_MINUTES, MAX_ATTEMPTS, RESEND_SECONDS, SESSION_HOURS, COOKIE,
  issueCode, resendWait, checkCode, isVerified, setSession, clearSession, sessionValue, maskEmail, readCookie, methodFor, isUcaaEmail
};
