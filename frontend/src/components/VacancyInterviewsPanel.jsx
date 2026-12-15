import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarPlus, ArrowRight, ExternalLink } from 'lucide-react';
import Card from './Card';
import Button from './Button';
import Avatar from './Avatar';
import StatusBadge from './StatusBadge';
import InterviewScheduler from './interviews/InterviewScheduler';
import InterviewRoundPanel from './interviews/InterviewRoundPanel';
import ExcoShortlistPanel from './ExcoShortlistPanel';
import InterviewPanel from './InterviewPanel';
import SelectionStages from './SelectionStages';
import { ROUND_LABELS, hintText } from './interviews/formStyles';
import { formatDateTime, venueLabel, resultsDue } from '../utils/interviews';

// Step two of selection, for one vacancy, in order (15 Dec 2026): EXCO's
// decision on the shortlisting report, any cut-off stages, then the interview panel (approved by
// the DHRA), then the bookings - and everyone on the approved interview
// shortlist with where their interview stands. The Interview Hub remains the
// cross-vacancy view.

const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };
const IN_SCOPE = ['Shortlisted', 'InterviewScheduled', 'Interviewed'];

function latestHeld(rounds = []) {
  return [...rounds].filter((r) => !['Cancelled', 'NoShow'].includes(r.status)).sort((a, b) => b.roundNumber - a.roundNumber)[0] || null;
}

// Still waiting for EXCO's signed approval of the shortlist: a first
// interview can't be booked yet (same rule as InterviewScheduler).
const awaitingExco = (a) => !a.excoApprovalId && (a.interviewRounds || []).length === 0;

// Where one candidate's interview stands, as a single phrase + badge.
function stageOf(app) {
  const round = latestHeld(app.interviewRounds);
  if (!round) return { key: 'unscheduled', label: 'Not scheduled', color: 'Pending' };
  if (round.recommendation) return { key: 'decided', label: round.recommendation, color: round.recommendation, round };
  if (resultsDue(round)) return { key: 'results', label: 'Results to record', color: 'Pending', round };
  return { key: 'booked', label: 'Booked', color: 'Scheduled', round };
}

// scheduleRequest: a count the page raises when its header's "Schedule
// interviews" is pressed - each new value opens the scheduler.
export default function VacancyInterviewsPanel({ vacancy, applications, staffRole, onUpdated, onGoToMeritList, scheduleRequest = 0, onScheduleRequestHandled }) {
  const canEdit = (ROLE_RANK[staffRole] || 0) >= ROLE_RANK.Senior_HR_Officer;
  const [scheduler, setScheduler] = useState(false);
  useEffect(() => {
    if (scheduleRequest > 0) {
      if (canEdit) setScheduler(true);
      onScheduleRequestHandled?.();
    }
  }, [scheduleRequest]); // eslint-disable-line react-hooks/exhaustive-deps
  const [openRoundId, setOpenRoundId] = useState(null);
  // The vacancy's interview panel (InterviewPanel reports it): the merit
  // list waits for it to close and for EXCO's decision on its report.
  const [panel, setPanel] = useState(null);
  const panelWaiting = !panel ? ''
    : panel.status !== 'Closed' ? 'The merit list follows the interview panel: close the panel once everyone is scored, then record EXCO\'s decision on its report - that decision is the approved merit list.'
    : !panel.excoDocumentUrl ? 'Every interview has a verdict. Record EXCO\'s decision on the interview report above - that decision is the approved merit list.'
    : '';
  // Interviews are booked once the DHRA has approved the panel; a vacancy
  // that booked before that rule, with no panel, books as before.
  const bookingOpen = panel?.nominationStatus === 'Approved' || (!panel && applications.some((a) => (a.interviewRounds || []).length > 0));

  const apps = applications.filter((a) => IN_SCOPE.includes(a.status))
    .map((a) => ({ app: a, stage: stageOf(a) }))
    .sort((x, y) => (x.app.rank ?? 1e9) - (y.app.rank ?? 1e9));
  const counts = apps.reduce((acc, { stage }) => ({ ...acc, [stage.key]: (acc[stage.key] || 0) + 1 }), {});
  const decided = counts.decided || 0;
  const allDecided = apps.length > 0 && decided === apps.length;
  const rejectedAtInterview = applications.filter((a) => a.status === 'Rejected' && a.interviewRounds?.some((r) => r.recommendation === 'Reject')).length;

  return (
    <div>
      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <strong style={{ fontSize: 16 }}>Interviews</strong>
            <div style={{ ...hintText, marginTop: 4 }}>
              {apps.length} on the interview shortlist · {counts.unscheduled || 0} not scheduled · {(counts.booked || 0) + (counts.results || 0)} in progress · {decided} decided
              {rejectedAtInterview > 0 && ` · ${rejectedAtInterview} not recommended`}
            </div>
            {apps.length > 0 && (
              <div style={{ display: 'flex', height: 6, borderRadius: 999, overflow: 'hidden', background: 'var(--color-bg-subtle)', marginTop: 8, maxWidth: 360 }}>
                <div style={{ width: `${(decided / apps.length) * 100}%`, background: 'var(--color-accent)' }} />
                <div style={{ width: `${(((counts.booked || 0) + (counts.results || 0)) / apps.length) * 100}%`, background: 'var(--color-primary)' }} />
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Link to={`/hr/interviews?tab=scorecards&vacancyId=${vacancy.id}`} style={{ fontSize: 13, alignSelf: 'center', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              Scorecard in Interview Hub <ExternalLink size={12} />
            </Link>
            {canEdit && bookingOpen && apps.some(({ app, stage }) => stage.key === 'unscheduled' && !awaitingExco(app)) && (
              <Button onClick={() => setScheduler(true)}><CalendarPlus size={14} /> Schedule interviews</Button>
            )}
            {!bookingOpen && apps.some(({ app, stage }) => stage.key === 'unscheduled' && !awaitingExco(app)) && (
              <span style={{ ...hintText, alignSelf: 'center' }}>Interviews are booked once the DHRA has approved the interview panel below.</span>
            )}
          </div>
        </div>
      </Card>

      <ExcoShortlistPanel vacancyId={vacancy.id} staffRole={staffRole} onChanged={onUpdated} />

      {/* Cut-off stages between EXCO's approval and the interviews (15 Dec 2026). */}
      <SelectionStages vacancy={vacancy} staffRole={staffRole} onChanged={onUpdated} />

      {/* Interviews scored in the system by the vacancy's panel (UAT, 8 Dec 2026). */}
      <InterviewPanel vacancy={vacancy} staffRole={staffRole} onChanged={onUpdated} onPanel={setPanel} />

      {decided > 0 && (
        <Card accent="var(--color-accent)">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13 }}>
              {panelWaiting
                ? panelWaiting
                : allDecided
                ? 'Every interview has a verdict - rank the candidates on the merit list to decide who is offered the job.'
                : `${decided} candidate${decided === 1 ? ' has' : 's have'} a verdict. You can start the merit list now; the rest join it as their verdicts come in.`}
            </span>
            <Button variant={allDecided && !panelWaiting ? 'primary' : 'secondary'} onClick={onGoToMeritList}>{panelWaiting ? 'See the merit list' : 'Go to merit list'} <ArrowRight size={14} /></Button>
          </div>
        </Card>
      )}

      <Card style={{ padding: 0, overflow: 'hidden' }}>
        {apps.length === 0 && (
          <p style={{ margin: 0, padding: 16, color: 'var(--color-text-muted)' }}>
            Nobody is on an interview shortlist EXCO has approved yet. The committee's result goes to the DHRA from the Committee tab, and EXCO's decision is recorded above.
          </p>
        )}
        {apps.map(({ app, stage }, i) => {
          const round = stage.round;
          return (
            <div key={app.id} className="list-row" style={{
              display: 'grid', gridTemplateColumns: '32px minmax(0, 1fr) auto', gap: 10, alignItems: 'center',
              padding: '10px 12px', borderTop: i === 0 ? 'none' : '1px solid var(--color-border)'
            }}>
              <span style={{ ...hintText, fontVariantNumeric: 'tabular-nums', textAlign: 'center' }}>{app.rank ? `#${app.rank}` : ''}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Avatar name={app.candidate.fullName} size={24} />
                  <strong style={{ fontSize: 14 }}>{app.candidate.fullName}</strong>
                  <span style={hintText}>{app.candidate.candidateType}</span>
                  <StatusBadge status={stage.color} label={stage.label} />
                  {app.meritListStatus && <StatusBadge status={app.meritListStatus} label={`Merit #${app.meritRank} · ${app.meritListStatus}`} />}
                </div>
                <div style={{ ...hintText, marginTop: 4 }}>
                  {round
                    ? <>Round {round.roundNumber} · {formatDateTime(round.scheduledDate)} · {venueLabel(round)}
                      {round.score != null && <> · score <strong>{round.score}</strong></>}
                      {round.status === 'Scheduled' && round.candidateResponse && <> · candidate: {ROUND_LABELS[round.candidateResponse] || round.candidateResponse}</>}</>
                    : 'No interview booked yet'}
                </div>
              </div>
              <div>
                {round && <Button variant="ghost" style={{ padding: '4px 10px' }} onClick={() => setOpenRoundId(round.id)}>Open</Button>}
              </div>
            </div>
          );
        })}
      </Card>

      {scheduler && (
        <InterviewScheduler presetVacancyId={vacancy.id} onClose={() => setScheduler(false)} onScheduled={onUpdated} />
      )}
      {openRoundId && (
        <InterviewRoundPanel roundId={openRoundId} onClose={() => setOpenRoundId(null)} onChanged={onUpdated} />
      )}
    </div>
  );
}
