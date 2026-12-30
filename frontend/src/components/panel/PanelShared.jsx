import React, { useEffect, useState } from 'react';
import { Paperclip, PenLine, Printer, ShieldCheck } from 'lucide-react';
import client from '../../models/panelClient';
import { signInWithMicrosoft } from '../../models/entraAuth';
import PageHeader from '../PageHeader';
import Card from '../Card';
import Button from '../Button';
import Alert from '../Alert';
import Skeleton from '../Skeleton';
import DocumentLink from '../DocumentLink';
import VacancyAdvert from '../VacancyAdvert';
import { experienceTotal } from '../../utils/experienceYears';
import { orgLabel } from '../../utils/orgNames';
import { qualificationText, educationDetails, studyYears } from '../../utils/qualificationText';
import { SECONDARY_LEVELS, EXAM_SYSTEMS, systemOf, CERTIFICATION_STATUS_LABELS } from '../../utils/educationOptions';
import { profileProofs } from '../../utils/profileProofs';
import { documentPage, printDocument } from '../../utils/printDocument';
import { showDateTime } from '../../utils/dates';

// What the shortlisting committee's page (views/ShortlistPanelAccess.jsx)
// and the interview panel's page (views/InterviewPanelAccess.jsx) share: the
// two-step sign-in, the candidate's profile and the advert. apiBase is the
// link's own API path (/api/shortlist-panel/<token> or /api/interview-panel/<token>);
// title names the page on the sign-in screen.

const muted = { fontSize: 13, color: 'var(--color-text-muted)' };
const yearOf = (d) => (d ? new Date(d).getFullYear() : null);

export function Profile({ applicant }) {
  const c = applicant.candidate;
  const section = (title, items) => items.length > 0 && (
    <div style={{ marginBottom: 12 }}>
      <strong style={{ fontSize: 14 }}>{title}</strong>
      <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 13 }}>{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </div>
  );
  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>{c.fullName}</h3>
      <p style={muted}>{c.candidateType} applicant{c.location ? ` · ${c.location}` : ''}{c.flyingHours != null ? ` · ${c.flyingHours} flying hours` : ''}</p>
      {section('Education', (c.education || []).map((e) => `${qualificationText(e)} - ${educationDetails(e)}`))}
      {section(`Work experience${experienceTotal(c.workExperience) ? ` - ${experienceTotal(c.workExperience)}` : ''}`, (c.workExperience || []).map((w) => `${w.jobTitle}, ${w.employer} (${yearOf(w.startDate)} - ${w.endDate ? yearOf(w.endDate) : 'present'})`))}
      {section('Exam grades', [
        ...SECONDARY_LEVELS.filter((level) => systemOf(c, level) !== 'UNEB').map((level) => `${level === 'OLevel' ? 'O-Level' : 'A-Level'}: ${EXAM_SYSTEMS[level][systemOf(c, level)].label}`),
        ...(c.examGrades || []).map((g) => `${g.level === 'OLevel' ? 'O-Level' : 'A-Level'} ${g.subject}: ${g.grade}`)
      ])}
      {section('Other trainings', (c.trainings || []).map((t) => [`${t.name} - ${t.provider}`, studyYears(t), t.duration].filter(Boolean).join(', ')))}
      {section('Professional certifications', (c.certificates || []).map((x) => [`${x.name} - ${x.issuingOrganization}`, x.certificationNumber && `No. ${x.certificationNumber}`, x.status && CERTIFICATION_STATUS_LABELS[x.status]].filter(Boolean).join(', ')))}
      {section('Eligibility answers', (applicant.eligibilityAnswers || []).map((q) => `${q.text}: ${typeof q.answer === 'boolean' ? (q.answer ? 'Yes' : 'No') : q.answer}`))}
      {applicant.whyThisRole && (
        <div style={{ marginBottom: 12 }}>
          <strong style={{ fontSize: 14 }}>Why this role</strong>
          <p style={{ fontSize: 13, margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{applicant.whyThisRole}</p>
        </div>
      )}
      <strong style={{ fontSize: 14 }}>Documents</strong>
      <div style={{ display: 'grid', gap: 4, marginTop: 4 }}>
        {[...applicant.documents].sort((a, b) => (b.category === 'CV') - (a.category === 'CV')).map((d) => (
          <DocumentLink key={d.id} url={d.fileUrl} audience="committee" name={`${c.fullName} - ${d.label || d.originalName}`} style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
            <Paperclip size={13} /> {d.category === 'CV' ? `Their CV: ${d.originalName}` : `${{ Academic: 'Academic', Evidence: 'Evidence', Other: 'Other' }[d.category] || 'Other'}: ${d.label || d.originalName}`}
          </DocumentLink>
        ))}
        {applicant.coverLetterUrl && (
          <DocumentLink url={applicant.coverLetterUrl} audience="committee" name={`${c.fullName} - Cover letter`} style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
            <Paperclip size={13} /> Cover letter
          </DocumentLink>
        )}
        {/* The proof attached to profile entries (a testimonial, a certification under way). */}
        {profileProofs(c).map((p) => (
          <DocumentLink key={p.url} url={p.url} audience="committee" name={`${c.fullName} - ${p.name}`} style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
            <Paperclip size={13} /> {p.label}
          </DocumentLink>
        ))}
        {applicant.documents.length === 0 && !applicant.coverLetterUrl && profileProofs(c).length === 0 && <span style={muted}>No documents attached.</span>}
      </div>
    </Card>
  );
}

// The advert, beside the applicant while rating (UAT, 3 Dec 2026: compare
// the applicant with what was advertised). Loaded once, on first use.
export function AdvertPane({ advert, error }) {
  if (error) return <Alert type="error" message={error} />;
  if (!advert) return <Skeleton width="100%" height={240} radius={6} />;
  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>The advert</h3>
      <VacancyAdvert {...advert} hideTitle howToApply={<React.Fragment />}
        reportsToName={advert.reportsToPosition?.name}
        departmentLabel={orgLabel(advert.department, ', ') || null} />
    </Card>
  );
}

// The second step of a committee member's (or interview panelist's) sign-in (UAT, 3 Dec 2026): the
// link alone opens nothing until they enter a one-time code emailed to them.
// A correct code keeps this browser signed in for 12 hours (an HttpOnly
// cookie on the link's own path - backend committeeVerificationService.js).
export function CodeSignIn({ apiBase, title = 'Shortlisting committee', info, onSignedIn }) {
  const [sent, setSent] = useState(Boolean(info.codeSent));
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setError(''); setMessage(''); setBusy(true);
    try {
      const res = await client.post(`${apiBase}/code`);
      setSent(true); setCode('');
      setMessage(`${res.data.message} It works for ${res.data.minutes === 1 ? '1 minute' : `${res.data.minutes} minutes`}, so enter it straight away - if it hasn't arrived, check your junk folder, then send a new one.`);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not send the code');
      if (err.response?.data?.code === 'CODE_RECENTLY_SENT') setSent(true);
    } finally {
      setBusy(false);
    }
  };

  const check = async (e) => {
    e.preventDefault();
    setError(''); setMessage(''); setBusy(true);
    try {
      await client.post(`${apiBase}/verify`, { code: code.trim() });
      await onSignedIn();
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: 460, margin: '0 auto' }}>
      <PageHeader title={title} subtitle={info.vacancy?.jobRef ? `${info.vacancy.jobRef} ${info.vacancy.title}` : undefined} />
      <Card>
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}><ShieldCheck size={18} /> Confirm it's you</h3>
        <p style={{ fontSize: 14 }}>
          Hi {info.name}. To keep candidates' details safe, this page also needs a one-time code, which we email to <strong>{info.email}</strong>.
        </p>
        <Alert type="error" message={error} />
        <Alert type="success" message={message} />
        {sent ? (
          <form onSubmit={check}>
            <label htmlFor="committee-code" style={{ display: 'block', fontSize: 14, fontWeight: 600, marginBottom: 6 }}>Code from the email</label>
            <input id="committee-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} autoFocus
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', fontSize: 22, letterSpacing: 8, textAlign: 'center', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit' }} />
            <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
              <Button type="submit" disabled={code.length !== 6} loading={busy}>Open the page</Button>
              <Button type="button" variant="ghost" onClick={send} disabled={busy}>Send a new code</Button>
            </div>
          </form>
        ) : (
          <Button onClick={send} loading={busy} loadingText="Sending...">Email me a code</Button>
        )}
        <p style={{ ...muted, marginTop: 12 }}>You stay signed in on this browser for 12 hours. Don't share the code or your link.</p>
      </Card>
    </div>
  );
}

// A member with a UCAA address signs in with their Microsoft account (UCAA's
// own sign-in, with its multi-factor step) instead of an emailed code. It
// works on Internal Careers, where the sign-in page is registered - opened
// anywhere else, the page moves there.
export function MicrosoftSignIn({ apiBase, title = 'Shortlisting committee', info, onSignedIn }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const elsewhere = info.signInUrl && !info.signInUrl.startsWith(window.location.origin);
  useEffect(() => {
    if (elsewhere) window.location.replace(info.signInUrl);
  }, [elsewhere, info.signInUrl]);

  const signIn = async () => {
    setError(''); setBusy(true);
    try {
      const idToken = await signInWithMicrosoft('candidate');
      if (!idToken) return; // closed the window
      await client.post(`${apiBase}/entra`, { idToken });
      await onSignedIn();
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Microsoft sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: 460, margin: '0 auto' }}>
      <PageHeader title={title} subtitle={info.vacancy?.jobRef ? `${info.vacancy.jobRef} ${info.vacancy.title}` : undefined} />
      <Card>
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}><ShieldCheck size={18} /> Sign in with your UCAA account</h3>
        {elsewhere ? (
          <p style={{ fontSize: 14 }}>Taking you to UCAA sign-in...</p>
        ) : (
          <>
            <p style={{ fontSize: 14 }}>
              Hi {info.name}. To keep candidates' details safe, sign in with your UCAA Microsoft account - the one for <strong>{info.email}</strong>.
            </p>
            <Alert type="error" message={error} />
            <Button onClick={signIn} loading={busy} loadingText="Signing in...">Sign in with Microsoft</Button>
            <p style={{ ...muted, marginTop: 12 }}>You stay signed in on this browser for 12 hours.</p>
          </>
        )}
      </Card>
    </div>
  );
}

// Once the exercise has closed, a member's link opens only its report, for
// them to sign electronically (17 Dec 2026; backend reportSigningService):
// the report as frozen at the close, each signature shown beside the
// signer's name. They sign once; the Word copy HR keeps is never signed.
export function ReportSigning({ apiBase, title, ctx, onSigned, onSignOut }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const report = ctx.report;
  const heading = `${title} - ${ctx.vacancy?.jobRef ? `${ctx.vacancy.jobRef} ` : ''}${ctx.vacancy?.title || ''}`;
  const actions = onSignOut ? <Button variant="ghost" onClick={onSignOut}>Sign out</Button> : null;
  if (!report) {
    return (
      <>
        <PageHeader title={heading} actions={actions} />
        <Alert type="info" message="This exercise has closed. There is nothing for you to sign." />
      </>
    );
  }
  const sign = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await client.post(`${apiBase}/report/sign`, {});
      setMessage(res.data?.message || 'You have signed the report.');
      onSigned({ ...ctx, report: res.data.report });
    } catch (err) {
      setError(err.response?.data?.error || 'The report could not be signed - please try again');
    } finally {
      setBusy(false);
    }
  };
  const print = () => {
    if (!printDocument(report.title, report.html)) setError('Your browser blocked the print window - allow pop-ups for this site.');
  };
  const signed = Boolean(report.mySignedAt);
  return (
    <>
      <PageHeader title={heading}
        subtitle={`Hi ${ctx.name}. The exercise has closed. ${signed ? 'You have signed its report - thank you.' : 'Read the report below and sign it: your electronic signature goes beside your name.'}`}
        actions={actions} />
      <Card>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 14 }}>
            <strong>{report.title}</strong>
            <div style={muted}>
              Signed by {report.signedCount} of {report.signers.length}
              {signed ? ` · you signed on ${showDateTime(report.mySignedAt)}` : ''}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="secondary" onClick={print}><Printer size={14} /> Print or save as PDF</Button>
            {!signed && <Button onClick={sign} loading={busy} loadingText="Signing..."><PenLine size={14} /> Sign the report</Button>}
          </div>
        </div>
        {!signed && <p style={{ ...muted, marginBottom: 0 }}>By signing you confirm this report is a true record of the exercise. Your name, the date and how you signed in are recorded with it.</p>}
      </Card>
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      <iframe title="The report" sandbox="" srcDoc={documentPage(report.title, report.html, { printButton: false })}
        style={{ width: '100%', height: '75vh', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', background: '#fff', marginTop: 12 }} />
    </>
  );
}
