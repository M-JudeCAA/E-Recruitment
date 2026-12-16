jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn() }));
jest.mock('../src/realtime/dashboardSocket', () => ({ broadcastDashboardEvent: jest.fn() }));
jest.mock('../src/services/entraAuthService', () => ({ ...jest.requireActual('../src/services/entraAuthService'), verifyIdToken: jest.fn() }));
const entra = require('../src/services/entraAuthService');

const prisma = require('../src/config/db');
const { sendMail } = require('../src/utils/mailer');
const panel = require('../src/controllers/shortlistPanelController');
const verification = require('../src/services/committeeVerificationService');

// A shortlisting committee member's two-step sign-in: the private link,
// then a one-time code emailed to them (UAT, 3 Dec 2026).

function mockRes() {
  const res = { headers: {} };
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.setHeader = jest.fn((k, v) => { res.headers[k] = v; });
  return res;
}

const NOW = new Date();
const memberRow = (overrides = {}) => ({
  id: 2, name: 'Member Two', email: 'two@caa.co.ug', isChair: false, token: 'link-token-2', submittedAt: null,
  codeHash: null, codeExpiresAt: null, codeAttempts: 0, codeSentAt: null,
  exercise: { id: 7, vacancyId: 3, status: 'Rating', scoring: 2, criteria: [], members: [], decisions: [], vacancy: { id: 3, jobRef: 'UCAA/1', title: 'ATC' } },
  ...overrides
});
const req = (extra = {}) => ({ params: { token: 'link-token-2' }, headers: {}, body: {}, get: () => undefined, ...extra });
const cookieFor = (member) => `${verification.COOKIE}=${verification.sessionValue(member)}`;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.JWT_SECRET = 'test-secret-for-committee-sign-in-0123456789';
  prisma.shortlistMember.findUnique.mockResolvedValue(memberRow());
  prisma.shortlistMember.update.mockResolvedValue({});
  prisma.shortlistAssignment.findMany.mockResolvedValue([]);
  sendMail.mockResolvedValue({ messageId: 'x' });
});

test('the link alone opens nothing - it asks for a code, without showing the whole address', async () => {
  const res = mockRes();
  await panel.view(req(), res);
  expect(res.status).toHaveBeenCalledWith(401);
  expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'VERIFICATION_REQUIRED', name: 'Member Two', email: 't***@caa.co.ug', codeSent: false });
  // Documents too.
  const fileRes = mockRes();
  await panel.file(req({ params: { token: 'link-token-2', filename: 'x.pdf' } }), fileRes);
  expect(fileRes.status).toHaveBeenCalledWith(401);
});

test('a code is emailed to the member, and only its hash is kept', async () => {
  const res = mockRes();
  await panel.sendCode(req(), res);
  expect(res.status).not.toHaveBeenCalled();
  const mail = sendMail.mock.calls[0][0];
  expect(mail.to).toBe('two@caa.co.ug');
  // The code is in the body only - never the subject, which lock screens show.
  expect(mail.subject).not.toMatch(/\d{6}/);
  const code = />(\d{6})</.exec(mail.html)[1];
  const saved = prisma.shortlistMember.update.mock.calls[0][0].data;
  expect(saved.codeHash).toBeTruthy();
  expect(JSON.stringify(saved)).not.toContain(code);
  // It works for one minute.
  expect(saved.codeExpiresAt.getTime() - Date.now()).toBeGreaterThan(55000);
  expect(saved.codeExpiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60000);
});

test('not more than one code a minute', async () => {
  prisma.shortlistMember.findUnique.mockResolvedValue(memberRow({ codeSentAt: new Date(Date.now() - 20000) }));
  const res = mockRes();
  await panel.sendCode(req(), res);
  expect(res.status).toHaveBeenCalledWith(429);
  expect(sendMail).not.toHaveBeenCalled();
});

test('the right code opens the link in this browser with a cookie on the link\'s own path', async () => {
  const { code, data } = verification.issueCode(memberRow(), NOW);
  prisma.shortlistMember.findUnique.mockResolvedValue(memberRow(data));
  const res = mockRes();
  await panel.verify(req({ body: { code } }), res);
  expect(res.status).not.toHaveBeenCalled();
  const cookie = res.headers['Set-Cookie'];
  expect(cookie).toMatch(/^committee_session=[^;]+; Path=\/api\/shortlist-panel\/link-token-2; HttpOnly; SameSite=Strict; Max-Age=43200/);
  expect(prisma.shortlistMember.update).toHaveBeenCalledWith({ where: { id: 2 }, data: expect.objectContaining({ codeHash: null, verifiedAt: expect.any(Date) }) });

  // With the cookie, the page opens.
  prisma.shortlistMember.findUnique.mockResolvedValue(memberRow());
  const viewRes = mockRes();
  await panel.view(req({ headers: { cookie: cookie.split(';')[0] } }), viewRes);
  expect(viewRes.status).not.toHaveBeenCalled();
  expect(viewRes.json.mock.calls[0][0]).toMatchObject({ name: 'Member Two' });
});

test('a wrong code counts an attempt; after three, or once expired, a new code is needed', async () => {
  const first = verification.issueCode(memberRow(), NOW);
  prisma.shortlistMember.findUnique.mockResolvedValue(memberRow(first.data));
  let res = mockRes();
  await panel.verify(req({ body: { code: first.code === '000000' ? '111111' : '000000' } }), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'CODE_WRONG', attemptsLeft: 2 });
  expect(prisma.shortlistMember.update).toHaveBeenCalledWith({ where: { id: 2 }, data: { codeAttempts: { increment: 1 } } });

  const issued = verification.issueCode(memberRow(), NOW);
  prisma.shortlistMember.findUnique.mockResolvedValue(memberRow({ ...issued.data, codeAttempts: 3 }));
  res = mockRes();
  await panel.verify(req({ body: { code: issued.code } }), res);
  expect(res.json.mock.calls[0][0].code).toBe('CODE_LOCKED');

  prisma.shortlistMember.findUnique.mockResolvedValue(memberRow({ ...issued.data, codeExpiresAt: new Date(Date.now() - 1000) }));
  res = mockRes();
  await panel.verify(req({ body: { code: issued.code } }), res);
  expect(res.json.mock.calls[0][0].code).toBe('CODE_EXPIRED');
});

test('a session is bound to the member and their current link', () => {
  const member = memberRow();
  const cookie = cookieFor(member);
  expect(verification.isVerified({ headers: { cookie } }, member)).toBe(true);
  // HR sent a new link: the old session no longer opens it.
  expect(verification.isVerified({ headers: { cookie } }, { ...member, token: 'new-link' })).toBe(false);
  // Another member's session, or a tampered one, opens nothing.
  expect(verification.isVerified({ headers: { cookie } }, { ...member, id: 3 })).toBe(false);
  expect(verification.isVerified({ headers: { cookie: `${cookie}x` } }, member)).toBe(false);
  // It lasts 12 hours.
  expect(verification.isVerified({ headers: { cookie } }, member, new Date(Date.now() + 13 * 3600000))).toBe(false);
});

test('one member\'s code is no use on another\'s link', () => {
  const { code, data } = verification.issueCode(memberRow(), NOW);
  expect(verification.checkCode(memberRow({ ...data, id: 3 }), code, NOW)).toMatchObject({ ok: false, reason: 'wrong' });
  expect(verification.checkCode(memberRow(data), code, NOW)).toEqual({ ok: true });
});

test('signing out clears the cookie', async () => {
  const res = mockRes();
  await panel.signOut(req(), res);
  expect(res.headers['Set-Cookie']).toMatch(/^committee_session=; Path=\/api\/shortlist-panel\/link-token-2;.*Max-Age=0/);
});

describe('a member with a UCAA address signs in with Microsoft instead', () => {
  const ENV = { ENTRA_TENANT_ID: 'tenant-1', ENTRA_CANDIDATE_CLIENT_ID: 'candidate-app', INTERNAL_EMAIL_DOMAIN: 'caa.co.ug' };
  const saved = {};
  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
  });
  afterEach(() => {
    for (const k of Object.keys(ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  test('the page asks for Microsoft sign-in, on Internal Careers, and no code is sent', async () => {
    const res = mockRes();
    await panel.view(req(), res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'VERIFICATION_REQUIRED', method: 'microsoft', signInUrl: expect.stringMatching(/\/shortlist-panel\/link-token-2$/) });

    const codeRes = mockRes();
    await panel.sendCode(req(), codeRes);
    expect(codeRes.status).toHaveBeenCalledWith(400);
    expect(codeRes.json.mock.calls[0][0].code).toBe('USE_MICROSOFT');
    expect(sendMail).not.toHaveBeenCalled();
  });

  test('the Microsoft account of the invited address opens the link', async () => {
    entra.verifyIdToken.mockResolvedValue({ oid: 'o1', email: 'two@caa.co.ug', name: 'Member Two' });
    const res = mockRes();
    await panel.signInWithMicrosoft(req({ body: { idToken: 'id-token' } }), res);
    expect(entra.verifyIdToken).toHaveBeenCalledWith('id-token', 'candidate');
    expect(res.status).not.toHaveBeenCalled();
    expect(res.headers['Set-Cookie']).toMatch(/^committee_session=/);
  });

  test('anyone else\'s Microsoft account does not', async () => {
    entra.verifyIdToken.mockResolvedValue({ oid: 'o9', email: 'someone.else@caa.co.ug', name: 'Someone Else' });
    const res = mockRes();
    await panel.signInWithMicrosoft(req({ body: { idToken: 'id-token' } }), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json.mock.calls[0][0].code).toBe('WRONG_ACCOUNT');
    expect(res.headers['Set-Cookie']).toBeUndefined();
  });

  test('someone from outside UCAA still gets a code', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue(memberRow({ email: 'adviser@example.org' }));
    const res = mockRes();
    await panel.view(req(), res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ method: 'code', signInUrl: null });
    const msRes = mockRes();
    await panel.signInWithMicrosoft(req({ body: { idToken: 'x' } }), msRes);
    expect(msRes.json.mock.calls[0][0].code).toBe('USE_CODE');
  });
});
