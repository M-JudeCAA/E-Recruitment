jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/models/delegationModel', () => ({ findActiveForDelegate: jest.fn(), logUsage: jest.fn() }));
jest.mock('../src/services/accessLogService', () => ({ record: jest.fn(() => Promise.resolve()) }));

const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const accessLog = require('../src/services/accessLogService');
const { authenticate, requireStaffRole, requireSystemAdmin, requireSystemAdminOrAuditor } = require('../src/middleware/auth');
const staffUsers = require('../src/controllers/staffUserController');

// Audit & QA (UAT, 8 Dec 2026): read everything HR can, change nothing,
// every view recorded; never with an HR role or admin rights; an optional
// access end.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret-1234';

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}
const auditor = (extra = {}) => ({ id: 9, role: null, isSystemAdmin: false, isAuditor: true, auditAccessExpiresAt: null, active: true, ...extra });
const request = (method, url, extra = {}) => ({
  method, originalUrl: url, url, params: {}, user: { type: 'staff', id: 9 }, headers: {}, ...extra
});

beforeEach(() => {
  jest.clearAllMocks();
  prisma.staffUser.findUnique.mockResolvedValue(auditor());
});

describe('reading', () => {
  test('passes every staff gate, Director-only reads included, and is recorded', async () => {
    const next = jest.fn();
    const req = request('GET', '/api/vacancies/3/applications?x=1', { params: { vacancyId: '3' } });
    await requireStaffRole('Director')(req, mockRes(), next);
    expect(next).toHaveBeenCalled();
    expect(accessLog.record).toHaveBeenCalledWith(req, expect.objectContaining({
      action: 'Audit & QA viewed', vacancyId: 3, detail: { path: '/api/vacancies/3/applications' }
    }));
  });

  test('opens the audit log, but not the staff accounts', async () => {
    let next = jest.fn();
    await requireSystemAdminOrAuditor()(request('GET', '/api/admin/audit/changes'), mockRes(), next);
    expect(next).toHaveBeenCalled();
    next = jest.fn();
    const res = mockRes();
    await requireSystemAdmin()(request('GET', '/api/staff-users'), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('stops once the access end has passed', async () => {
    prisma.staffUser.findUnique.mockResolvedValue(auditor({ auditAccessExpiresAt: new Date(Date.now() - 1000) }));
    const res = mockRes();
    const next = jest.fn();
    await requireStaffRole('HR_Officer')(request('GET', '/api/vacancies/admin'), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'AUDIT_ACCESS_ENDED' }));
  });
});

describe('changing anything', () => {
  const signed = (method, url) => {
    const token = jwt.sign({ type: 'staff', id: 9, role: null }, process.env.JWT_SECRET);
    return { method, originalUrl: url, url, headers: { authorization: `Bearer ${token}` } };
  };
  const run = async (req) => {
    const res = mockRes();
    const next = jest.fn();
    await authenticate(req, res, next);
    return { res, next };
  };

  test('is refused for every route, centrally, before it reaches the route', async () => {
    for (const [method, url] of [['POST', '/api/vacancies'], ['PATCH', '/api/vacancies/3/approve'], ['DELETE', '/api/positions/4'], ['PUT', '/api/settings/x']]) {
      const { res, next } = await run(signed(method, url));
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'READ_ONLY' }));
    }
  });

  test('except marking their own notifications read', async () => {
    expect((await run(signed('PATCH', '/api/notifications/12/read'))).next).toHaveBeenCalled();
    expect((await run(signed('PATCH', '/api/notifications/read-all'))).next).toHaveBeenCalled();
  });

  test('HR staff are not held up', async () => {
    prisma.staffUser.findUnique.mockResolvedValue({ id: 9, role: 'HR_Officer', isAuditor: false, active: true });
    expect((await run(signed('POST', '/api/vacancies'))).next).toHaveBeenCalled();
  });

  test('a staff gate refuses it too (the second lock)', async () => {
    const res = mockRes();
    const next = jest.fn();
    await requireStaffRole('HR_Officer')(request('POST', '/api/vacancies'), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'READ_ONLY' }));
  });
});

describe('the account', () => {
  const admin = { user: { type: 'staff', id: 1, isSystemAdmin: true } };
  beforeEach(() => {
    process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
    prisma.staffUser.findUnique.mockResolvedValue(null);
    prisma.staffUser.findFirst.mockResolvedValue(null);
  });

  test('is never also an HR role or a system administrator', async () => {
    for (const extra of [{ role: 'HR_Officer' }, { isSystemAdmin: true }]) {
      const res = mockRes();
      await staffUsers.create({ ...admin, body: { name: 'Ann Auditor', email: 'ann@caa.co.ug', isAuditor: true, department: 'Audit', ...extra } }, res);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'AUDITOR_SEPARATE' }));
    }
  });

  test('is created read-only, with an optional access end', async () => {
    const end = new Date(Date.now() + 30 * 86400000).toISOString();
    prisma.staffUser.create.mockImplementation(({ data }) => Promise.resolve({ id: 5, ...data }));
    const res = mockRes();
    await staffUsers.create({ ...admin, body: { name: 'Ann Auditor', email: 'ann@caa.co.ug', isAuditor: true, department: 'audit', auditAccessExpiresAt: end } }, res);
    expect(prisma.staffUser.create).toHaveBeenCalledWith({ data: expect.objectContaining({ role: null, isSystemAdmin: false, isAuditor: true, department: 'Audit', auditAccessExpiresAt: new Date(end) }) });
    expect(res.status).toHaveBeenCalledWith(201);
  });

  test('an HR account can\'t be made Audit & QA', async () => {
    prisma.staffUser.findUnique.mockResolvedValue({ id: 2, role: 'Manager', isSystemAdmin: false, isAuditor: false, active: true, department: 'HR' });
    const res = mockRes();
    await staffUsers.update({ ...admin, params: { id: '2' }, body: { isAuditor: true } }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'AUDITOR_SEPARATE' }));
    expect(prisma.staffUser.update).not.toHaveBeenCalled();
  });
});
