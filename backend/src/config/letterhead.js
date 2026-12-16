// UCAA's letterhead on every printed document (UAT, 3 Dec 2026: "the
// reporting template should have the company logo and address - reference
// company letter head"). Laid out after the printed letterhead: the logo on
// the left, the name in blue with a double rule under it, Our Ref / Your Ref
// on the left and the Head Office address on the right; the contacts along
// the foot of the page. The details live here, in one place, so a change of
// address or number is one edit. The logo is served by the frontend
// (frontend/public/brand/ucaa-logo.png), so the path is relative to the site
// the document is opened on.
const { escapeHtml } = require('../utils/interviewFormat');

const LETTERHEAD = {
  name: 'UGANDA CIVIL AVIATION AUTHORITY',
  logo: '/brand/ucaa-logo.png',
  address: ['Head Office Building', 'Entebbe International Airport', 'P.O Box 5536, Kampala, Uganda'],
  // The foot of the page, in three columns as on the printed letterhead.
  footer: [
    [['Head Office Tel', '+256-414-352000, +256-312-352000, +256-200-452000'], ['Airport Tel', '+256-414-353000, +256-200-353000']],
    [['Toll Free', '0800-388700'], ['Email', 'aviation@caa.co.ug'], ['Website', 'www.caa.go.ug']],
    [['Aircraft / Flight Clearance Requests', ''], ['Tel', '+256-414-321173, +256-414-321016'], ['Email', 'aircraftpermits@caa.co.ug'], ['Fax', '+256-414-321452']]
  ]
};

const BLUE = '#1479c9';

// The block at the top. ourRef: the document's reference (usually the job
// reference); blank leaves the line to be written in.
function header({ ourRef = '' } = {}) {
  const address = LETTERHEAD.address.map(escapeHtml).join('<br>');
  return `<div class="lh-head" style="margin-bottom:18px;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" style="width:100%;border-collapse:collapse;border:0;margin:0">
<tr>
<td style="border:0;padding:0 14px 0 0;width:150px;vertical-align:bottom"><img src="${LETTERHEAD.logo}" alt="UCAA logo" style="width:140px;height:auto;display:block"></td>
<td style="border:0;padding:0;vertical-align:bottom">
<div style="color:${BLUE};font-family:'Arial Narrow',Arial,Helvetica,sans-serif;font-weight:700;font-size:26px;letter-spacing:0.5px;line-height:1.1">${escapeHtml(LETTERHEAD.name)}</div>
<div style="border-top:1.5px solid ${BLUE};margin-top:6px"></div>
<div style="border-top:3px solid ${BLUE};margin-top:3px"></div>
</td>
</tr>
</table>
<table role="presentation" style="width:100%;border-collapse:collapse;border:0;margin:10px 0 0;color:${BLUE};font-size:13px">
<tr>
<td style="border:0;padding:0;vertical-align:top">Our Ref: ${escapeHtml(ourRef)}<br><br>Your Ref:</td>
<td style="border:0;padding:0;vertical-align:top;text-align:right">${address}</td>
</tr>
</table>
</div>`;
}

// The contacts at the foot: at the bottom of every printed page, after the
// text on screen.
function footer() {
  const columns = LETTERHEAD.footer.map((rows) => `<td style="border:0;padding:0 8px;vertical-align:top">${rows
    .map(([label, value]) => `${escapeHtml(label)}${value ? `: ${escapeHtml(value)}` : ''}`).join('<br>')}</td>`).join('');
  return `<div class="lh-foot" style="font-family:Arial,Helvetica,sans-serif;color:${BLUE};font-size:9.5px;line-height:1.5;border-top:1px solid ${BLUE};padding-top:4px;margin-top:28px">
<table role="presentation" style="width:100%;border-collapse:collapse;border:0;margin:0"><tr>${columns}</tr></table>
</div>`;
}

const PRINT_CSS = '<style>@media print { .lh-foot { position: fixed; left: 12mm; right: 12mm; bottom: 6mm; margin: 0; background: #fff; } .lh-body { padding-bottom: 24mm; } }</style>';

// A whole document on the letterhead. Older template edits saved with the
// earlier one-line letterhead have it taken out, so it isn't printed twice.
function withLetterhead(bodyHtml, { ourRef, legacy = [] } = {}) {
  let body = String(bodyHtml || '');
  for (const old of legacy) body = body.split(old).join('');
  return `${PRINT_CSS}${header({ ourRef })}<div class="lh-body">${body}</div>${footer()}`;
}

module.exports = { LETTERHEAD, header, footer, withLetterhead };
