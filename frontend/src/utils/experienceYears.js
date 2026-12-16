// Total years of work experience, worked out from the jobs' dates the way
// screening counts them (mirrors backend screeningService
// computeExperienceYears): overlapping jobs are counted once, a job with no
// end date runs to today. Shown on the candidate's profile, the applicant
// card, the committee's page and the generated CV (UAT, 3 Dec 2026).

const DAY = 24 * 60 * 60 * 1000;

export function experienceYears(jobs, asOf = new Date()) {
  const ranges = (jobs || [])
    .filter((w) => w?.startDate)
    .map((w) => ({ start: new Date(w.startDate), end: w.endDate ? new Date(w.endDate) : asOf }))
    .filter((r) => !Number.isNaN(r.start.getTime()) && !Number.isNaN(r.end.getTime()) && r.end >= r.start)
    .sort((a, b) => a.start - b.start);
  if (!ranges.length) return 0;
  const merged = [{ ...ranges[0] }];
  for (const r of ranges.slice(1)) {
    const last = merged[merged.length - 1];
    if (r.start <= last.end) last.end = new Date(Math.max(last.end, r.end));
    else merged.push({ ...r });
  }
  return merged.reduce((sum, r) => sum + (r.end - r.start) / DAY, 0) / 365.25;
}

// "7 years 2 months", "11 months", "1 year" - to the nearest month.
export function formatExperience(years) {
  const months = Math.round((years || 0) * 12);
  const y = Math.floor(months / 12);
  const m = months % 12;
  const part = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (!y && !m) return 'less than a month';
  return [y && part(y, 'year'), m && part(m, 'month')].filter(Boolean).join(' ');
}

// "7 years 2 months in total", or '' with no dated jobs.
export function experienceTotal(jobs, asOf) {
  if (!(jobs || []).some((w) => w?.startDate)) return '';
  return `${formatExperience(experienceYears(jobs, asOf))} in total`;
}
