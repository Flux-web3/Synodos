'use client';

import { compareEvent, eventQuality, type CheckState } from '@synodos/domain/analysis';
import Link from 'next/link';
import { useMemo } from 'react';
import { toOutcomeInputs, type Draft } from '@/lib/analyses';
import { analysisMarkdown, downloadText } from '@/lib/analysisExport';
import { dateOnly, dateTime, pct, points } from '@/lib/format';
import type { CatalogItem } from '@/lib/intel';
import { useApi } from '@/lib/useApi';
import { ProbabilityScale, ScaleLegend } from '../Probability';
import { Tag } from '../Signals';
import { EmptyState, ErrorNotice, Loading, TableScroll } from '../ui';

const CHECK_BADGE: Record<CheckState, [string, string]> = {
  OK: ['badge-ok', 'OK'],
  CHECK: ['badge-warn', 'Check'],
  MISSING: ['badge-neutral', 'Missing'],
};

interface LinkedDetail {
  signals: {
    signalId: string;
    withheld: boolean;
    modelProbability: { pYes: string; low: string; high: string; method: string } | null;
  }[];
}

/** Our estimate exists only for catalogue events with a live value signal. Everything else says so. */
function SynodosEstimate({ linked }: { linked: Draft['linkedEvent'] }) {
  const d = useApi<LinkedDetail>(linked ? `/propositions/${encodeURIComponent(linked.id)}` : null);
  if (!linked)
    return (
      <p>
        <strong>Not available for this event.</strong> The engine only covers events in the SYNODOS
        catalogue, which is synthetic today. Nothing has been estimated on your behalf.
      </p>
    );
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <ErrorNotice error={d.error} />;
  const s = d.data?.signals.find((x) => !x.withheld && x.modelProbability);
  const mp = s?.modelProbability;
  if (!s || !mp)
    return (
      <p>
        <strong>No current estimate for the linked event.</strong>{' '}
        <Link href={`/discover/${encodeURIComponent(linked.id)}`}>Open the event</Link>
      </p>
    );
  return (
    <>
      <ProbabilityScale
        estimate={{ value: mp.pYes, low: mp.low, high: mp.high }}
        market={null}
        estimateName="SYNODOS estimate"
      />
      <p>
        <strong>{pct(mp.pYes)} that it resolves YES</strong>, range {pct(mp.low)}–{pct(mp.high)}.
        Experimental and uncalibrated, from synthetic data.{' '}
        <Link href={`/signals/${s.signalId}`}>See the reasoning</Link>
      </p>
      <p className="small muted">Method: {mp.method}</p>
    </>
  );
}

export function AnalysisReport({
  draft,
  related,
  relatedError,
  saved,
  savedAt,
  saveError,
  onSave,
  onEdit,
  onLink,
}: {
  draft: Draft;
  related: CatalogItem[] | null;
  relatedError: unknown;
  saved: boolean;
  savedAt: string | null;
  saveError: string | null;
  onSave: () => void;
  onEdit: () => void;
  onLink: (l: Draft['linkedEvent']) => void;
}) {
  const inputs = useMemo(() => toOutcomeInputs(draft), [draft]);
  const cmp = useMemo(() => compareEvent(inputs, draft.exclusive), [inputs, draft.exclusive]);
  const checks = useMemo(
    () =>
      eventQuality(
        {
          outcomes: inputs,
          exclusive: draft.exclusive,
          resolutionCriteria: draft.resolutionCriteria,
          resolutionSource: draft.resolutionSource,
          deadline: draft.deadline ? `${draft.deadline}T23:59:59Z` : null,
          pricesObservedAt: draft.pricesObservedAt
            ? new Date(draft.pricesObservedAt).toISOString()
            : null,
          supporting: draft.evidence.filter((e) => e.stance === 'FOR').length,
          contradicting: draft.evidence.filter((e) => e.stance === 'AGAINST').length,
        },
        new Date(),
      ),
    [draft, inputs],
  );
  const open = checks.filter((c) => c.state !== 'OK').length;
  const hasEstimate = cmp.outcomes.some((o) => o.estimate);
  const observed = draft.pricesObservedAt
    ? dateTime(new Date(draft.pricesObservedAt).toISOString())
    : 'time not recorded';
  const evidence = (stance: 'FOR' | 'AGAINST') => draft.evidence.filter((e) => e.stance === stance);
  const file = `synodos-analysis-${new Date().toISOString().slice(0, 10)}`;

  return (
    <div className="stack" data-testid="analysis-report">
      <section className="card" aria-labelledby="q-h">
        <h2 id="q-h">{draft.question}</h2>
        <p className="small muted">
          {draft.venue || 'Venue not recorded'} · deadline{' '}
          {draft.deadline ? dateOnly(draft.deadline) : 'not recorded'} · prices{' '}
          {draft.priceBasis || 'of unstated type'}, {observed}
        </p>
        <p className="strip" role="note">
          <strong>
            {draft.synthetic ? 'Simulated market data.' : 'Supplied by you, not verified.'}
          </strong>{' '}
          {draft.synthetic
            ? 'This event is fictional.'
            : 'A snapshot of what you entered, not a live feed.'}
        </p>
        <div className="row no-print">
          <button type="button" className="btn" onClick={onSave} disabled={saved}>
            {saved ? 'Saved on this device' : 'Save on this device'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onEdit}>
            Edit
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() =>
              downloadText(`${file}.md`, 'text/markdown', analysisMarkdown(draft, cmp, checks))
            }
          >
            Export report
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() =>
              downloadText(
                `${file}.json`,
                'application/json',
                JSON.stringify(
                  { kind: 'synodos-event-analysis-v1', draft, comparison: cmp, checks },
                  null,
                  2,
                ),
              )
            }
          >
            Export data
          </button>
          <span className="small muted" role="status">
            {saved && savedAt ? `Saved ${dateTime(savedAt)}. Removed when you sign out.` : ''}
          </span>
        </div>
        {saveError && (
          <p className="notice notice-error" role="alert">
            {saveError}
          </p>
        )}
      </section>

      <div className="split">
        <div className="stack">
          <section className="card" aria-labelledby="cmp-h">
            <h2 id="cmp-h">Your estimate against the price</h2>
            {hasEstimate && (
              <ScaleLegend estimateName="Your estimate" marketName="Displayed price" />
            )}
            <TableScroll label="Outcome comparison">
              <table data-testid="outcome-comparison">
                <thead>
                  <tr>
                    <th scope="col">Outcome</th>
                    <th scope="col" className="num wide-only">
                      Price implies
                    </th>
                    {cmp.priceSum && (
                      <th scope="col" className="num wide-only">
                        Without margin
                      </th>
                    )}
                    <th scope="col" className="num wide-only">
                      Your estimate
                    </th>
                    <th scope="col" className="num wide-only">
                      Difference
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cmp.outcomes.map((o) => (
                    <tr key={o.label}>
                      <td className="cell-title">
                        <strong>{o.label}</strong>
                        {(o.estimate || o.price) && (
                          <ProbabilityScale
                            estimate={
                              o.estimate ? { value: o.estimate, low: o.low, high: o.high } : null
                            }
                            market={o.price}
                            estimateName="Your estimate"
                            marketName="Displayed price"
                            axis={false}
                          />
                        )}
                        <div className="small phone-only">
                          Price {pct(o.price)}
                          {cmp.priceSum && ` (${pct(o.normalised)} without margin)`}. Yours{' '}
                          {pct(o.estimate)}
                          {o.low && o.high && ` (${pct(o.low)}–${pct(o.high)})`}. Difference{' '}
                          <strong>{points(o.difference)}</strong>
                          {o.priceInsideRange && ', price inside your range'}
                        </div>
                      </td>
                      <td className="num wide-only">{pct(o.price)}</td>
                      {cmp.priceSum && <td className="num wide-only">{pct(o.normalised)}</td>}
                      <td className="num wide-only">
                        {pct(o.estimate)}
                        {o.low && o.high && (
                          <div className="small muted">
                            {pct(o.low)}–{pct(o.high)}
                          </div>
                        )}
                      </td>
                      <td className="num wide-only">
                        <strong>{points(o.difference)}</strong>
                        {o.priceInsideRange && (
                          <div className="small muted">price is inside your range</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            {cmp.priceSum && (
              <p className="small muted">
                Prices total {pct(cmp.priceSum)}. “Without margin” divides each price by that total.
              </p>
            )}
            <p className="small muted">
              {hasEstimate
                ? 'A positive difference means you think the outcome is likelier than its price suggests. It is also the expected value per $1 contract before fees and spread, if your estimate is right. Fees are not known here, so they are not included.'
                : 'Add your own estimate to see where you disagree with the price.'}
            </p>
          </section>

          <section className="card" aria-labelledby="syn-h" data-testid="synodos-estimate">
            <h2 id="syn-h">SYNODOS estimate</h2>
            <SynodosEstimate linked={draft.linkedEvent} />
          </section>

          <section className="card" aria-labelledby="evd-h">
            <h2 id="evd-h">Evidence</h2>
            <div className="grid grid-2">
              {(['FOR', 'AGAINST'] as const).map((st) => (
                <div key={st}>
                  <h3>{st === 'FOR' ? 'Supporting' : 'Contradicting'}</h3>
                  {evidence(st).length ? (
                    <ul>
                      {evidence(st).map((e, i) => (
                        <li key={i}>
                          {e.text}
                          <div className="small muted">{e.source || 'No source recorded'}</div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState>None recorded.</EmptyState>
                  )}
                </div>
              ))}
              <div>
                <h3>Assumptions</h3>
                <p>{draft.assumptions || <span className="muted">None recorded.</span>}</p>
              </div>
              <div>
                <h3>Catalysts and what would change this</h3>
                <p>{draft.wouldChange || <span className="muted">None recorded.</span>}</p>
              </div>
            </div>
          </section>

          <section className="card" aria-labelledby="rule-h">
            <h2 id="rule-h">How it resolves</h2>
            <p>
              {draft.resolutionCriteria || <span className="muted">No criteria recorded.</span>}
            </p>
            <p className="small muted">Source: {draft.resolutionSource || 'not recorded'}</p>
          </section>
        </div>

        <div className="stack">
          <section className="card" aria-labelledby="chk-h">
            <h2 id="chk-h">
              {open === 0
                ? 'Input checks passed'
                : `${open} ${open === 1 ? 'thing' : 'things'} to check`}
            </h2>
            <ul className="check-list">
              {checks.map((c) => (
                <li key={c.code}>
                  <span className={`badge ${CHECK_BADGE[c.state][0]}`}>
                    {CHECK_BADGE[c.state][1]}
                  </span>
                  <span className="small">
                    <strong>{c.label}</strong>
                    {c.detail}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <section className="card no-print" aria-labelledby="rel-h" data-testid="related-events">
            <h2 id="rel-h">In the SYNODOS catalogue</h2>
            <ErrorNotice error={relatedError} />
            {draft.linkedEvent ? (
              <>
                <p>
                  Linked to{' '}
                  <Link href={`/discover/${encodeURIComponent(draft.linkedEvent.id)}`}>
                    {draft.linkedEvent.title}
                  </Link>
                </p>
                <button type="button" className="btn btn-secondary" onClick={() => onLink(null)}>
                  Remove link
                </button>
              </>
            ) : related === null ? (
              !relatedError && <Loading label="Looking for the same event…" />
            ) : related.length === 0 ? (
              <EmptyState>
                No similar event found. The catalogue holds fictional events only, so this is normal
                for a real market.
              </EmptyState>
            ) : (
              <>
                <p className="small muted">
                  Similar wording, which does not make them the same event. Link one only if its
                  terms match.
                </p>
                <ul className="line-list">
                  {related.map((r) => (
                    <li key={r.propositionId}>
                      <Link href={`/discover/${encodeURIComponent(r.propositionId)}`}>
                        {r.title}
                      </Link>
                      <div className="row row-between small">
                        <Tag value={r.status} />
                        <button
                          type="button"
                          className="btn-link"
                          aria-label={`Link as the same event: ${r.title}`}
                          onClick={() => onLink({ id: r.propositionId, title: r.title })}
                        >
                          Same event
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
