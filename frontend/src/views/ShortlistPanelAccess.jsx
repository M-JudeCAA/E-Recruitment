import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, CheckCircle2, Circle, Paperclip, Crown, Gavel, Search, FileText, ShieldCheck, LogOut } from 'lucide-react';
import client, { COMMITTEE_SIGN_IN_EVENT } from '../models/panelClient';
import { signInWithMicrosoft } from '../models/entraAuth';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import Alert from '../components/Alert';
import TextArea from '../components/TextArea';
import Skeleton from '../components/Skeleton';
import StatusBadge from '../components/StatusBadge';
import { useConfirm } from '../components/ConfirmDialog';
import { essentialOptions, desirableLabels, desirableValues, ratingLabel, formatPoints, BAND_LABELS, CONSENSUS_LABELS, ESSENTIAL_LABELS } from '../utils/shortlistCommittee';
import DocumentLink from '../components/DocumentLink';
import Pagination, { usePagination } from '../components/Pagination';
import { Chips } from '../components/workspace/ui';
import { experienceTotal } from '../utils/experienceYears';
import VacancyAdvert from '../components/VacancyAdvert';
import { orgLabel } from '../utils/orgNames';

// Public page - a shortlisting committee member's private link (no account;
// committee members are never HR staff). They rate each applicant assigned
// to them on the vacancy's criteria - essential ones Met / Not met (sharing
// 70 points), desirable ones 0-5 (sharing 30) - blind to the rest of the
// committee, and can change any rating until they submit. At moderation
// (the joint review) every member sees everyone's scores and the disputed
// items, may change their own vote on a disputed item with a reason, and the
// chair rules on what is still split. Exercises closed before 3 Dec 2026
// were scored Met / Partly met / Not met and 1-5. A large pool means
// hundreds of applicants per member, so the list is searched, filtered and
// paged; prev/next walk the list as it was filtered when the applicant was
// opened. See backend shortlistPanelController.js.

const muted = { fontSize: 13, color: 'var(--color-text-muted)' };
const choice = (active) => ({
  padding: '6px 12px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600,
  border: `1px solid ${active ? 'var(--color-primary)' : 'var(--color-border)'}`,
  background: active ? 'var(--color-primary)' : 'var(--color-bg)', color: active ? '#fff' : 'var(--color-text)'
});

const yearOf = (d) => (d ? new Date(d).getFullYear() : null);

const FILTERS = {
  all: () => true,
  todo: (a) => !a.complete,
  done: (a) => a.complete && !a.conflict,
  conflict: (a) => a.conflict,
  calibration: (a) => a.calibration
};

function Profile({ applicant }) {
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
      {section('Education', (c.education || []).map((e) => `${e.qualificationLevel || e.qualificationLevelText || ''} in ${e.fieldOfStudy} - ${e.institution}${e.yearCompleted ? ` (${e.yearCompleted})` : ''}${e.cgpa ? `, CGPA ${e.cgpa}` : ''}`))}
      {section(`Work experience${experienceTotal(c.workExperience) ? ` - ${experienceTotal(c.workExperience)}` : ''}`, (c.workExperience || []).map((w) => `${w.jobTitle}, ${w.employer} (${yearOf(w.startDate)} - ${w.endDate ? yearOf(w.endDate) : 'present'})`))}
      {section('Exam grades', (c.examGrades || []).map((g) => `${g.level === 'OLevel' ? 'O-Level' : 'A-Level'} ${g.subject}: ${g.grade}`))}
      {section('Certificates and licences', (c.certificates || []).map((x) => `${x.name} - ${x.issuingOrganization}`))}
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
        {applicant.documents.length === 0 && !applicant.coverLetterUrl && <span style={muted}>No documents attached.</span>}
      </div>
    </Card>
  );
}

function RatingSheet({ token, applicant, points, onSaved, onNext }) {
  const scoring = applicant.scoring || 2;
  const confirm = useConfirm();
  const [values, setValues] = useState(applicant.ratings);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [standingDown, setStandingDown] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => { setValues(applicant.ratings); setError(''); setStandingDown(false); }, [applicant]);

  const set = (id, patch) => setValues({ ...values, [id]: { ...values[id], ...patch } });

  const save = async (andNext) => {
    setError(''); setSaving(true);
    try {
      const ratings = applicant.criteria.filter((c) => values[c.id]?.value != null)
        .map((c) => ({ criterionId: c.id, value: values[c.id].value, comment: values[c.id].comment || '' }));
      await client.put(`/api/shortlist-panel/${token}/applicants/${applicant.applicationId}/ratings`, { ratings });
      await onSaved();
      if (andNext) onNext();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save your ratings');
    } finally {
      setSaving(false);
    }
  };

  const standDown = async () => {
    if (!(await confirm('Stand down for this applicant? Any ratings you gave them are cleared.', { title: 'Conflict of interest', confirmLabel: 'Stand down', danger: true }))) return;
    setError(''); setSaving(true);
    try {
      await client.post(`/api/shortlist-panel/${token}/applicants/${applicant.applicationId}/conflict`, { reason });
      await onSaved();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not record that');
    } finally {
      setSaving(false);
    }
  };

  if (applicant.conflict) {
    return <Card><Alert type="info" message={`You stood down for this applicant: ${applicant.conflict.reason}`} /></Card>;
  }

  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Your ratings</h3>
      <Alert type="error" message={error} />
      {applicant.criteria.map((c) => {
        const v = values[c.id] || {};
        return (
          <fieldset key={c.id} disabled={!applicant.editable} style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', margin: '0 0 10px' }}>
            <legend style={{ fontSize: 14, fontWeight: 600, padding: '0 4px' }}>
              {c.label} <span style={{ ...muted, fontWeight: 400 }}>· {c.kind}{points?.[c.id] != null ? ` · ${formatPoints(points[c.id])} points` : ''}</span>
            </legend>
            {c.reference && (
              <div style={{ ...muted, marginBottom: 6 }}>
                {c.reference.source}: {c.reference.detail}{c.reference.met === false ? ' (flagged)' : ''}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {c.kind === 'Essential'
                ? essentialOptions(scoring).map((o) => (
                  <button key={o.value} type="button" aria-pressed={v.value === o.value} style={choice(v.value === o.value)} onClick={() => set(c.id, { value: o.value })}>{o.label}</button>
                ))
                : desirableValues(scoring).map((n) => (
                  <button key={n} type="button" aria-pressed={v.value === n} aria-label={`${n} - ${desirableLabels(scoring)[n]}`} title={desirableLabels(scoring)[n]}
                    style={choice(v.value === n)} onClick={() => set(c.id, { value: n })}>{n}</button>
                ))}
            </div>
            {c.kind === 'Desirable' && (
              <div style={{ ...muted, marginTop: 4 }}>
                {v.value != null ? `${v.value} - ${desirableLabels(scoring)[v.value]}. ` : ''}
                {scoring === 1 ? '1 poor to 5 outstanding.' : '0 = not held, 1 very weak to 5 excellent.'}
              </div>
            )}
            <input aria-label={`Comment on ${c.label}`} placeholder={c.kind === 'Essential' && v.value === 0 ? 'Why is it not met? (required)' : 'Comment (optional)'}
              value={v.comment || ''} onChange={(e) => set(c.id, { comment: e.target.value })}
              style={{ marginTop: 8, width: '100%', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit', fontSize: 13, boxSizing: 'border-box' }} />
          </fieldset>
        );
      })}
      {applicant.editable && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="secondary" onClick={() => save(false)} loading={saving}>Save</Button>
            <Button onClick={() => save(true)} loading={saving}>Save and next <ChevronRight size={14} /></Button>
            <Button variant="ghost" onClick={() => setStandingDown(!standingDown)}>I have a conflict of interest</Button>
          </div>
          {standingDown && (
            <div style={{ marginTop: 12 }}>
              <TextArea label="Why you should not rate this applicant" required value={reason} onChange={(e) => setReason(e.target.value)} />
              <Button variant="danger" onClick={standDown} disabled={reason.trim().length < 3} loading={saving}>Stand down</Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// One disputed item, as a member sees it at the joint review: every
// member's vote, the changes made so far, and - for a member whose vote
// counts - changing their own vote with a reason (scoring 2).
function ReviseVote({ token, d, item, onChanged }) {
  const [value, setValue] = useState(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const other = item.myVote === 2 ? 0 : 2;
  const save = async () => {
    setError(''); setSaving(true);
    try {
      await client.put(`/api/shortlist-panel/${token}/applicants/${d.applicationId}/revise`, { criterionId: item.criterionId, value, reason });
      setOpen(false); setReason(''); setValue(null);
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not change your vote');
    } finally {
      setSaving(false);
    }
  };
  if (!open) {
    return (
      <p style={{ fontSize: 13, margin: '6px 0' }}>
        Your vote: <strong>{ESSENTIAL_LABELS[item.myVote] || 'none'}</strong>{' '}
        <Button variant="ghost" style={{ padding: '2px 10px', fontSize: 13 }} onClick={() => { setOpen(true); setValue(other); }}>Change my vote</Button>
      </p>
    );
  }
  return (
    <div style={{ margin: '8px 0', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)' }}>
      <Alert type="error" message={error} />
      <div style={{ display: 'flex', gap: 6, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13 }}>Change my vote to</span>
        {[[2, 'Met'], [0, 'Not met']].filter(([v]) => v !== item.myVote).map(([v, label]) => (
          <button key={v} type="button" aria-pressed={value === v} style={choice(value === v)} onClick={() => setValue(v)}>{label}</button>
        ))}
      </div>
      <TextArea label="Why you are changing your vote (kept with the change)" required value={reason} onChange={(e) => setReason(e.target.value)} />
      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={save} disabled={value == null || reason.trim().length < 10} loading={saving}>Change my vote</Button>
        <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
      </div>
    </div>
  );
}

function Disputes({ token, disputes, onChanged }) {
  const [drafts, setDrafts] = useState({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(null);
  const key = (d, i) => `${d.applicationId}|${i.criterionId}`;

  const rule = async (d, item) => {
    const draft = drafts[key(d, item)] || {};
    setError(''); setSaving(key(d, item));
    try {
      await client.put(`/api/shortlist-panel/${token}/decisions`, {
        applicationId: d.applicationId, criterionId: item.criterionId, outcome: draft.outcome, reason: draft.reason
      });
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not record the ruling');
    } finally {
      setSaving(null);
    }
  };

  if (disputes.length === 0) return <Alert type="success" message="Nothing is in dispute - HR can close the exercise." />;
  const canRuleAny = disputes.some((d) => d.canRule);
  const canReviseAny = disputes.some((d) => d.items.some((i) => i.canRevise));
  return (
    <>
      <p style={muted}>
        The committee didn't all agree on these essential criteria. Each member's vote is shown.
        {canReviseAny && ' After discussing them you can change your own vote, giving your reason - every change is kept. An item is settled once every vote is the same.'}
        {canRuleAny ? ' Record the committee\'s ruling on whatever is still split, with the reason - the ranking updates as you go.' : ' The chair rules on whatever is still split.'}
        {' '}HR closes the exercise once nothing is left.
      </p>
      <Alert type="error" message={error} />
      {disputes.map((d) => (
        <Card key={d.applicationId}>
          <h3 style={{ marginTop: 0 }}>{d.candidateName}</h3>
          {!d.canRule && d.role === 'chair' && (
            <Alert type="info" message={d.actingChair
              ? `You stood down from this applicant, so ${d.actingChair} is ruling on it in your place.`
              : 'You stood down from this applicant - HR will name an acting chair to rule on it.'} />
          )}
          {d.canRule && d.chairConflicted && <Alert type="info" message="The chair stood down from this applicant - HR has asked you to rule in their place." />}
          {d.items.map((item) => {
            const draft = drafts[key(d, item)] || {};
            const criterion = { kind: 'Essential' };
            const settled = item.decision || item.agreed;
            return (
              <div key={item.criterionId} style={{ borderTop: '1px solid var(--color-border)', paddingTop: 10, marginTop: 10 }}>
                <strong>{item.label}</strong>
                <ul style={{ fontSize: 13, paddingLeft: 18 }}>
                  {item.ratings.map((r) => <li key={r.name}>{r.name}: {ratingLabel(criterion, r.value)}{r.comment ? ` - "${r.comment}"` : ''}</li>)}
                </ul>
                {(item.history || []).length > 0 && (
                  <div style={{ ...muted, marginBottom: 6 }}>
                    {item.history.map((h) => (
                      <div key={`${h.name}-${h.at}`}>
                        {h.name} changed their vote: {ratingLabel(criterion, h.from)} to {ratingLabel(criterion, h.to)} - "{h.reason}" ({new Date(h.at).toLocaleString()})
                      </div>
                    ))}
                  </div>
                )}
                {item.decision ? (
                  <p style={{ fontSize: 13 }}>
                    <StatusBadge status={item.decision.outcome === 'Met' ? 'Passed' : 'NotQualified'} label={item.decision.outcome === 'Met' ? 'Ruled met' : 'Ruled not met'} />
                    {' '}{item.decision.reason} <span style={muted}>- {item.decision.by}</span>
                  </p>
                ) : item.agreed ? (
                  <p style={{ fontSize: 13 }}>
                    <StatusBadge status={item.agreed === 'Met' ? 'Passed' : 'NotQualified'} label={item.agreed === 'Met' ? 'Agreed met at the review' : 'Agreed not met at the review'} />
                  </p>
                ) : null}
                {!settled && item.canRevise && <ReviseVote token={token} d={d} item={item} onChanged={onChanged} />}
                {!settled && d.canRule && (
                  <>
                    <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                      {[['Met', 'Met'], ['NotMet', 'Not met']].map(([value, label]) => (
                        <button key={value} type="button" aria-pressed={draft.outcome === value} style={choice(draft.outcome === value)}
                          onClick={() => setDrafts({ ...drafts, [key(d, item)]: { ...draft, outcome: value } })}>{label}</button>
                      ))}
                    </div>
                    <TextArea label="The committee's reason" required value={draft.reason || ''}
                      onChange={(e) => setDrafts({ ...drafts, [key(d, item)]: { ...draft, reason: e.target.value } })} />
                    <Button onClick={() => rule(d, item)} disabled={!draft.outcome || (draft.reason || '').trim().length < 3} loading={saving === key(d, item)}>
                      <Gavel size={14} /> Record ruling
                    </Button>
                  </>
                )}
              </div>
            );
          })}
        </Card>
      ))}
    </>
  );
}

// Every member's scores, from the joint review on (scoring 2): each
// applicant's result and every member's rating on every criterion.
function CommitteeScores({ token, scoring }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  useEffect(() => {
    client.get(`/api/shortlist-panel/${token}/scores`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err.response?.data?.error || 'Could not load the committee\'s scores'));
  }, [token]);
  const pager = usePagination(data?.applicants || []);
  if (error) return <Alert type="error" message={error} />;
  if (!data) return <Skeleton width="100%" height={200} radius={6} />;
  const cell = { padding: '8px 10px', fontVariantNumeric: 'tabular-nums' };
  return (
    <Card style={{ padding: 0, overflowX: 'auto' }}>
      <p style={{ ...muted, margin: 0, padding: '10px 12px' }}>
        Every member's ratings, now that rating has closed. {data.passMark ? `Pass mark ${data.passMark}. ` : ''}
        A disputed essential criterion earns nothing until it is settled.
      </p>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
        <thead>
          <tr style={{ background: 'var(--color-bg-subtle)', textAlign: 'left' }}>
            {['Rank', 'Applicant', 'Result', 'Essential /70', 'Desirable /30', 'Score', ''].map((h) => <th key={h} style={{ padding: '8px 10px', fontWeight: 600 }}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {pager.pageRows.map((a) => (
            <React.Fragment key={a.applicationId}>
              <tr style={{ borderTop: '1px solid var(--color-border)' }}>
                <td style={cell}>{a.band === 'Passed' ? a.rank : '—'}</td>
                <td style={{ padding: '8px 10px' }}>{a.candidateName}</td>
                <td style={{ padding: '8px 10px' }}>
                  <StatusBadge status={a.band} label={BAND_LABELS[a.band]} />
                  {a.consensus && <span style={{ ...muted, marginLeft: 6 }}>{CONSENSUS_LABELS[a.consensus]}</span>}
                </td>
                <td style={cell}>{formatPoints(a.essentialPoints)}</td>
                <td style={cell}>{formatPoints(a.desirablePoints)}</td>
                <td style={{ ...cell, fontWeight: 600 }}>{formatPoints(a.score)}</td>
                <td style={{ padding: '8px 10px' }}>
                  <button type="button" aria-label={open === a.applicationId ? 'Hide ratings' : 'Show ratings'} onClick={() => setOpen(open === a.applicationId ? null : a.applicationId)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer' }}>{open === a.applicationId ? <ChevronLeft size={16} style={{ transform: 'rotate(90deg)' }} /> : <ChevronRight size={16} style={{ transform: 'rotate(90deg)' }} />}</button>
                </td>
              </tr>
              {open === a.applicationId && (
                <tr>
                  <td colSpan={7} style={{ padding: '4px 10px 12px', background: 'var(--color-bg-subtle)' }}>
                    <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%' }}>
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left', padding: '4px 6px' }}>Criterion</th>
                          {a.raters.map((r) => <th key={r.name} style={{ textAlign: 'left', padding: '4px 6px' }}>{r.name}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {data.criteria.map((c) => (
                          <tr key={c.id} style={{ borderTop: '1px solid var(--color-border)' }}>
                            <td style={{ padding: '4px 6px' }}>
                              {c.label} <span style={muted}>· {c.kind}{data.points?.[c.id] != null ? ` · ${formatPoints(data.points[c.id])} pts` : ''}</span>
                              {a.disputed.includes(c.id) && <strong style={{ color: 'var(--color-warning)', marginLeft: 6 }}>Disputed</strong>}
                            </td>
                            {a.raters.map((r) => <td key={r.name} style={{ padding: '4px 6px' }}>{ratingLabel(c, r.ratings[c.id], scoring)}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
      <Pagination {...pager.props} noun="applicants" />
    </Card>
  );
}

// The advert, beside the applicant while rating (UAT, 3 Dec 2026: compare
// the applicant with what was advertised). Loaded once, on first use.
function AdvertPane({ advert, error }) {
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

const ADVERT_KEY = 'committee.advertShown';

// The second step of a committee member's sign-in (UAT, 3 Dec 2026): the
// link alone opens nothing until they enter a one-time code emailed to them.
// A correct code keeps this browser signed in for 12 hours (an HttpOnly
// cookie on the link's own path - backend committeeVerificationService.js).
function CodeSignIn({ token, info, onSignedIn }) {
  const [sent, setSent] = useState(Boolean(info.codeSent));
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setError(''); setMessage(''); setBusy(true);
    try {
      const res = await client.post(`/api/shortlist-panel/${token}/code`);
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
      await client.post(`/api/shortlist-panel/${token}/verify`, { code: code.trim() });
      await onSignedIn();
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: 460, margin: '0 auto' }}>
      <PageHeader title="Shortlisting committee" subtitle={info.vacancy?.jobRef ? `${info.vacancy.jobRef} ${info.vacancy.title}` : undefined} />
      <Card>
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}><ShieldCheck size={18} /> Confirm it's you</h3>
        <p style={{ fontSize: 14 }}>
          Hi {info.name}. To keep applicants' details safe, this page also needs a one-time code, which we email to <strong>{info.email}</strong>.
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
function MicrosoftSignIn({ token, info, onSignedIn }) {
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
      await client.post(`/api/shortlist-panel/${token}/entra`, { idToken });
      await onSignedIn();
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Microsoft sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: 460, margin: '0 auto' }}>
      <PageHeader title="Shortlisting committee" subtitle={info.vacancy?.jobRef ? `${info.vacancy.jobRef} ${info.vacancy.title}` : undefined} />
      <Card>
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}><ShieldCheck size={18} /> Sign in with your UCAA account</h3>
        {elsewhere ? (
          <p style={{ fontSize: 14 }}>Taking you to UCAA sign-in...</p>
        ) : (
          <>
            <p style={{ fontSize: 14 }}>
              Hi {info.name}. To keep applicants' details safe, sign in with your UCAA Microsoft account - the one for <strong>{info.email}</strong>.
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

export default function ShortlistPanelAccess() {
  const { token } = useParams();
  const confirm = useConfirm();
  const [ctx, setCtx] = useState(null);
  // Set when the link needs the emailed code first (401 VERIFICATION_REQUIRED).
  const [signIn, setSignIn] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [openId, setOpenId] = useState(null);
  const [applicant, setApplicant] = useState(null);
  const [tab, setTab] = useState('applicants');
  const [submitting, setSubmitting] = useState(false);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  // The applicants prev/next walk: the list as filtered when one was opened,
  // so rating someone out of "To rate" doesn't lose your place.
  const [navIds, setNavIds] = useState([]);
  const [advert, setAdvert] = useState(null);
  const [advertError, setAdvertError] = useState('');
  const [showAdvert, setShowAdvert] = useState(() => {
    try { return localStorage.getItem(ADVERT_KEY) !== 'no'; } catch { return true; }
  });
  const toggleAdvert = () => setShowAdvert((v) => {
    try { localStorage.setItem(ADVERT_KEY, v ? 'no' : 'yes'); } catch { /* storage unavailable */ }
    return !v;
  });
  const wantAdvert = tab === 'advert' || (openId && showAdvert);
  useEffect(() => {
    if (!wantAdvert || advert || advertError || !ctx) return;
    client.get(`/api/shortlist-panel/${token}/advert`)
      .then((res) => setAdvert(res.data))
      .catch((err) => setAdvertError(err.response?.data?.error || 'Could not load the advert'));
  }, [wantAdvert, advert, advertError, ctx, token]);

  const load = useCallback(() => client.get(`/api/shortlist-panel/${token}`)
    .then((res) => { setCtx(res.data); setSignIn(null); setError(''); })
    .catch((err) => {
      setCtx(null);
      if (err.response?.data?.code === 'VERIFICATION_REQUIRED') { setSignIn(err.response.data); setError(''); return; }
      setError(err.response?.data?.error || 'This link is not valid.');
    }), [token]);
  useEffect(() => { load(); }, [load]);
  // Any call finding the sign-in over brings the code screen back.
  useEffect(() => {
    const back = (e) => { setCtx(null); setOpenId(null); setSignIn(e.detail); };
    window.addEventListener(COMMITTEE_SIGN_IN_EVENT, back);
    return () => window.removeEventListener(COMMITTEE_SIGN_IN_EVENT, back);
  }, []);
  const signOut = async () => {
    try { await client.delete(`/api/shortlist-panel/${token}/session`); } catch { /* signed out below either way */ }
    setCtx(null); setOpenId(null); setSignIn(null);
    await load();
  };

  const openApplicant = useCallback((id, ids) => {
    setOpenId(id); setApplicant(null);
    if (ids) setNavIds(ids);
    if (!id) return;
    client.get(`/api/shortlist-panel/${token}/applicants/${id}`)
      .then((res) => setApplicant(res.data))
      .catch((err) => setError(err.response?.data?.error || 'Could not load this applicant'));
  }, [token]);

  const list = useMemo(() => ctx?.applicants || [], [ctx]);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter(FILTERS[filter])
      .filter((a) => words.every((w) => a.candidateName.toLowerCase().includes(w)));
  }, [list, filter, query]);
  const pager = usePagination(shown, { resetKey: `${filter}|${query}` });

  const wide = Boolean(openId && showAdvert && !['disputes', 'advert', 'scores'].includes(tab));
  const wrap = (children) => <div style={{ maxWidth: wide ? 1440 : 1000, margin: '0 auto' }}>{children}</div>;
  if (signIn?.method === 'microsoft') return <MicrosoftSignIn token={token} info={signIn} onSignedIn={load} />;
  if (signIn) return <CodeSignIn token={token} info={signIn} onSignedIn={load} />;
  if (error && !ctx) return wrap(<><PageHeader title="Shortlisting" /><Alert type="error" message={error} /></>);
  if (!ctx) return wrap(<><Skeleton width={260} height={22} style={{ marginBottom: 12 }} /><Skeleton width="100%" height={200} radius={6} /></>);

  const index = navIds.indexOf(openId);
  const done = list.filter((a) => a.complete).length;
  const count = (key) => list.filter(FILTERS[key]).length;
  const filterOptions = [
    { key: 'all', label: 'All', count: list.length },
    { key: 'todo', label: 'To rate', count: count('todo') },
    { key: 'done', label: 'Rated', count: count('done') },
    ...(count('conflict') ? [{ key: 'conflict', label: 'Stood down', count: count('conflict') }] : []),
    ...(count('calibration') ? [{ key: 'calibration', label: 'Calibration', count: count('calibration') }] : [])
  ];
  const readOnly = ctx.stage !== 'Rating' || Boolean(ctx.submittedAt);

  const submit = async () => {
    if (!(await confirm('Submit your ratings? You won\'t be able to change them afterwards.', { title: 'Submit ratings', confirmLabel: 'Submit' }))) return;
    setSubmitting(true); setError('');
    try {
      const res = await client.post(`/api/shortlist-panel/${token}/submit`);
      setMessage(res.data.message);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not submit');
    } finally {
      setSubmitting(false);
    }
  };

  return wrap(
    <>
      <PageHeader
        title={`Shortlisting - ${ctx.vacancy.jobRef} ${ctx.vacancy.title}`}
        actions={<Button variant="ghost" onClick={signOut}><LogOut size={14} /> Sign out</Button>}
        subtitle={`Hi ${ctx.name}${ctx.isChair ? ', you chair this committee' : ctx.isSecretary ? ', you are the committee secretary' : ''}. ${ctx.stage === 'Moderation' ? 'Rating has closed - the committee is reviewing what it disagreed on.' : "Rate each applicant against the job's requirements - the other members can't see your ratings until rating closes."}`}
      />
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      {(ctx.ratingDeadline || ctx.moderationDeadline) && ctx.stage !== 'Closed' && (
        <Alert type="info" message={[
          ctx.ratingDeadline && `Your own ratings are due by ${new Date(ctx.ratingDeadline).toLocaleString()}.`,
          ctx.moderationDeadline && `The committee's joint review (settling what members disagreed on) ends by ${new Date(ctx.moderationDeadline).toLocaleString()}.`
        ].filter(Boolean).join(' ')} />
      )}
      {ctx.submittedAt && <Alert type="success" message="You have submitted your ratings. Thank you." />}
      {ctx.stage === 'Moderation' && !ctx.isChair && (
        <Alert type="info" message={(ctx.disputes || []).some((d) => d.canRule)
          ? 'Rating has closed. HR has asked you to rule, in the chair\'s place, on an applicant the chair stood down from - see "Disputed items".'
          : 'Rating has closed. The chair is settling the items the committee disagreed on - follow the rulings under "Disputed items".'} />
      )}

      <div role="tablist" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--color-border)', marginBottom: 12 }}>
        {[
          ['applicants', 'My ratings'],
          ['advert', 'The advert'],
          ...(ctx.disputes && ctx.stage === 'Moderation' ? [['disputes', `Disputed items (${ctx.disputes.filter((d) => d.items.some((i) => !i.decision && !i.agreed)).length})`]] : []),
          ...(ctx.stage === 'Moderation' && ctx.scoring !== 1 ? [['scores', 'Committee scores']] : [])
        ].map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => setTab(k)} style={{
            background: 'none', border: 'none', padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, fontWeight: 600,
            borderBottom: `2px solid ${tab === k ? 'var(--color-primary)' : 'transparent'}`, color: tab === k ? 'var(--color-primary-dark)' : 'var(--color-text-muted)'
          }}>{k === 'disputes' && <Crown size={13} />}{k === 'advert' && <FileText size={13} />} {label}</button>
        ))}
      </div>

      {tab === 'advert' ? (
        <AdvertPane advert={advert} error={advertError} />
      ) : tab === 'scores' && ctx.stage === 'Moderation' ? (
        <CommitteeScores token={token} scoring={ctx.scoring} />
      ) : tab === 'disputes' && ctx.disputes && ctx.stage === 'Moderation' ? (
        <Disputes token={token} disputes={ctx.disputes || []} onChanged={load} />
      ) : openId ? (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <Button variant="ghost" onClick={() => openApplicant(null)}><ChevronLeft size={14} /> All applicants</Button>
            <span style={muted}>Applicant {index + 1} of {navIds.length}{navIds.length < list.length ? ` (filtered from ${list.length})` : ''}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button variant="ghost" aria-pressed={showAdvert} onClick={toggleAdvert}><FileText size={14} /> {showAdvert ? 'Hide the advert' : 'Show the advert alongside'}</Button>
              <Button variant="ghost" aria-label="Previous applicant" disabled={index <= 0} onClick={() => openApplicant(navIds[index - 1])}><ChevronLeft size={14} /></Button>
              <Button variant="ghost" aria-label="Next applicant" disabled={index < 0 || index >= navIds.length - 1} onClick={() => openApplicant(navIds[index + 1])}><ChevronRight size={14} /></Button>
            </div>
          </div>
          {!applicant ? <Skeleton width="100%" height={240} radius={6} /> : (
            <div className={`grid grid-cols-1 md:grid-cols-2 ${showAdvert ? 'xl:grid-cols-3' : ''} gap-4`} style={{ alignItems: 'start' }}>
              {showAdvert && <AdvertPane advert={advert} error={advertError} />}
              <Profile token={token} applicant={applicant} />
              <RatingSheet token={token} applicant={applicant} points={ctx.points} onSaved={load}
                onNext={() => (index >= 0 && index < navIds.length - 1 ? openApplicant(navIds[index + 1]) : openApplicant(null))} />
            </div>
          )}
        </>
      ) : (
        <>
          <p style={muted}>
            {done} of {list.length} rated.{' '}
            {list.some((a) => a.calibration) && 'Applicants marked "calibration" are rated by every member, so the committee can compare standards.'}
          </p>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <Chips options={filterOptions} value={filter} onChange={setFilter} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 220px', maxWidth: 320, padding: '6px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', background: 'var(--color-bg)' }}>
              <Search size={14} color="var(--color-text-muted)" />
              <input type="search" aria-label="Search applicants by name" placeholder="Search by name" value={query} onChange={(e) => setQuery(e.target.value)}
                style={{ border: 'none', outline: 'none', flex: 1, minWidth: 0, fontFamily: 'inherit', fontSize: 13, background: 'transparent', color: 'var(--color-text)' }} />
            </label>
          </div>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            {shown.length === 0 && <p style={{ ...muted, margin: 0, padding: 12 }}>No applicants match.</p>}
            {pager.pageRows.map((a, i) => (
              <button key={a.applicationId} type="button" onClick={() => openApplicant(a.applicationId, shown.map((x) => x.applicationId))} className="list-row" style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', textAlign: 'left', gap: 8,
                background: 'var(--color-bg)', border: 'none', borderTop: i ? '1px solid var(--color-border)' : 'none',
                padding: '10px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, color: 'var(--color-text)'
              }}>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {a.complete ? <CheckCircle2 size={16} color="var(--color-accent)" /> : <Circle size={16} color="var(--color-border)" />}
                  {a.candidateName}
                  {a.calibration && <span style={muted}>· calibration</span>}
                </span>
                <span style={muted}>{a.conflict ? 'Stood down' : `${a.rated}/${ctx.criteria.length} rated`}</span>
              </button>
            ))}
            <Pagination {...pager.props} noun="applicants" />
          </Card>
          {!readOnly && (
            <div style={{ marginTop: 16, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button onClick={submit} disabled={done < list.length} loading={submitting}>Submit my ratings</Button>
              <span style={muted}>{done < list.length ? `Rate every applicant to submit (${list.length - done} left).` : 'Everything is rated. Submitting locks your ratings.'}</span>
            </div>
          )}
        </>
      )}
    </>
  );
}
