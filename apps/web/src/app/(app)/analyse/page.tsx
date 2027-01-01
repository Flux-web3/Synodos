'use client';

import { extractEvent, searchTerms, sharedWords } from '@synodos/domain/analysis';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AnalysisReport } from '@/components/analyse/Report';
import { AnalysisReview } from '@/components/analyse/Review';
import { ScreenshotPanel } from '@/components/analyse/Screenshot';
import { ErrorNotice, Loading, EmptyState } from '@/components/ui';
import { useUserId } from '@/components/UserContext';
import {
  deleteAnalysis,
  EMPTY_DRAFT,
  EMPTY_OUTCOME,
  fractionToPercent,
  listAnalyses,
  saveAnalysis,
  takePendingIntake,
  type Draft,
  type SavedAnalysis,
} from '@/lib/analyses';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import type { CatalogItem } from '@/lib/intel';
import type { MarketDetail } from '@/lib/types';

type Step = 'describe' | 'review' | 'report';
const STEPS: [Step, string][] = [
  ['describe', '1. Describe'],
  ['review', '2. Confirm'],
  ['report', '3. Report'],
];

/** Local wall-clock value for a datetime-local field. */
const localNow = (d = new Date()) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

async function draftFromMarket(marketId: string): Promise<Draft> {
  const d = await api<MarketDetail>(`/markets/${encodeURIComponent(marketId)}`);
  const m = d.market;
  const received = Object.values(d.books)[0]?.provenance.receivedAt;
  return {
    ...EMPTY_DRAFT,
    question: m.question,
    venue: 'SYNODOS mock venue',
    synthetic: m.provenance.dataClass === 'SYNTHETIC',
    outcomes: m.outcomes.map((o) => {
      const ask = d.books[o.outcomeId]?.metrics.bestAsk;
      return { ...EMPTY_OUTCOME, label: o.label, price: ask ? fractionToPercent(ask) : '' };
    }),
    priceBasis: 'best ask',
    resolutionCriteria: m.resolution.rulesText,
    resolutionSource: m.resolution.source,
    deadline: m.closeTime.slice(0, 10),
    pricesObservedAt: received ? localNow(new Date(received)) : '',
  };
}

async function draftFromEvent(id: string): Promise<Draft> {
  const d = await api<{
    proposition: { title: string; observe_at: string };
    listings: { marketId: string; activity: unknown }[];
  }>(`/propositions/${encodeURIComponent(id)}`);
  const link = { id, title: d.proposition.title };
  const listing = d.listings.find((l) => l.activity);
  const base = listing
    ? await draftFromMarket(listing.marketId)
    : { ...EMPTY_DRAFT, synthetic: true, deadline: d.proposition.observe_at.slice(0, 10) };
  return { ...base, question: d.proposition.title, linkedEvent: link };
}

/** Events in the catalogue that share meaningful words with the question. A hint for the user to judge. */
async function findRelated(question: string): Promise<CatalogItem[]> {
  const terms = searchTerms(question);
  const pages = await Promise.all(
    terms.map((t) =>
      api<{ items: CatalogItem[] }>(`/propositions?limit=20&status=ALL&q=${encodeURIComponent(t)}`),
    ),
  );
  const seen = new Map(pages.flatMap((p) => p.items).map((i) => [i.propositionId, i]));
  const need = Math.min(2, terms.length);
  return [...seen.values()]
    .map((i) => ({ i, n: sharedWords(question, i.title).length }))
    .filter((x) => need > 0 && x.n >= need)
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
    .map((x) => x.i);
}

function SavedList({
  items,
  onOpen,
  onDelete,
}: {
  items: SavedAnalysis[];
  onOpen: (s: SavedAnalysis) => void;
  onDelete: (s: SavedAnalysis) => void;
}) {
  return (
    <section className="card" aria-labelledby="saved-h" data-testid="saved-analyses">
      <h2 id="saved-h">Saved on this device</h2>
      {items.length === 0 ? (
        <EmptyState>Nothing saved yet.</EmptyState>
      ) : (
        <ul className="line-list">
          {items.map((s) => (
            <li key={s.id}>
              <button type="button" className="btn-link" onClick={() => onOpen(s)}>
                {s.draft.question}
              </button>
              <div className="row row-between small muted">
                <span>Saved {dateTime(s.savedAt)}</span>
                <button
                  type="button"
                  className="btn-link"
                  aria-label={`Delete analysis: ${s.draft.question}`}
                  onClick={() => onDelete(s)}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="small muted">
        Kept in this browser only and removed when you sign out. Export a report to keep it.
      </p>
    </section>
  );
}

function Analyse() {
  const userId = useUserId();
  const params = useSearchParams();
  const router = useRouter();
  const [step, setStep] = useState<Step>('describe');
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [unread, setUnread] = useState<string[]>([]);
  const [extracted, setExtracted] = useState(false);
  const [shot, setShot] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedAnalysis[]>([]);
  const [savedId, setSavedId] = useState<string | undefined>();
  const [savedDraft, setSavedDraft] = useState<Draft | null>(null);
  const [related, setRelated] = useState<CatalogItem[] | null>(null);
  const [relatedError, setRelatedError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const fromMarket = params.get('market');
  const fromEvent = params.get('event');

  useEffect(() => setSaved(listAnalyses(userId)), [userId]);
  useEffect(() => {
    const t = takePendingIntake();
    if (t) setText(t);
  }, []);
  useEffect(() => {
    if (!fromMarket && !fromEvent) return;
    let cancelled = false;
    setBusy(true);
    (fromMarket ? draftFromMarket(fromMarket) : draftFromEvent(fromEvent!))
      .then((d) => {
        if (cancelled) return;
        setDraft(d);
        setExtracted(false);
        setUnread([]);
        setSavedId(undefined);
        setStep('review');
      })
      .catch((e: unknown) => !cancelled && setError(e))
      .finally(() => !cancelled && setBusy(false));
    return () => {
      cancelled = true;
    };
  }, [fromMarket, fromEvent]);
  // Release the local image when it is replaced or the page closes; it is never sent anywhere.
  useEffect(() => () => (shot ? URL.revokeObjectURL(shot) : undefined), [shot]);
  // Each step replaces the last: move focus to its heading, but not on first load.
  useEffect(() => {
    if (moved.current) {
      heading.current?.focus();
      window.scrollTo(0, 0);
    }
  }, [step]);
  const go = (s: Step) => {
    moved.current = true;
    setStep(s);
  };

  function extract() {
    const e = extractEvent(text);
    setDraft({
      ...EMPTY_DRAFT,
      question: e.question ?? '',
      venue: e.venue ?? '',
      outcomes: e.outcomes.length
        ? e.outcomes.map((o) => ({
            ...EMPTY_OUTCOME,
            label: o.label,
            price: fractionToPercent(o.price),
          }))
        : EMPTY_DRAFT.outcomes,
      priceBasis: e.outcomes.length ? 'as displayed' : '',
      resolutionCriteria: e.resolutionCriteria ?? '',
      resolutionSource: e.resolutionSource ?? '',
      deadline: e.deadline ?? '',
      pricesObservedAt: e.outcomes.length ? localNow() : '',
    });
    setUnread(e.unread);
    setExtracted(true);
    setSavedId(undefined);
    go('review');
  }
  const look = useCallback(async (question: string) => {
    setRelated(null);
    setRelatedError(null);
    try {
      setRelated(await findRelated(question));
    } catch (e) {
      setRelatedError(e);
    }
  }, []);
  function report(d: Draft) {
    setDraft(d);
    void look(d.question);
    go('report');
  }
  function save() {
    setSaveError(null);
    try {
      setSavedId(saveAnalysis(userId, draft, savedId).id);
      setSavedDraft(draft);
      setSaved(listAnalyses(userId));
    } catch (e) {
      setSaveError(
        e instanceof Error && e.name === 'Error'
          ? e.message
          : 'This browser refused to store the analysis, so nothing was saved. Export it instead.',
      );
    }
  }
  function restart() {
    setText('');
    setDraft(EMPTY_DRAFT);
    setShot(null);
    setSavedId(undefined);
    setSaveError(null);
    if (fromMarket || fromEvent) router.replace('/analyse');
    go('describe');
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 ref={heading} tabIndex={-1}>
            Analyse an event
          </h1>
          {step === 'describe' && (
            <p className="muted">
              Structure a market question, test its prices and evidence, and compare them with a
              SYNODOS estimate where one exists.
            </p>
          )}
        </div>
        {step !== 'describe' && (
          <button type="button" className="btn btn-secondary no-print" onClick={restart}>
            New analysis
          </button>
        )}
      </div>
      <ol className="steps no-print" aria-label="Progress">
        {STEPS.map(([s, label], i) => (
          <li
            key={s}
            aria-current={s === step ? 'step' : undefined}
            data-done={i < STEPS.findIndex(([x]) => x === step)}
          >
            {label}
          </li>
        ))}
      </ol>
      <ErrorNotice error={error} />
      {busy ? (
        <Loading label="Loading the event…" />
      ) : step === 'describe' ? (
        <div className="split">
          <div className="stack">
            <section className="card">
              <div className="field">
                <label htmlFor="event-text">Event or market text</label>
                <textarea
                  id="event-text"
                  className="intake-text"
                  value={text}
                  maxLength={8000}
                  onChange={(e) => setText(e.target.value)}
                  aria-describedby="event-text-hint"
                />
                <span className="hint" id="event-text-hint">
                  Paste the question, outcomes, prices and rules. Prices need a unit: 62¢, 62% or
                  $0.62.
                </span>
              </div>
              <div className="row">
                <button type="button" className="btn" disabled={!text.trim()} onClick={extract}>
                  Read the text
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setDraft({
                      ...EMPTY_DRAFT,
                      question: text.trim().split('\n')[0]!.slice(0, 500),
                    });
                    setExtracted(false);
                    setUnread([]);
                    setSavedId(undefined);
                    go('review');
                  }}
                >
                  Fill in by hand
                </button>
              </div>
            </section>
            <ScreenshotPanel shot={shot} onShot={setShot} />
          </div>
          <div className="stack">
            <SavedList
              items={saved}
              onOpen={(s) => {
                setSavedId(s.id);
                setSavedDraft(s.draft);
                report(s.draft);
              }}
              onDelete={(s) => {
                deleteAnalysis(userId, s.id);
                setSaved(listAnalyses(userId));
              }}
            />
            <section className="card" aria-labelledby="scope-h">
              <h2 id="scope-h">What this does today</h2>
              <ul>
                <li>Reads questions, prices, dates and rules from text you paste.</li>
                <li>Checks what is missing, stale or inconsistent.</li>
                <li>Compares your estimate with the price, before fees.</li>
                <li>Looks for the same event in the SYNODOS catalogue.</li>
              </ul>
              <p className="small muted">
                Not available yet: reading screenshots automatically, researching sources, and a
                SYNODOS estimate for events outside the catalogue.
              </p>
            </section>
          </div>
        </div>
      ) : step === 'review' ? (
        <AnalysisReview
          initial={draft}
          extracted={extracted}
          unread={unread}
          shot={shot}
          onShot={setShot}
          onBack={() => go('describe')}
          onConfirm={report}
        />
      ) : (
        <AnalysisReport
          draft={draft}
          related={related}
          relatedError={relatedError}
          saved={savedDraft === draft}
          savedAt={saved.find((s) => s.id === savedId)?.savedAt ?? null}
          saveError={saveError}
          onSave={save}
          onEdit={() => {
            setExtracted(false);
            setUnread([]);
            go('review');
          }}
          onLink={(linkedEvent) => setDraft({ ...draft, linkedEvent })}
        />
      )}
    </>
  );
}

export default function AnalysePage() {
  return (
    <Suspense>
      <Analyse />
    </Suspense>
  );
}
