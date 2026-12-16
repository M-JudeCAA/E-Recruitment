const { prisma, resetDatabase, createStaff, createOrg, staffToken, api, expectStatus, createVacancyFromRequisition } = require('./helpers');

// Audit & QA (UAT, 8 Dec 2026), against the real app: reads what HR reads
// (Director-only pages and the audit log included), changes nothing on any
// route, and what it opens is recorded.

let auditorToken;
let hrToken;
let vacancy;

beforeEach(async () => {
  await resetDatabase();
  process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
  const hro = await createStaff('HR_Officer', 'hro@caa.co.ug');
  const auditor = await createStaff('HR_Officer', 'auditor@caa.co.ug');
  await prisma.staffUser.update({ where: { id: auditor.id }, data: { role: null, isAuditor: true, department: 'Audit' } });
  hrToken = await staffToken(hro.email);
  auditorToken = await staffToken(auditor.email);
  const org = await createOrg(hro.id);
  vacancy = expectStatus(await createVacancyFromRequisition(hrToken, {
    positionId: org.position.id, postingType: 'External', positionsRequired: 1,
    deadline: new Date(Date.now() + 14 * 86400000).toISOString()
  }), 201).body;
});

afterAll(async () => {
  await prisma.$disconnect();
});

test('reads everything HR can and the audit log, never the staff accounts; each view recorded', async () => {
  expectStatus(await api(auditorToken).get('/api/vacancies/admin'), 200);
  expectStatus(await api(auditorToken).get(`/api/vacancies/${vacancy.id}`), 200);
  expectStatus(await api(auditorToken).get(`/api/audit/Vacancy/${vacancy.id}`), 200);
  expectStatus(await api(auditorToken).get('/api/admin/audit/changes'), 200);
  // The staff accounts (system administrators') are not theirs; the HR
  // directory every Senior HR Officer reads (for delegations) is.
  expectStatus(await api(auditorToken).get('/api/staff-users/accounts'), 403);
  expectStatus(await api(auditorToken).get('/api/staff-users'), 200);
  // HR staff still can't open the audit log.
  expectStatus(await api(hrToken).get('/api/admin/audit/changes'), 403);
  // Access-log writes are throttled per request; give them a moment.
  await new Promise((r) => setTimeout(r, 200));
  expect(await prisma.dataAccessLog.count({ where: { action: 'Audit & QA viewed' } })).toBeGreaterThanOrEqual(3);
});

test('changes nothing, on any route', async () => {
  const refused = [
    await api(auditorToken).patch(`/api/vacancies/${vacancy.id}/approve`, {}),
    await api(auditorToken).patch(`/api/vacancies/${vacancy.id}`, { title: 'Changed' }),
    await api(auditorToken).post('/api/shortlist-committee/vacancies/' + vacancy.id, {}),
    await api(auditorToken).put('/api/settings/candidateRetentionMonths', { value: 12 }),
    await api(auditorToken).post('/api/delegations', {})
  ];
  for (const res of refused) expect(expectStatus(res, 403).body.code).toBe('READ_ONLY');
  expect((await prisma.vacancy.findUnique({ where: { id: vacancy.id } })).status).toBe('PendingApproval');
  // Marking their own notices read is the one exception.
  expectStatus(await api(auditorToken).patch('/api/notifications/read-all', {}), 200);
});

test('stops working once the access end has passed', async () => {
  await prisma.staffUser.update({ where: { email: 'auditor@caa.co.ug' }, data: { auditAccessExpiresAt: new Date(Date.now() - 1000) } });
  expect(expectStatus(await api(auditorToken).get('/api/vacancies/admin'), 401).body.code).toBe('AUDIT_ACCESS_ENDED');
});
