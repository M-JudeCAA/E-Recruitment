import React, { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import staffClient from '../models/staffApiClient';
import { printFromApi } from '../utils/printDocument';
import Card from './Card';
import Button from './Button';
import StatusBadge from './StatusBadge';
import Modal from './Modal';
import AuditTrail from './AuditTrail';
import AccessLog from './AccessLog';
import TagEditor from './TagEditor';
import TextArea from './TextArea';
import ReasonDialog from './ReasonDialog';
import { safeJsonParse } from '../utils/safeJsonParse';
import InterviewScheduler from './interviews/InterviewScheduler';
import InterviewRoundPanel from './interviews/InterviewRoundPanel';
import OfferRecorder from './offers/OfferRecorder';
import OfferSummary from './offers/OfferSummary';
import OfferActions from './offers/OfferActions';
import { ROUND_LABELS } from './interviews/formStyles';
import { formatDateTime, venueLabel } from '../utils/interviews';
import DocumentLink from './DocumentLink';
import GeneratedCvLink, { uploadedCv } from './GeneratedCvLink';
import { useEmploymentCheckRequired } from '../models/siteStatus';
import { experienceTotal } from '../utils/experienceYears';
import { showDate } from '../utils/dates';
import { profileProofs } from '../utils/profileProofs';

// Matches backend/src/middleware/auth.js's 5-tier ROLE_RANK - used so
// "Recommend for offer" (Principal HR Officer+), "Approve offer"
// (Manager+), and "Reject"/"Mark verified" (Senior HR Officer+) are gated
// by rank rather than an exact-role string match.
const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };

// A status HR can reach from anywhere before an offer is on the table -
// Submitted through Interviewed. Not Draft (the candidate's own to
// withdraw, HR never sees it), not Offered/Rejected/Withdrawn (already
// terminal or past the point rejection makes sense here).
const NOT_REJECTABLE = ['Draft', 'Offered', 'Rejected', 'Withdrawn'];

// One application's full review card - screening detail, verification,
// interviews (a summary of each round, opening the shared round workspace -
// scheduling, panel and recording results live there and in the Interview
// Hub), offer actions, and reject.
// Extracted out of VacancyDetail.jsx so both the cross-vacancy "All
// vacancies" queue and the single-vacancy view in ApplicationManagement.jsx
// can render the exact same review experience HR already had.
//
// vacancy needs at least preferredFieldOfStudy (for the field-of-study
// flag's label) - the cross-vacancy queue passes app.vacancy, the
// single-vacancy view passes its one already-fetched vacancy.
// showVacancyContext additionally renders which vacancy this application
// belongs to, which only makes sense when applications from several
// vacancies are mixed together in one list (the cross-vacancy queue).
export default function ApplicationReviewCard({
  app, vacancy, staffRole, onUpdated, showVacancyContext = false,
  defaultExpanded = true
}) {
  // HR's employment check is not shown where it is switched off (a test server).
  const employmentCheckRequired = useEmploymentCheckRequired();
  const rank = ROLE_RANK[staffRole] || 0;
  // The cross-vacancy queue (ApplicationManagement.jsx's "All vacancies"
  // mode) passes defaultExpanded={false} - up to 20 of these render at once
  // there, each with essential/desirable/eligibility criteria and interview
  // rounds, so collapsed-by-default keeps the list scannable. The
  // single-vacancy "All applications" list keeps the old always-expanded
  // behavior, since comparing candidates side-by-side there benefits from
  // full detail up front.
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [error, setError] = useState('');
  // One flag for every mutating action on this card - a slow network plus
  // an impatient double-click would otherwise fire the same request twice
  // (double-reject, double-approve-offer, etc.), since none of these are
  // naturally idempotent from the UI's point of view.
  const [submitting, setSubmitting] = useState(false);

  // Only one modal is ever open for this card at a time, so a single
  // discriminated slot is enough instead of five separate booleans.
  const [activeModal, setActiveModal] = useState(null); // 'verify' | 'reject' | null
  // Recording an offer made outside (OfferRecorder) is its own modal, like scheduling.
  const [composingOffer, setComposingOffer] = useState(false);
  // The scheduler and the round workspace are their own modals (shared with
  // the Interview Hub), so they sit outside activeModal.
  const [scheduling, setScheduling] = useState(false);
  const [openRoundId, setOpenRoundId] = useState(null);

  const [verifyDecision, setVerifyDecision] = useState('HR_Verified');
  const [verifyComments, setVerifyComments] = useState('');
  const [verifyFile, setVerifyFile] = useState(null);

  const [rejectReason, setRejectReason] = useState('');

  const closeModal = () => setActiveModal(null);

  const openVerify = (decision) => {
    setVerifyDecision(decision); setVerifyComments(''); setVerifyFile(null); setError('');
    setActiveModal('verify');
  };
  const submitVerify = async () => {
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('decision', verifyDecision);
      if (verifyComments) formData.append('comments', verifyComments);
      if (verifyFile) formData.append('recommendationLetter', verifyFile);
      await staffClient.patch(`/api/verification/candidates/${app.candidate.id}/verify`, formData,
        { headers: { 'Content-Type': 'multipart/form-data' } });
      closeModal();
      onUpdated();
    } catch (err) {
      setError(err.response?.data?.error || 'Verification failed');
    } finally {
      setSubmitting(false);
    }
  };

  const openReject = () => { setRejectReason(''); setError(''); setActiveModal('reject'); };
  const submitReject = async () => {
    setSubmitting(true);
    try {
      await staffClient.patch(`/api/applications/${app.id}/reject`, { reason: rejectReason || undefined });
      closeModal();
      onUpdated();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not reject this application');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card>
      {error && <div style={{ color: 'var(--color-danger)', fontSize: 13, marginBottom: 8 }}>{error}</div>}

      {showVacancyContext && app.vacancy && (
        <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 4 }}>
          {app.vacancy.jobRef} &middot; {app.vacancy.title}
          {app.vacancy.department?.name && <> &middot; {app.vacancy.department.name}{app.vacancy.department.directorate?.name ? `, ${app.vacancy.department.directorate.name}` : ''}</>}
        </div>
      )}

      {/* Header doubles as the collapse toggle - the only thing always
          visible per card in a long queue, so it carries every scan-worthy
          signal (status, rank, score, screening) up front rather than
          making HR expand each one just to triage. */}
      <div onClick={() => setExpanded((v) => !v)} style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, cursor: 'pointer' }}>
        <div>
          <strong>{app.candidate.fullName}</strong> ({app.candidate.candidateType}) &mdash; <StatusBadge status={app.status} />
          {app.meritRank
            ? <span> &middot; Merit list #{app.meritRank} ({app.meritListStatus}{app.meritStatus === 'Proposed' ? ', awaiting approval' : ''})</span>
            : app.rank && <span> &middot; Shortlist rank #{app.rank}</span>}
          {experienceTotal(app.candidate.workExperience) && (
            <span style={{ color: 'var(--color-text-muted)', marginLeft: 8, fontSize: 13 }}>&middot; Experience: {experienceTotal(app.candidate.workExperience)}</span>
          )}
          {app.shortlistScore != null && (
            <span style={{ color: 'var(--color-text-muted)', marginLeft: 8, fontSize: 13 }}>&middot; Score {app.shortlistScore.toFixed(1)}</span>
          )}
          {app.possibleDuplicates?.length > 0 && (
            <span title={app.possibleDuplicates.map((d) => `Application #${d.applicationId} (${d.candidateName}) - ${d.reason.toLowerCase()}`).join('; ')}
              style={{ color: 'var(--color-danger)', marginLeft: 8, fontSize: 13 }}>
              &#9888; Possible duplicate of {app.possibleDuplicates.map((d) => `${d.candidateName} (#${d.applicationId})`).join(', ')} - same phone number
            </span>
          )}
          {/* HR's tags on the candidate - clicks here mustn't fold the card. */}
          <div onClick={(e) => e.stopPropagation()} style={{ marginTop: 4 }}>
            <TagEditor candidateId={app.candidate.id} tags={(app.candidate.tags || []).map((t) => t.tag || t)} />
          </div>
          {app.screeningPassed === false && (
            <span title={safeJsonParse(app.screeningReasons, []).join('; ')}
              style={{ color: 'var(--color-warning)', marginLeft: 8, fontSize: 13 }}>
              &#9888; {safeJsonParse(app.screeningReasons, []).length} flag(s)
            </span>
          )}
          {app.screeningPassed === true && (
            <span style={{ color: 'var(--color-success)', marginLeft: 8, fontSize: 13 }}>&#10003; Meets criteria</span>
          )}
        </div>
        <button type="button" onClick={(e) => { e.stopPropagation(); setExpanded((v) => !v); }}
          aria-label={expanded ? 'Collapse details' : 'Expand details'}
          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--color-text-muted)', flexShrink: 0 }}>
          {expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </button>
      </div>

      <div style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '6px 0', display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        <span>
          CV:{' '}
          {uploadedCv(app.documents)
            ? <DocumentLink url={uploadedCv(app.documents).fileUrl} name={`CV - ${app.candidate?.fullName || 'applicant'} - ${uploadedCv(app.documents).originalName}`}>their CV</DocumentLink>
            : <span>none uploaded</span>}
          {' · '}
          <GeneratedCvLink candidate={app.candidate} application={app} vacancyTitle={vacancy?.title || app.vacancy?.title} vacancyJobRef={vacancy?.jobRef || app.vacancy?.jobRef}>generated CV</GeneratedCvLink>
        </span>
        <span>
          Cover letter: {app.coverLetterUrl ? <DocumentLink url={app.coverLetterUrl} name={`Cover letter - ${app.candidate?.fullName || 'applicant'}`}>view</DocumentLink> : 'none'}
        </span>
      </div>
      {[['Academic', 'Academic documents'], ['Evidence', 'Evidence for screening'], ['Other', 'Other documents']].map(([category, heading]) => {
        const docs = (app.documents || []).filter((d) => d.category === category);
        if (docs.length === 0) return null;
        return (
          <div key={category} style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '4px 0', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span>{heading}:</span>
            {docs.map((d, i) => (
              <span key={d.id}>
                <DocumentLink url={d.fileUrl} name={d.label ? `${d.label} - ${d.originalName}` : d.originalName}>{d.label || d.originalName}</DocumentLink>
                {i < docs.length - 1 && ','}
              </span>
            ))}
          </div>
        );
      })}
      {profileProofs(app.candidate).length > 0 && (
        <div style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '4px 0', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <span>On their profile:</span>
          {profileProofs(app.candidate).map((p, i, all) => (
            <span key={p.url}>
              <DocumentLink url={p.url} name={`${p.name} - ${app.candidate?.fullName || 'applicant'}`}>{p.label}</DocumentLink>
              {i < all.length - 1 && ','}
            </span>
          ))}
        </div>
      )}

      {app.status === 'Rejected' && (
        <div style={{ fontSize: 13, color: 'var(--color-danger)', margin: '6px 0' }}>
          Rejected{app.rejectedBy?.name ? ` by ${app.rejectedBy.name}` : ''}{app.rejectedAt ? ` on ${showDate(app.rejectedAt)}` : ''}
          {app.rejectionReason ? `: "${app.rejectionReason}"` : ''}
          {' '}
          <button type="button" onClick={async () => { const problem = await printFromApi(staffClient, `/api/documents/applications/${app.id}/regret-letter`); if (problem) setError(problem); }}
            style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-primary)', cursor: 'pointer', fontSize: 13, textDecoration: 'underline' }}>
            Regret letter
          </button>
          {/* A rejection made by mistake - the API puts the application back where it stood. */}
          {rank >= ROLE_RANK.Principal_HR_Officer && (
            <>
              {' · '}
              <button type="button" onClick={() => { setError(''); setActiveModal('reinstate'); }}
                style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-primary)', cursor: 'pointer', fontSize: 13, textDecoration: 'underline' }}>
                Undo rejection
              </button>
            </>
          )}
        </div>
      )}

      {expanded && (
        <>
          {/* Minimum required specifications (Essential Requirements) -
              the mandatory counterpart to the Desirable Requirements list
              below: every minimum the vacancy actually sets is itemized
              with its own met/not-met status and the specific reason,
              instead of only the collapsed flag-count/"Meets criteria"
              badge above. */}
          {safeJsonParse(app.essentialCriteriaResults, []).length > 0 && (
            <div style={{ fontSize: 13, margin: '6px 0' }}>
              <strong>Minimum required specifications:</strong>{' '}
              {safeJsonParse(app.essentialCriteriaResults, []).filter((r) => r.met).length} of {safeJsonParse(app.essentialCriteriaResults, []).length} met
              <ul style={{ margin: '4px 0 0', paddingLeft: 18, listStyle: 'none' }}>
                {safeJsonParse(app.essentialCriteriaResults, []).map((r) => (
                  // met null: the system can't compare it (another exam system, a US class) - HR checks it.
                  <li key={r.key} style={{ color: r.met ? 'var(--color-success)' : r.met === null ? 'var(--color-warning)' : 'var(--color-danger)' }}>
                    {r.met ? '✓' : r.met === null ? '?' : '✗'} {r.label} (requires {r.requirement}) &mdash; {r.detail}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Eligibility questions (disqualifying) - unlike Desirable
              Requirements below, a "wrong" answer here DOES fail
              screeningPassed (see screeningService.screenApplication), so
              this is styled as a real gate (danger, not warning) rather
              than a soft flag. met/not-met is derived here from the
              snapshotted answer vs. requiredAnswer, same values
              screenApplication itself compared at screening time. */}
          {app.disqualifyingResponses?.length > 0 && (() => {
            // A 'number' row (see ScreeningQuestionsEditor.jsx) is met once
            // the answer reaches its own snapshotted minValue - same
            // comparison screenApplication itself used at screening time.
            // Every other row (including one with no answerType, from
            // before 'number' existed) keeps the original Yes/No compare.
            const isMet = (r) => r.answerType === 'number'
              ? typeof r.answer === 'number' && r.answer >= r.minValue
              : r.answer === (r.requiredAnswer !== 'No');
            return (
              <div style={{ fontSize: 13, margin: '6px 0' }}>
                <strong>Eligibility questions:</strong>{' '}
                {app.disqualifyingResponses.filter(isMet).length} of {app.disqualifyingResponses.length} met
                <ul style={{ margin: '4px 0 0', paddingLeft: 18, listStyle: 'none' }}>
                  {app.disqualifyingResponses.map((r) => {
                    const met = isMet(r);
                    return (
                      <li key={r.id} style={{ color: met ? 'var(--color-success)' : 'var(--color-danger)' }}>
                        {met ? '✓' : '✗'} {r.text} {r.answerType === 'number'
                          ? `(must be at least ${r.minValue}, answered ${r.answer ?? '—'})`
                          : `(must answer ${r.requiredAnswer}, answered ${r.answer ? 'Yes' : 'No'})`}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })()}

          {/* Shortlist score - a ranking signal, not a gate (see
              scoreApplication's comment): additive credit for exceeding a
              minimum or matching a preference, shown with the specific
              reasons behind it rather than a bare number, so HR can see
              exactly what earned it. The score itself is already in the
              header above - this is just the reasons behind it. */}
          {app.shortlistScore != null && (
            <div style={{ fontSize: 13, margin: '6px 0' }}>
              {safeJsonParse(app.shortlistScoreReasons, []).length > 0 ? (
                <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--color-text-muted)' }}>
                  {safeJsonParse(app.shortlistScoreReasons, []).map((r, i) => <li key={i}>{r}</li>)}
                </ul>
              ) : (
                <span style={{ color: 'var(--color-text-muted)' }}>No factors above the vacancy's stated minimums/preferences</span>
              )}
            </div>
          )}

          {/* Field-of-study is a preference, not a requirement (free text,
              no controlled vocabulary) - kept out of screeningPassed, shown
              as its own worth-a-glance flag instead. */}
          {app.fieldOfStudyMatch === false && (
            <div style={{ fontSize: 13, color: 'var(--color-warning)', margin: '6px 0' }}>
              &#9888; Field of study may not match the preferred field ({vacancy?.preferredFieldOfStudy}) - worth a second look, not part of screening
            </div>
          )}

          {/* Desirable Requirements - preferred, not mandatory, criteria:
              informational only, never part of screeningPassed (a "No"
              here doesn't fail screening). Every requirement is listed
              individually with its own answer rather than collapsing a
              clean sweep into one generic line, so HR can see exactly
              which preferences a candidate does and doesn't meet. Each
              "Yes" here is also what scoreApplication credits in the
              shortlist score above. */}
          {app.desirableResponses?.length > 0 && (() => {
            const isMet = (r) => r.answerType === 'number'
              ? typeof r.answer === 'number' && r.answer >= r.minValue
              : r.answer === true;
            return (
              <div style={{ fontSize: 13, margin: '6px 0' }}>
                <strong>Desirable (preferred) requirements:</strong>{' '}
                {app.desirableResponses.filter(isMet).length} of {app.desirableResponses.length} met
                <ul style={{ margin: '4px 0 0', paddingLeft: 18, listStyle: 'none' }}>
                  {app.desirableResponses.map((r) => {
                    const met = isMet(r);
                    return (
                      <li key={r.id} style={{ color: met ? 'var(--color-success)' : 'var(--color-warning)' }}>
                        {met ? '✓' : '⚠'} {r.text}{r.answerType === 'number' ? ` (answered ${r.answer ?? '—'}, needs ${r.minValue})` : ''}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })()}

          {app.candidate.candidateType === 'Internal' && app.candidate.internalProfile && employmentCheckRequired !== false && (
            <Card accent="var(--color-border)" style={{ background: 'var(--color-bg-subtle)', marginBottom: 8 }}>
              <strong>Internal verification:</strong> <StatusBadge status={app.candidate.internalProfile.verificationStatus} />
              {app.candidate.internalProfile.verificationStatus === 'Discrepancy_Flagged' && (
                <div style={{ marginTop: 8, fontSize: 13, color: 'var(--color-text-muted)' }}>
                  Waiting for the candidate to correct their details - they come back to HR to check when they do.
                </div>
              )}
              {!['HR_Verified', 'Discrepancy_Flagged'].includes(app.candidate.internalProfile.verificationStatus) && (
                <div style={{ marginTop: 8 }}>
                  <Button variant="secondary" onClick={() => openVerify('HR_Verified')}>Mark HR Verified</Button>{' '}
                  <Button variant="ghost" onClick={() => openVerify('Discrepancy_Flagged')}>Flag discrepancy</Button>
                </div>
              )}
            </Card>
          )}

          {app.interviewRounds.map((r) => {
            const due = r.status === 'Scheduled' && r.scheduledDate && new Date(r.scheduledDate) <= new Date();
            return (
              <Card key={r.id} accent="var(--color-border)" style={{ background: 'var(--color-bg-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 13, minWidth: 0 }}>
                  <strong>Round {r.roundNumber}</strong>
                  {' · '}{formatDateTime(r.scheduledDate)}
                  {' · '}{venueLabel(r)}
                  <div style={{ color: 'var(--color-text-muted)', marginTop: 2 }}>
                    Panel of {(r.panelMembers || []).length}
                    {r.score != null && <> &middot; score {r.score}/100</>}
                    {due && <> &middot; <span style={{ color: 'var(--color-warning)' }}>results to record</span></>}
                    {r.status === 'Scheduled' && r.candidateResponse && <> &middot; candidate: {ROUND_LABELS[r.candidateResponse]}</>}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <StatusBadge status={r.status || 'Scheduled'} label={ROUND_LABELS[r.status]} />
                  {r.recommendation && <StatusBadge status={r.recommendation} />}
                  <Button variant="ghost" style={{ padding: '4px 10px' }} onClick={() => setOpenRoundId(r.id)}>Open</Button>
                </div>
              </Card>
            );
          })}
        </>
      )}

      {/* The offer, its terms and trail, and whatever this viewer can do
          with it next (approve, return, revise, withdraw). */}
      {app.offer && (
        <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
          <OfferSummary offer={app.offer} />
          <OfferActions offer={app.offer} applicationId={app.id} staffRole={staffRole} onChanged={onUpdated} />
        </div>
      )}

      <div style={{ marginTop: 8 }}>
        {/* Someone already ranked on the merit list has been decided on - the
            backend refuses another round until they are taken off it. */}
        {['Shortlisted', 'InterviewScheduled', 'Interviewed'].includes(app.status) && !app.offer && !app.meritStatus && (
          <Button variant="secondary" onClick={() => setScheduling(true)}>
            {app.interviewRounds.length === 0 ? 'Schedule interview' : 'Schedule another round'}
          </Button>
        )}
        {/* Offers come off the approved merit list - only its Primary
            candidates can be recommended (see MeritListBoard). */}
        {app.status === 'Interviewed' && !app.offer && app.meritStatus === 'Approved' && app.meritListStatus === 'Primary'
          && rank >= ROLE_RANK.Principal_HR_Officer && (
          <Button style={{ marginLeft: 8 }} onClick={() => setComposingOffer(true)}>Record offer</Button>
        )}
        {app.status === 'Interviewed' && !app.offer && !(app.meritStatus === 'Approved' && app.meritListStatus === 'Primary') && (
          <span style={{ marginLeft: 8, fontSize: 13, color: 'var(--color-text-muted)' }}>
            {!app.meritStatus ? 'Next: rank on the merit list'
              : app.meritStatus === 'Proposed' ? 'Merit list awaiting approval'
                : 'On the reserve list'}
          </span>
        )}
        {!NOT_REJECTABLE.includes(app.status) && rank >= ROLE_RANK.Senior_HR_Officer && (
          <Button
            variant="ghost"
            style={{ marginLeft: 8, color: 'var(--color-danger)' }}
            onClick={openReject}
          >
            Reject
          </Button>
        )}
      </div>

      <AuditTrail entityType="Application" entityId={app.id} />
      {rank >= ROLE_RANK.Senior_HR_Officer && <AccessLog applicationId={app.id} />}

      {activeModal === 'reject' && (
        <Modal
          title={`Reject application — ${app.candidate.fullName}`}
          onClose={closeModal}
          footer={<>
            <Button variant="ghost" onClick={closeModal} disabled={submitting}>Cancel</Button>
            <Button onClick={submitReject} disabled={submitting}>{submitting ? 'Rejecting...' : 'Confirm rejection'}</Button>
          </>}
        >
          {error && <div style={{ color: 'var(--color-danger)', fontSize: 13, marginBottom: 8 }}>{error}</div>}
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 0 }}>
            The candidate is notified by email and in-app straight away, and any interview still booked is cancelled. A reason is
            optional but is included in their notification when given. A Principal HR Officer can undo a rejection made by mistake.
          </p>
          <TextArea label="Reason (optional)" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
        </Modal>
      )}

      {activeModal === 'reinstate' && (
        <ReasonDialog
          title={`Undo rejection — ${app.candidate.fullName}`}
          intro="Use this when the application was rejected by mistake. It goes back to the step it was at (interviews that were booked must be booked again, and a place on a shortlist or merit list proposed again). The candidate is told it is being considered again, and the reason is kept in the history."
          label="Why the rejection is being undone" confirmLabel="Undo rejection" busyLabel="Reinstating..." minLength={10}
          onClose={closeModal}
          onSubmit={async (reason) => {
            await staffClient.patch(`/api/applications/${app.id}/reinstate`, { reason });
            closeModal();
            onUpdated();
          }} />
      )}

      {composingOffer && (
        <OfferRecorder applicationId={app.id} candidateName={app.candidate?.fullName} onClose={() => setComposingOffer(false)} onSaved={onUpdated} />
      )}

      {activeModal === 'verify' && (
        <Modal
          title={verifyDecision === 'HR_Verified' ? 'Verify employment' : 'Flag discrepancy'}
          onClose={closeModal}
          footer={<>
            <Button variant="ghost" onClick={closeModal} disabled={submitting}>Cancel</Button>
            <Button onClick={submitVerify} disabled={submitting}>{submitting ? 'Submitting...' : 'Submit'}</Button>
          </>}
        >
          {error && <div style={{ color: 'var(--color-danger)', fontSize: 13, marginBottom: 8 }}>{error}</div>}
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 0 }}>
            Provide comments or attach their appointment letter as evidence.
          </p>
          <TextArea label="Comments" value={verifyComments} onChange={(e) => setVerifyComments(e.target.value)} />
          <label style={{ display: 'block', fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 4 }}>
            Appointment letter (optional if comments provided)
          </label>
          <input type="file" accept=".pdf,.doc,.docx" onChange={(e) => setVerifyFile(e.target.files[0])} />
        </Modal>
      )}

      {scheduling && (
        <InterviewScheduler
          presetVacancyId={app.vacancyId || vacancy?.id}
          presetApplicationIds={[app.id]}
          onClose={() => setScheduling(false)}
          onScheduled={onUpdated}
        />
      )}
      {openRoundId && (
        <InterviewRoundPanel roundId={openRoundId} onClose={() => setOpenRoundId(null)} onChanged={onUpdated} />
      )}
    </Card>
  );
}
