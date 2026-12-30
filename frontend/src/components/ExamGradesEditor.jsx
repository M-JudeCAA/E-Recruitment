import { useState } from 'react';
import { Plus } from 'lucide-react';
import TextField from './TextField';
import Select from './Select';
import Button from './Button';
import { useConfirm } from './ConfirmDialog';
import client from '../models/apiClient';
import { EXAM_SYSTEMS, SECONDARY_LEVELS, systemOf, examGradeError } from '../utils/educationOptions';

const LEVEL_LABEL = { OLevel: 'O-Level', ALevel: 'A-Level' };

// Self-contained editor for O-Level/A-Level results, backing real
// machine-checked screening (Vacancy.requiredExamGrades - see
// screeningService.evaluateExamGrades). Each level first asks how it was
// sat (UNEB, the new UNEB curriculum, Cambridge, KCSE, another examination,
// or not at all - utils/educationOptions.js EXAM_SYSTEMS); the grades offered
// follow that system, and only UNEB results are compared automatically.
// It manages its own API calls; `profile` is the candidate (/api/candidates/me).
// Shown inside the Education section (ProfileEntriesEditor educationExtra):
// O-Level and A-Level results are part of a candidate's education.
export default function ExamGradesEditor({ profile, onChange }) {
  return (
    <div>
      <h4 style={{ fontSize: 14, margin: '0 0 4px' }}>O-Level and A-Level results</h4>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 0 }}>Optional - only needed if a role asks for particular grades.</p>
      {SECONDARY_LEVELS.map((level) => (
        <LevelResults key={level} level={level} system={systemOf(profile, level)}
          grades={(profile?.examGrades || []).filter((g) => g.level === level)} onChange={onChange} />
      ))}
    </div>
  );
}

function LevelResults({ level, system, grades, onChange }) {
  const confirm = useConfirm();
  const blank = { subject: '', grade: '' };
  const [newGrade, setNewGrade] = useState(blank);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState(blank);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const run = async (key, fn) => {
    setBusy(key);
    try { await fn(); } finally { setBusy(''); }
  };
  const def = EXAM_SYSTEMS[level][system];
  const label = LEVEL_LABEL[level];

  const changeSystem = async (next) => {
    if (next === system) return;
    if (grades.length && !(await confirm(
      `Your ${label} grades were given for ${def.label}. Changing how you sat ${label} removes them - you can then add them again.`,
      { title: `Change how you sat ${label}`, confirmLabel: 'Change and remove the grades', danger: true }
    ))) return;
    setError('');
    try {
      await client.put('/api/candidates/me/exam-systems', { level, system: next });
      onChange?.();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save that');
    }
  };

  const problemWith = (form) => (!form.subject.trim() ? 'Subject is required' : examGradeError(level, system, form.grade));
  const addGrade = async () => {
    const problem = problemWith(newGrade);
    if (problem) { setError(problem); return; }
    setError('');
    try {
      await client.post('/api/candidates/me/exam-grades', { level, ...newGrade });
      setNewGrade(blank);
      onChange?.();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not add the grade');
    }
  };
  const saveEdit = async () => {
    const problem = problemWith(editForm);
    if (problem) { setError(problem); return; }
    setError('');
    try {
      await client.put(`/api/candidates/me/exam-grades/${editingId}`, { level, ...editForm });
      setEditingId(null);
      onChange?.();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not update the grade');
    }
  };
  const deleteGrade = async (id) => {
    if (!(await confirm('Delete this grade? This cannot be undone.', { title: 'Delete grade', confirmLabel: 'Delete', danger: true }))) return;
    setError('');
    try {
      await client.delete(`/api/candidates/me/exam-grades/${id}`);
      onChange?.();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not delete the grade');
    }
  };

  // The grade box: a list for a system with set grades, typed for another examination.
  const gradeField = (form, setForm) => (def.grades === null
    ? <TextField label="Grade" placeholder="As on your certificate" value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })} />
    : (
      <Select label="Grade" value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })}>
        <option value="">Select</option>
        {def.grades.map((gr) => <option key={gr} value={gr}>{gr}</option>)}
      </Select>
    ));

  return (
    <div style={{ marginTop: 12, paddingTop: 8, borderTop: '1px solid var(--color-border)' }}>
      <div style={{ maxWidth: 420 }}>
        <Select label={`How did you sit ${label}?`} value={system} onChange={(e) => changeSystem(e.target.value)}>
          {Object.entries(EXAM_SYSTEMS[level]).map(([value, s]) => <option key={value} value={value}>{s.label}</option>)}
        </Select>
      </div>
      {system === 'NotSat' ? (
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>No {label} results are asked for. A role that requires {label} grades can't be applied for.</p>
      ) : (
        <>
          {system !== 'UNEB' && (
            <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '0 0 8px' }}>
              HR compares these grades with a role's requirements themselves - only UNEB grades are compared automatically.
            </p>
          )}
          {grades.length === 0 && <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '0 0 8px' }}>No {label} grades yet.</p>}
          {grades.map((g) => (editingId === g.id ? (
            <div key={g.id} style={{ marginBottom: 12, padding: 12, border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)' }}>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4" style={{ maxWidth: 520 }}>
                <TextField label="Subject" value={editForm.subject} onChange={(e) => setEditForm({ ...editForm, subject: e.target.value })} />
                {gradeField(editForm, setEditForm)}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button type="button" loading={busy === 'edit'} loadingText="Saving..." onClick={() => run('edit', saveEdit)}>Save changes</Button>
                <Button type="button" variant="ghost" disabled={busy === 'edit'} onClick={() => setEditingId(null)}>Cancel</Button>
              </div>
            </div>
          ) : (
            <div key={g.id} style={{ fontSize: 13, padding: '6px 0', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span><strong>{g.subject}</strong> - grade {g.grade}</span>
              <span style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                <Button type="button" variant="ghost" onClick={() => { setEditingId(g.id); setEditForm({ subject: g.subject, grade: g.grade }); }}>Edit</Button>
                <Button type="button" variant="ghost" loading={busy === `delete-${g.id}`} loadingText="Deleting..." onClick={() => run(`delete-${g.id}`, () => deleteGrade(g.id))}>Delete</Button>
              </span>
            </div>
          )))}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4" style={{ maxWidth: 520, marginTop: 8 }}>
            <TextField label="Subject" placeholder="e.g. Mathematics" value={newGrade.subject} onChange={(e) => setNewGrade({ ...newGrade, subject: e.target.value })} />
            {gradeField(newGrade, setNewGrade)}
          </div>
          <Button type="button" variant="ghost" loading={busy === 'add'} loadingText="Adding..." onClick={() => run('add', addGrade)}><Plus size={14} /> Add a {label} grade</Button>
        </>
      )}
      {error && <p role="alert" style={{ fontSize: 13, color: 'var(--color-danger)', marginTop: 8 }}>{error}</p>}
    </div>
  );
}
