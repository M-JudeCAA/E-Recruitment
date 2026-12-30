import React, { useState } from 'react';
import staffClient from '../../models/staffApiClient';
import Button from '../Button';
import Alert from '../Alert';
import Modal from '../Modal';
import TextField from '../TextField';
import TextArea from '../TextArea';
import Select from '../Select';
import ReasonDialog from '../ReasonDialog';
import VacancyAdvert from '../VacancyAdvert';
import VacancyAdvertFields from '../VacancyAdvertFields';
import { useConfirm } from '../ConfirmDialog';
import { approveVacancy } from '../../utils/approveVacancy';
import { MenuButton, rankOf, ROLE_RANK } from './ui';
import { AdvertEvidenceFields, appendEvidence } from './AdvertEvidence';
import { DEFAULT_DEADLINE_TIME, deadlineFields, deadlineValue } from '../../utils/deadline';
import { EMPLOYMENT_LABELS as EMPLOYMENT_CATEGORY_LABELS } from '../../utils/employmentCategories';
import { useShowIfBlocking } from '../ErrorDialog';

// Every action on one vacancy, for the header of its workspace page:
// View advert, Edit, and a "⋯" menu (resubmit, return/reject for an
// approver, re-open, readvertise, change posting type, export, close), each
// with the dialog it needs. The rules match the API's: approving, returning
// and rejecting and changing the posting type are Principal HR Officer+;
// re-opening is Manager+;
// closing is Principal HR Officer+; a returned vacancy is resubmitted by HR.
// `primary` is the page's main button, placed last.

// Matches backend/src/utils/vacancyValidation.js's VALID_LOCATIONS.
const LOCATIONS = [
  'Entebbe International Airport', 'UCAA Head Office — Entebbe', 'Kampala HQ',
  'Gulu Aerodrome', 'Jinja Aerodrome', 'Mbarara Aerodrome', 'Fort Portal (Kasese) Aerodrome',
  'Arua Aerodrome', 'Soroti Aerodrome', 'Kidepo Aerodrome'
];
// Candidates can see (or have seen) the vacancy - moving its deadline then needs a reason.
const PUBLISHED_STATUSES = ['Open', 'PartiallyFilled', 'Filled', 'Closed'];

const vacancyToFormFields = (v) => ({
  positionsRequired: v.positionsRequired, postingType: v.postingType,
  // The day and closing time in Kampala (utils/deadline.js).
  deadline: deadlineFields(v.deadline).date, deadlineTime: deadlineFields(v.deadline).time,
  salaryScale: v.salaryScale || '', location: v.location || '', employmentCategory: v.employmentCategory || '',
  internalSalaryRange: v.internalSalaryRange || '', recruiterNotes: v.recruiterNotes || '',
  minimumExperienceYears: v.minimumExperienceYears ?? '', minimumEducationLevel: v.minimumEducationLevel || '',
  preferredFieldOfStudy: v.preferredFieldOfStudy || '', minimumAge: v.minimumAge ?? '', maximumAge: v.maximumAge ?? '',
  minimumFlyingHours: v.minimumFlyingHours ?? '', minimumDegreeClass: v.minimumDegreeClass || '', requiredExamGrades: v.requiredExamGrades || [],
  jobPurpose: v.jobPurpose || '', essentialRequirements: v.essentialRequirements || [],
  desirableRequirements: v.desirableRequirements || [], disqualifyingRequirements: v.disqualifyingRequirements || [],
  generalKnowledge: v.generalKnowledge || [], specialSkills: v.specialSkills || [], desirableQualifications: v.desirableQualifications || []
});

const departmentLabel = (v) => (v.department?.name
  ? `${v.department.name}${v.department.directorate?.name ? `, ${v.department.directorate.name}` : ''}` : null);

const advertFrom = (v, form, extra = {}) => ({
  jobRef: v.jobRef, title: v.title, departmentLabel: departmentLabel(v), reportsToName: v.reportsToPosition?.name,
  salaryScale: form.salaryScale, positionsRequired: form.positionsRequired, deadline: deadlineValue(form.deadline, form.deadlineTime),
  location: form.location, employmentCategory: form.employmentCategory, jobPurpose: form.jobPurpose,
  essentialRequirements: form.essentialRequirements, minimumEducationLevel: form.minimumEducationLevel,
  minimumExperienceYears: form.minimumExperienceYears, preferredFieldOfStudy: form.preferredFieldOfStudy,
  minimumAge: form.minimumAge, maximumAge: form.maximumAge, minimumFlyingHours: form.minimumFlyingHours,
  minimumDegreeClass: form.minimumDegreeClass || null, requiredExamGrades: form.requiredExamGrades, desirableRequirements: form.desirableRequirements,
  generalKnowledge: form.generalKnowledge, specialSkills: form.specialSkills, desirableQualifications: form.desirableQualifications,
  postingType: form.postingType,
  ...extra
});

// The form's fields as the API takes them - the deadline day and its
// closing time as one value.
const toPayload = ({ deadlineTime, deadlineReason, ...fields }) => ({ ...fields, deadline: deadlineValue(fields.deadline, deadlineTime) || null });

const errorText = (err, fallback) => {
  const errs = err.response?.data?.errors;
  return errs ? errs.join('; ') : (err.response?.data?.error || fallback);
};

/** The deadline day and its closing time, 5:00pm unless changed. */
function DeadlineFields({ value, onChange }) {
  return (
    <div style={{ display: 'flex', gap: 8 }}>
      <div style={{ flex: 3, minWidth: 0 }}>
        <TextField label="Deadline" type="date" value={value.deadline} onChange={(e) => onChange({ deadline: e.target.value })} />
      </div>
      <div style={{ flex: 2, minWidth: 0 }}>
        <TextField label="Closing time" type="time" value={value.deadlineTime || DEFAULT_DEADLINE_TIME} hint="5:00pm unless changed"
          onChange={(e) => onChange({ deadlineTime: e.target.value || DEFAULT_DEADLINE_TIME })} />
      </div>
    </div>
  );
}

/** The advert fields form shared by Edit and Readvertise. */
function VacancyForm({ vacancy, form, setForm, mode }) {
  const [customLocation, setCustomLocation] = useState(!!(form.location && !LOCATIONS.includes(form.location)));
  const original = deadlineFields(vacancy.deadline);
  const deadlineMoved = mode === 'edit' && PUBLISHED_STATUSES.includes(vacancy.status)
    && deadlineValue(form.deadline, form.deadlineTime) !== deadlineValue(original.date, original.time);
  return (
    <>
      <TextField label="Positions required" type="number" min="1" value={form.positionsRequired}
        onChange={(e) => setForm({ ...form, positionsRequired: Number(e.target.value) })} />
      {/* Posting type can only change here before approval; once a vacancy
          is live it changes through the audited "Change to ..." action
          (the API refuses it here, USE_POSTING_TYPE_TRANSITION). */}
      <Select label="Posting type" value={form.postingType} onChange={(e) => setForm({ ...form, postingType: e.target.value })} required
        disabled={mode === 'edit' && !['PendingApproval', 'Returned'].includes(vacancy.status)}
        hint={mode === 'edit' && !['PendingApproval', 'Returned'].includes(vacancy.status)
          ? 'Approved vacancies change posting type with "Change to ..." in the actions menu.' : undefined}>
        <option value="">Select one</option>
        <option value="Internal">Internal only</option>
        <option value="External">External only</option>
      </Select>
      <DeadlineFields value={form} onChange={(next) => setForm({ ...form, ...next })} />
      {deadlineMoved && (
        <TextField label="Reason for changing the deadline" required value={form.deadlineReason || ''}
          hint="Candidates can already see this vacancy, so the change and its reason are kept in the vacancy's history."
          onChange={(e) => setForm({ ...form, deadlineReason: e.target.value })} />
      )}
      <TextField label="Salary level / scale" value={form.salaryScale} onChange={(e) => setForm({ ...form, salaryScale: e.target.value })} />
      <Select label="Location" value={customLocation ? '__custom__' : form.location}
        onChange={(e) => {
          if (e.target.value === '__custom__') setCustomLocation(true);
          else { setCustomLocation(false); setForm({ ...form, location: e.target.value }); }
        }}>
        <option value="">Not specified</option>
        {LOCATIONS.map((loc) => <option key={loc} value={loc}>{loc}</option>)}
        <option value="__custom__">Other (specify)</option>
      </Select>
      {customLocation && (
        <TextField label="Custom location" placeholder="e.g. a new site not listed above" value={form.location}
          onChange={(e) => setForm({ ...form, location: e.target.value })} />
      )}
      <Select label="Employment category" value={form.employmentCategory} onChange={(e) => setForm({ ...form, employmentCategory: e.target.value })}>
        <option value="">Not specified</option>
        {Object.entries(EMPLOYMENT_CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </Select>
      <TextField label="Internal salary range (HR only - never shown to candidates)" value={form.internalSalaryRange}
        onChange={(e) => setForm({ ...form, internalSalaryRange: e.target.value })} />
      <TextArea label="Notes for recruiters (HR only)" rows={2} value={form.recruiterNotes}
        onChange={(e) => setForm({ ...form, recruiterNotes: e.target.value })} />
      <VacancyAdvertFields values={form} onChange={(patch) => setForm((prev) => ({ ...prev, ...patch }))} />
    </>
  );
}

export default function VacancyActions({ vacancy: v, staffRole, onChanged, primary }) {
  const confirm = useConfirm();
  const showIfBlocking = useShowIfBlocking();
  const rank = rankOf(staffRole);
  const isApprover = rank >= ROLE_RANK.Principal_HR_Officer;
  const isManager = rank >= ROLE_RANK.Manager;
  const [dialog, setDialog] = useState(null); // 'edit' | 'readvertise' | 'transition' | 'close' | 'closeChoice' | 'return' | 'reject' | 'advert'
  const [form, setForm] = useState({});
  const [preview, setPreview] = useState(null);
  const [transition, setTransition] = useState(null);
  const [closing, setClosing] = useState(null); // { reason, inProgress } once the API asks what becomes of the applicants
  const [closeForm, setCloseForm] = useState({ reason: '', files: [], note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const done = (message) => { setDialog(null); setError(''); onChanged?.(message); };
  const run = async (fn, message, fallback) => {
    setBusy(true); setError('');
    try {
      const ok = await fn();
      if (ok !== false) done(message);
    } catch (err) {
      // In a dialog the error shows there; from the menu it goes to the page.
      // A refusal that blocks the action outright opens the error dialog instead.
      if (showIfBlocking(err)) return;
      const text = errorText(err, fallback);
      if (dialog) setError(text); else onChanged?.(null, text);
    } finally {
      setBusy(false);
    }
  };

  const openForm = (kind) => { setForm(vacancyToFormFields(v)); setError(''); setDialog(kind); };

  // Closing sends the reason with the evidence of the advert (multipart);
  // with people still in it, 'continue' or 'end' too (see the dialog).
  const closeRequest = (inFlight) => {
    const body = appendEvidence(new FormData(), closeForm.files, closeForm.note);
    body.append('reason', closeForm.reason.trim());
    if (inFlight) body.append('inFlight', inFlight);
    return staffClient.patch(`/api/vacancies/${v.id}/close`, body);
  };
  // A vacancy awaiting approval was never advertised; one with evidence on file
  // (closed before and re-opened) needs no more.
  const evidenceRequired = v.status !== 'PendingApproval' && !(v.advertEvidence || []).length;
  const submitClose = async () => {
    if (closeForm.reason.trim().length < 3) { setError('Please give a reason.'); return; }
    if (evidenceRequired && !closeForm.files.length) { setError('Attach evidence that the vacancy was advertised.'); return; }
    setBusy(true); setError('');
    try {
      await closeRequest();
      done('Vacancy closed.');
    } catch (err) {
      // People are still in it: the API wants to know what becomes of them.
      if (err.response?.data?.code === 'VACANCY_HAS_WORK_IN_PROGRESS') {
        setClosing({ inProgress: err.response.data.inProgress || {} });
        setDialog('closeChoice');
      } else {
        setError(errorText(err, 'Could not close the vacancy'));
      }
    } finally {
      setBusy(false);
    }
  };
  const closeWith = (inFlight) => run(
    () => closeRequest(inFlight),
    inFlight === 'end' ? 'Vacancy closed and the recruitment ended - the applicants have been told.' : 'Vacancy closed. Selection continues with the applicants already in.',
    'Could not close the vacancy'
  );


  const toDateInputValue = (date) => deadlineFields(date).date;
  const live = ['Open', 'PartiallyFilled'].includes(v.status);
  const transitionDeadlinePassed = v.deadline && new Date(v.deadline) < new Date();

  const items = [
    v.status === 'Returned' && { label: 'Resubmit for approval', onClick: () => run(() => staffClient.patch(`/api/vacancies/${v.id}/resubmit`), 'Resubmitted for approval.', 'Could not resubmit the vacancy') },
    v.status === 'PendingApproval' && isApprover && { label: 'Return for changes', onClick: () => setDialog('return') },
    v.status === 'PendingApproval' && isApprover && { label: 'Reject', danger: true, onClick: () => setDialog('reject') },
    v.status === 'Closed' && isManager && { label: 'Re-open', onClick: () => run(async () => Boolean(await approveVacancy(v, confirm)), 'Vacancy re-opened.', 'Could not re-open the vacancy') },
    v.status === 'Closed' && { label: 'Readvertise…', onClick: () => openForm('readvertise') },
    live && isApprover && (v.postingTypeLocked
      ? { label: 'Posting type locked', disabled: true, hint: 'The posting type was changed after the deadline had passed, so it is now fixed.', onClick: () => {} }
      : { label: `Change to ${v.postingType === 'Internal' ? 'External' : 'Internal'}…`, onClick: () => { setTransition({ target: v.postingType === 'Internal' ? 'External' : 'Internal', deadline: deadlineFields(v.deadline).date, deadlineTime: deadlineFields(v.deadline).time }); setError(''); setDialog('transition'); } }),
    !['Closed', 'Returned', 'Rejected'].includes(v.status) && rank >= ROLE_RANK.Principal_HR_Officer && { divider: true },
    !['Closed', 'Returned', 'Rejected'].includes(v.status) && rank >= ROLE_RANK.Principal_HR_Officer && { label: 'Close vacancy…', danger: true, onClick: () => { setCloseForm({ reason: '', files: [], note: '' }); setError(''); setDialog('close'); } }
  ];

  return (
    <>
      <Button variant="ghost" onClick={() => setDialog('advert')}>View advert</Button>
      {v.status !== 'Rejected' && v.status !== 'Closed' && <Button variant="ghost" onClick={() => openForm('edit')}>Edit</Button>}
      <MenuButton items={items} />
      {primary}

      {dialog === 'advert' && (
        <Modal title="Advert as candidates see it" onClose={() => setDialog(null)} maxWidth={720}
          footer={<Button variant="ghost" onClick={() => setDialog(null)}>Close</Button>}>
          <VacancyAdvert {...advertFrom(v, vacancyToFormFields(v))} />
        </Modal>
      )}

      {(dialog === 'edit' || dialog === 'readvertise') && (
        <Modal
          title={dialog === 'edit' ? `Edit vacancy — ${v.jobRef}` : `Readvertise — ${v.jobRef}`}
          onClose={() => setDialog(null)} maxWidth={640}
          footer={<>
            <Button variant="ghost" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="secondary" disabled={busy} onClick={() => setPreview(advertFrom(v, form, dialog === 'readvertise' ? { jobRef: undefined, readvertised: true } : {}))}>Preview advert</Button>
            {dialog === 'edit' ? (
              <Button loading={busy} loadingText="Saving..." onClick={() => run(() => {
                return staffClient.patch(`/api/vacancies/${v.id}`, { ...toPayload(form), reason: form.deadlineReason || undefined });
              }, 'Changes saved.', 'Could not save changes')}>Save changes</Button>
            ) : (
              <Button loading={busy} loadingText="Publishing..." onClick={() => run(() => staffClient.post(`/api/vacancies/${v.id}/readvertise`, toPayload(form)),
                'Readvertised as a new vacancy - it needs approval before it goes live.', 'Could not readvertise this vacancy')}>Publish for approval</Button>
            )}
          </>}
        >
          <Alert type="error" message={error} />
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 0 }}>
            {dialog === 'edit'
              ? 'Title, department and "reports to" are fixed when the vacancy is created and cannot be changed here.'
              : <>This creates a new vacancy for the same position, filled in from <strong>{v.title}</strong>. Check the details or change anything before publishing. It needs approval again before candidates can see it.</>}
          </p>
          <VacancyForm vacancy={v} form={form} setForm={setForm} mode={dialog} />
        </Modal>
      )}

      {dialog === 'transition' && transition && (
        <Modal title={`Change posting type — ${v.jobRef}`} onClose={() => setDialog(null)}
          footer={<>
            <Button variant="ghost" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
            <Button loading={busy} loadingText="Changing..." onClick={() => run(() => staffClient.patch(`/api/vacancies/${v.id}/transition-posting-type`, {
              postingType: transition.target, deadline: deadlineValue(transition.deadline, transition.deadlineTime) || null
            }), `Now advertised as ${transition.target}.`, 'Could not change the posting type')}>Change to {transition.target}</Button>
          </>}>
          <Alert type="error" message={error} />
          <p style={{ fontSize: 13, marginTop: 0 }}>
            Change this vacancy from <strong>{v.postingType}</strong> to <strong>{transition.target}</strong>. The change is kept in its history.
            {transitionDeadlinePassed ? ' The deadline has passed, so this will be the last posting-type change allowed on it.' : ''}
          </p>
          {transitionDeadlinePassed && <Alert type="info" message="Candidates can't apply under the new posting type unless you extend the deadline below." />}
          <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            {[1, 5, 10].map((days) => (
              <Button key={days} variant="ghost" style={{ padding: '4px 10px' }} onClick={() => {
                const d = new Date(); d.setDate(d.getDate() + days);
                setTransition({ ...transition, deadline: toDateInputValue(d) });
              }}>+{days} day{days > 1 ? 's' : ''}</Button>
            ))}
          </div>
          <DeadlineFields value={transition} onChange={(next) => setTransition({ ...transition, ...next })} />
          <p style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Leave it as it is to keep the current deadline.</p>
        </Modal>
      )}

      {dialog === 'close' && (
        <Modal title={`Close vacancy — ${v.jobRef}`} onClose={busy ? undefined : () => setDialog(null)}
          footer={<>
            <Button variant="ghost" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
            <Button disabled={busy} onClick={submitClose} style={{ background: 'var(--color-danger)', borderColor: 'var(--color-danger)' }}>
              {busy ? 'Closing...' : 'Close vacancy'}
            </Button>
          </>}>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 0 }}>
            Closing takes the vacancy off the jobs board and stops new applications. It can be re-opened later. The reason
            {v.status === 'PendingApproval' ? '' : ' and the evidence of the advert'} are kept in its history.
          </p>
          <Alert type="error" message={error} />
          {v.status !== 'PendingApproval' && (
            <AdvertEvidenceFields vacancy={v} required={evidenceRequired}
              files={closeForm.files} onFilesChange={(files) => { setCloseForm((f) => ({ ...f, files })); if (files.length) setError(''); }}
              note={closeForm.note} onNoteChange={(note) => setCloseForm((f) => ({ ...f, note }))} />
          )}
          <TextArea label="Reason for closing" required value={closeForm.reason} maxLength={2000}
            onChange={(e) => setCloseForm((f) => ({ ...f, reason: e.target.value }))} />
        </Modal>
      )}

      {dialog === 'closeChoice' && closing && (
        <Modal title={`Close vacancy — ${v.jobRef}`} onClose={busy ? undefined : () => setDialog(null)} maxWidth={560}
          footer={<>
            <Button variant="ghost" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="secondary" disabled={busy} onClick={() => closeWith('continue')}>Close, selection continues</Button>
            <Button disabled={busy} style={{ background: 'var(--color-danger)', borderColor: 'var(--color-danger)' }}
              onClick={() => closeWith('end')}>End the recruitment</Button>
          </>}>
          <Alert type="error" message={error} />
          <p style={{ fontSize: 13, marginTop: 0 }}>This vacancy still has people in it:</p>
          <ul style={{ fontSize: 13, marginTop: 0 }}>
            {closing.inProgress.applications > 0 && <li>{closing.inProgress.applications} application{closing.inProgress.applications === 1 ? '' : 's'} still being considered</li>}
            {closing.inProgress.scheduledInterviews > 0 && <li>{closing.inProgress.scheduledInterviews} interview{closing.inProgress.scheduledInterviews === 1 ? '' : 's'} booked</li>}
            {closing.inProgress.openOffers > 0 && <li>{closing.inProgress.openOffers} offer{closing.inProgress.openOffers === 1 ? '' : 's'} not yet answered</li>}
            {closing.inProgress.acceptedNotHired > 0 && <li>{closing.inProgress.acceptedNotHired} accepted offer{closing.inProgress.acceptedNotHired === 1 ? '' : 's'} not yet marked hired</li>}
          </ul>
          <p style={{ fontSize: 13 }}>
            <strong>Close, selection continues</strong> only takes the advert down: no new applications, and everything above carries on as it is.
          </p>
          <p style={{ fontSize: 13, marginBottom: 0 }}>
            <strong>End the recruitment</strong> stops it here: unanswered offers are withdrawn, booked interviews are cancelled, and every
            applicant still being considered is told UCAA is no longer recruiting for this vacancy.
            {closing.inProgress.acceptedNotHired > 0 ? ' It is not possible while an accepted offer is waiting - mark that candidate hired, or have a Manager withdraw the offer, first.' : ''}
          </p>
        </Modal>
      )}

      {(dialog === 'return' || dialog === 'reject') && (
        <ReasonDialog
          title={`${dialog === 'return' ? 'Return' : 'Reject'} vacancy — ${v.jobRef}`}
          intro={dialog === 'return' ? 'HR sees your comment, changes the vacancy and resubmits it.' : 'Rejecting is final. HR sees your reason.'}
          label={dialog === 'return' ? 'What needs to change' : 'Reason'}
          confirmLabel={dialog === 'return' ? 'Return for changes' : 'Reject vacancy'} danger={dialog === 'reject'}
          onClose={() => setDialog(null)}
          onSubmit={async (reason) => { await staffClient.patch(`/api/vacancies/${v.id}/${dialog}`, { reason }); done(dialog === 'return' ? 'Returned to HR for changes.' : 'Vacancy rejected.'); }} />
      )}

      {preview && (
        <Modal title="Advert preview" onClose={() => setPreview(null)} maxWidth={720}
          footer={<Button variant="ghost" onClick={() => setPreview(null)}>Close</Button>}>
          <VacancyAdvert {...preview} />
        </Modal>
      )}

    </>
  );
}
