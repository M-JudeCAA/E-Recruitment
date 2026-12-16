const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const prisma = require('../config/db');
const { escapeHtml, localDay } = require('../utils/interviewFormat');

// Reports signed electronically (17 Dec 2026). When a shortlisting exercise,
// an interview panel or a cut-off stage recorded by assessors closes, the
// report the system writes is frozen as it stands (ExerciseReport: html and
// its SHA-256) and every member is asked to sign it on their own link, after
// the link's two-step sign-in (ReportSignature: who, role, how they signed
// in, when). Signatures are collected alongside the work - nothing waits for
// them - and a reopened exercise's next close makes a new version to sign.
//
// HR sees the signed report (in the app, printed or saved as PDF by the
// browser) and a Word copy with the signature cells blank: that copy is
// edited and signed by hand outside the system, and the final report sent to
// EXCO is uploaded with EXCO's decision.
//
// The signature cells carry tokens ([[SIGN:key]], [[SIGNED:key]]) until the
// report is shown: signed(), unsigned() fill them in.

const KINDS = ['Shortlisting', 'Interview', 'Stage'];
const TZ = () => process.env.APP_TIMEZONE || 'Africa/Kampala';
const METHODS = { microsoft: 'Microsoft sign-in', code: 'a code emailed to them' };

const signToken = (key) => `[[SIGN:${key}]]`;
const dateToken = (key) => `[[SIGNED:${key}]]`;
const TOKEN_RE = /\[\[(SIGN|SIGNED):([a-z]+:\d+)\]\]/g;

const when = (d) => new Date(d).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ()
});

/** The signatures table for a report: one row per signer, cells to fill in. */
function signatureTable(signers) {
  return '<table><thead><tr><th>Name</th><th>Role</th><th>Signature</th><th>Date</th></tr></thead><tbody>'
    + signers.map((s) => `<tr><td>${escapeHtml(s.name)}</td><td>${escapeHtml(s.role)}</td><td>${signToken(s.key)}</td><td>${dateToken(s.key)}</td></tr>`).join('')
    + '</tbody></table>';
}

/** A report from before, or rendered live: no signatures, cells blank. */
function blankTokens(html) {
  return String(html).replace(TOKEN_RE, (_, kind) => (kind === 'SIGN' ? '&nbsp;<br><br>' : '&nbsp;'));
}

// A template HR edited without {{signatureTable}}: the signatures go at the end.
function withTable(report) {
  const signers = report.signers || [];
  if (!signers.length || signers.some((s) => report.html.includes(signToken(s.key)))) return report.html;
  return `${report.html}<p><strong>Signatures</strong></p>${signatureTable(signers)}`;
}

/** The report as signed so far - what the app shows and prints. */
function signed(report) {
  const by = new Map((report.signatures || []).map((s) => [s.signerKey, s]));
  const html = withTable(report).replace(TOKEN_RE, (_, kind, key) => {
    const s = by.get(key);
    if (kind === 'SIGNED') return s ? escapeHtml(when(s.signedAt)) : '&nbsp;';
    return s
      ? `<strong>Signed electronically</strong><br><small>by ${escapeHtml(s.name)}, after signing in with ${escapeHtml(METHODS[s.method] || s.method)}</small>`
      : '<em>Awaiting signature</em>';
  });
  return `${html}<p style="font-size:11px;color:#555">Signed electronically in UCAA e-Recruitment. The report was fixed on ${escapeHtml(when(report.frozenAt))}`
    + ` (version ${report.version}; SHA-256 ${report.hash}); each signature is to that text.</p>`;
}

/** The Word copy: the signature cells left blank, for signing by hand. */
function unsigned(report) {
  return blankTokens(withTable(report));
}

const LOGO = path.join(__dirname, '../../../frontend/public/brand/ucaa-logo.png');
let logoData;
function logoUri() {
  if (logoData === undefined) {
    try { logoData = `data:image/png;base64,${fs.readFileSync(LOGO).toString('base64')}`; } catch { logoData = null; }
  }
  return logoData;
}

/**
 * The Word (.docx) copy of a report's html. The letterhead's logo is
 * embedded from the site's own file; any other image is left out unless it is
 * already embedded, so making the file never fetches anything.
 */
async function docx(title, html) {
  const htmlToDocx = require('html-to-docx');
  // Styles and scripts (the letterhead's print rules) would come through as
  // text in Word - the document's own formatting does the job there.
  const body = String(html).replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, '').replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /src="([^"]*)"/i.exec(tag)?.[1] || '';
    if (src === '/brand/ucaa-logo.png') return logoUri() ? tag.replace(src, logoUri()) : '';
    return /^data:image\/(png|jpe?g|gif);base64,/i.test(src) ? tag : '';
  });
  const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>${body}</body></html>`;
  return htmlToDocx(page, null, { title, creator: 'UCAA e-Recruitment', font: 'Arial', fontSize: 22, table: { row: { cantSplit: true } } });
}

const include = { signatures: { orderBy: { signedAt: 'asc' } } };

/** The report to sign for an exercise now (the latest version), or null. */
function current(kind, sourceId) {
  return prisma.exerciseReport.findFirst({ where: { kind, sourceId: Number(sourceId), supersededAt: null }, orderBy: { version: 'desc' }, include });
}

/**
 * Freeze the report of an exercise that has just closed: a new version
 * (earlier ones superseded). `doc` is { title, html, signers } from
 * documentService. Returns the report.
 */
async function freeze({ kind, sourceId, vacancyId, doc }) {
  if (!KINDS.includes(kind)) throw new Error(`Unknown report kind ${kind}`);
  const hash = crypto.createHash('sha256').update(doc.html).digest('hex');
  return prisma.$transaction(async (tx) => {
    const last = await tx.exerciseReport.findFirst({ where: { kind, sourceId }, orderBy: { version: 'desc' }, select: { version: true } });
    await tx.exerciseReport.updateMany({ where: { kind, sourceId, supersededAt: null }, data: { supersededAt: new Date() } });
    return tx.exerciseReport.create({
      data: {
        vacancyId, kind, sourceId, version: (last?.version || 0) + 1, title: String(doc.title).slice(0, 190), html: doc.html, hash,
        signers: (doc.signers || []).map(({ key, name, role }) => ({ key, name, role }))
      },
      include
    });
  });
}

/** Each signer with when they signed (null until they do). */
function status(report) {
  const by = new Map((report.signatures || []).map((s) => [s.signerKey, s]));
  const signers = (report.signers || []).map((s) => {
    const sig = by.get(s.key);
    return { ...s, signedAt: sig?.signedAt || null, method: sig?.method || null };
  });
  return {
    id: report.id, version: report.version, frozenAt: report.frozenAt, hash: report.hash, title: report.title,
    signers, signedCount: signers.filter((s) => s.signedAt).length, complete: signers.every((s) => s.signedAt)
  };
}

const signerOf = (report, key) => (report?.signers || []).find((s) => s.key === key) || null;

/**
 * Record `key`'s signature on the report. Signing twice is harmless (the
 * first stands). Returns { signature, already }.
 */
async function sign(report, key, { method, ipAddress }) {
  const signer = signerOf(report, key);
  if (!signer) return null;
  const existing = (report.signatures || []).find((s) => s.signerKey === key);
  if (existing) return { signature: existing, already: true };
  try {
    const signature = await prisma.reportSignature.create({
      data: { reportId: report.id, signerKey: key, name: signer.name, role: signer.role, method, ipAddress: ipAddress ? String(ipAddress).slice(0, 64) : null }
    });
    return { signature, already: false };
  } catch (err) {
    if (err.code === 'P2002') return { signature: await prisma.reportSignature.findFirst({ where: { reportId: report.id, signerKey: key } }), already: true };
    throw err;
  }
}

/** What a member's link says about the report: shown to signers only. */
function forSigner(report, key) {
  if (!report || !signerOf(report, key)) return null;
  const mine = (report.signatures || []).find((s) => s.signerKey === key);
  return { ...status(report), mySignedAt: mine?.signedAt || null, html: signed(report) };
}

/**
 * The daily reminder (scripts/sendSignatureReminders.js) claims a report for
 * the day before emailing its signers, so each is reminded once a day.
 */
async function claimReminder(report, now) {
  const today = localDay(now);
  if (report.remindedOn === today || localDay(report.frozenAt) === today) return false;
  const claimed = await prisma.exerciseReport.updateMany({ where: { id: report.id, remindedOn: report.remindedOn }, data: { remindedOn: today } });
  return claimed.count === 1;
}

module.exports = {
  KINDS, METHODS, signatureTable, blankTokens, signed, unsigned, docx, current, freeze, status, sign, signerOf, forSigner, claimReminder
};

/** The lead of the email asking a member to sign (or reminding them). */
function signRequest(body, job, { reminder = false } = {}) {
  return reminder
    ? `<p>A reminder: the report of the ${body} for ${job} is waiting for your signature. Please open your link, read the report and press Sign.</p>`
    : `<p>The ${body} for ${job} has closed, and its report is ready. Please open your link, read the report and sign it electronically - press Sign once you have read it. Every member signs; HR can see who has.</p>`;
}

/**
 * After an exercise closes: freeze its report and email each signer their
 * request. `make` gives the report (documentService), `people` maps a signer
 * key to the member, `email(member)` sends the request. Never throws - the
 * close stands; HR's view makes the report from the record if this failed.
 */
async function afterClose({ kind, sourceId, vacancyId, make, people, email }) {
  try {
    const doc = await make();
    if (!doc.signers?.length) return null;
    const report = await freeze({ kind, sourceId, vacancyId, doc });
    for (const s of report.signers) {
      const person = people.get(s.key);
      if (person) await Promise.resolve(email(person)).catch((err) => console.error(`Signature request to ${s.key} failed:`, err.message));
    }
    return report;
  } catch (err) {
    console.error(`Could not prepare the ${kind} report ${sourceId} for signing:`, err.message);
    return null;
  }
}

module.exports.signRequest = signRequest;
module.exports.afterClose = afterClose;

// --- the members' links (shortlist-panel, interview-panel, stage-panel) ---
// Once the exercise has closed, a member's link opens only the report, and
// only for those who sign it; it stays open for that (the access end date,
// for the work itself, doesn't apply).

/** Whether a member's link opens on a closed exercise: the report, or null. */
async function openForSigning(kind, sourceId, key) {
  const report = await current(kind, sourceId);
  return report && signerOf(report, key) ? report : null;
}

/** What the link shows once the exercise has closed. */
function closedView({ name, vacancy, report, key }) {
  return { signingOnly: true, name, vacancy: { jobRef: vacancy?.jobRef || null, title: vacancy?.title || null }, report: forSigner(report, key) };
}

const REPORT_WORDS = { Shortlisting: 'Shortlisting report', Interview: 'Interview report', Stage: 'Cut-off stage report' };

/** POST /:token/report/sign - the member signs; audited on the vacancy. */
async function signOnLink(req, res, { report, key, name, method }) {
  const out = await sign(report, key, { method, ipAddress: req.ip });
  if (!out) return res.status(403).json({ error: 'You are not asked to sign this report' });
  if (!out.already) {
    await prisma.auditLog.create({
      data: {
        entityType: 'Vacancy', entityId: report.vacancyId, action: `${REPORT_WORDS[report.kind]} signed by ${name}`,
        payload: { reportId: report.id, version: report.version, hash: report.hash, method }
      }
    });
  }
  const fresh = await current(report.kind, report.sourceId);
  res.json({ message: out.already ? 'You had already signed the report.' : 'Thank you - you have signed the report.', report: forSigner(fresh, key) });
}

module.exports.openForSigning = openForSigning;
module.exports.closedView = closedView;
module.exports.signOnLink = signOnLink;
