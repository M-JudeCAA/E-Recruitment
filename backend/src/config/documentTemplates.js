// The documents the system prints, with UCAA's own default wording until
// HR supplies its official templates. HR Manager+ can edit any of them on
// the Templates page (DocumentTemplate rows hold the edits; "reset" deletes
// the row and the default below applies again) - see services/templateService.js.
//
// Bodies are HTML with placeholders: {{name}} is replaced by an escaped
// value; a placeholder listed under `blocks` is generated markup (a table
// or list) and is inserted as it is. Every placeholder a template can use is
// listed with it, and only those are filled.

// The one-line letterhead the templates began with, before the printed
// letterhead (config/letterhead.js) was put round every document - taken out
// of templates HR saved with it, so it is not printed twice.
const LEGACY_LETTERHEAD = '<p style="text-align: center"><strong>UGANDA CIVIL AVIATION AUTHORITY</strong><br>'
  + 'Passenger Terminal Building, Entebbe International Airport<br>P.O. Box 5536, Kampala, Uganda</p>';

const SIGNATURE = '<p>Yours sincerely,</p><p><br><br>______________________________<br>'
  + '<strong>{{signatoryTitle}}</strong><br>For: Director General</p>';

const CANDIDATE = [
  { key: 'date', label: 'Today\'s date' },
  { key: 'candidateName', label: 'Candidate\'s full name' },
  { key: 'candidateAddress', label: 'Candidate\'s place of residence' },
  { key: 'jobTitle', label: 'Job title' },
  { key: 'jobRef', label: 'Job reference' },
  { key: 'department', label: 'Department' },
  { key: 'signatoryTitle', label: 'Signatory\'s title' }
];

// What an email to a candidate can use. For a candidate picked in the
// candidate search, the job is that of their most recent application.
const EMAIL = [
  { key: 'date', label: 'Today\'s date' },
  { key: 'candidateName', label: 'Candidate\'s full name' },
  { key: 'jobTitle', label: 'Job title' },
  { key: 'jobRef', label: 'Job reference' },
  { key: 'department', label: 'Department' }
];

const OFFER = [
  ...CANDIDATE,
  { key: 'salary', label: 'Salary, e.g. UGX 4,500,000 per month' },
  { key: 'allowances', label: 'Allowances' },
  { key: 'employmentType', label: 'Type of employment, e.g. on a fixed-term contract, on secondment' },
  { key: 'contractTerm', label: 'Contract term, e.g. for 24 months (blank for a secondment)' },
  { key: 'startDate', label: 'Start date' },
  { key: 'dutyStation', label: 'Duty station' },
  { key: 'responseDeadline', label: 'Date the candidate must answer by' },
  { key: 'conditionsList', label: 'Conditions of the offer (a list)', block: true }
];

const DEFAULTS = {
  offerLetter: {
    name: 'Offer of employment',
    description: 'The letter offering the job, printed or saved as PDF once the offer is approved. The candidate can download it too.',
    placeholders: OFFER,
    body: `<p>{{date}}</p>
<p>{{candidateName}}<br>{{candidateAddress}}</p>
<p><strong>RE: OFFER OF EMPLOYMENT AS {{jobTitle}} ({{jobRef}})</strong></p>
<p>Dear {{candidateName}},</p>
<p>Following your application and the interview, I am pleased to offer you the position of <strong>{{jobTitle}}</strong> in the {{department}} department of the Uganda Civil Aviation Authority, on the following terms:</p>
<table>
<tbody>
<tr><td>Salary</td><td>{{salary}}</td></tr>
<tr><td>Allowances</td><td>{{allowances}}</td></tr>
<tr><td>Terms of employment</td><td>{{employmentType}} {{contractTerm}}</td></tr>
<tr><td>Duty station</td><td>{{dutyStation}}</td></tr>
<tr><td>Expected start date</td><td>{{startDate}}</td></tr>
</tbody>
</table>
<p>This offer is subject to the following conditions:</p>
{{conditionsList}}
<p>Please confirm whether you accept this offer by <strong>{{responseDeadline}}</strong>, through your account on the e-Recruitment portal. If we do not hear from you by then, the offer will lapse.</p>
<p>We look forward to welcoming you to the Authority.</p>
${SIGNATURE}`
  },

  appointmentInstrument: {
    name: 'Appointing instrument',
    description: 'The letter of appointment, once the candidate has accepted the offer.',
    placeholders: [...OFFER, { key: 'acceptedDate', label: 'Date the offer was accepted' }],
    body: `<p>{{date}}</p>
<p>{{candidateName}}<br>{{candidateAddress}}</p>
<p><strong>RE: APPOINTMENT AS {{jobTitle}} ({{jobRef}})</strong></p>
<p>Dear {{candidateName}},</p>
<p>Further to your acceptance on {{acceptedDate}} of our offer of employment, I am pleased to appoint you to the position of <strong>{{jobTitle}}</strong> in the {{department}} department, with effect from <strong>{{startDate}}</strong>.</p>
<p>Your appointment is {{employmentType}} {{contractTerm}}, at a salary of {{salary}}, with the following allowances: {{allowances}}. Your duty station is {{dutyStation}}.</p>
<p>Your appointment remains subject to the conditions set out in the offer:</p>
{{conditionsList}}
<p>You will serve a probation period as provided in the Authority's Human Resource Manual, and your appointment is governed by the Authority's terms and conditions of service as amended from time to time.</p>
<p>Please report to the Human Resource office on your first day with the originals of your academic and professional documents and your National ID.</p>
<p>Congratulations on your appointment.</p>
${SIGNATURE}
<p>I accept this appointment on the terms set out above.</p>
<p>Signature: ______________________ &nbsp; Date: ______________</p>`
  },

  interviewInvitation: {
    name: 'Interview invitation letter',
    description: 'A formal letter inviting a candidate to interview - for candidates who need one on paper. The email and calendar invitation go out on their own.',
    placeholders: [
      ...CANDIDATE,
      { key: 'interviewDate', label: 'Interview date' },
      { key: 'interviewTime', label: 'Interview time' },
      { key: 'venue', label: 'Venue, meeting link or phone' },
      { key: 'instructions', label: 'Instructions for the candidate' }
    ],
    body: `<p>{{date}}</p>
<p>{{candidateName}}<br>{{candidateAddress}}</p>
<p><strong>RE: INVITATION TO INTERVIEW FOR THE POSITION OF {{jobTitle}} ({{jobRef}})</strong></p>
<p>Dear {{candidateName}},</p>
<p>Following your application, you have been shortlisted for interview for the position of <strong>{{jobTitle}}</strong>.</p>
<p>The interview will be held on <strong>{{interviewDate}}</strong> at <strong>{{interviewTime}}</strong>, at {{venue}}.</p>
<p>{{instructions}}</p>
<p>Please confirm your attendance through your account on the e-Recruitment portal.</p>
${SIGNATURE}`
  },

  regretLetter: {
    name: 'Regret letter',
    description: 'The letter telling a candidate their application was not successful.',
    placeholders: CANDIDATE,
    body: `<p>{{date}}</p>
<p>{{candidateName}}<br>{{candidateAddress}}</p>
<p><strong>RE: YOUR APPLICATION FOR THE POSITION OF {{jobTitle}} ({{jobRef}})</strong></p>
<p>Dear {{candidateName}},</p>
<p>Thank you for your interest in working with the Uganda Civil Aviation Authority and for the time you gave to your application.</p>
<p>We regret to inform you that your application was not successful on this occasion. We received many applications, and the selection was competitive.</p>
<p>We encourage you to apply for future vacancies that match your qualifications and experience, and we wish you the very best.</p>
${SIGNATURE}`
  },

  excoShortlist: {
    name: 'Interview shortlist for EXCO',
    description: 'The approved interview shortlist, printed for EXCO to approve and sign.',
    placeholders: [
      { key: 'date', label: 'Today\'s date' },
      { key: 'jobTitle', label: 'Job title' },
      { key: 'jobRef', label: 'Job reference' },
      { key: 'department', label: 'Department' },
      { key: 'positionsRequired', label: 'Number of positions' },
      { key: 'dutyStation', label: 'Duty station' },
      { key: 'salaryScale', label: 'Salary scale' },
      { key: 'shortlistTable', label: 'The shortlist (a table)', block: true }
    ],
    body: `<p style="text-align: center"><strong>INTERVIEW SHORTLIST SUBMITTED FOR EXCO APPROVAL</strong></p>
<p><strong>{{jobTitle}}</strong> ({{jobRef}}) - {{department}}<br>Positions: {{positionsRequired}} &middot; Duty station: {{dutyStation}} &middot; Salary scale: {{salaryScale}}</p>
{{shortlistTable}}
<p>EXCO minute: ______________________ &nbsp; Date: ______________</p>
<table>
<tbody>
<tr><td>Prepared by (HR)<br><br><br></td><td>Director Human Resource &amp; Administration<br><br><br></td><td>Chairperson, EXCO<br><br><br></td></tr>
</tbody>
</table>
<p>{{date}}</p>`
  },

  // The shortlisting report (UAT, 8 Dec 2026 - "follow the current
  // shortlisting and interview reporting templates"), generated from the
  // closed shortlisting committee's ratings (documentService.shortlistingReport),
  // printed for the committee to sign. UCAA's default wording until HR's
  // official template replaces it here or on the Templates page.
  shortlistingReport: {
    name: 'Shortlisting report',
    description: 'The shortlisting committee’s report, from its ratings in the system, for the committee to sign.',
    placeholders: [
      { key: "date", label: "Today’s date" },
      { key: "jobTitle", label: "Job title" },
      { key: "jobRef", label: "Job reference" },
      { key: "department", label: "Department" },
      { key: "directorate", label: "Directorate" },
      { key: "postingType", label: "Advertised internally or externally" },
      { key: "closingDate", label: "Application closing date" },
      { key: "positionsRequired", label: "Number of positions" },
      { key: "received", label: "Applications received" },
      { key: "assessed", label: "Applicants the committee assessed" },
      { key: "passed", label: "Applicants who passed" },
      { key: "committeeApproved", label: "When the DHRA approved the committee" },
      { key: "ratingDates", label: "When the committee rated the applicants" },
      { key: "passMark", label: "Pass mark" },
      { key: "essentialShare", label: "Points for the essential criteria" },
      { key: "desirableShare", label: "Points for the desirable criteria" },
      { key: "committeeTable", label: "The committee (a table)", block: true },
      { key: "criteriaTable", label: "The assessment criteria (a table)", block: true },
      { key: "resultsTable", label: "The results (a table)", block: true },
      { key: "criteriaMatrix", label: "Each applicant against each criterion (a table)", block: true },
      { key: "analysis", label: "Analysis (paragraphs)", block: true },
      { key: "reviewNotes", label: "The joint review (a list)", block: true },
      { key: "recommendations", label: "Recommendations (a list)", block: true },
      { key: "signatureTable", label: "Signatures (a table)", block: true }
    ],
    body: `<p style="text-align: center"><strong>SHORTLISTING REPORT FOR THE POSITION OF {{jobTitle}} ({{jobRef}})</strong></p>
<p><strong>1. Background</strong></p>
<p>The position of {{jobTitle}} in {{department}}, {{directorate}}, was advertised {{postingType}} under reference {{jobRef}}, with applications closing on {{closingDate}}, to fill {{positionsRequired}} position(s). {{received}} application(s) were received. Each was checked against the minimum requirements of the advert when it was submitted, and {{assessed}} applicant(s) were assessed by the shortlisting committee.</p>
<p><strong>2. The shortlisting committee</strong></p>
<p>The Directorate of Human Resource &amp; Administration constituted the following shortlisting committee, approved by the Director Human Resource &amp; Administration {{committeeApproved}}:</p>
{{committeeTable}}
<p><strong>3. Method of assessment</strong></p>
<p>The committee rated the applicants {{ratingDates}}. Each member rated the applicants independently, without seeing the other members' ratings, against the criteria below, drawn from the person specification of the job. Each essential criterion was rated Met or Not met, and the essential criteria share {{essentialShare}} points by their weight; each desirable criterion was rated from 0 (not held) to 5, and the desirable criteria share {{desirableShare}} points. Every applicant was rated by at least two members. Where the members did not agree on an essential criterion, it was settled at the committee's joint review, the chairperson ruling where the members still disagreed. A total of {{passMark}} points or more is a pass.</p>
{{criteriaTable}}
<p><strong>4. Results</strong></p>
{{resultsTable}}
<p><strong>5. Assessment against each criterion</strong></p>
{{criteriaMatrix}}
<p><strong>6. Analysis</strong></p>
{{analysis}}
<p><strong>7. The joint review</strong></p>
{{reviewNotes}}
<p><strong>8. Recommendations</strong></p>
{{recommendations}}
<p><strong>9. Signatures of the committee</strong></p>
{{signatureTable}}
<p><strong>10. Approval</strong></p>
<p>Director Human Resource &amp; Administration: ______________________________ &nbsp; Date: ______________</p>
<p>{{date}}</p>`
  },

  // The oral interview report (UAT, 8 Dec 2026, following UCAA's report
  // template), generated from the interview panel's scores once the panel
  // has closed, printed for the panel to sign and EXCO to approve.
  interviewReport: {
    name: 'Oral interview report',
    description: "The interview panel’s report, from its scores in the system, for the panel to sign and EXCO to approve.",
    placeholders: [
      { key: "date", label: "Today’s date" },
      { key: 'jobTitle', label: 'Job title' },
      { key: 'jobRef', label: 'Job reference' },
      { key: 'department', label: 'Department' },
      { key: 'directorate', label: 'Directorate' },
      { key: 'postingType', label: 'Advertised internally or externally' },
      { key: 'closingDate', label: 'Application closing date' },
      { key: 'positionsRequired', label: 'Number of positions' },
      { key: 'shortlistingDates', label: 'When the shortlisting committee sat' },
      { key: "excoShortlistApproval", label: "EXCO’s approval of the interview shortlist" },
      { key: 'interviewDates', label: 'Interview date(s)' },
      { key: 'venue', label: 'Interview venue(s)' },
      { key: 'invited', label: 'Candidates invited' },
      { key: 'attended', label: 'Candidates who attended' },
      { key: 'attendanceRate', label: 'Attendance (%)' },
      { key: 'oralWeight', label: 'Weight of the oral interview (%)' },
      { key: 'competencyWeight', label: 'Weight of the other assessments together (%)' },
      { key: 'finalScoreParts', label: 'What makes up the final score, with each share' },
      { key: 'passMark', label: 'Pass mark' },
      { key: 'panelTable', label: 'The panel (a table)', block: true },
      { key: 'criteriaTable', label: 'The score sheet (a table)', block: true },
      { key: 'scoresTable', label: 'The results (a table)', block: true },
      { key: 'analysis', label: 'Performance analysis (paragraphs)', block: true },
      { key: 'reviewNotes', label: 'Changes panelists made to their marks (a list)', block: true },
      { key: 'recommendations', label: 'Recommendations (a list)', block: true },
      { key: 'signatureTable', label: 'Signatures (a table)', block: true }
    ],
    body: `<p style="text-align: center"><strong>ORAL INTERVIEW REPORT FOR THE POSITION OF {{jobTitle}} ({{jobRef}})</strong></p>
<p><strong>1. Background</strong></p>
<p>The position of {{jobTitle}} in {{department}}, {{directorate}}, was advertised {{postingType}} under reference {{jobRef}}, with applications closing on {{closingDate}}, to fill {{positionsRequired}} position(s). The shortlisting committee assessed the applications {{shortlistingDates}}, and EXCO approved the interview shortlist {{excoShortlistApproval}}. The oral interviews were held on {{interviewDates}} at {{venue}}.</p>
<p><strong>2. The interview panel</strong></p>
<p>The Directorate of Human Resource &amp; Administration selected the following staff to constitute the interview panel:</p>
{{panelTable}}
<p><strong>3. Method of assessment</strong></p>
<p>Each panelist scored each candidate independently on the score sheet below, out of 100. A candidate's oral interview score is the average of the panelists' scores. The final score is made up of {{finalScoreParts}}. A final score of {{passMark}}% or more is a pass.</p>
{{criteriaTable}}
<p><strong>4. Attendance</strong></p>
<p>{{invited}} candidate(s) were invited for the oral interview and {{attended}} attended ({{attendanceRate}}%).</p>
<p><strong>5. Results</strong></p>
{{scoresTable}}
<p><strong>6. Performance analysis</strong></p>
{{analysis}}
<p><strong>7. Observations</strong></p>
{{reviewNotes}}
<p>______________________________________________________________________________</p>
<p><strong>8. Recommendations</strong></p>
{{recommendations}}
<p><strong>9. Signatures of the panel</strong></p>
{{signatureTable}}
<p><strong>10. Management consideration and approval (EXCO)</strong></p>
<p>Approved / Not approved &nbsp; EXCO minute: ______________________ &nbsp; Date: ______________</p>
<p>Signature: ______________________________ &nbsp; Chairperson, EXCO</p>
<p>{{date}}</p>`
  },

  // A cut-off stage's results report for EXCO (15 Dec 2026, selectionStageController).
  stageReport: {
    name: 'Cut-off stage report',
    description: 'The results of a cut-off stage (a written test, a practical, a medical) for EXCO to decide who goes on.',
    placeholders: [
      { key: 'date', label: 'Today’s date' },
      { key: 'jobTitle', label: 'Job title' },
      { key: 'jobRef', label: 'Job reference' },
      { key: 'department', label: 'Department' },
      { key: 'stageName', label: 'The stage (e.g. Written test)' },
      { key: 'stageDate', label: 'When it was held' },
      { key: 'venue', label: 'Venue' },
      { key: 'recordedBy', label: 'Who recorded the results' },
      { key: 'rule', label: 'The cut-off' },
      { key: 'invited', label: 'Candidates invited' },
      { key: 'attended', label: 'Candidates who attended' },
      { key: 'passed', label: 'Candidates who passed' },
      { key: 'nextStep', label: 'What those who pass go on to' },
      { key: 'resultsTable', label: 'The results (a table)', block: true },
      { key: 'recommendations', label: 'Recommendations (a list)', block: true },
      { key: 'signatureTable', label: 'Signatures of the assessors (a table; empty when HR recorded the results)', block: true }
    ],
    body: `<p style="text-align: center"><strong>{{stageName}} RESULTS FOR THE POSITION OF {{jobTitle}} ({{jobRef}})</strong></p>
<p><strong>1. Background</strong></p>
<p>Following EXCO's approval of the interview shortlist for the position of {{jobTitle}} in {{department}}, {{invited}} candidate(s) were invited to the {{stageName}}, held on {{stageDate}} at {{venue}}. {{attended}} attended. The results were recorded by {{recordedBy}}.</p>
<p><strong>2. The cut-off</strong></p>
<p>{{rule}}.</p>
<p><strong>3. Results</strong></p>
{{resultsTable}}
<p><strong>4. Recommendations</strong></p>
{{recommendations}}
{{signatureTable}}
<p>Prepared by: ______________________________ &nbsp; Date: ______________</p>
<p><strong>5. Management consideration and approval (EXCO)</strong></p>
<p>Approved / Not approved &nbsp; EXCO minute: ______________________ &nbsp; Date: ______________</p>
<p>Signature: ______________________________ &nbsp; Chairperson, EXCO</p>
<p>{{date}}</p>`
  },

  // Emails HR sends to many candidates at once (bulkEmailController,
  // FR-ATS-050). `kind: 'email'` - HR can still change the subject and
  // wording for one send; each copy is filled with that candidate's details.
  emailRegret: {
    kind: 'email',
    name: 'Email: not successful',
    description: 'Sent in bulk to candidates whose applications did not go further.',
    subject: 'Your application for {{jobTitle}} ({{jobRef}})',
    placeholders: EMAIL,
    body: `<p>Dear {{candidateName}},</p>
<p>Thank you for applying for the position of <strong>{{jobTitle}}</strong> ({{jobRef}}) at the Uganda Civil Aviation Authority.</p>
<p>We regret to inform you that your application was not successful on this occasion. We received many strong applications and the selection was competitive.</p>
<p>We encourage you to apply for future vacancies that match your qualifications and experience.</p>
<p>Yours sincerely,<br>UCAA Human Resources</p>`
  },
  emailScreeningInvitation: {
    kind: 'email',
    name: 'Email: invitation to an assessment',
    description: 'Invites candidates to a screening test, aptitude test or document check - fill in the details before sending.',
    subject: 'Invitation - {{jobTitle}} ({{jobRef}})',
    placeholders: EMAIL,
    body: `<p>Dear {{candidateName}},</p>
<p>Thank you for your application for the position of <strong>{{jobTitle}}</strong> ({{jobRef}}).</p>
<p>You are invited to [describe the assessment] on [date] at [time], at [venue]. Please bring your National ID and the originals of your academic documents.</p>
<p>Please confirm your attendance by replying to this email.</p>
<p>Yours sincerely,<br>UCAA Human Resources</p>`
  },
  emailGeneral: {
    kind: 'email',
    name: 'Email: general update',
    description: 'A plain message to the selected candidates - write it before sending.',
    subject: 'Update on your application - {{jobRef}}',
    placeholders: EMAIL,
    body: `<p>Dear {{candidateName}},</p>
<p>[Your message]</p>
<p>Yours sincerely,<br>UCAA Human Resources</p>`
  }
};

module.exports = { DEFAULTS, LEGACY_LETTERHEAD };
