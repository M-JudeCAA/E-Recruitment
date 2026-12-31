const request = require('supertest');
const {
  prisma, app, resetDatabase, createStaff, createOrg, createCandidate,
  staffToken, candidateToken, api, REFEREES, expectStatus, attachAcademicDocument, createVacancyFromRequisition, recordInterviewResults,
  attachExcoApproval,
  addAdvertEvidence, bookedBeforePanelRule
} = require('./helpers');
const offerService = require('../src/services/offerService');

// Since 31 Dec 2026 offers are made outside the system and recorded; the
// recommend/check/approve path below still finishes offers recommended before
// then, so those offers are made here as the old recommend-offer route made them.
const recommendedBefore = (applicationId, recommender) => offerService.recommend(applicationId, OFFER_TERMS, recommender.id);
const recordOffer = (applicationId) => request(app).post(`/api/applications/${applicationId}/offer-record`).set('Authorization', `Bearer ${tokens.phro}`)
  .field('offeredOn', new Date().toISOString().slice(0, 10))
  .attach('letter', Buffer.from('%PDF-1.4 offer letter'), { filename: 'offer-letter.pdf', contentType: 'application/pdf' });

// The whole recruitment lifecycle through the real API and a real database:
// vacancy creation and approval, applications, screening, the interview
// shortlist and merit list propose/approve splits, interviews, and the offer recommend/approve/
// accept/decline steps - including the rules added on 24 September 2026
// (vacancy visibility, offer self-approval, decline notices).

let staff;
let tokens;
let org;

beforeEach(async () => {
  await resetDatabase();
  staff = {
    hro: await createStaff('HR_Officer', 'hro@caa.co.ug'),
    shro: await createStaff('Senior_HR_Officer', 'shro@caa.co.ug'),
    phro: await createStaff('Principal_HR_Officer', 'phro@caa.co.ug'),
    phro2: await createStaff('Principal_HR_Officer', 'phro2@caa.co.ug'),
    manager: await createStaff('Manager', 'manager@caa.co.ug'),
    manager2: await createStaff('Manager', 'manager2@caa.co.ug'),
    director: await createStaff('Director', 'dhra@caa.co.ug')
  };
  tokens = {};
  for (const [key, s] of Object.entries(staff)) tokens[key] = await staffToken(s.email);
  org = await createOrg(staff.hro.id);
});

afterAll(async () => {
  await prisma.$disconnect();
});

const inDays = (d) => new Date(Date.now() + d * 24 * 60 * 60 * 1000).toISOString();

// What every offer here is recommended with.
const OFFER_TERMS = {
  salaryAmount: 4500000, salaryPeriod: 'Monthly', employmentCategory: 'Secondment', startDate: inDays(45).slice(0, 10),
  dutyStation: 'Entebbe', conditions: ['A certificate of medical fitness'], responseDays: 10
};

async function createApprovedVacancy({ positionsRequired = 1 } = {}) {
  const created = expectStatus(await createVacancyFromRequisition(tokens.hro, {
    positionId: org.position.id, postingType: 'External', deadline: inDays(30), positionsRequired,
    internalSalaryRange: 'UGX 10-12M', recruiterNotes: 'HR only'
  }), 201).body;
  return created;
}

async function applyAs(candidate, vacancyId) {
  const token = await candidateToken(candidate.email);
  const draft = expectStatus(await api(token).post('/api/applications', { vacancyId, referees: REFEREES }), 201).body;
  await attachAcademicDocument(token, draft.id);
  expectStatus(await api(token).patch(`/api/applications/${draft.id}/submit`, { consent: true }), 200);
  return { token, applicationId: draft.id };
}

// Carries the given applications through review and interview-shortlist
// approval, gives interviewIds a "Shortlist" interview verdict and - unless
// merit is false - ranks them, in that order, on an approved merit list.
async function shortlistAndInterview(vacancyId, applicationIds, interviewIds = applicationIds, { merit = true } = {}) {
  expectStatus(await api(tokens.shro).patch(`/api/vacancies/${vacancyId}/begin-review`), 200);
  const versions = Object.fromEntries((await prisma.application.findMany({ where: { id: { in: applicationIds } } }))
    .map((a) => [a.id, a.rankVersion]));
  expectStatus(await api(tokens.shro).post(`/api/vacancies/${vacancyId}/rank`, { applicationIds, applicationRankVersions: versions }), 200);
  expectStatus(await api(tokens.phro).post(`/api/applications/vacancies/${vacancyId}/approve-shortlist`), 200);
  expectStatus(await attachExcoApproval(tokens.shro, vacancyId), 201);
  // Paper results: a vacancy that booked interviews before the panel rule (helpers).
  await bookedBeforePanelRule(vacancyId);

  for (const applicationId of interviewIds) {
    const round = expectStatus(await api(tokens.shro).post(`/api/interviews/applications/${applicationId}/interviews`, {
      scheduledDate: inDays(3), mode: 'In person', panelMembers: [{ name: 'Panelist One', trade: 'HR', email: 'panel@caa.co.ug' }]
    }), 201).body;
    expectStatus(await recordInterviewResults(tokens.hro, round.id, { score: 82, recommendation: 'Shortlist' }), 200);
  }
  if (merit) await proposeAndApproveMeritList(vacancyId, interviewIds);
}

async function proposeAndApproveMeritList(vacancyId, applicationIds) {
  const board = expectStatus(await api(tokens.shro).get(`/api/applications/vacancies/${vacancyId}/merit-list`), 200).body;
  const versions = Object.fromEntries([...board.entries, ...board.eligible].map((r) => [r.applicationId, r.rankVersion]));
  expectStatus(await api(tokens.shro).post(`/api/applications/vacancies/${vacancyId}/merit-list`, { applicationIds, applicationRankVersions: versions }), 200);
  expectStatus(await api(tokens.phro).post(`/api/applications/vacancies/${vacancyId}/merit-list/approve`), 200);
}

test('carries a vacancy from creation to an accepted hire', async () => {
  const vacancy = await createApprovedVacancy();
  expect(vacancy.status).toBe('PendingApproval');

  // Awaiting approval: invisible to the public, by id as well as in the listing.
  expect((await api().get(`/api/vacancies/${vacancy.id}`)).status).toBe(404);

  // Approval is Manager tier - the HR Officer who created it can't; a Manager can.
  expect((await api(tokens.hro).patch(`/api/vacancies/${vacancy.id}/approve`)).status).toBe(403);
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${vacancy.id}/approve`), 200);

  const publicView = expectStatus(await api().get(`/api/vacancies/${vacancy.id}`), 200).body;
  expect(publicView.status).toBe('Open');
  expect(publicView.internalSalaryRange).toBeUndefined();
  expect(publicView.recruiterNotes).toBeUndefined();
  expect(publicView.approvedByRole).toBeUndefined();

  const alice = await createCandidate({ fullName: 'Alice Nakato', email: 'alice@example.com' });
  const bob = await createCandidate({ fullName: 'Bob Okello', email: 'bob@example.com' });
  const a = await applyAs(alice, vacancy.id);
  const b = await applyAs(bob, vacancy.id);

  await shortlistAndInterview(vacancy.id, [a.applicationId, b.applicationId], [a.applicationId]);
  // The interview shortlist only orders who is interviewed; Primary/Reserve
  // comes from the merit list, built from interview results.
  const ranked = await prisma.application.findMany({ where: { vacancyId: vacancy.id, status: { not: 'Withdrawn' } }, orderBy: { rank: 'asc' } });
  expect(ranked.map((r) => [r.id, r.listStatus, r.meritListStatus])).toEqual([
    [a.applicationId, null, 'Primary'], [b.applicationId, null, null]
  ]);

  // Recommending is refused now; an offer recommended before finishes as it did.
  expect(expectStatus(await api(tokens.phro).post(`/api/applications/${a.applicationId}/recommend-offer`, OFFER_TERMS), 409).body.code).toBe('OFFERS_RECORDED_OUTSIDE');
  await recommendedBefore(a.applicationId, staff.phro);
  const offer = await prisma.offer.findUnique({ where: { applicationId: a.applicationId } });
  // Recommended is HR's business - the candidate still sees Interviewed and no offer.
  const before = expectStatus(await api(a.token).get('/api/candidates/me/applications'), 200).body;
  expect(before[0].status).toBe('Interviewed');
  expect(before[0].offer).toBeNull();

  // The checking Manager sends it back; the recommender revises and resubmits.
  expectStatus(await api(tokens.manager).patch(`/api/applications/offers/${offer.id}/return`, { reason: 'Use the top of the salary scale' }), 200);
  expect((await api(tokens.director).patch(`/api/applications/offers/${offer.id}/approve`)).status).toBe(422);
  expectStatus(await api(tokens.phro).patch(`/api/applications/offers/${offer.id}`, { ...OFFER_TERMS, salaryAmount: 5200000 }), 200);
  // A Manager checks it and forwards it; only a Director approves it.
  expect((await api(tokens.director).patch(`/api/applications/offers/${offer.id}/approve`)).body.code).toBe('OFFER_NOT_CHECKED');
  expectStatus(await api(tokens.manager).patch(`/api/applications/offers/${offer.id}/check`), 200);
  expect((await api(tokens.manager2).patch(`/api/applications/offers/${offer.id}/approve`)).status).toBe(403);
  expectStatus(await api(tokens.director).patch(`/api/applications/offers/${offer.id}/approve`), 200);
  const issued = await prisma.offer.findUnique({ where: { id: offer.id } });
  expect(issued.responseDeadline - issued.approvedDate).toBe(10 * 24 * 60 * 60 * 1000);

  // The candidate's view of their applications carries no HR-only fields,
  // and of the offer only its terms.
  const mine = expectStatus(await api(a.token).get('/api/candidates/me/applications'), 200).body;
  expect(mine[0].vacancy.internalSalaryRange).toBeUndefined();
  expect(mine[0].offer).toMatchObject({ status: 'Approved', salaryAmount: '5200000', dutyStation: 'Entebbe' });
  expect(mine[0].offer.recommendedById).toBeUndefined();
  expect(mine[0].meritListStatus).toBeUndefined();

  // Seeing it was viewing it; the offer letter comes from the template.
  expect((await prisma.offer.findUnique({ where: { id: offer.id } })).viewedAt).not.toBeNull();
  const letter = expectStatus(await api(a.token).get(`/api/candidates/me/offers/${offer.id}/letter`), 200).body;
  expect(letter.html).toContain('OFFER OF EMPLOYMENT AS');
  expect(letter.html).toContain('Alice Nakato');
  expect(letter.html).toContain('5,200,000');
  expect((await api(b.token).get(`/api/candidates/me/offers/${offer.id}/letter`)).status).toBe(404); // not hers
  expect((await api(tokens.hro).get(`/api/documents/offers/${offer.id}/appointment`)).status).toBe(422); // not accepted yet

  expectStatus(await api(a.token).patch(`/api/applications/offers/${offer.id}/accept`), 200);

  // HR prints the appointing instrument, in HR's own wording once a Manager edits it.
  expect((await api(tokens.hro).put('/api/documents/templates/appointmentInstrument', { body: '<p>x</p>' })).status).toBe(403);
  const bad = await api(tokens.manager).put('/api/documents/templates/appointmentInstrument', { body: '<p>{{candidateNme}}</p>' });
  expect(bad.body.code).toBe('UNKNOWN_PLACEHOLDERS');
  expectStatus(await api(tokens.manager).put('/api/documents/templates/appointmentInstrument', {
    body: '<p>We appoint {{candidateName}} as {{jobTitle}} from {{startDate}}.</p>'
  }), 200);
  const appointment = expectStatus(await api(tokens.hro).get(`/api/documents/offers/${offer.id}/appointment`), 200).body;
  // HR's wording, printed on the letterhead with the job reference as Our Ref.
  expect(appointment.html).toMatch(/<div class="lh-body"><p>We appoint Alice Nakato as .+ from \d{1,2} \w+ \d{4}\.<\/p><\/div>/);
  expect(appointment.html).toMatch(/Our Ref: UCAA\/ADV\/EXT\/\d{3}\/\d{4}/);
  expect(await prisma.dataAccessLog.count({ where: { action: 'Printed an appointing instrument' } })).toBe(1);
  expectStatus(await api(tokens.manager).delete('/api/documents/templates/appointmentInstrument'), 200);
  expect(expectStatus(await api(tokens.hro).get(`/api/documents/offers/${offer.id}/appointment`), 200).body.html).toContain('RE: APPOINTMENT AS');

  const filled = await prisma.vacancy.findUnique({ where: { id: vacancy.id } });
  expect(filled.status).toBe('Filled');
  expect(filled.filledAt).not.toBeNull();
  expect(await prisma.auditLog.count({ where: { entityType: 'HireSnapshot', entityId: offer.id } })).toBe(1);
  // The candidate was told about the offer once it was approved.
  expect(await prisma.candidateNotification.count({ where: { candidateId: alice.id, type: 'OfferReceived', channel: 'InApp' } })).toBe(1);
});

test('nobody checks an offer they recommended, or approves one they checked', async () => {
  const vacancy = await createApprovedVacancy();
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${vacancy.id}/approve`), 200);
  const alice = await createCandidate({ fullName: 'Alice Nakato', email: 'alice@example.com' });
  const a = await applyAs(alice, vacancy.id);
  await shortlistAndInterview(vacancy.id, [a.applicationId]);

  // A Manager meets both the recommend tier and the approve tier.
  await recommendedBefore(a.applicationId, staff.manager);
  const offer = await prisma.offer.findUnique({ where: { applicationId: a.applicationId } });

  const selfCheck = await api(tokens.manager).patch(`/api/applications/offers/${offer.id}/check`);
  expect(selfCheck.status).toBe(422);
  expect(selfCheck.body.error).toMatch(/Self-approval blocked/);
  expect((await prisma.offer.findUnique({ where: { id: offer.id } })).checkedAt).toBeNull();

  // A Director may check one, but then another Director approves it.
  expectStatus(await api(tokens.director).patch(`/api/applications/offers/${offer.id}/check`), 200);
  const checkerApproval = await api(tokens.director).patch(`/api/applications/offers/${offer.id}/approve`);
  expect(checkerApproval.status).toBe(422);
  expect(checkerApproval.body.error).toMatch(/You checked this offer/);
  expect((await prisma.offer.findUnique({ where: { id: offer.id } })).status).toBe('Recommended');
});

test('declining an offer promotes the reserve and tells every Principal HR Officer', async () => {
  const vacancy = await createApprovedVacancy();
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${vacancy.id}/approve`), 200);
  const alice = await createCandidate({ fullName: 'Alice Nakato', email: 'alice@example.com' });
  const bob = await createCandidate({ fullName: 'Bob Okello', email: 'bob@example.com' });
  const a = await applyAs(alice, vacancy.id);
  const b = await applyAs(bob, vacancy.id);
  await shortlistAndInterview(vacancy.id, [a.applicationId, b.applicationId]);
  await recommendedBefore(a.applicationId, staff.phro);
  const offer = await prisma.offer.findUnique({ where: { applicationId: a.applicationId } });
  expectStatus(await api(tokens.manager).patch(`/api/applications/offers/${offer.id}/check`), 200);
  expectStatus(await api(tokens.director).patch(`/api/applications/offers/${offer.id}/approve`), 200);
  // Offers are in play - the merit list can no longer be re-ranked.
  expect((await api(tokens.shro).post(`/api/applications/vacancies/${vacancy.id}/merit-list`, {
    applicationIds: [b.applicationId], applicationRankVersions: { [b.applicationId]: 0 }
  })).status).toBe(409);

  const res = expectStatus(await api(a.token).patch(`/api/applications/offers/${offer.id}/decline`), 200);
  // The reply never carries the promoted reserve's application.
  expect(res.body).toEqual({ message: 'Offer declined' });

  expect((await prisma.application.findUnique({ where: { id: b.applicationId } })).meritListStatus).toBe('Primary');
  // The promoted reserve's offer can now be recorded.
  expectStatus(await recordOffer(b.applicationId), 201);
  const notices = await prisma.notification.findMany({ where: { taskType: 'OfferDeclined', channel: 'InApp' } });
  expect(notices.map((n) => n.recipientId).sort()).toEqual([staff.phro.id, staff.phro2.id].sort());
  expect(notices[0].message).toMatch(new RegExp(`application #${b.applicationId}\\) has been moved to Primary`));
});

test('offers wait for an approved merit list, which its proposer cannot approve', async () => {
  const vacancy = await createApprovedVacancy();
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${vacancy.id}/approve`), 200);
  const alice = await createCandidate({ fullName: 'Alice Nakato', email: 'alice@example.com' });
  const bob = await createCandidate({ fullName: 'Bob Okello', email: 'bob@example.com' });
  const a = await applyAs(alice, vacancy.id);
  const b = await applyAs(bob, vacancy.id);
  await shortlistAndInterview(vacancy.id, [a.applicationId, b.applicationId], undefined, { merit: false });

  // Interviewed, but no merit list yet.
  const early = await recordOffer(a.applicationId);
  expect(early.status).toBe(422);
  expect(early.body.error).toMatch(/merit list/);

  // A Principal HR Officer proposes (they meet the Senior tier), so they can't approve.
  const board = expectStatus(await api(tokens.phro).get(`/api/applications/vacancies/${vacancy.id}/merit-list`), 200).body;
  expect(board.state).toBe('NotStarted');
  expect(board.eligible).toHaveLength(2);
  const versions = Object.fromEntries(board.eligible.map((r) => [r.applicationId, r.rankVersion]));
  expectStatus(await api(tokens.phro).post(`/api/applications/vacancies/${vacancy.id}/merit-list`, {
    applicationIds: [b.applicationId, a.applicationId], applicationRankVersions: versions
  }), 200);
  // Its approvers are told - not the proposer, who can't approve it.
  const meritNotices = (await prisma.notification.findMany({ where: { taskType: 'MeritListProposed', channel: 'InApp' } })).map((n) => n.recipientId);
  expect(meritNotices).toContain(staff.phro2.id);
  expect(meritNotices).not.toContain(staff.phro.id);
  expect((await api(tokens.phro).post(`/api/applications/vacancies/${vacancy.id}/merit-list/approve`)).status).toBe(422);
  expectStatus(await api(tokens.phro2).post(`/api/applications/vacancies/${vacancy.id}/merit-list/approve`), 200);

  // Bob was ranked first, so Bob is Primary and Alice is on reserve.
  expect((await recordOffer(a.applicationId)).status).toBe(422);
  expectStatus(await recordOffer(b.applicationId), 201);
});

test('hides vacancies from the wrong audience but keeps them open to their own applicants', async () => {
  const vacancy = await createApprovedVacancy();
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${vacancy.id}/approve`), 200);
  const alice = await createCandidate({ fullName: 'Alice Nakato', email: 'alice@example.com' });
  const a = await applyAs(alice, vacancy.id);
  const insider = await createCandidate({ fullName: 'Ivan Internal', email: 'ivan@caa.co.ug', candidateType: 'Internal' });
  const insiderToken = await candidateToken(insider.email);

  // An External vacancy is hidden from an Internal account...
  expect((await api(insiderToken).get(`/api/vacancies/${vacancy.id}`)).status).toBe(404);

  // ...and a Closed one from the public, but not from someone who applied.
  // With an applicant in it, closing has to say what becomes of them.
  await addAdvertEvidence(tokens.phro, vacancy.id);
  const asked = await api(tokens.phro).patch(`/api/vacancies/${vacancy.id}/close`, { reason: 'Position frozen' });
  expect(asked.status).toBe(409);
  expect(asked.body).toEqual(expect.objectContaining({ code: 'VACANCY_HAS_WORK_IN_PROGRESS', inProgress: expect.objectContaining({ applications: 1 }) }));
  expectStatus(await api(tokens.phro).patch(`/api/vacancies/${vacancy.id}/close`, { reason: 'Position frozen', inFlight: 'continue' }), 200);
  expect((await api().get(`/api/vacancies/${vacancy.id}`)).status).toBe(404);
  expectStatus(await api(a.token).get(`/api/vacancies/${vacancy.id}`), 200);
  // Staff always see it.
  expectStatus(await api(tokens.hro).get(`/api/vacancies/${vacancy.id}`), 200);
});

test('exports the shortlisting report and the merit list as CSV, and records each export (FR-ATS-053)', async () => {
  const vacancy = await createApprovedVacancy();
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${vacancy.id}/approve`), 200);
  const amina = await createCandidate({ fullName: 'Amina, Nakato', email: 'amina@example.com' });
  const brian = await createCandidate({ fullName: '=Brian Okello', email: 'brian@example.com' });
  const a = await applyAs(amina, vacancy.id);
  const b = await applyAs(brian, vacancy.id);
  await shortlistAndInterview(vacancy.id, [a.applicationId, b.applicationId]);

  const report = expectStatus(await api(tokens.hro).get(`/api/vacancies/${vacancy.id}/export/shortlisting-report`), 200);
  expect(report.headers['content-type']).toContain('text/csv');
  expect(report.headers['content-disposition']).toContain(`shortlisting-report-${vacancy.jobRef.replace(/\//g, '-')}.csv`);
  // (less the earlier, withdrawn applicant bookedBeforePanelRule adds)
  const lines = report.text.replace('﻿', '').trim().split('\r\n').filter((l) => !l.includes('Earlier Applicant'));
  expect(lines).toHaveLength(3);
  expect(lines[0]).toMatch(/^Committee rank,/);
  expect(lines[1]).toContain('"Amina, Nakato"');
  expect(lines[2]).toContain("'=Brian Okello");
  expect(lines[1]).toContain('Wakiso');

  const merit = expectStatus(await api(tokens.hro).get(`/api/applications/vacancies/${vacancy.id}/merit-list/export`), 200);
  const meritLines = merit.text.replace('﻿', '').trim().split('\r\n');
  expect(meritLines.slice(1).map((l) => l.split(',').slice(0, 3).join(','))).toEqual(['1,Primary,Approved', '2,Reserve,Approved']);

  // Candidates can't export anything.
  expect((await api(a.token).get(`/api/vacancies/${vacancy.id}/export/shortlisting-report`)).status).toBe(403);

  const history = expectStatus(await api(tokens.hro).get(`/api/audit/Vacancy/${vacancy.id}`), 200).body;
  expect(history.map((h) => h.action)).toEqual(expect.arrayContaining(['Shortlisting report exported', 'Merit list exported']));
});

test('a staff member who applies is shut out of that vacancy, and only that one', async () => {
  const vacancy = await createApprovedVacancy();
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${vacancy.id}/approve`), 200);
  const other = await createApprovedVacancy();
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${other.id}/approve`), 200);
  // The Senior HR Officer's candidate account - same person, matched by
  // email (in real use, also by their Microsoft identity). External here
  // only because the vacancy is.
  const sam = await createCandidate({ fullName: 'Sam Senior', email: 'shro@caa.co.ug' });
  const alice = await createCandidate({ fullName: 'Alice Nakato', email: 'alice@example.com' });
  await applyAs(sam, vacancy.id);
  const a = await applyAs(alice, vacancy.id);

  // Shut out of running the vacancy they applied for...
  const refused = await api(tokens.shro).get(`/api/vacancies/${vacancy.id}/applications`);
  expect(refused.status).toBe(409);
  expect(refused.body.code).toBe('APPLICANT_CONFLICT');
  expect((await api(tokens.shro).get(`/api/vacancies/${vacancy.id}`)).status).toBe(409);
  expect((await api(tokens.shro).patch(`/api/applications/${a.applicationId}/reject`, { reason: 'x' })).status).toBe(409);
  expect((await api(tokens.shro).get(`/api/applications/vacancies/${vacancy.id}/merit-list`)).status).toBe(409);
  const queue = expectStatus(await api(tokens.shro).get('/api/applications'), 200).body;
  expect(queue.data.some((row) => row.vacancyId === vacancy.id)).toBe(false);
  const adminList = expectStatus(await api(tokens.shro).get('/api/vacancies/admin'), 200).body;
  expect(adminList.map((v) => v.id)).not.toContain(vacancy.id);

  // ...but not out of any other vacancy, and nobody else is affected.
  expectStatus(await api(tokens.shro).get(`/api/vacancies/${other.id}/applications`), 200);
  expectStatus(await api(tokens.hro).get(`/api/vacancies/${vacancy.id}/applications`), 200);

  // The Principal HR Officers were told.
  const notices = await prisma.notification.findMany({ where: { taskType: 'StaffApplicantConflict', channel: 'InApp' } });
  expect(notices.map((n) => n.recipientId).sort()).toEqual([staff.phro.id, staff.phro2.id].sort());
});

test('a claim screening relies on needs its evidence before the application can be sent', async () => {
  const created = expectStatus(await createVacancyFromRequisition(tokens.hro, {
    positionId: org.position.id, postingType: 'External', deadline: inDays(30), positionsRequired: 1, minimumExperienceYears: 2,
    disqualifyingRequirements: [{ text: 'Do you hold a valid HR practising certificate?', requiredAnswer: 'Yes', evidenceRequired: true, evidenceLabel: 'Your HR practising certificate' }]
  }), 201).body;
  expectStatus(await api(tokens.manager).patch(`/api/vacancies/${created.id}/approve`), 200);
  const question = created.disqualifyingRequirements[0];
  expect(question).toEqual(expect.objectContaining({ evidenceRequired: true, evidenceLabel: 'Your HR practising certificate' }));

  const candidate = await createCandidate({ fullName: 'Ivy Ikiriza', email: 'ivy@example.com' });
  const token = await candidateToken(candidate.email);
  const draft = expectStatus(await api(token).post('/api/applications', {
    vacancyId: created.id, referees: REFEREES, disqualifyingResponses: JSON.stringify([{ id: question.id, answer: true }])
  }), 201).body;
  await attachAcademicDocument(token, draft.id);

  const eligibility = expectStatus(await api(token).get(`/api/applications/eligibility/${created.id}`), 200).body;
  expect(eligibility.evidence.map((e) => [e.key, e.provided])).toEqual([['experience', false], [`question:${question.id}`, false]]);
  const refused = await api(token).patch(`/api/applications/${draft.id}/submit`, { consent: true });
  expect(refused.status).toBe(400);
  expect(refused.body.code).toBe('EVIDENCE_REQUIRED');

  const attach = (evidenceKey) => request(app).post(`/api/applications/${draft.id}/documents`).set('Authorization', `Bearer ${token}`)
    .field('category', 'Evidence').field('evidenceKey', evidenceKey)
    .attach('file', Buffer.from('%PDF-1.4 evidence'), { filename: 'evidence.pdf', contentType: 'application/pdf' });
  expect((await attach('nationalId')).status).toBe(400); // this vacancy has no age limit
  expectStatus(await attach('experience'), 201);
  const certificate = expectStatus(await attach(`question:${question.id}`), 201).body;
  expect(certificate.label).toBe('Your HR practising certificate');

  expectStatus(await api(token).patch(`/api/applications/${draft.id}/submit`, { consent: true }), 200);
  // HR sees the evidence with the application.
  const listed = expectStatus(await api(tokens.hro).get(`/api/vacancies/${created.id}/applications`), 200).body;
  const mine = (Array.isArray(listed) ? listed : listed.data).find((a) => a.id === draft.id);
  expect(mine.documents.filter((d) => d.category === 'Evidence').map((d) => d.evidenceKey).sort()).toEqual(['experience', `question:${question.id}`].sort());
});
