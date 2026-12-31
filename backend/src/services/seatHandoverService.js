const crypto = require('crypto');
const prisma = require('../config/db');
const { AppError } = require('../utils/errorResponse');
const { validateEmail } = require('../utils/validators');
const { sendMail } = require('../utils/mailer');
const { escapeHtml } = require('../utils/interviewFormat');
const { formatAs } = require('../utils/textCase');
const { internalDomains } = require('./entraAuthService');
const conflictOfInterest = require('./conflictOfInterestService');
const auditService = require('./auditService');
const { notify } = require('./notificationService');
const { notifyApprovers } = require('./approvalNotificationService');

// Handing over a seat (17 Dec 2026): a member of a shortlisting committee,
// an interview panelist or a cut-off stage's assessor who can't go on is
// replaced by someone else for the rest of the exercise. The member asks
// on their own link, or HR asks for them; a Principal HR Officer or above
// approves (not whoever asked, nor on their authority) - HR's request can
// be approved at once by a PHRO+ ("Approve now").
//
// What was submitted stays and counts, under the member who gave it; what
// they had only started is dropped. The substitute takes the seat as it
// stands - the chair's or the secretary's role with it - and picks up the
// rest: a committee member who hadn't submitted hands over their applicants
// to rate (their draft ratings cleared); a panelist's or assessor's
// substitute scores the candidates the member hadn't submitted, and can't
// change what they had (utils/seats.js seatWork, 409 SEAT_ALREADY_SCORED).
// The member's row stays, marked replaced (replacedAt, replacedById), so
// the reports name them for the work they did; their link stops working
// while the exercise runs (410 SEAT_HANDED_OVER) and opens only the
// report to sign once it closes. A handover is final for the exercise.

const MIN_REASON = 10;

// What each kind of seat is, and how to work with it.
const KINDS = {
  Shortlisting: {
    what: 'shortlisting committee',
    seat: 'committee member',
    tab: 'committee',
    table: 'shortlistMember',
    parentKey: 'exerciseId',
    load: async (id) => {
      const exercise = await prisma.shortlistExercise.findUnique({
        where: { id }, include: { members: true, vacancy: { select: { id: true, jobRef: true, title: true } } }
      });
      return exercise && { source: exercise, seats: exercise.members, vacancy: exercise.vacancy };
    },
    // Members change only once the DHRA approved them, and until it closes.
    openProblem: (src) => (src.nominationStatus !== 'Approved'
      ? 'The DHRA has not approved this committee yet - change its members instead'
      : !['Setup', 'Rating', 'Moderation'].includes(src.status) ? 'This committee has closed' : null),
    sourceOf: (seat) => seat.exerciseId
  },
  Interview: {
    what: 'interview panel',
    seat: 'panelist',
    tab: 'interviews',
    table: 'interviewPanelist',
    parentKey: 'panelId',
    load: async (id) => {
      const panel = await prisma.interviewPanel.findUnique({
        where: { id }, include: { panelists: true, vacancy: { select: { id: true, jobRef: true, title: true } } }
      });
      return panel && { source: panel, seats: panel.panelists, vacancy: panel.vacancy };
    },
    openProblem: (src) => (src.nominationStatus !== 'Approved'
      ? 'The DHRA has not approved this panel yet - change its panelists instead'
      : !['Setup', 'Scoring'].includes(src.status) ? 'This panel has closed' : null),
    sourceOf: (seat) => seat.panelId
  },
  Stage: {
    what: 'assessors',
    seat: 'assessor',
    tab: 'interviews',
    table: 'selectionStageAssessor',
    parentKey: 'stageId',
    load: async (id) => {
      const stage = await prisma.selectionStage.findUnique({
        where: { id }, include: { assessors: true, vacancy: { select: { id: true, jobRef: true, title: true } } }
      });
      return stage && { source: stage, seats: stage.assessors, vacancy: stage.vacancy };
    },
    // Before results open HR simply changes the assessors.
    openProblem: (src) => (src.recordedBy !== 'Panel' ? 'HR records this stage\'s results - it has no assessors'
      : src.status === 'Setup' ? 'The stage hasn\'t opened yet - change its assessors instead'
        : src.status !== 'Recording' ? 'This stage\'s results are closed' : null),
    sourceOf: (seat) => seat.stageId
  }
};

const kindOf = (kind) => {
  const k = KINDS[kind];
  if (!k) throw new AppError('Unknown kind of seat', 400, 'INVALID_KIND');
  return k;
};
const whatOf = (kind, source) => (kind === 'Stage' ? `${source.name} assessors` : KINDS[kind].what);
const job = (vacancy) => `${vacancy.jobRef} ${vacancy.title}`;
const isInternalEmail = (email) => internalDomains().includes(String(email).split('@')[1]?.toLowerCase());
const newToken = () => crypto.randomBytes(32).toString('hex');

async function loadSeat(kind, seatId) {
  const k = kindOf(kind);
  const seat = await prisma[k.table].findUnique({ where: { id: Number(seatId) } });
  if (!seat) throw new AppError(`That ${k.seat} was not found`, 404, 'SEAT_NOT_FOUND');
  const loaded = await k.load(k.sourceOf(seat));
  return { k, seat, ...loaded };
}

// The substitute: a name and email, not anyone on it now or before, not an
// applicant; from outside UCAA only with a reason.
async function substituteProblems(kind, loaded, input) {
  const name = formatAs('name', typeof input.name === 'string' ? input.name.trim() : '');
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (name.length < 2) throw new AppError('Enter the name of the person taking over', 400, 'NAME_REQUIRED');
  if (!validateEmail(email)) throw new AppError('Enter a valid email for the person taking over - their private link is sent there', 400, 'INVALID_EMAIL');
  if (loaded.seats.some((s) => s.email.toLowerCase() === email)) {
    throw new AppError(`${name} is already on the ${whatOf(kind, loaded.source)} (or was)`, 409, 'ALREADY_A_MEMBER');
  }
  const applicant = await conflictOfInterest.applicantAmong(loaded.vacancy.id, [{ name, email }]);
  if (applicant) throw new AppError(`${name} has applied for this vacancy, so they cannot take this place`, 422, 'SUBSTITUTE_IS_APPLICANT');
  let externalReason = null;
  if (!isInternalEmail(email)) {
    externalReason = typeof input.externalReason === 'string' ? input.externalReason.trim().slice(0, 2000) : '';
    if (externalReason.length < MIN_REASON) {
      throw new AppError('This is not a UCAA address. Someone from outside UCAA is a special case - give the reason they are needed.', 422, 'EXTERNAL_REASON_REQUIRED');
    }
  }
  const title = kind === 'Interview' && typeof input.title === 'string' ? formatAs('title', input.title.trim()).slice(0, 191) || null : null;
  return { name, email, externalReason, title };
}

const audit = (vacancyId, action, actor, details) => auditService.record({ entityType: 'Vacancy', entityId: vacancyId, action, actor, details });

/**
 * Ask for a seat to be handed over. by: { via: 'Link' } for the member on
 * their link, { via: 'HR', req } for HR. approveNow (HR, PHRO+ - checked by
 * the caller, who passes canApprove) approves it at once.
 */
async function request(kind, seatId, input, { via, req = null, canApprove = false, approveNow = false } = {}) {
  const loaded = await loadSeat(kind, seatId);
  const { k, seat, source, vacancy } = loaded;
  if (seat.replacedAt) throw new AppError('This place has already been handed over', 409, 'SEAT_HANDED_OVER');
  const problem = k.openProblem(source);
  if (problem) throw new AppError(problem, 409, 'EXERCISE_NOT_OPEN');
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 2000) : '';
  if (reason.length < MIN_REASON) throw new AppError('Say why the place is being handed over (10 characters or more)', 400, 'REASON_REQUIRED');
  const pending = await prisma.seatHandover.findFirst({ where: { kind, fromId: seat.id, status: 'Pending' } });
  if (pending) throw new AppError(`A handover of ${seat.name}'s place to ${pending.name} is already waiting for approval`, 409, 'HANDOVER_PENDING');
  const sub = await substituteProblems(kind, loaded, input);

  const handover = await prisma.seatHandover.create({
    data: {
      vacancyId: vacancy.id, kind, sourceId: source.id, fromId: seat.id, fromName: seat.name,
      name: sub.name, email: sub.email, title: sub.title, externalReason: sub.externalReason, reason,
      requestedVia: via, requestedById: via === 'HR' ? req.user.id : null
    }
  });
  const who = via === 'HR' ? (req.user.name || 'HR') : seat.name;
  await audit(vacancy.id, `Handover asked: ${seat.name}'s place on the ${whatOf(kind, source)} to ${sub.name}`, via === 'HR' ? auditService.actorFrom(req) : {}, {
    handoverId: handover.id, from: seat.name, to: sub.name, email: sub.email, reason, requestedBy: who
  });

  if (via === 'HR' && approveNow && canApprove) {
    return decide(handover.id, 'approve', { req, selfApproveOk: true });
  }
  await notifyApprovers('seatHandover', {
    taskId: handover.id,
    vacancyId: vacancy.id,
    excludeIds: via === 'HR' ? [req.user.id, req.actingAsDelegateFor].filter(Boolean) : [],
    message: `${who} asked for ${seat.name}'s place on the ${whatOf(kind, source)} for ${job(vacancy)} to go to ${sub.name}, for your approval.`
  });
  return { handover };
}

// The work that moves with the seat, inside the approval's transaction.
async function moveWork(tx, kind, from, to, source) {
  if (kind === 'Shortlisting') {
    if (!from.submittedAt) {
      // Their applicants go to the substitute to rate afresh.
      await tx.shortlistRating.deleteMany({ where: { assignment: { memberId: from.id } } });
      await tx.shortlistAssignment.updateMany({ where: { memberId: from.id }, data: { memberId: to.id, conflictAt: null, conflictReason: null } });
    }
    // Ruling in the chair's place for an applicant passes to the substitute.
    const acting = Array.isArray(source.actingChairs) ? source.actingChairs : [];
    if (acting.some((a) => a.memberId === from.id)) {
      await tx.shortlistExercise.update({
        where: { id: source.id },
        data: { actingChairs: acting.map((a) => (a.memberId === from.id ? { ...a, memberId: to.id } : a)) }
      });
    }
  } else if (kind === 'Interview') {
    await tx.interviewScore.deleteMany({ where: { panelistId: from.id, submittedAt: null, conflictAt: null } });
  } else {
    await tx.selectionStageMark.deleteMany({ where: { assessorId: from.id, submittedAt: null } });
  }
}

/**
 * Approve or refuse a pending handover. decision: 'approve' | 'reject'.
 * req: the approver's (a PHRO+, checked by the caller). Not whoever asked
 * for it, nor on their authority (403 SELF_APPROVAL) - unless approving
 * their own request at once (selfApproveOk).
 */
async function decide(handoverId, decision, { req, reason = null, selfApproveOk = false } = {}) {
  const handover = await prisma.seatHandover.findUnique({ where: { id: Number(handoverId) } });
  if (!handover) throw new AppError('That handover was not found', 404, 'HANDOVER_NOT_FOUND');
  if (handover.status !== 'Pending') throw new AppError('This handover has already been dealt with', 409, 'HANDOVER_DECIDED');
  const actingIds = [req.user.id, req.actingAsDelegateFor].filter((id) => id != null);
  if (!selfApproveOk && handover.requestedById && actingIds.includes(handover.requestedById)) {
    throw new AppError('You asked for this handover, so someone else approves it', 403, 'SELF_APPROVAL');
  }
  const k = kindOf(handover.kind);
  const loaded = await k.load(handover.sourceId);
  const now = new Date();

  if (decision === 'reject') {
    const why = typeof reason === 'string' ? reason.trim().slice(0, 2000) : '';
    if (why.length < MIN_REASON) throw new AppError('Say why the handover is refused (10 characters or more)', 400, 'REASON_REQUIRED');
    const done = await prisma.seatHandover.updateMany({
      where: { id: handover.id, status: 'Pending' }, data: { status: 'Rejected', decidedById: req.user.id, decidedAt: now, decisionReason: why }
    });
    if (done.count === 0) throw new AppError('This handover has already been dealt with', 409, 'HANDOVER_DECIDED');
    await audit(handover.vacancyId, `Handover refused: ${handover.fromName}'s place to ${handover.name}`, auditService.actorFrom(req), { handoverId: handover.id, reason: why });
    const from = loaded?.seats.find((s) => s.id === handover.fromId);
    await afterRefused(handover, loaded, from, why);
    return { handover: { ...handover, status: 'Rejected', decisionReason: why } };
  }

  // Approving: everything checked again as it stands now.
  if (!loaded) throw new AppError('That exercise no longer exists', 404, 'SEAT_NOT_FOUND');
  const from = loaded.seats.find((s) => s.id === handover.fromId);
  if (!from || from.replacedAt) throw new AppError('This place has already been handed over', 409, 'SEAT_HANDED_OVER');
  const problem = k.openProblem(loaded.source);
  if (problem) throw new AppError(problem, 409, 'EXERCISE_NOT_OPEN');
  await substituteProblems(handover.kind, loaded, handover);

  const substitute = await prisma.$transaction(async (tx) => {
    const to = await tx[k.table].create({
      data: {
        [k.parentKey]: handover.sourceId,
        name: handover.name,
        email: handover.email,
        token: newToken(),
        replacesId: from.id,
        ...(handover.kind !== 'Stage' ? {
          isChair: from.isChair, isSecretary: from.isSecretary, externalReason: handover.externalReason
        } : {}),
        ...(handover.kind === 'Interview' ? { title: handover.title } : {}),
        // A committee member who had submitted: the seat's ratings are in.
        ...(handover.kind === 'Shortlisting' && from.submittedAt ? { submittedAt: from.submittedAt } : {})
      }
    });
    const moved = await tx[k.table].updateMany({ where: { id: from.id, replacedAt: null }, data: { replacedAt: now, replacedById: to.id } });
    if (moved.count === 0) throw new AppError('This place has already been handed over', 409, 'SEAT_HANDED_OVER');
    await moveWork(tx, handover.kind, from, to, loaded.source);
    const marked = await tx.seatHandover.updateMany({
      where: { id: handover.id, status: 'Pending' }, data: { status: 'Approved', toId: to.id, decidedById: req.user.id, decidedAt: now }
    });
    if (marked.count === 0) throw new AppError('This handover has already been dealt with', 409, 'HANDOVER_DECIDED');
    return to;
  });

  await audit(handover.vacancyId, `Place handed over: ${from.name} to ${substitute.name} (${whatOf(handover.kind, loaded.source)})`, auditService.actorFrom(req), {
    handoverId: handover.id, from: from.name, to: substitute.name, email: substitute.email, reason: handover.reason,
    role: from.isChair ? 'chair' : from.isSecretary ? 'secretary' : null
  });
  await afterApproved(handover, loaded, from, substitute, req);
  return { handover: { ...handover, status: 'Approved', toId: substitute.id }, substitute };
}

/** The member withdraws their own request on their link, or HR its own. */
async function withdraw(handoverId, { seatId = null, req = null } = {}) {
  const handover = await prisma.seatHandover.findUnique({ where: { id: Number(handoverId) } });
  if (!handover || (seatId != null && handover.fromId !== seatId)) throw new AppError('That handover was not found', 404, 'HANDOVER_NOT_FOUND');
  if (req && handover.requestedById !== req.user.id) throw new AppError('Only whoever asked for the handover can withdraw it - an approver refuses it instead', 403, 'NOT_YOUR_REQUEST');
  const done = await prisma.seatHandover.updateMany({ where: { id: handover.id, status: 'Pending' }, data: { status: 'Withdrawn', decidedAt: new Date() } });
  if (done.count === 0) throw new AppError('This handover has already been dealt with', 409, 'HANDOVER_DECIDED');
  await audit(handover.vacancyId, `Handover withdrawn: ${handover.fromName}'s place to ${handover.name}`, req ? auditService.actorFrom(req) : {}, { handoverId: handover.id });
  return { handover: { ...handover, status: 'Withdrawn' } };
}

// --- who is told ---

function linkOf(kind, seat) {
  // Loaded here, not at the top: these controllers load this service.
  if (kind === 'Shortlisting') return require('../controllers/shortlistCommitteeController').linkFor(seat);
  if (kind === 'Interview') return require('../controllers/interviewPanelController').linkFor(seat);
  return require('../controllers/selectionStageController').linkFor(seat);
}

const roleWords = (kind, seat, source) => (kind === 'Stage' ? `an assessor for the ${source.name}`
  : seat.isChair ? `chair of the ${KINDS[kind].what}` : seat.isSecretary ? `secretary of the ${KINDS[kind].what}` : `a member of the ${KINDS[kind].what}`);

// What the substitute does from here, by where the exercise stands.
function nextWords(kind, source, from, to) {
  const before = escapeHtml(from.name);
  if (kind === 'Shortlisting') {
    if (source.status === 'Setup') {
      return to.isChair || to.isSecretary
        ? `<p>Rating hasn't opened yet. Your link shows the assessment sheet, which the ${to.isSecretary ? 'secretary' : 'secretary (or you, if there is none)'} locks before the chair opens rating.</p>`
        : '<p>Rating hasn\'t opened yet - we will email you your link when it does.</p>';
    }
    if (to.isSecretary) return '<p>As secretary you don\'t rate: your link shows how the committee\'s work stands, and you can close the exercise at the end.</p>';
    return from.submittedAt
      ? `<p>${before} had already submitted their ratings, which stand. You take part in the committee's joint review from your link.</p>`
      : `<p>Please rate the applicants ${before} was given - anything they had started has been cleared - and submit your ratings from your link.</p>`;
  }
  if (kind === 'Interview') {
    if (source.status === 'Setup') {
      return to.isChair || to.isSecretary
        ? '<p>Scoring hasn\'t opened yet. Your link shows the score sheet, which the secretary locks before the chair opens scoring.</p>'
        : '<p>Scoring hasn\'t opened yet - we will email you your link when it does.</p>';
    }
    if (to.isSecretary) return '<p>As secretary you don\'t score: you enter the panelists\' marks from their signed sheets and the candidates\' other assessment marks, and can close the panel at the end.</p>';
    return `<p>Marks ${before} gave stand. Score each candidate they had not on the paper score sheet - the secretary enters your marks, and you confirm them on your link.</p>`;
  }
  return `<p>Results ${before} submitted stand. Record the others on your link.</p>`;
}

async function afterApproved(handover, loaded, from, to, req) {
  const { vacancy, source } = loaded;
  const kind = handover.kind;
  const what = whatOf(kind, source);
  // A committee member or panelist in Setup who is neither chair nor secretary has no link yet.
  const linkWorks = !(kind !== 'Stage' && source.status === 'Setup' && !to.isChair && !to.isSecretary);
  await sendMail({
    from: 'public',
    to: to.email,
    subject: `You are taking over a place on the ${what} - ${job(vacancy)}`,
    html: `<p>Dear ${escapeHtml(to.name)},</p>
<p>${escapeHtml(from.name)} can no longer continue as ${escapeHtml(roleWords(kind, from, source))} for <strong>${escapeHtml(job(vacancy))}</strong>, and you take over their place.</p>
${nextWords(kind, source, from, to)}
${linkWorks ? `<p>Your private link (please don't share it): <a href="${linkOf(kind, to)}">${linkOf(kind, to)}</a></p>` : ''}
<p>UCAA Human Resources</p>`
  }).catch((err) => console.error(`Handover email to ${to.email} failed:`, err.message));
  await sendMail({
    from: 'public',
    to: from.email,
    subject: `Your place on the ${what} - ${job(vacancy)}`,
    html: `<p>Dear ${escapeHtml(from.name)},</p>
<p>Your place on the ${escapeHtml(what)} for <strong>${escapeHtml(job(vacancy))}</strong> has been handed over to ${escapeHtml(to.name)}. What you submitted stands and is credited to you.
Your link no longer opens the work; once it is finished you may be asked to sign the report for your part.</p>
<p>Thank you.</p>
<p>UCAA Human Resources</p>`
  }).catch((err) => console.error(`Handover email to ${from.email} failed:`, err.message));
  if (handover.requestedById && handover.requestedById !== req.user.id) {
    await notify(handover.requestedById, 'SeatHandoverDecided', handover.id,
      `${req.user.name || 'An approver'} approved the handover of ${from.name}'s place on the ${what} for ${job(vacancy)} to ${to.name}.`,
      { email: false }).catch(() => {});
  }
}

async function afterRefused(handover, loaded, from, why) {
  if (!loaded) return;
  const what = whatOf(handover.kind, loaded.source);
  if (handover.requestedVia === 'Link' && from) {
    await sendMail({
      from: 'public',
      to: from.email,
      subject: `Your place on the ${what} - ${job(loaded.vacancy)}`,
      html: `<p>Dear ${escapeHtml(from.name)},</p>
<p>HR did not approve handing over your place on the ${escapeHtml(what)} for <strong>${escapeHtml(job(loaded.vacancy))}</strong> to ${escapeHtml(handover.name)}:</p>
<blockquote>${escapeHtml(why)}</blockquote>
<p>Your link works as before. Please contact HR if you can't continue.</p>
<p>UCAA Human Resources</p>`
    }).catch((err) => console.error(`Handover email to ${from.email} failed:`, err.message));
  }
  if (handover.requestedById) {
    await notify(handover.requestedById, 'SeatHandoverDecided', handover.id,
      `The handover of ${handover.fromName}'s place on the ${what} for ${job(loaded.vacancy)} to ${handover.name} was refused: ${why}`,
      { email: false }).catch(() => {});
  }
}

// --- reading ---

/** Every handover on an exercise, newest first, with who asked and decided. */
async function forSource(kind, sourceId) {
  const rows = await prisma.seatHandover.findMany({ where: { kind, sourceId }, orderBy: { id: 'desc' } }) || [];
  const staffIds = [...new Set(rows.flatMap((r) => [r.requestedById, r.decidedById]).filter(Boolean))];
  const staff = staffIds.length ? await prisma.staffUser.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } }) : [];
  const nameOf = (id) => staff.find((s) => s.id === id)?.name || null;
  return rows.map((r) => ({
    id: r.id, fromId: r.fromId, fromName: r.fromName, toId: r.toId, name: r.name, email: r.email, title: r.title,
    externalReason: r.externalReason, reason: r.reason, requestedVia: r.requestedVia,
    requestedById: r.requestedById, requestedBy: r.requestedVia === 'Link' ? r.fromName : nameOf(r.requestedById),
    status: r.status, decidedBy: nameOf(r.decidedById), decidedAt: r.decidedAt, decisionReason: r.decisionReason, createdAt: r.createdAt
  }));
}

/** The member's own pending request, for their link. */
async function pendingForSeat(kind, seatId) {
  const r = await prisma.seatHandover.findFirst({ where: { kind, fromId: seatId, status: 'Pending' } });
  return r ? { id: r.id, name: r.name, email: r.email, reason: r.reason, requestedVia: r.requestedVia, createdAt: r.createdAt } : null;
}

/** The members who handed over, for the HR views - never their links. */
const formerSeats = (rows = []) => rows.map((m) => ({
  id: m.id, name: m.name, email: m.email, title: m.title ?? null, isChair: Boolean(m.isChair), isSecretary: Boolean(m.isSecretary),
  replacedAt: m.replacedAt, replacedById: m.replacedById
}));

/**
 * The member's own handover routes on their link: GET (their pending
 * request), POST (ask: name, email, title?, externalReason?, reason) and
 * DELETE (withdraw it). load(req, res) is the link's loader.
 */
function linkHandlers(kind, load) {
  const { sendError } = require('../utils/errorResponse');
  return {
    handover: async (req, res) => {
      const seat = await load(req, res);
      if (!seat) return;
      res.json({ handover: await pendingForSeat(kind, seat.id) });
    },
    requestHandover: async (req, res) => {
      const seat = await load(req, res);
      if (!seat) return;
      try {
        await request(kind, seat.id, req.body || {}, { via: 'Link' });
        res.status(201).json({ handover: await pendingForSeat(kind, seat.id), message: 'Sent to HR for approval. Carry on until you hear - we will email you.' });
      } catch (err) {
        sendError(res, err, 400);
      }
    },
    withdrawHandover: async (req, res) => {
      const seat = await load(req, res);
      if (!seat) return;
      try {
        const pending = await pendingForSeat(kind, seat.id);
        if (!pending) return res.status(404).json({ error: 'You have no handover waiting', code: 'HANDOVER_NOT_FOUND' });
        await withdraw(pending.id, { seatId: seat.id });
        res.json({ handover: null, message: 'Your request was withdrawn.' });
      } catch (err) {
        sendError(res, err, 400);
      }
    }
  };
}

module.exports = { request, decide, withdraw, forSource, pendingForSeat, formerSeats, linkHandlers, KINDS, MIN_REASON };
