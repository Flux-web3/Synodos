'use client';

import { count } from '@/lib/labels';
import { useState, type FormEvent } from 'react';
import {
  EMPTY_OUTCOME,
  percentToFraction,
  type Draft,
  type DraftEvidence,
  type DraftOutcome,
} from '@/lib/analyses';
import { Icon } from '../Icon';
import { ScreenshotPanel } from './Screenshot';

const PERCENT_FIELDS: [keyof Omit<DraftOutcome, 'label'>, string][] = [
  ['price', 'Price, ¢ or %'],
  ['estimate', 'Your estimate, %'],
  ['low', 'Low, %'],
  ['high', 'High, %'],
];
const invalid = (v: string) => v.trim() !== '' && percentToFraction(v) === null;

export function AnalysisReview({
  initial,
  extracted,
  unread,
  shot,
  onShot,
  onBack,
  onConfirm,
}: {
  initial: Draft;
  /** Values were copied from pasted text, so the user must check them. */
  extracted: boolean;
  unread: string[];
  shot: string | null;
  onShot: (url: string | null) => void;
  onBack: () => void;
  onConfirm: (d: Draft) => void;
}) {
  const [d, setD] = useState(initial);
  const [checked, setChecked] = useState(!extracted);
  const [problems, setProblems] = useState<string[]>([]);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const setOutcome = (i: number, patch: Partial<DraftOutcome>) =>
    set(
      'outcomes',
      d.outcomes.map((o, j) => (j === i ? { ...o, ...patch } : o)),
    );
  const setEvidence = (i: number, patch: Partial<DraftEvidence>) =>
    set(
      'evidence',
      d.evidence.map((e, j) => (j === i ? { ...e, ...patch } : e)),
    );

  function submit(e: FormEvent) {
    e.preventDefault();
    const labels = d.outcomes.map((o) => o.label.trim().toLowerCase());
    const p: string[] = [];
    if (!d.question.trim()) p.push('Enter the question.');
    if (labels.length < 2 || labels.some((l) => !l)) p.push('Name at least two outcomes.');
    if (new Set(labels).size !== labels.length) p.push('Give each outcome a different name.');
    if (d.outcomes.some((o) => PERCENT_FIELDS.some(([k]) => invalid(o[k]))))
      p.push('Enter prices and estimates as numbers from 0 to 100.');
    if (!checked) p.push('Confirm that you checked the values read from your text.');
    setProblems(p);
    if (p.length === 0)
      onConfirm({ ...d, evidence: d.evidence.filter((x) => x.text.trim() !== '') });
  }

  return (
    <form className="split" onSubmit={submit} noValidate data-testid="analysis-review">
      <div className="stack">
        {extracted && (
          <div className="notice notice-info" role="status">
            <strong>Read from your text. Check every value.</strong> Anything SYNODOS could not read
            with certainty was left blank.
            {unread.length > 0 && (
              <details>
                <summary>{count(unread.length, 'line')} not used</summary>
                <ul>
                  {unread.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
        <section className="card" aria-labelledby="ev-h">
          <h2 id="ev-h">Event</h2>
          <div className="field">
            <label htmlFor="a-question">Question</label>
            <input
              id="a-question"
              value={d.question}
              maxLength={500}
              onChange={(e) => set('question', e.target.value)}
              aria-invalid={problems.length > 0 && !d.question.trim()}
            />
          </div>
          <div className="grid grid-3">
            <div className="field">
              <label htmlFor="a-deadline">Deadline</label>
              <input
                id="a-deadline"
                type="date"
                value={d.deadline}
                onChange={(e) => set('deadline', e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="a-venue">Venue (optional)</label>
              <input
                id="a-venue"
                value={d.venue}
                maxLength={80}
                onChange={(e) => set('venue', e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="a-source">Resolution source</label>
              <input
                id="a-source"
                value={d.resolutionSource}
                maxLength={300}
                onChange={(e) => set('resolutionSource', e.target.value)}
              />
            </div>
          </div>
          <div className="field field-inline">
            <label htmlFor="a-criteria">Resolution criteria, word for word</label>
            <textarea
              id="a-criteria"
              value={d.resolutionCriteria}
              maxLength={4000}
              onChange={(e) => set('resolutionCriteria', e.target.value)}
            />
          </div>
        </section>

        <section className="card" aria-labelledby="out-h">
          <h2 id="out-h">Outcomes and prices</h2>
          <p className="small muted">
            Leave anything you do not know blank. Your range is how low and how high you think the
            true chance could be.
          </p>
          {d.outcomes.map((o, i) => (
            <div key={i} className="outcome-edit" role="group" aria-label={`Outcome ${i + 1}`}>
              <label>
                <span>Outcome</span>
                <input
                  value={o.label}
                  maxLength={120}
                  onChange={(e) => setOutcome(i, { label: e.target.value })}
                />
              </label>
              {PERCENT_FIELDS.map(([k, label]) => (
                <label key={k}>
                  <span>{label}</span>
                  <input
                    inputMode="decimal"
                    value={o[k]}
                    aria-invalid={invalid(o[k])}
                    onChange={(e) => setOutcome(i, { [k]: e.target.value })}
                  />
                </label>
              ))}
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove outcome ${i + 1}`}
                disabled={d.outcomes.length <= 2}
                onClick={() =>
                  set(
                    'outcomes',
                    d.outcomes.filter((_, j) => j !== i),
                  )
                }
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          <div className="row row-between">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={d.outcomes.length >= 20}
              onClick={() => set('outcomes', [...d.outcomes, EMPTY_OUTCOME])}
            >
              Add outcome
            </button>
            <label className="row">
              <input
                type="checkbox"
                checked={d.exclusive}
                onChange={(e) => set('exclusive', e.target.checked)}
              />
              Exactly one outcome can happen
            </label>
          </div>
          <div className="grid grid-2">
            <div className="field field-inline">
              <label htmlFor="a-observed">
                Prices seen at <span className="hint">this device’s time</span>
              </label>
              <input
                id="a-observed"
                type="datetime-local"
                value={d.pricesObservedAt}
                onChange={(e) => set('pricesObservedAt', e.target.value)}
              />
            </div>
            <div className="field field-inline">
              <label htmlFor="a-basis">
                Price type <span className="hint">ask, midpoint or last trade</span>
              </label>
              <input
                id="a-basis"
                value={d.priceBasis}
                maxLength={60}
                onChange={(e) => set('priceBasis', e.target.value)}
              />
            </div>
          </div>
        </section>

        <section className="card" aria-labelledby="evi-h">
          <h2 id="evi-h">Evidence and assumptions</h2>
          <p className="small muted">
            Your own notes. SYNODOS records them and does not check or fetch sources.
          </p>
          {d.evidence.map((e, i) => (
            <div key={i} className="evidence-edit" role="group" aria-label={`Evidence ${i + 1}`}>
              <label>
                <span>Points</span>
                <select
                  value={e.stance}
                  onChange={(x) => setEvidence(i, { stance: x.target.value as 'FOR' | 'AGAINST' })}
                >
                  <option value="FOR">For</option>
                  <option value="AGAINST">Against</option>
                </select>
              </label>
              <label>
                <span>What it says</span>
                <input
                  value={e.text}
                  maxLength={1000}
                  onChange={(x) => setEvidence(i, { text: x.target.value })}
                />
              </label>
              <label>
                <span>Source and date</span>
                <input
                  value={e.source}
                  maxLength={300}
                  onChange={(x) => setEvidence(i, { source: x.target.value })}
                />
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove evidence ${i + 1}`}
                onClick={() =>
                  set(
                    'evidence',
                    d.evidence.filter((_, j) => j !== i),
                  )
                }
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() =>
              set('evidence', [
                ...d.evidence,
                {
                  stance: d.evidence.at(-1)?.stance === 'FOR' ? 'AGAINST' : 'FOR',
                  text: '',
                  source: '',
                },
              ])
            }
          >
            Add evidence
          </button>
          <div className="grid grid-2">
            <div className="field field-inline">
              <label htmlFor="a-assume">Assumptions</label>
              <textarea
                id="a-assume"
                value={d.assumptions}
                maxLength={4000}
                onChange={(e) => set('assumptions', e.target.value)}
              />
            </div>
            <div className="field field-inline">
              <label htmlFor="a-change">Catalysts, and what would change your mind</label>
              <textarea
                id="a-change"
                value={d.wouldChange}
                maxLength={4000}
                onChange={(e) => set('wouldChange', e.target.value)}
              />
            </div>
          </div>
        </section>

        {problems.length > 0 && (
          <div className="notice notice-error" role="alert">
            <strong>Fix these before continuing.</strong>
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        {extracted && (
          <label className="row">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            I checked these values against the original.
          </label>
        )}
        <div className="row">
          <button type="submit" className="btn">
            Build the report
          </button>
          <button type="button" className="btn btn-secondary" onClick={onBack}>
            Back
          </button>
        </div>
      </div>
      <ScreenshotPanel shot={shot} onShot={onShot} />
    </form>
  );
}
