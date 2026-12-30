import { qualificationText } from './qualificationText';

// The proof files attached to a candidate's profile entries - a testimonial
// for a qualification still being studied, a letter for a certification under
// way, a certificate of attendance - each { url, name, label } for a
// DocumentLink, wherever HR or a panel sees the applicant's documents.
export function profileProofs(candidate) {
  const out = [];
  for (const e of candidate?.education || []) {
    if (e.proofUrl) out.push({ url: e.proofUrl, name: e.proofName || 'Proof of study', label: `Proof of study: ${qualificationText(e)}` });
  }
  for (const c of candidate?.certificates || []) {
    if (c.proofUrl) out.push({ url: c.proofUrl, name: c.proofName || c.name, label: `Certification: ${c.name}` });
  }
  for (const t of candidate?.trainings || []) {
    if (t.proofUrl) out.push({ url: t.proofUrl, name: t.proofName || t.name, label: `Training: ${t.name}` });
  }
  return out;
}
