const request = require('supertest');
const {
  prisma, app, resetDatabase, createStaff, createOrg, createCandidate, staffToken, candidateToken, api, expectStatus
} = require('./helpers');

// Offers made outside the system (31 Dec 2026, the director's remarks): HR
// records the offer with the letter as sent, and the candidate's answer once
// in. The rest - the next reserve moving up, the vacancy filling, Mark as
// Hired - goes on as before.

let staff;
let tokens;
let vacancy;
let primary;
let reserve;

beforeEach(async () => {
  await resetDatabase();
  staff = { phro: await createStaff('Principal_HR_Officer', 'phro@caa.co.ug'), hro: await createStaff('HR_Officer', 'hro@caa.co.ug') };
  tokens = { phro: await staffToken('phro@caa.co.ug'), hro: await staffToken('hro@caa.co.ug') };
  const org = await createOrg(staff.phro.id);
  vacancy = await prisma.vacancy.create({
    data: {
      jobRef: 'UCAA/ADV/EXT/950/2026', title: 'HR Analyst', positionId: org.position.id, departmentId: org.department.id,
      postingType: 'External', status: 'Open', positionsRequired: 1, createdById: staff.hro.id, approvedAt: new Date(), deadline: new Date(Date.now() - 10 * 86400000)
    }
  });
  const ranked = async (name, rank, listStatus) => {
    const candidate = await createCandidate({ fullName: name, email: `${name.split(' ')[0].toLowerCase()}@example.com` });
    const application = await prisma.application.create({
      data: {
        candidateId: candidate.id, vacancyId: vacancy.id, status: 'Interviewed', submittedDate: new Date(),
        meritRank: rank, meritListStatus: listStatus, meritStatus: 'Approved', meritApprovedAt: new Date()
      }
    });
    await prisma.interviewRound.create({
      data: { applicationId: application.id, roundNumber: 1, scheduledDate: new Date(Date.now() - 86400000), status: 'Completed', score: 80 - rank, recommendation: 'Shortlist' }
    });
    return { candidate, application };
  };
  primary = await ranked('Amina First', 1, 'Primary');
  reserve = await ranked('Brian Second', 2, 'Reserve');
});

afterAll(async () => {
  await prisma.$disconnect();
});

const today = () => new Date().toISOString().slice(0, 10);
const record = (applicationId, fields, token = tokens.phro, withLetter = true) => {
  const req = request(app).post(`/api/applications/${applicationId}/offer-record`).set('Authorization', `Bearer ${token}`);
  Object.entries(fields).forEach(([k, v]) => req.field(k, v));
  return withLetter ? req.attach('letter', Buffer.from('%PDF-1.4 offer letter'), { filename: 'offer-letter.pdf', contentType: 'application/pdf' }) : req;
};

test('an offer made and accepted outside is recorded at once: the vacancy fills and the candidate can be marked hired', async () => {
  expectStatus(await record(primary.application.id, { offeredOn: today() }, tokens.hro), 403);
  expect(expectStatus(await record(primary.application.id, { offeredOn: today() }, tokens.phro, false), 400).body.code).toBe('LETTER_REQUIRED');
  // Only for a Primary candidate.
  expectStatus(await record(reserve.application.id, { offeredOn: today() }), 422);

  const offer = expectStatus(await record(primary.application.id, { offeredOn: today(), outcome: 'Accepted', answeredOn: today() }), 201).body;
  expect(offer).toEqual(expect.objectContaining({ status: 'Accepted', recordedOutside: true, responseDeadline: null, letterName: 'offer-letter.pdf' }));
  expect((await prisma.vacancy.findUnique({ where: { id: vacancy.id } })).status).toBe('Filled');

  // The candidate has nothing to answer in the system and no generated letter.
  const candidate = await candidateToken(primary.candidate.email);
  expect(expectStatus(await api(candidate).get(`/api/candidates/me/offers/${offer.id}/letter`), 404).body.code).toBe('OFFER_OUTSIDE_SYSTEM');
  const mine = expectStatus(await api(candidate).get('/api/candidates/me/applications'), 200).body;
  expect(mine[0].offer).toEqual(expect.objectContaining({ recordedOutside: true, status: 'Accepted' }));
  expect(mine[0].offer.salaryAmount).toBeUndefined();

  const hired = await request(app).post(`/api/applications/offers/${offer.id}/hire`).set('Authorization', `Bearer ${tokens.phro}`)
    .attach('signedInstrument', Buffer.from('%PDF-1.4 signed'), { filename: 'appointment.pdf', contentType: 'application/pdf' });
  expectStatus(hired, 201);
});

test('an offer waiting for an answer is recorded, then the decline: the next reserve moves up', async () => {
  const offer = expectStatus(await record(primary.application.id, { offeredOn: today() }), 201).body;
  expect(offer.status).toBe('Approved');
  // The candidate can't answer it in the system.
  const candidate = await candidateToken(primary.candidate.email);
  expect(expectStatus(await api(candidate).patch(`/api/applications/offers/${offer.id}/accept`), 409).body.code).toBe('OFFER_OUTSIDE_SYSTEM');
  // Nor is it ever expired - it has no deadline.
  expect(offer.responseDeadline).toBeNull();
  // The vacancy waits on HR to record the answer, not on the candidate.
  const progress = expectStatus(await api(tokens.phro).get(`/api/vacancies/${vacancy.id}/progress`), 200).body;
  expect(progress.next).toEqual(expect.objectContaining({ kind: 'recordAnswer' }));

  expectStatus(await api(tokens.phro).patch(`/api/applications/offers/${offer.id}/answer`).send({ outcome: 'Declined', answeredOn: '2000-01-01' }), 400);
  const declined = expectStatus(await api(tokens.phro).patch(`/api/applications/offers/${offer.id}/answer`)
    .send({ outcome: 'Declined', answeredOn: today(), declineReason: 'Took another job' }), 200).body;
  expect(declined).toEqual(expect.objectContaining({ status: 'Declined', declineReason: 'Took another job', promotedApplicationId: reserve.application.id }));
  expect((await prisma.application.findUnique({ where: { id: reserve.application.id } })).meritListStatus).toBe('Primary');
  // Answered once only.
  expectStatus(await api(tokens.phro).patch(`/api/applications/offers/${offer.id}/answer`).send({ outcome: 'Accepted', answeredOn: today() }), 422);
});

test('no new offer is recommended in the system any more', async () => {
  const res = expectStatus(await api(tokens.phro).post(`/api/applications/${primary.application.id}/recommend-offer`).send({}), 409);
  expect(res.body.code).toBe('OFFERS_RECORDED_OUTSIDE');
});
