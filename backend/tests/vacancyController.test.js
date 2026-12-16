jest.mock('../src/config/db', () => require('./__mocks__/db'));
// create() reads the uploaded requisition from disk - covered by
// requisitionService.test.js; here it resolves to the columns it records.
jest.mock('../src/services/requisitionService', () => ({
  ...jest.requireActual('../src/services/requisitionService'),
  forCreate: jest.fn()
}));

const prisma = require('../src/config/db');
const vacancyController = require('../src/controllers/vacancyController');
const requisitionService = require('../src/services/requisitionService');
const { AppError } = require('../src/utils/errorResponse');

const REQUISITION_COLUMNS = {
  requisitionDocumentUrl: '/api/files/requisition-11111111-1111-1111-1111-111111111111.docx',
  requisitionDocumentName: 'Job opening request.docx', requisitionDocumentHash: 'a'.repeat(64),
  requisitionUploadedAt: new Date(), requisitionUploadedById: 1,
  requisitionDetails: { format: 'docx', fields: {}, missing: [], warnings: [], editedFields: ['salaryScale'] }
};

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

// Two "CWG" positions in genuinely different department rows (same name,
// different directorate/departmentId) - the exact ambiguity this whole
// feature exists to get right.
const cwgCorpDept = { id: 1, name: 'CWG', status: 'Approved', directorateId: 10, directorate: { id: 10, name: 'CORP', status: 'Approved' } };
const cwgDansDept = { id: 2, name: 'CWG', status: 'Approved', directorateId: 20, directorate: { id: 20, name: 'DANS', status: 'Approved' } };

const officerCorp = { id: 100, name: 'CWG Officer', status: 'Approved', departmentId: 1, level: 3, department: cwgCorpDept };
const seniorCorp = { id: 101, name: 'CWG Senior Officer', status: 'Approved', departmentId: 1, level: 4, department: cwgCorpDept };
const equalCorp = { id: 102, name: 'CWG Officer II', status: 'Approved', departmentId: 1, level: 3, department: cwgCorpDept };
const juniorCorp = { id: 103, name: 'CWG Assistant', status: 'Approved', departmentId: 1, level: 0, department: cwgCorpDept };
const seniorDans = { id: 200, name: 'CWG Director', status: 'Approved', departmentId: 2, level: 8, department: cwgDansDept };
// A Manager in another DANS department: reports to DANS's one Director-level
// position (seniorDans), which stands in as head while none is set.
const opsDansDept = { id: 3, name: 'Operations', status: 'Approved', directorateId: 20, directorate: { id: 20, name: 'DANS', status: 'Approved' } };
const managerDans = { id: 201, name: 'Manager Operations', status: 'Approved', departmentId: 3, level: 7, department: opsDansDept };
const ALL_POSITIONS = [officerCorp, seniorCorp, equalCorp, juniorCorp, seniorDans, managerDans];

// position.findMany as the database would answer the queries
// reportingLineService makes.
const positionsWhere = async ({ where }) => ALL_POSITIONS.filter((p) => p.status === 'Approved'
  && (where.departmentId === undefined || p.departmentId === where.departmentId)
  && (where.department?.directorateId === undefined || p.department.directorateId === where.department.directorateId)
  && (where.level === undefined || (typeof where.level === 'number' ? p.level === where.level : p.level > where.level.gt)));

beforeEach(() => {
  jest.clearAllMocks();
  requisitionService.forCreate.mockResolvedValue(REQUISITION_COLUMNS);
  prisma.jobRefSequence.findUnique.mockResolvedValue({ lastNumber: 1 }); // first advert of the year by default
});

describe('create', () => {
  beforeEach(() => prisma.position.findMany.mockImplementation(positionsWhere));

  // FR: a vacancy is created only from an uploaded, EXCO-approved requisition.
  test('refuses without a usable requisition, passing on why', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    const err = new AppError('Upload the EXCO-approved, signed requisition first', 400);
    err.code = 'REQUISITION_REQUIRED';
    requisitionService.forCreate.mockRejectedValue(err);
    const res = mockRes();

    await vacancyController.create({ body: { positionId: '100', postingType: 'External' }, user: { id: 1 } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'REQUISITION_REQUIRED' }));
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('keeps the requisition on the vacancy and records what HR changed from it', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockResolvedValue({ id: 7, jobRef: 'UCAA/ADV/EXT/001/2026' });
    const body = { positionId: '100', postingType: 'External', requisitionDocument: { filename: 'x' }, requisitionConfirmed: true };

    await vacancyController.create({ body, user: { id: 1 } }, mockRes());

    expect(requisitionService.forCreate).toHaveBeenCalledWith(body, 1);
    expect(prisma.vacancy.create.mock.calls[0][0].data).toEqual(expect.objectContaining(REQUISITION_COLUMNS));
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: 'Vacancy created',
      payload: expect.objectContaining({ requisition: 'Job opening request.docx', editedFromRequisition: ['salaryScale'] })
    }) });
  });

  test('removes the draft the vacancy was written in - only the creator\'s own', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockResolvedValue({ id: 7, jobRef: 'UCAA/ADV/EXT/001/2026' });
    prisma.vacancyDraft.deleteMany.mockResolvedValue({ count: 1 });
    await vacancyController.create({ body: { positionId: '100', postingType: 'External', draftId: 12 }, user: { id: 1 } }, mockRes());
    expect(prisma.vacancyDraft.deleteMany).toHaveBeenCalledWith({ where: { id: 12, createdById: 1 } });
  });

  test('answers 409 when the same requisition is used by a simultaneous create', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002', meta: { target: 'Vacancy_requisitionDocumentHash_key' } }));
    const res = mockRes();
    await vacancyController.create({ body: { positionId: '100', postingType: 'External' }, user: { id: 1 } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'DUPLICATE_REQUISITION' }));
  });

  test('rejects when positionId does not resolve to a real position', async () => {
    prisma.position.findUnique.mockResolvedValue(null);
    const req = { body: { positionId: '999' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('rejects invalid positionsRequired even with a valid position', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    const req = { body: { positionId: '100', positionsRequired: -1 }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('derives title and departmentId from the position; defaults positionsRequired to 1; generates a jobRef', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockResolvedValue({ id: 1 });
    const req = { body: { positionId: '100', postingType: 'External' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(prisma.vacancy.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        title: 'CWG Officer', positionId: 100, departmentId: 1, positionsRequired: 1,
        jobRef: expect.stringMatching(/^UCAA\/ADV\/EXT\/001\/\d{4}$/)
      })
    }));
    expect(res.status).toHaveBeenCalledWith(201);
  });

  // Regression test for the actual bug this fix exists for: status was
  // never set at all, so every vacancy silently defaulted to 'Open' and
  // was immediately visible to candidates, bypassing approval.
  test('always creates a vacancy as PendingApproval, never defaulting to Open', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockResolvedValue({ id: 1 });
    const req = { body: { positionId: '100', postingType: 'External' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(prisma.vacancy.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'PendingApproval' })
    }));
  });

  // postingType is now required, with no 'Open' fallback to reach for -
  // HR must choose Internal or External explicitly.
  test('rejects creation with no postingType', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    const req = { body: { positionId: '100' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('numbers the jobRef from the per-type, per-year counter, inside the create transaction', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.jobRefSequence.findUnique.mockResolvedValue({ lastNumber: 42 });
    prisma.vacancy.create.mockResolvedValue({ id: 1 });
    const req = { body: { positionId: '100', postingType: 'Internal' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.$executeRaw).toHaveBeenCalled();
    const { typeCode_year: key } = prisma.jobRefSequence.findUnique.mock.calls[0][0].where;
    expect(key.typeCode).toBe('INT');
    const data = prisma.vacancy.create.mock.calls[0][0].data;
    expect(data.jobRef).toBe(`UCAA/ADV/INT/042/${key.year}`);
  });

  test('sanitizes the jobPurpose on create', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockResolvedValue({ id: 1 });
    const req = { body: { positionId: '100', postingType: 'External', jobPurpose: '<p>ok</p><script>alert(1)</script>' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    const data = prisma.vacancy.create.mock.calls[0][0].data;
    expect(data.jobPurpose).toBe('<p>ok</p>');
  });

  test('rejects a Reports To position in a different department, even with an identical department name (the CWG case)', async () => {
    prisma.position.findUnique.mockImplementation(({ where: { id } }) => {
      if (id === 100) return Promise.resolve(officerCorp);
      if (id === 200) return Promise.resolve(seniorDans);
      return Promise.resolve(null);
    });
    const req = { body: { positionId: '100', postingType: 'External', reportsToPositionId: '200' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'The selected "Reports To" title must be more senior and in the same department, or the head of the directorate (or the Director General, for a Director)' });
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('accepts a genuinely senior Reports To position in the true same department row', async () => {
    prisma.position.findUnique.mockImplementation(({ where: { id } }) => {
      if (id === 100) return Promise.resolve(officerCorp);
      if (id === 101) return Promise.resolve(seniorCorp);
      return Promise.resolve(null);
    });
    prisma.vacancy.create.mockResolvedValue({ id: 1 });
    const req = { body: { positionId: '100', postingType: 'External', reportsToPositionId: '101' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(prisma.vacancy.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ reportsToPositionId: 101 })
    }));
    expect(res.status).toHaveBeenCalledWith(201);
  });

  test('rejects an equal-level Reports To position', async () => {
    prisma.position.findUnique.mockImplementation(({ where: { id } }) => {
      if (id === 100) return Promise.resolve(officerCorp);
      if (id === 102) return Promise.resolve(equalCorp);
      return Promise.resolve(null);
    });
    const req = { body: { positionId: '100', postingType: 'External', reportsToPositionId: '102' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('refuses a position that is still awaiting approval', async () => {
    prisma.position.findUnique.mockResolvedValue({ ...officerCorp, status: 'Pending' });
    const res = mockRes();

    await vacancyController.create({ body: { positionId: '100', postingType: 'External' }, user: { id: 1 } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error).toMatch(/not approved yet/);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('refuses an approved position whose directorate is not approved', async () => {
    prisma.position.findUnique.mockResolvedValue({
      ...officerCorp, department: { ...cwgCorpDept, directorate: { ...cwgCorpDept.directorate, status: 'Pending' } }
    });
    const res = mockRes();

    await vacancyController.create({ body: { positionId: '100', postingType: 'External' }, user: { id: 1 } }, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('accepts the head of the directorate, in another department, for a Manager', async () => {
    prisma.position.findUnique.mockImplementation(({ where: { id } }) => Promise.resolve(ALL_POSITIONS.find((p) => p.id === id) || null));
    prisma.vacancy.create.mockResolvedValue({ id: 1 });
    const res = mockRes();

    await vacancyController.create({ body: { positionId: '201', postingType: 'External', reportsToPositionId: '200' }, user: { id: 1 } }, res);

    expect(prisma.vacancy.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ reportsToPositionId: 200 })
    }));
    expect(res.status).toHaveBeenCalledWith(201);
  });

  test('rejects a lower-level Reports To position', async () => {
    prisma.position.findUnique.mockImplementation(({ where: { id } }) => {
      if (id === 100) return Promise.resolve(officerCorp);
      if (id === 103) return Promise.resolve(juniorCorp);
      return Promise.resolve(null);
    });
    const req = { body: { positionId: '100', postingType: 'External', reportsToPositionId: '103' }, user: { id: 1 } };
    const res = mockRes();

    await vacancyController.create(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });
});

describe('update', () => {
  test('returns 404 when the vacancy does not exist', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(null);
    const req = { params: { id: '99' }, body: {} };
    const res = mockRes();

    await vacancyController.update(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('rejects invalid positionsRequired with 400', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionId: 100, positionsRequired: 2 });
    const req = { params: { id: '1' }, body: { positionsRequired: 0 } };
    const res = mockRes();

    await vacancyController.update(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  // positionId/departmentId/reportsToPositionId/jobRef are fixed at
  // creation now - update() doesn't even read positionId from the body,
  // so silently passing one has no effect. Title stays as the original snapshot.
  test('ignores a positionId in the payload - position/title/department are immutable after creation', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({
      id: 1, positionId: 100, title: 'CWG Officer', positionsRequired: 1, status: 'PendingApproval', postingType: 'External'
    });
    prisma.vacancy.update.mockResolvedValue({ id: 1 });
    const req = { params: { id: '1' }, body: { positionId: '999', postingType: 'Internal' } };
    const res = mockRes();

    await vacancyController.update(req, res);

    const data = prisma.vacancy.update.mock.calls[0][0].data;
    expect(data.positionId).toBeUndefined();
    expect(data.title).toBeUndefined();
    expect(data.postingType).toBe('Internal');
    expect(prisma.position.findUnique).not.toHaveBeenCalled();
  });

  test('checks one age limit sent alone against the other one as stored', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionsRequired: 1, status: 'Open', postingType: 'External', minimumAge: 21, maximumAge: 35 });
    let res = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { minimumAge: 40 }, user: { id: 5, role: 'HR_Officer' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ errors: ['Minimum age cannot be greater than maximum age'] });

    // Clearing the maximum makes any minimum fine.
    prisma.vacancy.update.mockResolvedValue({ id: 1 });
    res = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { minimumAge: 40, maximumAge: '' }, user: { id: 5, role: 'HR_Officer' } }, res);
    expect(prisma.vacancy.update).toHaveBeenCalled();
  });

  test('a changed number of posts recomputes the vacancy and fills new posts from the merit list', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionId: 100, positionsRequired: 1, status: 'Filled', postingType: 'External' });
    prisma.vacancy.update.mockResolvedValue({ id: 1 });
    prisma.offer.count.mockResolvedValue(1);
    prisma.position.findUnique.mockResolvedValue({ id: 100, headcount: null });
    const rebalance = jest.spyOn(require('../src/services/workflowService'), 'rebalancePositions').mockResolvedValue({ promoted: [{ id: 45 }] });
    const res = mockRes();

    await vacancyController.update({ params: { id: '1' }, body: { positionsRequired: 2 }, user: { id: 5, role: 'Director' } }, res);

    expect(rebalance).toHaveBeenCalledWith(1);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ promotedApplicationIds: [45] }));
    rebalance.mockRestore();
  });

  describe('posting type', () => {
    test.each(['PendingApproval', 'Returned'])('can change while the vacancy is %s', async (status) => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionsRequired: 1, status, postingType: 'External' });
      prisma.vacancy.update.mockResolvedValue({ id: 1 });
      await vacancyController.update({ params: { id: '1' }, body: { postingType: 'Internal' }, user: { id: 5, role: 'HR_Officer' } }, mockRes());
      expect(prisma.vacancy.update.mock.calls[0][0].data.postingType).toBe('Internal');
    });

    test.each(['Open', 'PartiallyFilled', 'Filled', 'Closed'])('cannot change once the vacancy is %s - that is the Manager transition', async (status) => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionsRequired: 1, status, postingType: 'External' });
      const res = mockRes();
      await vacancyController.update({ params: { id: '1' }, body: { postingType: 'Internal' }, user: { id: 5, role: 'HR_Officer' } }, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'USE_POSTING_TYPE_TRANSITION' }));
      expect(prisma.vacancy.update).not.toHaveBeenCalled();
    });

    test('the same posting type, as the edit form always sends it, saves the other changes', async () => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionsRequired: 1, status: 'Open', postingType: 'External' });
      prisma.vacancy.update.mockResolvedValue({ id: 1 });
      await vacancyController.update({ params: { id: '1' }, body: { postingType: 'External', salaryScale: 'U4' }, user: { id: 5, role: 'HR_Officer' } }, mockRes());
      const data = prisma.vacancy.update.mock.calls[0][0].data;
      expect(data.postingType).toBeUndefined();
      expect(data.salaryScale).toBe('U4');
    });
  });

  test('rejects reducing positionsRequired below the number of accepted offers', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionId: 100, positionsRequired: 3 });
    prisma.offer.count.mockResolvedValue(2);
    const req = { params: { id: '1' }, body: { positionsRequired: 1 } };
    const res = mockRes();

    await vacancyController.update(req, res);

    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('updates salaryScale, deadline, and other editable fields', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionId: 100, positionsRequired: 1 });
    prisma.vacancy.update.mockResolvedValue({ id: 1 });
    const req = { params: { id: '1' }, body: { salaryScale: 'Scale 5', deadline: '2099-01-01', category: 'Technical' } };
    const res = mockRes();

    await vacancyController.update(req, res);

    expect(prisma.vacancy.update.mock.calls[0][0].data).toEqual(expect.objectContaining({
      salaryScale: 'Scale 5', category: 'Technical'
    }));
  });

  test('sanitizes the jobPurpose on update', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionId: 100, positionsRequired: 1 });
    prisma.vacancy.update.mockResolvedValue({ id: 1 });
    const req = { params: { id: '1' }, body: { jobPurpose: '<b>ok</b><script>x()</script>' } };
    const res = mockRes();

    await vacancyController.update(req, res);

    const data = prisma.vacancy.update.mock.calls[0][0].data;
    expect(data.jobPurpose).toBe('<b>ok</b>');
  });
});

describe('close', () => {
  // Nothing in progress unless a test says so.
  const inProgress = ({ applications = 0, scheduled = 0, open = 0, accepted = 0 } = {}) => {
    prisma.application.count.mockResolvedValue(applications);
    prisma.interviewRound.count.mockResolvedValue(scheduled);
    prisma.offer.count.mockImplementation(async ({ where }) => (where.status === 'Accepted' ? accepted : open));
  };
  // Evidence of the advert already on file unless a test says otherwise.
  beforeEach(() => { inProgress(); prisma.vacancyAdvertEvidence.count.mockResolvedValue(1); });

  test('is refused while an EXCO decision on the vacancy has no minute (17 Dec 2026)', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open' });
    prisma.excoDecision.findMany.mockResolvedValue([{ id: 4, report: 'Interview', excoReference: null, documentUrl: null }]);
    const res = mockRes();
    await vacancyController.close({ params: { id: '1' }, body: { reason: 'Post filled' }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'EXCO_MINUTE_MISSING', missing: [{ id: 4, report: 'Interview', label: "EXCO's decision on the interview report" }] }));
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
    prisma.excoDecision.findMany.mockResolvedValue([]);
  });

  describe('evidence of the advert', () => {
    const evidence = [{ filename: 'advert-evidence-1.png', originalname: 'New Vision 12 May.png' }];

    test('is required to close a vacancy that was advertised', async () => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open' });
      prisma.vacancyAdvertEvidence.count.mockResolvedValue(0);
      const res = mockRes();
      await vacancyController.close({ params: { id: '1' }, body: { reason: 'Post filled' }, user: { id: 2 } }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'ADVERT_EVIDENCE_REQUIRED' }));
      expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
    });

    test('is not asked for a vacancy that never left approval', async () => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval' });
      prisma.vacancyAdvertEvidence.count.mockResolvedValue(0);
      prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
      const res = mockRes();
      await vacancyController.close({ params: { id: '1' }, body: { reason: 'Not needed now' }, user: { id: 2 } }, res);
      expect(prisma.vacancy.updateMany).toHaveBeenCalled();
    });

    test('is kept with the note when the vacancy closes', async () => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open' });
      prisma.vacancyAdvertEvidence.count.mockResolvedValue(0);
      prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
      await vacancyController.close({
        params: { id: '1' }, body: { reason: 'Post filled', evidenceNote: ' New Vision, 12 May ' }, files: evidence, user: { id: 2 }
      }, mockRes());
      expect(prisma.vacancyAdvertEvidence.createMany).toHaveBeenCalledWith({ data: [{
        vacancyId: 1, fileUrl: '/api/files/advert-evidence-1.png', originalName: 'New Vision 12 May.png', note: 'New Vision, 12 May', uploadedById: 2
      }] });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        action: 'Vacancy closed', payload: expect.objectContaining({ advertEvidence: ['New Vision 12 May.png'] })
      }) });
    });

    test('is not kept when closing is refused', async () => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open' });
      inProgress({ applications: 3 });
      const res = mockRes();
      await vacancyController.close({ params: { id: '1' }, body: { reason: 'Post filled' }, files: evidence, user: { id: 2 } }, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(prisma.vacancyAdvertEvidence.createMany).not.toHaveBeenCalled();
    });
  });

  describe('with applicants still in progress', () => {
    const open = { id: 1, status: 'Open', title: 'Officer', jobRef: 'UCAA/ADV/EXT/001/2026' };

    test('asks what becomes of them before closing anything', async () => {
      prisma.vacancy.findUnique.mockResolvedValue(open);
      inProgress({ applications: 4, scheduled: 1, open: 1 });
      const res = mockRes();
      await vacancyController.close({ params: { id: '1' }, body: { reason: 'Post frozen' }, user: { id: 2 } }, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        code: 'VACANCY_HAS_WORK_IN_PROGRESS', inProgress: expect.objectContaining({ applications: 4, scheduledInterviews: 1, openOffers: 1 })
      }));
      expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
    });

    test('"continue" only takes the advert down', async () => {
      prisma.vacancy.findUnique.mockResolvedValue(open);
      prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
      inProgress({ applications: 4 });
      await vacancyController.close({ params: { id: '1' }, body: { reason: 'Enough applicants', inFlight: 'continue' }, user: { id: 2 } }, mockRes());
      expect(prisma.application.updateMany).not.toHaveBeenCalled();
      expect(prisma.offer.updateMany).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Vacancy closed (selection continues)' }) });
    });

    test('"end" withdraws open offers, closes the applications where they stood and tells the candidates', async () => {
      prisma.vacancy.findUnique.mockResolvedValue(open);
      prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
      inProgress({ applications: 2, open: 1 });
      prisma.offer.findMany.mockResolvedValue([{ id: 9, status: 'Approved', applicationId: 30, application: { candidateId: 300 } }]);
      prisma.application.findMany.mockResolvedValue([
        { id: 10, status: 'UnderReview', candidateId: 100 }, { id: 11, status: 'Interviewed', candidateId: 101 }
      ]);
      prisma.candidate.findUnique.mockResolvedValue(null); // no email in this test
      const res = mockRes();
      await vacancyController.close({ params: { id: '1' }, body: { reason: 'Post abolished', inFlight: 'end' }, user: { id: 2 } }, res);

      expect(prisma.offer.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: { in: [9] }, status: { in: ['Recommended', 'Returned', 'Approved'] } },
        data: expect.objectContaining({ status: 'Withdrawn', withdrawnById: 2 })
      }));
      expect(prisma.application.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [10] }, status: 'UnderReview' },
        data: expect.objectContaining({ status: 'Rejected', statusBeforeRejection: 'UnderReview', rejectedById: 2 })
      });
      expect(prisma.application.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [11] }, status: 'Interviewed' },
        data: expect.objectContaining({ status: 'Rejected', statusBeforeRejection: 'Interviewed', meritStatus: null })
      });
      const notices = prisma.candidateNotification.create.mock.calls.map(([{ data }]) => [data.candidateId, data.type]);
      expect(notices).toEqual(expect.arrayContaining([[300, 'OfferWithdrawn'], [100, 'RecruitmentDiscontinued'], [101, 'RecruitmentDiscontinued']]));
      expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Vacancy closed and recruitment ended' }) });
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ recruitmentEnded: { applicationsClosed: 2, offersWithdrawn: 1 } }));
    });

    test('"end" is refused while a candidate has accepted an offer and is not yet hired', async () => {
      prisma.vacancy.findUnique.mockResolvedValue(open);
      prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
      inProgress({ applications: 1, accepted: 1 });
      const res = mockRes();
      await vacancyController.close({ params: { id: '1' }, body: { reason: 'Post abolished', inFlight: 'end' }, user: { id: 2 } }, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'ACCEPTED_OFFERS_OUTSTANDING' }));
      expect(prisma.application.updateMany).not.toHaveBeenCalled();
    });
  });

  test('returns 404 when the vacancy does not exist', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(null);
    await vacancyController.close({ params: { id: '99' }, body: { reason: 'Frozen' } }, mockRes());
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
  });

  test('returns 422 if the vacancy is already closed', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Closed' });
    const res = mockRes();
    await vacancyController.close({ params: { id: '1' }, body: { reason: 'Frozen' } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
  });

  test('requires a reason (FR-ATS-027)', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open' });
    const res = mockRes();
    await vacancyController.close({ params: { id: '1' }, body: { reason: '  ' }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
  });

  test('closes an open vacancy, keeping the reason on the row and in the history', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open' });
    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    await vacancyController.close({ params: { id: '1' }, body: { reason: 'Position frozen' }, user: { id: 2 } }, mockRes());
    expect(prisma.vacancy.updateMany).toHaveBeenCalledWith({
      where: { id: 1, status: 'Open' },
      data: { status: 'Closed', closedAt: expect.any(Date), closeReason: 'Position frozen' }
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      entityType: 'Vacancy', entityId: 1, action: 'Vacancy closed', performedById: 2,
      payload: { changes: { status: { from: 'Open', to: 'Closed' } }, comment: 'Position frozen' }
    }) });
  });

  test.each(['Returned', 'Rejected'])('refuses to close a %s vacancy', async (status) => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status });
    const res = mockRes();
    await vacancyController.close({ params: { id: '1' }, body: { reason: 'Whatever' }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
  });
});

describe('approve', () => {
  test('returns 404 when the vacancy does not exist', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(null);
    const res = mockRes();
    await vacancyController.approve({ params: { id: '99' }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
  });

  test.each(['Open', 'PartiallyFilled', 'Filled', 'Returned', 'Rejected'])(
    'refuses to approve a %s vacancy', async (status) => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status, createdById: 5 });
      const res = mockRes();
      await vacancyController.approve({ params: { id: '1' }, user: { id: 2 } }, res);
      expect(res.status).toHaveBeenCalledWith(422);
      expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
    });

  test.each(['PendingApproval', 'Closed'])(
    'allows a Manager/Director to approve a %s vacancy directly - no review step in the 2-tier flow', async (status) => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status, createdById: 5 });
      prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
      const res = mockRes();
      await vacancyController.approve({ params: { id: '1' }, user: { id: 2, role: 'Manager' } }, res);
      expect(res.status).not.toHaveBeenCalledWith(422);
      expect(prisma.vacancy.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1, status } }));
    });

  test('a Principal HR Officer approves a vacancy awaiting approval', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', createdById: 5 });
    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    const res = mockRes();
    await vacancyController.approve({ params: { id: '1' }, user: { id: 2, role: 'Principal_HR_Officer' } }, res);
    expect(prisma.vacancy.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1, status: 'PendingApproval' } }));
  });

  test('a Principal HR Officer cannot re-open a closed vacancy - that stays with a Manager or Director', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Closed', createdById: 5 });
    const res = mockRes();
    await vacancyController.approve({ params: { id: '1' }, user: { id: 2, role: 'Principal_HR_Officer' } }, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'REOPEN_NEEDS_MANAGER' }));
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
  });

  describe('approves only the version the approver reviewed', () => {
    const seen = new Date('2026-10-01T09:00:00.000Z');

    test('a vacancy edited since they opened it is refused', async () => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', createdById: 5, updatedAt: new Date('2026-10-01T09:05:00.000Z') });
      const res = mockRes();
      await vacancyController.approve({ params: { id: '1' }, body: { expectedUpdatedAt: seen.toISOString() }, user: { id: 2, role: 'Manager' } }, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'VACANCY_CHANGED' }));
      expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
    });

    test('the version seen is approved - checked again in the write itself', async () => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', createdById: 5, updatedAt: seen });
      prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
      const res = mockRes();
      await vacancyController.approve({ params: { id: '1' }, body: { expectedUpdatedAt: seen.toISOString() }, user: { id: 2, role: 'Manager' } }, res);
      expect(prisma.vacancy.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1, status: 'PendingApproval', updatedAt: seen } }));
    });

    test('an edit landing between the check and the write is refused too', async () => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', createdById: 5, updatedAt: seen });
      prisma.vacancy.updateMany.mockResolvedValue({ count: 0 });
      const res = mockRes();
      await vacancyController.approve({ params: { id: '1' }, body: { expectedUpdatedAt: seen.toISOString() }, user: { id: 2, role: 'Manager' } }, res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'VACANCY_CHANGED' }));
    });
  });

  test('refuses to approve a vacancy whose deadline has already passed', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', createdById: 5, deadline: new Date('2000-01-01') });
    const res = mockRes();
    await vacancyController.approve({ params: { id: '1' }, user: { id: 2, role: 'Manager' } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
  });

  test('allows approving a vacancy with a future deadline', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', createdById: 5, deadline: new Date('2999-01-01') });
    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    const res = mockRes();
    await vacancyController.approve({ params: { id: '1' }, user: { id: 2, role: 'Manager' } }, res);
    expect(prisma.vacancy.updateMany).toHaveBeenCalled();
  });

  test('blocks self-approval - the creator cannot approve their own vacancy', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', createdById: 2 });
    const res = mockRes();
    await vacancyController.approve({ params: { id: '1' }, user: { id: 2, role: 'Manager' } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
  });

  // FR-ATS-018
  test('a vacancy on an unapproved job description needs the approver to authorise the exception, which is recorded', async () => {
    const jdException = { reason: 'JD revision is with the DG', requestedById: 5 };
    const pending = { id: 1, status: 'PendingApproval', createdById: 5, requisitionDetails: { jdStatus: 'notApproved', jdException } };
    prisma.vacancy.findUnique.mockResolvedValue(pending);
    const refused = mockRes();
    await vacancyController.approve({ params: { id: '1' }, body: {}, user: { id: 2, role: 'Manager' } }, refused);
    expect(refused.status).toHaveBeenCalledWith(422);
    expect(refused.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'JD_EXCEPTION_NOT_AUTHORISED' }));
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();

    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    await vacancyController.approve({ params: { id: '1' }, body: { authoriseJdException: true }, user: { id: 2, role: 'Manager' } }, mockRes());
    const { data } = prisma.vacancy.updateMany.mock.calls[0][0];
    expect(data.requisitionDetails.jdException).toEqual(expect.objectContaining({
      reason: 'JD revision is with the DG', authorisedById: 2, authorisedByRole: 'Manager', authorisedAt: expect.any(String)
    }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      payload: expect.objectContaining({ comment: expect.stringMatching(/Authorised the exception.*JD revision is with the DG/) })
    }) });
  });

  test('warns the approver when the advert lists requirements but nothing is checked, and approves once they confirm', async () => {
    const advertOnly = { id: 1, status: 'PendingApproval', createdById: 5, essentialRequirements: ['A Bachelor\'s degree in Law'], disqualifyingRequirements: [] };
    prisma.vacancy.findUnique.mockResolvedValue(advertOnly);
    const refused = mockRes();
    await vacancyController.approve({ params: { id: '1' }, body: {}, user: { id: 2, role: 'Manager' } }, refused);
    expect(refused.status).toHaveBeenCalledWith(422);
    expect(refused.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'NO_SCREENING_CRITERIA', error: expect.stringMatching(/anyone will be able to apply/) }));
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();

    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    await vacancyController.approve({ params: { id: '1' }, body: { acknowledgeNoScreening: true }, user: { id: 2, role: 'Manager' } }, mockRes());
    expect(prisma.vacancy.updateMany).toHaveBeenCalled();
  });

  test.each([
    ['a minimum education is set', { minimumEducationLevel: 'Bachelors' }],
    ['a screening question is set', { disqualifyingRequirements: [{ id: 'q1', text: 'Do you hold a law degree?', requiredAnswer: 'Yes' }] }],
    ['it is being re-opened', { status: 'Closed' }],
    ['the advert lists no requirements', { essentialRequirements: [] }]
  ])('no screening warning when %s', async (_, override) => {
    prisma.vacancy.findUnique.mockResolvedValue({
      id: 1, status: 'PendingApproval', createdById: 5, essentialRequirements: ['A Bachelor\'s degree in Law'], disqualifyingRequirements: [], ...override
    });
    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    await vacancyController.approve({ params: { id: '1' }, body: {}, user: { id: 2, role: 'Manager' } }, mockRes());
    expect(prisma.vacancy.updateMany).toHaveBeenCalled();
  });

  test('answers 409 when another approver acted first', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', createdById: 5 });
    prisma.vacancy.updateMany.mockResolvedValue({ count: 0 });
    const res = mockRes();
    await vacancyController.approve({ params: { id: '1' }, user: { id: 2, role: 'Manager' } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  // approvedByRole snapshots which of the two (Manager or Director)
  // actually approved, at the moment they did - unaffected by a later
  // promotion.
  test.each(['Manager', 'Director'])(
    'approving as %s sets approvedAt/approvedById/approvedByRole and resolves any active VacancyApproval escalation', async (role) => {
      // Reads before the write see it pending; the read after sees it Open.
      let approved = false;
      prisma.vacancy.findUnique.mockImplementation(async () => (approved
        ? { id: 1, status: 'Open' } : { id: 1, status: 'PendingApproval', createdById: 5 }));
      prisma.vacancy.updateMany.mockImplementation(async () => { approved = true; return { count: 1 }; });
      const res = mockRes();

      await vacancyController.approve({ params: { id: '1' }, user: { id: 2, role } }, res);

      expect(prisma.vacancy.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 1, status: 'PendingApproval' },
        data: expect.objectContaining({ status: 'Open', approvedById: 2, approvedByRole: role, approvedAt: expect.any(Date) })
      }));
      expect(prisma.taskEscalation.updateMany).toHaveBeenCalledWith({
        where: { taskType: 'VacancyApproval', taskId: 1, resolvedAt: null },
        data: { resolvedAt: expect.any(Date) }
      });
      expect(res.json).toHaveBeenCalledWith({ id: 1, status: 'Open' });
    });
});

describe.each([
  ['returnForRevision', 'Returned', 'VacancyReturned', 'Vacancy returned for revision'],
  ['reject', 'Rejected', 'VacancyRejected', 'Vacancy rejected']
])('%s', (action, status, noticeType, auditAction) => {
  const pending = { id: 1, status: 'PendingApproval', createdById: 5, jobRef: 'UCAA/ADV/EXT/001/2026', title: 'Accountant' };

  test('requires a comment (FR-ATS-009)', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(pending);
    const res = mockRes();
    await vacancyController[action]({ params: { id: '1' }, body: {}, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
  });

  test.each(['Open', 'Returned', 'Closed'])('only acts on a vacancy awaiting approval, not a %s one', async (current) => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...pending, status: current });
    const res = mockRes();
    await vacancyController[action]({ params: { id: '1' }, body: { reason: 'Needs work' }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
  });

  test(`moves it to ${status}, stops the approval clock, audits the comment and tells the creator`, async () => {
    prisma.vacancy.findUnique.mockResolvedValue(pending);
    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    prisma.staffUser.findUnique.mockResolvedValue({ id: 5, email: 'hro@caa.co.ug' });
    await vacancyController[action]({ params: { id: '1' }, body: { reason: 'Salary scale is wrong' }, user: { id: 2 } }, mockRes());

    expect(prisma.vacancy.updateMany).toHaveBeenCalledWith({
      where: { id: 1, status: 'PendingApproval' }, data: expect.objectContaining({ status })
    });
    expect(prisma.taskEscalation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { taskType: 'VacancyApproval', taskId: 1, resolvedAt: null }
    }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: auditAction, payload: expect.objectContaining({ comment: 'Salary scale is wrong' })
    }) });
    expect(prisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      recipientId: 5, taskType: noticeType, taskId: 1
    }) });
  });
});

describe('resubmit', () => {
  test('puts a returned vacancy back for approval and restarts the clock', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Returned', deadline: new Date('2999-01-01') });
    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    await vacancyController.resubmit({ params: { id: '1' }, body: {}, user: { id: 3 } }, mockRes());
    expect(prisma.vacancy.updateMany).toHaveBeenCalledWith({
      where: { id: 1, status: 'Returned' }, data: { status: 'PendingApproval', approvalRequestedAt: expect.any(Date) }
    });
  });

  test.each(['PendingApproval', 'Rejected', 'Open'])('refuses a %s vacancy', async (status) => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status });
    const res = mockRes();
    await vacancyController.resubmit({ params: { id: '1' }, body: {}, user: { id: 3 } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
  });

  test('refuses while the deadline has passed', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Returned', deadline: new Date('2000-01-01') });
    const res = mockRes();
    await vacancyController.resubmit({ params: { id: '1' }, body: {}, user: { id: 3 } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
  });
});

describe('transitionPostingType', () => {
  test('returns 404 when the vacancy does not exist', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(null);
    const res = mockRes();
    await vacancyController.transitionPostingType({ params: { id: '99' }, body: { postingType: 'External' }, user: { id: 2, role: 'Manager' } }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('rejects a postingType that is not Internal or External', async () => {
    const res = mockRes();
    await vacancyController.transitionPostingType({ params: { id: '1' }, body: { postingType: 'Bogus' }, user: { id: 2, role: 'Manager' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.findUnique).not.toHaveBeenCalled();
  });

  test.each(['PendingApproval', 'Closed'])(
    'refuses to transition a %s vacancy - only an actively open vacancy can transition', async (status) => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status, postingType: 'Internal' });
      const res = mockRes();
      await vacancyController.transitionPostingType({ params: { id: '1' }, body: { postingType: 'External' }, user: { id: 2, role: 'Manager' } }, res);
      expect(res.status).toHaveBeenCalledWith(422);
      expect(prisma.vacancy.update).not.toHaveBeenCalled();
    });

  test('refuses a same-value no-op transition', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal' });
    const res = mockRes();
    await vacancyController.transitionPostingType({ params: { id: '1' }, body: { postingType: 'Internal' }, user: { id: 2, role: 'Manager' } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test.each([['Internal', 'External'], ['External', 'Internal']])(
    'transitions a %s vacancy to %s, snapshotting the previous value, actor, and role, and audits it', async (from, to) => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: from });
      prisma.vacancy.update.mockResolvedValue({ id: 1, status: 'Open', postingType: to });
      const res = mockRes();

      await vacancyController.transitionPostingType({ params: { id: '1' }, body: { postingType: to }, user: { id: 2, role: 'Director' } }, res);

      expect(prisma.vacancy.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({
          postingType: to, postingTypePreviousValue: from,
          postingTypeChangedById: 2, postingTypeChangedByRole: 'Director', postingTypeChangedAt: expect.any(Date)
        })
      }));
      expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          entityType: 'Vacancy', entityId: 1, action: 'PostingTypeTransition', performedById: 2,
          payload: expect.objectContaining({ from, to, changes: { postingType: { from, to } } })
        })
      }));
      expect(res.json).toHaveBeenCalledWith({ id: 1, status: 'Open', postingType: to });
    });

  // jobRef and existing Application rows are deliberately untouched by a
  // transition - a candidate who already applied under the old posting
  // type remains a valid applicant in the same pool.
  test('does not touch jobRef or reach into Application rows', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', jobRef: 'UCAA/ADV/INT/01/2026' });
    prisma.vacancy.update.mockResolvedValue({ id: 1, status: 'Open', postingType: 'External' });
    const res = mockRes();

    await vacancyController.transitionPostingType({ params: { id: '1' }, body: { postingType: 'External' }, user: { id: 2, role: 'Manager' } }, res);

    const data = prisma.vacancy.update.mock.calls[0][0].data;
    expect(data.jobRef).toBeUndefined();
    expect(prisma.application.update).not.toHaveBeenCalled();
  });

  test('refuses to transition a vacancy whose posting type is already locked, regardless of deadline', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', postingTypeLocked: true, deadline: new Date('2999-01-01') });
    const res = mockRes();
    await vacancyController.transitionPostingType({ params: { id: '1' }, body: { postingType: 'External' }, user: { id: 2, role: 'Manager' } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('a pre-deadline transition does not lock the vacancy', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', postingTypeLocked: false, deadline: new Date('2999-01-01') });
    prisma.vacancy.update.mockResolvedValue({ id: 1, status: 'Open', postingType: 'External' });
    const res = mockRes();
    await vacancyController.transitionPostingType({ params: { id: '1' }, body: { postingType: 'External' }, user: { id: 2, role: 'Manager' } }, res);
    expect(prisma.vacancy.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ postingTypeLocked: false })
    }));
  });

  test('a post-deadline transition locks the vacancy against any further transition', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', postingTypeLocked: false, deadline: new Date('2000-01-01') });
    prisma.vacancy.update.mockResolvedValue({ id: 1, status: 'Open', postingType: 'External' });
    const res = mockRes();
    await vacancyController.transitionPostingType({ params: { id: '1' }, body: { postingType: 'External' }, user: { id: 2, role: 'Manager' } }, res);
    expect(prisma.vacancy.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ postingTypeLocked: true })
    }));
  });

  test('leaving the deadline unchanged (kept as-is) on an already-passed deadline is accepted without re-validating it', async () => {
    const pastDeadline = new Date('2000-01-01');
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', postingTypeLocked: false, deadline: pastDeadline });
    prisma.vacancy.update.mockResolvedValue({ id: 1, status: 'Open', postingType: 'External' });
    const res = mockRes();
    await vacancyController.transitionPostingType({
      params: { id: '1' }, body: { postingType: 'External', deadline: pastDeadline.toISOString() }, user: { id: 2, role: 'Manager' }
    }, res);
    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(prisma.vacancy.update).toHaveBeenCalled();
  });

  test('rejects extending the deadline to a genuinely new past date', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', postingTypeLocked: false, deadline: new Date('2000-01-01') });
    const res = mockRes();
    await vacancyController.transitionPostingType({
      params: { id: '1' }, body: { postingType: 'External', deadline: '2000-06-15' }, user: { id: 2, role: 'Manager' }
    }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('keeping a deadline from before closing times (23:59:59.999, sent back as 23:59) is not a change', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', postingTypeLocked: false, deadline: new Date('2000-01-01T20:59:59.999Z') });
    prisma.vacancy.update.mockResolvedValue({ id: 1, status: 'Open', postingType: 'External' });
    const res = mockRes();
    await vacancyController.transitionPostingType({
      params: { id: '1' }, body: { postingType: 'External', deadline: '2000-01-01T23:59' }, user: { id: 2, role: 'Manager' }
    }, res);
    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(prisma.vacancy.update.mock.calls[0][0].data).not.toHaveProperty('deadline');
  });

  test('a chosen closing time is kept, read as Kampala time', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', postingTypeLocked: false, deadline: new Date('2000-01-01') });
    prisma.vacancy.update.mockResolvedValue({ id: 1, status: 'Open', postingType: 'External' });
    await vacancyController.transitionPostingType({
      params: { id: '1' }, body: { postingType: 'External', deadline: '2999-01-01T12:00' }, user: { id: 2, role: 'Manager' }
    }, mockRes());
    expect(prisma.vacancy.update.mock.calls[0][0].data.deadline).toEqual(new Date('2999-01-01T09:00:00.000Z'));
  });

  test('extends the deadline to a valid future date as part of the transition', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', postingType: 'Internal', postingTypeLocked: false, deadline: new Date('2000-01-01') });
    prisma.vacancy.update.mockResolvedValue({ id: 1, status: 'Open', postingType: 'External' });
    const res = mockRes();
    await vacancyController.transitionPostingType({
      params: { id: '1' }, body: { postingType: 'External', deadline: '2999-01-01' }, user: { id: 2, role: 'Manager' }
    }, res);
    expect(prisma.vacancy.update).toHaveBeenCalledWith(expect.objectContaining({
      // 5:00pm that day in Kampala (vacancyValidation.parseDeadline).
      data: expect.objectContaining({ deadline: new Date('2999-01-01T14:00:00.000Z'), postingTypeLocked: true })
    }));
  });
});

describe('readvertise', () => {
  test('returns 404 when the vacancy does not exist', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(null);
    const res = mockRes();
    await vacancyController.readvertise({ params: { id: '99' }, body: {}, user: { id: 1 } }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test.each(['PendingApproval', 'Open', 'PartiallyFilled', 'Filled'])(
    'refuses to readvertise a %s vacancy - only a closed one can be readvertised', async (status) => {
      prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status, positionId: 100, reportsToPositionId: null });
      const res = mockRes();
      await vacancyController.readvertise({ params: { id: '1' }, body: { postingType: 'External' }, user: { id: 1 } }, res);
      expect(res.status).toHaveBeenCalledWith(422);
      expect(prisma.vacancy.create).not.toHaveBeenCalled();
    });

  test('rejects with no postingType', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Closed', positionId: 100, reportsToPositionId: null });
    const res = mockRes();
    await vacancyController.readvertise({ params: { id: '1' }, body: {}, user: { id: 1 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('rejects an invalid field (e.g. a past deadline) same as create()', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Closed', positionId: 100, reportsToPositionId: null });
    const res = mockRes();
    await vacancyController.readvertise({
      params: { id: '1' }, body: { postingType: 'External', deadline: '2000-01-01' }, user: { id: 1 }
    }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('returns 400 if the underlying position no longer exists', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Closed', positionId: 100, reportsToPositionId: null });
    prisma.position.findUnique.mockResolvedValue(null);
    const res = mockRes();
    await vacancyController.readvertise({ params: { id: '1' }, body: { postingType: 'External' }, user: { id: 1 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('creates a new PendingApproval vacancy linked back to the closed original, with a fresh jobRef', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 42, status: 'Closed', positionId: 100, reportsToPositionId: 101, title: 'Stale Title' });
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockResolvedValue({ id: 43 });
    const res = mockRes();

    await vacancyController.readvertise({ params: { id: '42' }, body: { postingType: 'External', positionsRequired: 2 }, user: { id: 1 } }, res);

    expect(prisma.vacancy.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        readvertisedFromId: 42, status: 'PendingApproval', title: 'CWG Officer',
        positionId: 100, reportsToPositionId: 101, positionsRequired: 2, postingType: 'External',
        jobRef: expect.stringMatching(/^UCAA\/ADV\/EXT\/001\/\d{4}$/), createdById: 1
      })
    }));
    expect(res.status).toHaveBeenCalledWith(201);
  });

  test("carries the original's requisition over - but not its hash, which stays with the original", async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 42, status: 'Closed', positionId: 100, ...REQUISITION_COLUMNS });
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockResolvedValue({ id: 43 });

    await vacancyController.readvertise({ params: { id: '42' }, body: { postingType: 'External' }, user: { id: 1 } }, mockRes());

    const { data } = prisma.vacancy.create.mock.calls[0][0];
    expect(data).toEqual(expect.objectContaining({
      requisitionDocumentUrl: REQUISITION_COLUMNS.requisitionDocumentUrl, requisitionDetails: REQUISITION_COLUMNS.requisitionDetails
    }));
    expect(data.requisitionDocumentHash).toBeUndefined();
    expect(requisitionService.forCreate).not.toHaveBeenCalled();
  });
});

describe('listPublic', () => {
  // Strict bidirectional visibility - PostingType.Open no longer exists,
  // so a verified Internal candidate sees ONLY Internal postings, never
  // External ones too.
  test('shows only Internal postings to a verified Internal candidate token', async () => {
    prisma.vacancy.findMany.mockResolvedValue([]);
    const req = { user: { type: 'candidate', candidateType: 'Internal' } };
    await vacancyController.listPublic(req, mockRes());

    expect(prisma.vacancy.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ['Open', 'PartiallyFilled'] },
      postingType: 'Internal'
    });
  });

  test('shows only External postings to a verified External candidate token', async () => {
    prisma.vacancy.findMany.mockResolvedValue([]);
    const req = { user: { type: 'candidate', candidateType: 'External' } };
    await vacancyController.listPublic(req, mockRes());

    expect(prisma.vacancy.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ['Open', 'PartiallyFilled'] },
      postingType: 'External'
    });
  });

  test('strips HR-only and audit fields from every listed vacancy', async () => {
    prisma.vacancy.findMany.mockResolvedValue([
      { id: 1, title: 'A', internalSalaryRange: '10-12M', recruiterNotes: 'n', approvedByRole: 'Manager' },
      { id: 2, title: 'B', internalSalaryRange: '8-9M', recruiterNotes: null, createdById: 3 }
    ]);
    const res = mockRes();
    await vacancyController.listPublic({ user: undefined }, res);

    const listed = res.json.mock.calls[0][0];
    expect(listed.map((v) => v.title)).toEqual(['A', 'B']);
    for (const v of listed) {
      expect(v.internalSalaryRange).toBeUndefined();
      expect(v.recruiterNotes).toBeUndefined();
      expect(v.approvedByRole).toBeUndefined();
      expect(v.createdById).toBeUndefined();
    }
  });

  test('defaults to the safe External filter for an anonymous request (no token)', async () => {
    prisma.vacancy.findMany.mockResolvedValue([]);
    await vacancyController.listPublic({ user: undefined }, mockRes());

    expect(prisma.vacancy.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ['Open', 'PartiallyFilled'] },
      postingType: 'External'
    });
  });
});

describe('getOne', () => {
  // A listed External vacancy, carrying HR-only and audit columns.
  const fullVacancy = {
    id: 5, title: 'Officer', status: 'Open', postingType: 'External',
    internalSalaryRange: '10-12M', recruiterNotes: 'prefers internal',
    createdById: 1, approvedById: 2, approvedByRole: 'Manager', postingTypePreviousValue: 'Internal'
  };
  const candidate = (candidateType, id = 7) => ({ type: 'candidate', candidateType, id });

  test('returns 404 for a vacancy id that does not exist', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(null);
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '999' }, user: undefined }, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  test('returns 404 for a non-numeric id without querying the database', async () => {
    const res = mockRes();

    await vacancyController.getOne({ params: { id: 'abc' }, user: undefined }, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(prisma.vacancy.findUnique).not.toHaveBeenCalled();
  });

  test('strips HR-only and audit fields for an anonymous request', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy });
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: undefined }, res);

    const returned = res.json.mock.calls[0][0];
    expect(returned.title).toBe('Officer');
    for (const field of ['internalSalaryRange', 'recruiterNotes', 'createdById', 'approvedById', 'approvedByRole', 'postingTypePreviousValue']) {
      expect(returned[field]).toBeUndefined();
    }
  });

  test('strips internalSalaryRange/recruiterNotes for a candidate request', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy });
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: candidate('External') }, res);

    const returned = res.json.mock.calls[0][0];
    expect(returned.internalSalaryRange).toBeUndefined();
    expect(returned.recruiterNotes).toBeUndefined();
  });

  test('includes every field for an authenticated staff request, whatever the status', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy, status: 'PendingApproval', postingType: 'Internal' });
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: { type: 'staff' } }, res);

    const returned = res.json.mock.calls[0][0];
    expect(returned.internalSalaryRange).toBe('10-12M');
    expect(returned.recruiterNotes).toBe('prefers internal');
    expect(returned.approvedByRole).toBe('Manager');
  });

  test('tells staff who raised and approved it ("Raised by"); candidates never get those names', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy, createdBy: { id: 1, name: 'Alice HR' }, approvedBy: { id: 2, name: 'Mary Manager' } });
    const res = mockRes();
    await vacancyController.getOne({ params: { id: '5' }, user: { type: 'staff' } }, res);

    expect(prisma.vacancy.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({ createdBy: { select: { id: true, name: true } }, approvedBy: { select: { id: true, name: true } } })
    }));
    expect(res.json.mock.calls[0][0].createdBy).toEqual({ id: 1, name: 'Alice HR' });

    prisma.vacancy.findUnique.mockClear();
    await vacancyController.getOne({ params: { id: '5' }, user: candidate('External') }, mockRes());
    expect(prisma.vacancy.findUnique.mock.calls[0][0].include).not.toHaveProperty('createdBy');
  });

  test('hides a vacancy still awaiting approval from an anonymous visitor', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy, status: 'PendingApproval' });
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: undefined }, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Not found' });
  });

  test('hides an Internal vacancy from an anonymous visitor', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy, postingType: 'Internal' });
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: undefined }, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  test('hides an Internal vacancy from an External candidate with no application on it', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy, postingType: 'Internal' });
    prisma.application.findFirst.mockResolvedValue(null);
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: candidate('External') }, res);

    expect(prisma.application.findFirst).toHaveBeenCalledWith({ where: { vacancyId: 5, candidateId: 7 } });
    expect(res.status).toHaveBeenCalledWith(404);
  });

  test('hides an External vacancy from an Internal candidate with no application on it', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy });
    prisma.application.findFirst.mockResolvedValue(null);
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: candidate('Internal') }, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  test('shows an Internal candidate a listed Internal vacancy without an application lookup', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy, status: 'PartiallyFilled', postingType: 'Internal' });
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: candidate('Internal') }, res);

    expect(res.status).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].id).toBe(5);
    expect(prisma.application.findFirst).not.toHaveBeenCalled();
  });

  test('still shows a candidate a Closed vacancy they applied to, with HR-only fields stripped', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy, status: 'Closed' });
    prisma.application.findFirst.mockResolvedValue({ id: 40, vacancyId: 5, candidateId: 7 });
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: candidate('External') }, res);

    expect(res.status).not.toHaveBeenCalled();
    const returned = res.json.mock.calls[0][0];
    expect(returned.id).toBe(5);
    expect(returned.internalSalaryRange).toBeUndefined();
  });

  test('still shows a candidate a vacancy they applied to after its posting type was transitioned', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...fullVacancy, postingType: 'Internal' });
    prisma.application.findFirst.mockResolvedValue({ id: 40, vacancyId: 5, candidateId: 7 });
    const res = mockRes();

    await vacancyController.getOne({ params: { id: '5' }, user: candidate('External') }, res);

    expect(res.status).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].id).toBe(5);
  });
});

describe('listForAdmin', () => {
  // Every staff role that can reach this route is the same DHRA HR team -
  // not department-specific business partners siloed to their own
  // department's hiring - so nobody is scoped, regardless of role or
  // whether departmentId happens to be set.
  test.each(['HR_Officer', 'Senior_HR_Officer', 'Principal_HR_Officer', 'Manager', 'Director'])(
    '%s sees every vacancy, regardless of department', async (role) => {
      prisma.vacancy.findMany.mockResolvedValue([]);
      const req = { user: { role, departmentId: 10 } };
      await vacancyController.listForAdmin(req, mockRes());
      expect(prisma.vacancy.findMany.mock.calls[0][0].where).toEqual({});
    });

  test('sees everything even with no departmentId assigned at all', async () => {
    prisma.vacancy.findMany.mockResolvedValue([]);
    const req = { user: { role: 'HR_Officer', departmentId: null } };
    await vacancyController.listForAdmin(req, mockRes());
    expect(prisma.vacancy.findMany.mock.calls[0][0].where).toEqual({});
  });
});

describe('listApplications', () => {
  test('rejects a non-numeric vacancy id', async () => {
    const req = { params: { id: 'abc' } };
    const res = mockRes();
    await vacancyController.listApplications(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('saveRanking', () => {
  const workflow = require('../src/services/workflowService');

  test('rejects a non-array applicationIds', async () => {
    const req = { params: { id: '1' }, body: { applicationIds: 'not-an-array' } };
    const res = mockRes();
    await vacancyController.saveRanking(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.findUnique).not.toHaveBeenCalled();
  });

  test('rejects an empty applicationIds array', async () => {
    const req = { params: { id: '1' }, body: { applicationIds: [] } };
    const res = mockRes();
    await vacancyController.saveRanking(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  test('rejects an applicationIds array containing a non-integer', async () => {
    const req = { params: { id: '1' }, body: { applicationIds: [1, 'two', 3] } };
    const res = mockRes();
    await vacancyController.saveRanking(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  test('rejects a duplicate application id', async () => {
    const req = { params: { id: '1' }, body: { applicationIds: [1, 2, 1], applicationRankVersions: { 1: 0, 2: 0 } } };
    const res = mockRes();
    await vacancyController.saveRanking(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('duplicate') }));
  });

  test('rejects when applicationRankVersions is missing an entry for one of the ids', async () => {
    const req = { params: { id: '1' }, body: { applicationIds: [1, 2], applicationRankVersions: { 1: 0 } } };
    const res = mockRes();
    await vacancyController.saveRanking(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.findUnique).not.toHaveBeenCalled();
  });

  test('returns 404 when the vacancy does not exist', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(null);
    const req = { params: { id: '1' }, body: { applicationIds: [1, 2], applicationRankVersions: { 1: 0, 2: 0 } } };
    const res = mockRes();
    await vacancyController.saveRanking(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  // A crafted/stale request could otherwise rank an application that
  // belongs to a completely different vacancy - assertCanShortlist only
  // checks internal-verification status, not vacancy ownership.
  test('rejects an application id that does not belong to this vacancy', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionsRequired: 2 });
    prisma.application.findMany.mockResolvedValue([{ id: 1, rankVersion: 0 }]); // only 1 of the 2 requested ids actually belongs
    const req = { params: { id: '1' }, body: { applicationIds: [1, 2], applicationRankVersions: { 1: 0, 2: 0 } } };
    const res = mockRes();
    await vacancyController.saveRanking(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('do not belong') }));
  });

  // Optimistic-concurrency guard - if the version the client last saw
  // doesn't match what's in the DB now, someone else's write landed in
  // between and this whole batch must be rejected, not silently applied
  // over it.
  test('returns 409 when an application\'s rankVersion has moved on since the client loaded it', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionsRequired: 2 });
    prisma.application.findMany.mockResolvedValue([{ id: 1, rankVersion: 3 }]); // DB now at 3, client thinks 0
    const req = { params: { id: '1' }, body: { applicationIds: [1], applicationRankVersions: { 1: 0 } } };
    const res = mockRes();
    await vacancyController.saveRanking(req, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  // saveRanking only ever proposes a shortlist (ShortlistProposed, stamped
  // with who ranked it) - approveShortlist is what makes it effective. See
  // applicationController.approveShortlist / workflowService.assertNotSelfApprovedShortlist.
  test('ranks every application transactionally as ShortlistProposed, in interview order with no Primary/Reserve (decided later, on the merit list), and bumps rankVersion', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionsRequired: 1 });
    prisma.application.findMany.mockResolvedValue([{ id: 1, rankVersion: 0 }, { id: 2, rankVersion: 2 }]);
    jest.spyOn(workflow, 'assertCanShortlist').mockResolvedValue(undefined);
    prisma.application.update.mockResolvedValue({});
    const req = { params: { id: '1' }, body: { applicationIds: [1, 2], applicationRankVersions: { 1: 0, 2: 2 } }, user: { id: 9 } };
    const res = mockRes();

    await vacancyController.saveRanking(req, res);

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.application.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: {
        rank: 1, listStatus: null, status: 'ShortlistProposed', rankVersion: { increment: 1 },
        shortlistProposedAt: expect.any(Date), shortlistProposedById: 9
      }
    });
    expect(prisma.application.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: {
        rank: 2, listStatus: null, status: 'ShortlistProposed', rankVersion: { increment: 1 },
        shortlistProposedAt: expect.any(Date), shortlistProposedById: 9
      }
    });
    expect(res.json).toHaveBeenCalled();
  });

  test('surfaces assertCanShortlist\'s error message per application without writing anything', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, positionsRequired: 2 });
    prisma.application.findMany.mockResolvedValue([{ id: 1, rankVersion: 0 }]);
    jest.spyOn(workflow, 'assertCanShortlist').mockRejectedValue(new Error('Internal candidate employment must be HR Verified before shortlisting'));
    const req = { params: { id: '1' }, body: { applicationIds: [1], applicationRankVersions: { 1: 0 } } };
    const res = mockRes();

    await vacancyController.saveRanking(req, res);

    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.application.update).not.toHaveBeenCalled();
  });
});

describe('update - moving the deadline (FR-ATS-027)', () => {
  const later = '2999-06-30T00:00:00.000Z';

  test('needs a reason once the vacancy is published', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', deadline: new Date('2999-01-01') });
    const res = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { deadline: later }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('records an extension with its reason', async () => {
    const before = { id: 1, status: 'Open', deadline: new Date('2999-01-01') };
    prisma.vacancy.findUnique.mockResolvedValue(before);
    prisma.vacancy.update.mockResolvedValue({ ...before, deadline: new Date(later) });
    await vacancyController.update({ params: { id: '1' }, body: { deadline: later, reason: 'Too few applicants' }, user: { id: 2 } }, mockRes());
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: 'Vacancy deadline extended',
      payload: { changes: { deadline: { from: before.deadline.toISOString(), to: later } }, comment: 'Too few applicants' }
    }) });
  });

  test('needs no reason while the vacancy is still being drafted or revised', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Returned', deadline: new Date('2999-01-01') });
    prisma.vacancy.update.mockResolvedValue({ id: 1 });
    const res = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { deadline: later }, user: { id: 2 } }, res);
    expect(prisma.vacancy.update).toHaveBeenCalled();
  });

  // The committee's applicants are assigned once, when rating opens.
  test('can\'t reopen applications once the shortlisting committee is assessing', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', deadline: new Date('2000-01-01') });
    prisma.shortlistExercise.findUnique.mockResolvedValueOnce({ status: 'Rating' });
    const res = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { deadline: later, reason: 'Too few applicants' }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'COMMITTEE_ASSESSING' }));
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('still extends while the committee is only being set up', async () => {
    const before = { id: 1, status: 'Open', deadline: new Date('2000-01-01') };
    prisma.vacancy.findUnique.mockResolvedValue(before);
    prisma.vacancy.update.mockResolvedValue({ ...before, deadline: new Date(later) });
    prisma.shortlistExercise.findUnique.mockResolvedValueOnce({ status: 'Setup' });
    await vacancyController.update({ params: { id: '1' }, body: { deadline: later, reason: 'Too few applicants' }, user: { id: 2 } }, mockRes());
    expect(prisma.vacancy.update).toHaveBeenCalled();
  });

  test('refuses a hiring manager who has applied for the vacancy', async () => {
    process.env.INTERNAL_EMAIL_DOMAIN = process.env.INTERNAL_EMAIL_DOMAIN || 'caa.co.ug';
    const domain = process.env.INTERNAL_EMAIL_DOMAIN.split(',')[0].trim();
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', deadline: new Date('2999-01-01'), hiringManagerEmail: null });
    prisma.application.findFirst.mockResolvedValueOnce({ candidate: { email: `jane@${domain}` } });
    const res = mockRes();
    await vacancyController.update({
      params: { id: '1' }, body: { hiringManager: { name: 'Jane Doe', email: `jane@${domain}` } }, user: { id: 2 }
    }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'HIRING_MANAGER_IS_APPLICANT' }));
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('refuses to edit a rejected vacancy', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Rejected' });
    const res = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { salaryScale: 'U3' }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
  });
});

describe('screening questions - at most 5 per advert (FR-ATS-032)', () => {
  const q = (n, kind) => Array.from({ length: n }, (_, i) => (kind === 'd'
    ? { text: `Disqualifying ${i}?`, requiredAnswer: 'Yes' }
    : { text: `Qualifying ${i}?`, answerType: 'yesno' }));

  test('create refuses six, Qualifying and Disqualifying counted together', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    const res = mockRes();
    await vacancyController.create({ body: {
      positionId: '100', postingType: 'External', desirableRequirements: q(3), disqualifyingRequirements: q(3, 'd')
    }, user: { id: 1 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].errors.join(' ')).toMatch(/at most 5 screening questions/);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  test('create accepts five', async () => {
    prisma.position.findUnique.mockResolvedValue(officerCorp);
    prisma.vacancy.create.mockResolvedValue({ id: 1 });
    const res = mockRes();
    await vacancyController.create({ body: {
      positionId: '100', postingType: 'External', desirableRequirements: q(2), disqualifyingRequirements: q(3, 'd')
    }, user: { id: 1 } }, res);
    expect(res.status).toHaveBeenCalledWith(201);
  });

  test('an edit cannot take an advert past five, counting the list it does not send', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'PendingApproval', desirableRequirements: q(3), disqualifyingRequirements: q(2, 'd') });
    const res = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { desirableRequirements: q(4) }, user: { id: 2 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  test('an advert created before the cap can still be edited, as long as no question is added', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ id: 1, status: 'Open', desirableRequirements: q(4), disqualifyingRequirements: q(3, 'd') });
    prisma.vacancy.update.mockResolvedValue({ id: 1 });
    const res = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { salaryScale: 'U4', desirableRequirements: q(4) }, user: { id: 2 } }, res);
    expect(prisma.vacancy.update).toHaveBeenCalled();

    const more = mockRes();
    await vacancyController.update({ params: { id: '1' }, body: { desirableRequirements: q(5) }, user: { id: 2 } }, more);
    expect(more.status).toHaveBeenCalledWith(400);
  });
});
