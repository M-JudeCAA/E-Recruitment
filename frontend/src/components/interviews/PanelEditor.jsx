import React from 'react';
import { X, Plus, Crown, PenLine } from 'lucide-react';
import { inputStyle, sectionLabel, hintText, chipStyle } from './formStyles';

export const emptyPanelist = () => ({ name: '', trade: '', email: '', isChair: false, isSecretary: false });

const samePerson = (a, b) => (a.email && b.email
  ? a.email.trim().toLowerCase() === b.email.trim().toLowerCase()
  : a.name.trim().toLowerCase() === b.name.trim().toLowerCase());

// The panel for a round or session: name, role/trade, optional email (for
// the calendar invitation), who chairs and who is the secretary (one each,
// never the same person). Panelists don't
// need system accounts. `suggestions` are people who sat on this vacancy's
// panels before - one click adds them back.
export default function PanelEditor({ value, onChange, suggestions = [], scoredInSystem = false }) {
  const panel = value.length ? value : [emptyPanelist()];

  const update = (index, field, v) => onChange(panel.map((p, i) => (i === index ? { ...p, [field]: v } : p)));
  const setChair = (index) => onChange(panel.map((p, i) => ({ ...p, isChair: i === index ? !p.isChair : false, isSecretary: i === index ? false : p.isSecretary })));
  const setSecretary = (index) => onChange(panel.map((p, i) => ({ ...p, isSecretary: i === index ? !p.isSecretary : false, isChair: i === index ? false : p.isChair })));
  const remove = (index) => onChange(panel.filter((_, i) => i !== index));
  const add = (p = emptyPanelist()) => {
    const filled = panel.filter((x) => x.name.trim());
    onChange([...filled, { ...emptyPanelist(), ...p, isChair: false, isSecretary: false }]);
  };

  const unused = suggestions.filter((s) => !panel.some((p) => p.name.trim() && samePerson(p, s)));

  return (
    <div>
      <span style={sectionLabel}>Interview panel</span>
      <p style={{ ...hintText, margin: '0 0 8px' }}>
        Mark the chair (crown) and the secretary (pen). No system account needed. Panelists with an email get a calendar invitation for their interviews, kept up to date if anything changes. {scoredInSystem
          ? 'The vacancy\'s interview panel scores each candidate in the system, through their own links.'
          : 'They score on the paper score sheet.'}
      </p>
      {unused.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10, alignItems: 'center' }}>
          <span style={hintText}>Used on this vacancy before:</span>
          {unused.slice(0, 8).map((s) => (
            <button key={`${s.name}-${s.email || ''}`} type="button" style={chipStyle(false)} onClick={() => add(s)}>
              + {s.name}{s.trade ? ` (${s.trade})` : ''}
            </button>
          ))}
        </div>
      )}
      {panel.map((p, index) => (
        <div key={index} style={{ display: 'grid', gridTemplateColumns: '32px 32px minmax(0, 2fr) minmax(0, 2fr) minmax(0, 2fr) 28px', gap: 6, marginBottom: 6, alignItems: 'center' }}>
          <button
            type="button" onClick={() => setChair(index)} aria-pressed={p.isChair}
            title={p.isChair ? 'Panel chair' : 'Make chair'} aria-label={p.isChair ? `${p.name || 'Panelist'} is the chair` : 'Make chair'}
            style={{
              border: `1px solid ${p.isChair ? 'var(--color-gold)' : 'var(--color-border)'}`, borderRadius: 'var(--radius-sm)',
              background: p.isChair ? '#FDF3E1' : 'var(--color-bg)', height: 34, cursor: 'pointer',
              color: p.isChair ? 'var(--color-gold-dark)' : 'var(--color-text-muted)'
            }}
          >
            <Crown size={15} />
          </button>
          <button
            type="button" onClick={() => setSecretary(index)} aria-pressed={!!p.isSecretary}
            title={p.isSecretary ? 'Panel secretary' : 'Make secretary'} aria-label={p.isSecretary ? `${p.name || 'Panelist'} is the secretary` : 'Make secretary'}
            style={{
              border: `1px solid ${p.isSecretary ? 'var(--color-primary)' : 'var(--color-border)'}`, borderRadius: 'var(--radius-sm)',
              background: p.isSecretary ? 'var(--color-primary-light)' : 'var(--color-bg)', height: 34, cursor: 'pointer',
              color: p.isSecretary ? 'var(--color-primary)' : 'var(--color-text-muted)'
            }}
          >
            <PenLine size={15} />
          </button>
          <input aria-label="Panelist name" placeholder="Name" value={p.name} onChange={(e) => update(index, 'name', e.target.value)} style={inputStyle} />
          <input aria-label="Panelist role" placeholder="Role / trade" value={p.trade || ''} onChange={(e) => update(index, 'trade', e.target.value)} style={inputStyle} />
          <input aria-label="Panelist email" type="email" placeholder="Email (optional)" value={p.email || ''} onChange={(e) => update(index, 'email', e.target.value)} style={inputStyle} />
          {panel.length > 1 ? (
            <button type="button" aria-label="Remove panelist" onClick={() => remove(index)}
              style={{ background: 'none', border: 'none', color: 'var(--color-danger)', cursor: 'pointer', padding: 0 }}>
              <X size={16} />
            </button>
          ) : <span />}
        </div>
      ))}
      <button type="button" onClick={() => add()} style={{ ...chipStyle(false), display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Plus size={13} /> Add panelist
      </button>
    </div>
  );
}

// Rows with a name, for sending to the API.
export function cleanPanel(panel) {
  return panel
    .filter((p) => p.name.trim())
    .map((p) => ({ name: p.name.trim(), trade: p.trade?.trim() || undefined, email: p.email?.trim() || undefined, isChair: !!p.isChair, isSecretary: !p.isChair && !!p.isSecretary }));
}
