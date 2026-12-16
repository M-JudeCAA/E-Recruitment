jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn() }));
jest.mock('../src/realtime/dashboardSocket', () => ({ broadcastDashboardEvent: jest.fn() }));
jest.mock('../src/services/committeeVerificationService', () => ({
  ...jest.requireActual('../src/services/committeeVerificationService'), isVerified: jest.fn(() => true)
}));

const prisma = require('../src/config/db');
const { sendMail } = require('../src/utils/mailer');
const signing = require('../src/services/reportSigningService');
const panel = require('../src/controllers/shortlistPanelController');
const stagePanel = require('../src/controllers/stagePanelController');
const documentController = require('../src/controllers/documentController');
const reminders = require('../scripts/sendSignatureReminders');

// Reports signed electronically (17 Dec 2026): frozen at the close, signed by
// every member on their link, shown signed in the app and blank in the Word
// copy, which is signed by hand outside the system.

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.set = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
}

const SIGNERS = [
  { key: 'committee:1', name: 'Chair Person', role: 'Chairperson' },
  { key: 'committee:2', name: 'Member Two', role: 'Member' }
];
const report = (extra = {}) => ({
  id: 5, vacancyId: 3, kind: 'Shortlisting', sourceId: 7, version: 1, title: 'Shortlisting report - UCAA/1',
  html: `<p>Report</p>${signing.signatureTable(SIGNERS)}`, hash: 'a'.repeat(64), signers: SIGNERS,
  frozenAt: new Date('2026-12-17T07:00:00Z'), supersededAt: null, remindedOn: null, signatures: [], ...extra
});
const signature = (key, name) => ({ signerKey: key, name, role: 'Member', method: 'microsoft', signedAt: new Date('2026-12-17T08:30:00Z') });

beforeEach(() => jest.clearAllMocks());

describe('the report itself', () => {
  test('signed so far: each signature with how they signed in; the rest awaiting', () => {
    const html = signing.signed(report({ signatures: [signature('committee:1', 'Chair Person')] }));
    expect(html).toMatch(/Signed electronically<\/strong><br><small>by Chair Person, after signing in with Microsoft sign-in/);
    expect(html).toMatch(/17 Dec 2026, 11:30/);
    expect(html).toMatch(/<em>Awaiting signature<\/em>/);
    expect(html).toMatch(/version 1; SHA-256 a{64}/);
    expect(html).not.toMatch(/\[\[SIGN/);
  });

  test('the Word copy leaves every signature cell blank, signed or not', () => {
    const html = signing.unsigned(report({ signatures: [signature('committee:1', 'Chair Person')] }));
    expect(html).not.toMatch(/Signed electronically|Awaiting|\[\[SIGN/);
    expect(html).toMatch(/<td>Chair Person<\/td><td>Chairperson<\/td><td>&nbsp;<br><br><\/td><td>&nbsp;<\/td>/);
  });

  test('a template HR edited without the signatures table gets it at the end', () => {
    const html = signing.signed(report({ html: '<p>Custom report</p>' }));
    expect(html).toMatch(/<p>Custom report<\/p><p><strong>Signatures<\/strong><\/p><table>/);
    expect(html.match(/Awaiting signature/g)).toHaveLength(2);
  });

  test('the Word copy is a real .docx, made without fetching any image from elsewhere', async () => {
    const buffer = await signing.docx('Report', '<p>Hello</p><img src="https://example.test/x.png"><img src="/brand/ucaa-logo.png">');
    expect(buffer.subarray(0, 2).toString()).toBe('PK');
  });

  // Found in the 16 Dec 2026 clickthrough: the letterhead's print styles came through as text.
  test('the Word copy carries no style rules as text', async () => {
    const { htmlOfDocx } = require('../src/utils/documentPreview');
    const buffer = await signing.docx('Report', '<style>@media print { .lh-foot { position: fixed; } }</style><p>Hello</p><script>x()</script>');
    const html = await htmlOfDocx(buffer);
    expect(html).toContain('Hello');
    expect(html).not.toMatch(/@media|lh-foot|x\(\)/);
  });

  test('freezing makes the next version and sets the earlier ones aside', async () => {
    prisma.$transaction.mockImplementation((fn) => fn(prisma));
    prisma.exerciseReport.findFirst.mockResolvedValue({ version: 2 });
    prisma.exerciseReport.create.mockImplementation(({ data }) => Promise.resolve({ id: 9, ...data, signatures: [] }));
    const out = await signing.freeze({ kind: 'Interview', sourceId: 4, vacancyId: 3, doc: { title: 'Interview report', html: '<p>x</p>', signers: SIGNERS } });
    expect(prisma.exerciseReport.updateMany).toHaveBeenCalledWith({ where: { kind: 'Interview', sourceId: 4, supersededAt: null }, data: { supersededAt: expect.any(Date) } });
    expect(out).toMatchObject({ version: 3, hash: require('crypto').createHash('sha256').update('<p>x</p>').digest('hex'), signers: SIGNERS });
  });

  test('after a close: frozen and every signer asked; a stage HR recorded has nobody to sign', async () => {
    prisma.$transaction.mockImplementation((fn) => fn(prisma));
    prisma.exerciseReport.findFirst.mockResolvedValue(null);
    prisma.exerciseReport.create.mockImplementation(({ data }) => Promise.resolve({ id: 9, ...data, signatures: [] }));
    const email = jest.fn();
    const people = new Map([['committee:1', { id: 1 }], ['committee:2', { id: 2 }]]);
    await signing.afterClose({ kind: 'Shortlisting', sourceId: 7, vacancyId: 3, make: async () => ({ title: 'R', html: '<p>R</p>', signers: SIGNERS }), people, email });
    expect(email.mock.calls.map(([p]) => p.id)).toEqual([1, 2]);

    email.mockClear();
    prisma.exerciseReport.create.mockClear();
    await signing.afterClose({ kind: 'Stage', sourceId: 2, vacancyId: 3, make: async () => ({ title: 'R', html: '<p>R</p>', signers: [] }), people, email });
    expect(prisma.exerciseReport.create).not.toHaveBeenCalled();
    expect(email).not.toHaveBeenCalled();

    // A failure never undoes the close.
    await expect(signing.afterClose({ kind: 'Stage', sourceId: 2, vacancyId: 3, make: async () => { throw new Error('boom'); }, people, email })).resolves.toBeNull();
  });
});

describe('a member\'s link once the exercise has closed', () => {
  const VAC = { id: 3, jobRef: 'UCAA/1', title: 'ATC' };
  const member = (id, extra = {}) => ({
    id, name: id === 1 ? 'Chair Person' : `Member ${id}`, email: `m${id}@example.test`, isChair: id === 1, token: `t${id}`,
    exercise: { id: 7, vacancyId: 3, status: 'Closed', vacancy: VAC, members: [], decisions: [] }, ...extra
  });
  const call = async (fn, token, req = {}) => {
    const res = mockRes();
    await fn({ params: { token }, body: {}, ip: '10.0.0.9', ...req }, res);
    return res;
  };

  test('opens only the report, for someone who signs it - anyone else is told it has closed', async () => {
    prisma.exerciseReport.findFirst.mockResolvedValue(report());
    prisma.shortlistMember.findUnique.mockResolvedValue(member(2));
    let res = await call(panel.view, 't2');
    expect(res.json.mock.calls[0][0]).toMatchObject({
      signingOnly: true, name: 'Member 2', vacancy: { jobRef: VAC.jobRef, title: VAC.title },
      report: { mySignedAt: null, signedCount: 0, complete: false, html: expect.stringContaining('Awaiting signature') }
    });

    prisma.shortlistMember.findUnique.mockResolvedValue(member(9));
    res = await call(panel.view, 't9');
    expect(res.status).toHaveBeenCalledWith(410);

    // Nothing else opens: the ratings, say.
    prisma.shortlistMember.findUnique.mockResolvedValue(member(2));
    res = await call(panel.saveRatings, 't2', { params: { token: 't2', applicationId: '100' }, body: { ratings: [] } });
    expect(res.status).toHaveBeenCalledWith(410);
  });

  test('a member signs, once; it is audited on the vacancy', async () => {
    prisma.exerciseReport.findFirst.mockResolvedValue(report());
    prisma.shortlistMember.findUnique.mockResolvedValue(member(2));
    prisma.reportSignature.create.mockResolvedValue(signature('committee:2', 'Member 2'));
    const res = await call(panel.signReport, 't2');
    expect(prisma.reportSignature.create).toHaveBeenCalledWith({ data: {
      reportId: 5, signerKey: 'committee:2', name: 'Member Two', role: 'Member', method: 'code', ipAddress: '10.0.0.9'
    } });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ entityType: 'Vacancy', entityId: 3, action: 'Shortlisting report signed by Member 2' }) });
    expect(res.json.mock.calls[0][0].message).toMatch(/you have signed/);

    prisma.exerciseReport.findFirst.mockResolvedValue(report({ signatures: [signature('committee:2', 'Member Two')] }));
    prisma.reportSignature.create.mockClear();
    prisma.auditLog.create.mockClear();
    const again = await call(panel.signReport, 't2');
    expect(prisma.reportSignature.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(again.json.mock.calls[0][0].message).toMatch(/already signed/);
  });

  test('a stage assessor signs after the stage has closed, and while EXCO has decided', async () => {
    prisma.exerciseReport.findFirst.mockResolvedValue(report({ kind: 'Stage', sourceId: 2, signers: [{ key: 'stage:4', name: 'Ann Assessor', role: 'Assessor' }], html: '<p>x</p>' }));
    prisma.selectionStageAssessor.findUnique.mockResolvedValue({
      id: 4, name: 'Ann Assessor', email: 'ann@example.test', token: 's4', stage: { id: 2, name: 'Written test', status: 'Decided', vacancyId: 3, vacancy: VAC }
    });
    prisma.reportSignature.create.mockResolvedValue(signature('stage:4', 'Ann Assessor'));
    const res = await call(stagePanel.signReport, 's4');
    expect(prisma.reportSignature.create).toHaveBeenCalledWith({ data: expect.objectContaining({ reportId: 5, signerKey: 'stage:4' }) });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Cut-off stage report signed by Ann Assessor' }) });
    expect(res.status).not.toHaveBeenCalled();
  });

  test('before the close there is nothing to sign', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue(member(2, { exercise: { ...member(2).exercise, status: 'Moderation' } }));
    const res = await call(panel.signReport, 't2');
    expect(res.status).toHaveBeenCalledWith(409);
  });
});

describe('HR\'s copies', () => {
  const req = (query = {}) => ({ params: { id: '3' }, query, user: { id: 50, type: 'staff' }, method: 'GET', originalUrl: '/x', headers: {} });
  beforeEach(() => {
    prisma.shortlistExercise.findUnique.mockResolvedValue({ id: 7, vacancyId: 3, status: 'Closed', criteria: [], members: [], decisions: [], scoring: 2 });
    prisma.vacancy.findUnique.mockResolvedValue({ id: 3, jobRef: 'UCAA/1', title: 'ATC', positionsRequired: 1, department: null });
    prisma.application.count.mockResolvedValue(0);
    prisma.shortlistAssignment.findMany.mockResolvedValue([]);
    prisma.application.findMany.mockResolvedValue([]);
    prisma.shortlistRatingChange.findMany.mockResolvedValue([]);
    prisma.documentTemplate.findUnique.mockResolvedValue(null);
    prisma.exerciseReport.findFirst.mockResolvedValue(report({ signatures: [signature('committee:1', 'Chair Person')] }));
  });

  test('the report as signed so far, with who has signed', async () => {
    const res = mockRes();
    await documentController.shortlistingReport(req(), res);
    const body = res.json.mock.calls[0][0];
    expect(body.html).toMatch(/Signed electronically/);
    expect(body.signing).toMatchObject({ signedCount: 1, complete: false, signers: [expect.objectContaining({ key: 'committee:1', signedAt: expect.any(Date) }), expect.objectContaining({ signedAt: null })] });
  });

  test('the Word copy downloads unsigned, and previews in the app', async () => {
    let res = mockRes();
    await documentController.shortlistingReport(req({ format: 'docx' }), res);
    expect(res.set).toHaveBeenCalledWith('Content-Disposition', 'attachment; filename="Shortlisting report - UCAA-1.docx"');
    expect(res.send.mock.calls[0][0].subarray(0, 2).toString()).toBe('PK');

    res = mockRes();
    await documentController.shortlistingReport(req({ format: 'docx', preview: '1' }), res);
    const { html } = res.json.mock.calls[0][0];
    expect(html).toMatch(/Report/);
    expect(html).toMatch(/Chair Person/);
    expect(html).not.toMatch(/Signed electronically|Awaiting signature/);
  });
});

describe('the daily reminder', () => {
  const THU_9AM = new Date('2026-12-17T06:00:00Z');
  test('each member who hasn\'t signed is reminded once a day - not on the day the report was made', async () => {
    prisma.exerciseReport.findMany.mockResolvedValue([report({ frozenAt: new Date('2026-12-16T07:00:00Z'), signatures: [signature('committee:1', 'Chair Person')] })]);
    prisma.exerciseReport.updateMany.mockResolvedValue({ count: 1 });
    prisma.shortlistMember.findUnique.mockResolvedValue({
      id: 2, name: 'Member Two', email: 'two@example.test', isChair: false, token: 't2',
      exercise: { id: 7, vacancyId: 3, status: 'Closed', vacancy: { id: 3, jobRef: 'UCAA/1', title: 'ATC' } }
    });
    sendMail.mockResolvedValue({});
    expect(await reminders.run(THU_9AM)).toMatch(/1 reminder/);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].to).toBe('two@example.test');
    expect(sendMail.mock.calls[0][0].html).toMatch(/waiting for your signature/);

    sendMail.mockClear();
    prisma.exerciseReport.findMany.mockResolvedValue([report({ frozenAt: new Date('2026-12-17T05:00:00Z') })]);
    expect(await reminders.run(THU_9AM)).toMatch(/0 reminder/);
    prisma.exerciseReport.findMany.mockResolvedValue([report({ frozenAt: new Date('2026-12-16T07:00:00Z'), remindedOn: '2026-12-17' })]);
    expect(await reminders.run(THU_9AM)).toMatch(/0 reminder/);
    expect(sendMail).not.toHaveBeenCalled();
  });
});
