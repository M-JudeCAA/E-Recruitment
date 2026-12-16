import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import staffClient from '../../models/staffApiClient';
import Button from '../Button';
import Alert from '../Alert';
import Spinner from '../Spinner';
import ReasonDialog from '../ReasonDialog';
import OfferSummary from '../offers/OfferSummary';
import OfferActions from '../offers/OfferActions';
import { useConfirm } from '../ConfirmDialog';
import { approveVacancy } from '../../utils/approveVacancy';
import { approveOrg, rejectOrg, ORG_WORD } from '../../utils/orgApproval';
import { SidePanel, KeyValues, Pill, formatDay } from './ui';
import { formatDeadline } from '../../utils/deadline';
import { useReportError } from '../ErrorDialog';
import { ReportButton } from '../ReportViewer';
import { printFromApi } from '../../utils/printDocument';

// The Inbox's "Review" side panel: one approval, its facts, and the decision
// buttons at the bottom - so an approver never has to leave the list. One
// shape per approval type the Inbox hands over (inboxService review.type):
//   vacancy    approve / return / reject (approveVacancy asks about any exception)
//   offer      the terms, with OfferActions' approve & issue / return
//   committee  the nominated members, approve / return (Directors)
//   interviewPanel  the nominated panelists, approve / return (Directors)
//   handover   a member's place to a substitute: approve / refuse
//   sendShortlist   the committee's passes, send to the DHRA
//   exco       a report with the DHRA to present to EXCO: open it, nothing
//              to decide here (HR records EXCO's decision)
//   org        a directorate, department or position: approve / reject;
//              an import: approve all
// review.viewOnly: a Manager looking at what is with the DHRA - the facts,
// no buttons (the approval routes refuse them anyway).
// onDone(message) closes the panel and refreshes the Inbox.
// gone: set when the item has left the Inbox while open - someone else dealt
// with it ({ by, action } of the last change, when known). The actions go.
export default function ReviewPanel({ item, staffRole, onClose, onDone, gone = null }) {
  const { review } = item;
  const confirm = useConfirm();
  const reportError = useReportError();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(null); // 'return' | 'reject'

  useEffect(() => {
    setError('');
    const load = {
      vacancy: () => staffClient.get(`/api/vacancies/${review.vacancyId}`).then((r) => r.data),
      offer: () => staffClient.get('/api/applications/offers/pending-approval', { params: { page: 1, limit: 100 } })
        .then((r) => (r.data.data || []).find((o) => o.id === review.offerId) || null),
      committee: () => staffClient.get('/api/shortlist-committee/nominations/pending')
        .then((r) => (r.data || []).find((c) => c.vacancy.id === review.vacancyId) || null),
      interviewPanel: () => staffClient.get('/api/interview-panels/nominations/pending')
        .then((r) => (r.data || []).find((p) => p.panelId === review.panelId) || null),
      sendShortlist: () => staffClient.get(`/api/shortlist-committee/vacancies/${review.vacancyId}`)
        .then((r) => (r.data?.exercise?.status === 'Closed' && !r.data.exercise.sentToDhra ? r.data : null)),
      exco: () => (review.report === 'Shortlisting'
        ? staffClient.get(`/api/vacancies/${review.vacancyId}/exco-shortlist`).then((r) => ({ ...review, ...r.data }))
        : Promise.resolve(review)),
      handover: () => Promise.resolve(review),
      org: () => Promise.resolve(review)
    }[review.type];
    load().then((d) => {
      if (!d) setError('This is no longer waiting for a decision.');
      setData(d);
    }).catch((err) => setError(err.response?.data?.error || 'Could not load this item'));
  }, [review]);

  const run = async (fn, message) => {
    setBusy(true); setError('');
    try {
      const ok = await fn();
      if (ok !== false) onDone(message);
    } catch (err) {
      setError(reportError(err, 'That did not go through'));
    } finally {
      setBusy(false);
    }
  };

  let body = null;
  let footer = null;
  let reasonDialog = null;
  const vacancyLink = (tab, text) => <Link to={`/hr/vacancy/${review.vacancyId}${tab ? `?tab=${tab}` : ''}`} onClick={onClose}>{text}</Link>;

  if (review.type === 'vacancy' && data) {
    const v = data;
    const exceptions = [
      v.requisitionDetails?.jdException && 'The job description is not approved - you will be asked to authorise the exception.',
      v.requisitionDetails?.headcountException && 'It goes above the approved headcount - only a Director can authorise that.'
    ].filter(Boolean);
    body = (
      <>
        <KeyValues rows={[
          ['Job reference', <span className="ws-mono">{v.jobRef}</span>],
          ['Department', `${v.department?.name || ''}${v.department?.directorate?.name ? `, ${v.department.directorate.name}` : ''}`],
          ['Posting', v.postingType],
          ['Posts', v.positionsRequired],
          ['Applications close', v.deadline ? formatDeadline(v.deadline, { long: false }) : null],
          ['Salary scale', v.salaryScale || null],
          ['Raised by', v.createdBy?.name || null],
          // Each fact read from the requisition is { label, value, confidence } - show its value.
          ['Requisition', v.requisitionDetails?.fields?.excoReference?.value
            ? String(v.requisitionDetails.fields.excoReference.value) : (v.requisitionDocumentName || null)]
        ]} />
        {exceptions.map((e) => <Alert key={e} type="warning" message={e} />)}
        <div><Link to={`/hr/vacancy/${v.id}`} onClick={onClose}>Open the vacancy</Link> to read the full advert and requisition.</div>
      </>
    );
    footer = (
      <>
        <Button variant="ghost" style={{ color: 'var(--color-danger)' }} disabled={busy} onClick={() => setAsking('reject')}>Reject</Button>
        <Button variant="secondary" disabled={busy} onClick={() => setAsking('return')}>Return for changes</Button>
        <Button loading={busy} loadingText="Approving..." onClick={() => run(async () => Boolean(await approveVacancy(v, confirm)), 'Vacancy approved and advertised. Its creator has been told.')}>Approve</Button>
      </>
    );
    if (asking) {
      reasonDialog = (
        <ReasonDialog
          title={`${asking === 'return' ? 'Return' : 'Reject'} vacancy — ${v.jobRef}`}
          intro={asking === 'return' ? 'HR sees your comment, changes the vacancy and resubmits it.' : 'Rejecting is final. HR sees your reason.'}
          label={asking === 'return' ? 'What needs to change' : 'Reason'}
          confirmLabel={asking === 'return' ? 'Return for changes' : 'Reject vacancy'}
          danger={asking === 'reject'}
          onClose={() => setAsking(null)}
          onSubmit={async (reason) => {
            await staffClient.patch(`/api/vacancies/${v.id}/${asking}`, { reason });
            setAsking(null);
            onDone(asking === 'return' ? 'Vacancy returned to HR.' : 'Vacancy rejected.');
          }}
        />
      );
    }
  }

  if (review.type === 'offer' && data) {
    body = (
      <>
        <KeyValues rows={[
          ['Candidate', data.application.candidate.fullName],
          ['Vacancy', `${data.application.vacancy.title} (${data.application.vacancy.jobRef})`],
          ['Merit list', data.application.meritRank ? `#${data.application.meritRank} ${data.application.meritListStatus || ''}` : null],
          ['Recommended by', data.recommendedBy?.name || 'HR']
        ]} />
        <OfferSummary offer={data} />
        <OfferActions offer={data} applicationId={data.application.id} staffRole={staffRole} onChanged={() => onDone('Offer updated.')} />
      </>
    );
  }

  if (review.type === 'committee' && data) {
    body = (
      <>
        <KeyValues rows={[
          ['Vacancy', `${data.vacancy.title} (${data.vacancy.jobRef})`],
          ['Submitted by', data.submittedBy?.name || 'HR'],
          ['Submitted', data.submittedAt ? formatDay(data.submittedAt) : null]
        ]} />
        <div>
          <h3>Nominated members</h3>
          <table className="ws-table"><tbody>
            {data.members.map((m) => (
              <tr key={m.id || m.email || m.name}>
                <td><span className="t">{m.name}</span>{m.externalReason && <div className="s">From outside UCAA: {m.externalReason}</div>}</td>
                <td className="r">{m.isChair && <Pill tone="brand">Chair</Pill>}{m.isSecretary && <Pill tone="info">Secretary</Pill>}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
        {review.viewOnly
          ? <div>{vacancyLink('committee', 'Open the vacancy’s Committee tab')} for the details.</div>
          : <div><Link to={`/hr/vacancy/${data.vacancy.id}?tab=committee`} onClick={onClose}>Change the members</Link> on the vacancy’s Committee tab before approving, if needed.</div>}
      </>
    );
    footer = (
      <>
        <Button variant="secondary" disabled={busy} onClick={() => setAsking('return')}>Return to HR</Button>
        <Button loading={busy} loadingText="Approving..." onClick={() => run(() => staffClient.post(`/api/shortlist-committee/vacancies/${data.vacancy.id}/nomination/approve`), 'Committee approved. HR can open rating.')}>Approve committee</Button>
      </>
    );
    if (asking) {
      reasonDialog = (
        <ReasonDialog title={`Return the committee for ${data.vacancy.jobRef}`} intro="HR will see your reason, change the members and submit again."
          confirmLabel="Return" onClose={() => setAsking(null)}
          onSubmit={async (reason) => {
            await staffClient.post(`/api/shortlist-committee/vacancies/${data.vacancy.id}/nomination/return`, { reason });
            setAsking(null);
            onDone('Committee returned to HR.');
          }} />
      );
    }
  }

  if (review.type === 'interviewPanel' && data) {
    body = (
      <>
        <KeyValues rows={[
          ['Vacancy', `${data.vacancy.title} (${data.vacancy.jobRef})`],
          ['Submitted by', data.submittedBy?.name || 'HR'],
          ['Submitted', data.submittedAt ? formatDay(data.submittedAt) : null]
        ]} />
        <div>
          <h3>Nominated panelists</h3>
          <table className="ws-table"><tbody>
            {data.panelists.map((p) => (
              <tr key={p.id}>
                <td>
                  <span className="t">{p.name}</span>
                  {p.title && <div className="s">{p.title}</div>}
                  {p.externalReason && <div className="s">From outside UCAA: {p.externalReason}</div>}
                </td>
                <td className="r">{p.isChair && <Pill tone="brand">Chair</Pill>}{p.isSecretary && <Pill tone="info">Secretary</Pill>}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
        {review.viewOnly
          ? <div>{vacancyLink('interviews', 'Open the vacancy’s Interviews tab')} for the details.</div>
          : <div>{vacancyLink('interviews', 'Change the panelists')} on the vacancy’s Interviews tab before approving, if needed.</div>}
      </>
    );
    footer = (
      <>
        <Button variant="secondary" disabled={busy} onClick={() => setAsking('return')}>Return to HR</Button>
        <Button loading={busy} loadingText="Approving..." onClick={() => run(() => staffClient.post(`/api/interview-panels/vacancies/${data.vacancy.id}/nomination/approve`), 'Interview panel approved. The chair and secretary have been sent their links.')}>Approve panel</Button>
      </>
    );
    if (asking) {
      reasonDialog = (
        <ReasonDialog title={`Return the interview panel for ${data.vacancy.jobRef}`} intro="HR will see your reason, change the panelists and submit again."
          confirmLabel="Return" minLength={10} onClose={() => setAsking(null)}
          onSubmit={async (reason) => {
            await staffClient.post(`/api/interview-panels/vacancies/${data.vacancy.id}/nomination/return`, { reason });
            setAsking(null);
            onDone('Interview panel returned to HR.');
          }} />
      );
    }
  }

  if (review.type === 'handover' && data) {
    const WORK = {
      Shortlisting: 'Ratings they submitted still count. If they had not submitted, their applicants pass to the substitute and their unsubmitted ratings are dropped.',
      Interview: 'Marks they submitted still count. Marks they had not submitted are dropped, and the substitute scores those candidates.',
      Stage: 'Results they submitted still count. Results they had not submitted are dropped, and the substitute records them.'
    };
    body = (
      <>
        <KeyValues rows={[
          ['Place', `${data.fromRole ? `${data.fromRole} of the ` : ''}${data.what}`],
          ['Leaving', data.fromName],
          ['Taking over', `${data.name} (${data.email})`],
          ['Job title', data.title || null],
          ['From outside UCAA', data.externalReason || null],
          ['Asked by', data.askedBy],
          ['Asked', data.askedAt ? formatDay(data.askedAt) : null],
          ['Reason', data.reason]
        ]} />
        <Alert type="info" message={`${WORK[data.kind] || WORK.Interview} A handover is final for this exercise.`} />
        <div>{vacancyLink(data.tab, 'Open the vacancy')} to see the members and their progress.</div>
      </>
    );
    footer = (
      <>
        <Button variant="secondary" disabled={busy} onClick={() => setAsking('reject')}>Refuse</Button>
        <Button loading={busy} loadingText="Approving..." onClick={() => run(() => staffClient.patch(`/api/seat-handovers/${data.id}/approve`), `${data.name} has taken over the place.`)}>Approve handover</Button>
      </>
    );
    if (asking) {
      reasonDialog = (
        <ReasonDialog title={`Refuse the handover to ${data.name}`} intro="Whoever asked will see your reason." label="Reason" confirmLabel="Refuse handover" danger minLength={10}
          onClose={() => setAsking(null)}
          onSubmit={async (reason) => {
            await staffClient.patch(`/api/seat-handovers/${data.id}/reject`, { reason });
            setAsking(null);
            onDone('The handover was refused.');
          }} />
      );
    }
  }

  if (review.type === 'sendShortlist' && data) {
    const results = data.exercise.results || [];
    const passed = results.filter((r) => r.band === 'Passed');
    body = (
      <>
        <KeyValues rows={[
          ['Vacancy', `${data.vacancy?.title || ''}${data.vacancy?.jobRef ? ` (${data.vacancy.jobRef})` : ''}`],
          ['Passed', `${passed.length} of ${results.length}`],
          ['To send', `${data.exercise.passedToSend} still in the running`]
        ]} />
        <div>
          <h3>The committee’s passes, in its order</h3>
          <table className="ws-table"><tbody>
            {passed.map((r) => (
              <tr key={r.applicationId}>
                <td><span className="t">{r.rank ? `${r.rank}. ` : ''}{r.candidateName}</span></td>
                <td className="r">{r.score != null ? Number(r.score).toFixed(1) : ''}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
        <div><ReportButton url={`/api/documents/vacancies/${review.vacancyId}/shortlisting-report`} title="Shortlisting report">Shortlisting report</ReportButton></div>
        <div>Candidates hear nothing until EXCO’s decision is recorded. {vacancyLink('committee', 'Open the Committee tab')} for the full result.</div>
      </>
    );
    footer = data.exercise.passedToSend > 0 ? (
      <Button loading={busy} loadingText="Sending..." onClick={() => run(async () => {
        if (!(await confirm(`Send the shortlist - the ${data.exercise.passedToSend} applicant(s) the committee passed, in its order - to the DHRA to present to EXCO?`, { title: 'Send to the DHRA', confirmLabel: 'Send to the DHRA' }))) return false;
        await staffClient.post(`/api/shortlist-committee/vacancies/${review.vacancyId}/send-to-dhra`);
        return true;
      }, 'The shortlist has been sent to the DHRA.')}>Send to the DHRA</Button>
    ) : null;
  }

  if (review.type === 'exco' && data) {
    const url = review.report === 'Interview' ? `/api/documents/vacancies/${review.vacancyId}/interview-report`
      : review.report === 'Stage' ? `/api/documents/stages/${review.stageId}/report`
        : data.hasCommitteeReport ? `/api/documents/vacancies/${review.vacancyId}/shortlisting-report` : null;
    const printSheet = async () => {
      const problem = await printFromApi(staffClient, `/api/documents/vacancies/${review.vacancyId}/exco-shortlist`);
      if (problem) setError(problem);
    };
    body = (
      <>
        <p style={{ margin: 0 }}>
          {review.viewOnly ? `The ${data.what} is with the DHRA to present to EXCO.` : `The ${data.what} is with you to present to EXCO.`}
          {' '}HR records EXCO’s decision with the final report and EXCO’s minute; this item clears then.
        </p>
        {review.report === 'Shortlisting' && data.awaiting && (
          <div>
            <h3>Proposed for interview</h3>
            <table className="ws-table"><tbody>
              {data.awaiting.map((a) => <tr key={a.applicationId}><td><span className="t">{a.candidateName}</span></td></tr>)}
            </tbody></table>
          </div>
        )}
        <div>{url
          ? <ReportButton url={url} title={data.what[0].toUpperCase() + data.what.slice(1)}>Open the {data.what}</ReportButton>
          : <Button variant="secondary" onClick={printSheet}>Print the shortlist for EXCO</Button>}</div>
        <div>{vacancyLink('interviews', 'Open the vacancy’s Interviews tab')} for EXCO’s earlier decisions.</div>
      </>
    );
  }

  if (review.type === 'org' && data) {
    const word = ORG_WORD[data.entity];
    const isImport = data.entity === 'import';
    body = <KeyValues rows={[...data.rows, ['Added by', item.context.replace(/^(Proposed|Added|Imported) by /, '').replace(/\.$/, '')]]} />;
    footer = (
      <>
        {!isImport && <Button variant="ghost" style={{ color: 'var(--color-danger)' }} disabled={busy} onClick={() => setAsking('reject')}>Reject</Button>}
        <Button loading={busy} loadingText="Approving..." onClick={() => run(() => approveOrg(data.entity, data.id), `${word} approved.`)}>
          {isImport ? 'Approve all' : 'Approve'}
        </Button>
      </>
    );
    if (asking) {
      reasonDialog = (
        <ReasonDialog title={`Reject ${word.toLowerCase()} — ${data.name}`} label="Reason" confirmLabel={`Reject ${word.toLowerCase()}`} danger
          onClose={() => setAsking(null)}
          onSubmit={async (reason) => {
            await rejectOrg(data.entity, data.id, reason);
            setAsking(null);
            onDone(`${word} rejected.`);
          }} />
      );
    }
  }

  return (
    <>
      <SidePanel title={item.title} eyebrow={<>{item.kind}{item.due && <> · <span className={`ws-due${item.overdue ? ' over' : ''}`}>{item.due}</span></>}</>}
        onClose={onClose} footer={data && !gone && !review.viewOnly ? footer : null}>
        {review.viewOnly && <Alert type="info" message={review.type === 'exco' ? 'For your information.' : 'Waiting for the DHRA. You can see it here; the DHRA, or whoever they delegate to, decides.'} />}
        {gone && <Alert type="info" message={`This is no longer waiting for you${gone.by ? ` - ${gone.by} dealt with it` : ' - someone else dealt with it'}${gone.action ? ` (${gone.action})` : ''}.`} />}
        <Alert type="error" message={error} />
        {!data && !error && <div className="ws-empty"><Spinner size={18} /></div>}
        {body}
      </SidePanel>
      {reasonDialog}
    </>
  );
}
