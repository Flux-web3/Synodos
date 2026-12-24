'use client';

import { useState } from 'react';
import { EmptyState, ErrorNotice } from '@/components/ui';
import { Tag } from '@/components/Signals';
import { LoadMore, SkeletonList } from '@/components/Paging';
import { dateTime } from '@/lib/format';
import { qs } from '@/lib/intel';
import { usePaged } from '@/lib/usePaged';
import { api } from '@/lib/api';

interface FundamentalSource {
  sourceId: string;
  name: string;
  sourceClass: string;
  attribution: string;
  firstSeenAt: string;
}
interface VerifiedCoin {
  assetId: string;
  symbol: string;
  name: string;
  chainId: string | null;
  contractAddress: string | null;
}
interface FundamentalAsset {
  assetId: string;
  symbol: string;
  name: string;
  chainId: string | null;
  relationship: string;
  mechanism: string;
  confidence: string;
}
interface FundamentalAttributionResult {
  label: string;
  disclaimer: string;
  causality: 'NOT_ESTABLISHED';
  directionalImpact: 'NOT_INFERRED';
  moveStartedAt: string;
  asset: { assetId: string; symbol: string; name: string; chainId: string | null };
  items: {
    eventId: string;
    category: string;
    status: string;
    severity: string;
    sourceConfidence: string;
    title: string;
    eventOccurredAt: string | null;
    eventVersionRecordedAt: string;
    tier: string;
    links: {
      relationship: string;
      confidence: string;
      mechanism: string;
      timing: string;
      tier: string;
      reasonCodes: string[];
      evidence: {
        sourceName: string;
        lineageType: string;
        publishedAt: string | null;
        firstSeenAt: string;
        ingestedAt: string;
        sourceUpdatedAt: string | null;
        timing: string;
      }[];
    }[];
  }[];
}
interface FundamentalEvent {
  eventId: string;
  version: number;
  category: string;
  status: string;
  severity: string;
  sourceConfidence: string;
  title: string;
  eventOccurredAt: string | null;
  timePrecision: string;
  recordedAt: string;
  sources: FundamentalSource[];
  assets: FundamentalAsset[];
}

const CATEGORIES = [
  'CEX_LISTING',
  'CEX_DELISTING',
  'CEX_RESTRICTION',
  'TOKEN_LAUNCH',
  'TOKEN_UNLOCK',
  'TOKEN_EMISSION',
  'TOKEN_BURN',
  'TOKEN_BUYBACK',
  'TREASURY_ACTIVITY',
  'PROTOCOL_LAUNCH',
  'PROTOCOL_UPGRADE',
  'INTEGRATION',
  'GOVERNANCE',
  'EXPLOIT',
  'OUTAGE',
  'REGULATORY',
  'MACRO',
  'INSTITUTIONAL_FLOW',
  'ONCHAIN_FLOW',
  'DERIVATIVES_POSITIONING',
  'GEOPOLITICAL',
  'NATURAL_HAZARD',
  'OTHER',
] as const;

export default function FundamentalsPage() {
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [coin, setCoin] = useState<VerifiedCoin | null>(null);
  const assetId = coin?.assetId ?? '';
  const [coinSearchInput, setCoinSearchInput] = useState('');
  const [coinSearch, setCoinSearch] = useState('');
  const [moveStartedAt, setMoveStartedAt] = useState('');
  const [attribution, setAttribution] = useState<FundamentalAttributionResult | null>(null);
  const [attributionError, setAttributionError] = useState<string | null>(null);
  const [attributionLoading, setAttributionLoading] = useState(false);

  async function investigateMove() {
    if (!assetId) {
      setAttributionError('Select a verified coin before investigating a move.');
      setAttribution(null);
      return;
    }
    const parsedMove = new Date(moveStartedAt);
    if (!moveStartedAt || !Number.isFinite(parsedMove.getTime())) {
      setAttributionError('Enter the move start time in your local timezone.');
      setAttribution(null);
      return;
    }
    setAttributionLoading(true);
    setAttributionError(null);
    try {
      const query = qs({
        assetId,
        moveStartedAt: parsedMove.toISOString(),
        limit: '25',
      });
      const result = await api<FundamentalAttributionResult>('/fundamental/attribution' + query);
      setAttribution(result);
    } catch (error) {
      setAttributionError(error instanceof Error ? error.message : 'Attribution request failed.');
      setAttribution(null);
    } finally {
      setAttributionLoading(false);
    }
  }
  const coinsPath = '/fundamental/assets' + qs({ q: coinSearch || undefined, limit: '25' });
  const coins = usePaged<VerifiedCoin>(coinsPath, (coin) => coin.assetId);
  // The chosen coin stays in the list when another search no longer finds it: the field must never say "All
  // verified coins" while the events below are those of one coin.
  const choices =
    coin && !coins.items.some((c) => c.assetId === coin.assetId)
      ? [coin, ...coins.items]
      : coins.items;
  const path =
    '/fundamental/events' +
    qs({
      category: category || undefined,
      status: status || undefined,
      assetId: assetId || undefined,
      limit: '25',
    });
  const list = usePaged<FundamentalEvent>(path, (event) => event.eventId);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Fundamentals</h1>
          <p className="muted">
            Rights-checked event intelligence and source attribution. Events are context, not proof
            of a price driver and not a trade recommendation.
          </p>
          <p className="small muted">
            Real exchange prices and coin-volume surveillance are not connected yet. Asset
            relationships appear only when a verified coin identity and rights-approved event link
            exist.
          </p>
        </div>
      </div>
      <div className="card stack filters">
        <div className="row wrap">
          <label className="small">
            Search verified coins{' '}
            <input
              value={coinSearchInput}
              maxLength={100}
              onChange={(e) => setCoinSearchInput(e.target.value)}
              placeholder="Search symbol, name or alias"
            />
          </label>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              const next = coinSearchInput.trim();
              if (next === coinSearch)
                coins.reload(); // the same search again, e.g. after a failure
              else setCoinSearch(next);
            }}
          >
            Search coins
          </button>
          <label className="small">
            Coin filter{' '}
            <select
              value={assetId}
              onChange={(e) => {
                setCoin(choices.find((c) => c.assetId === e.target.value) ?? null);
                setAttribution(null);
                setAttributionError(null);
              }}
            >
              <option value="">All verified coins</option>
              {choices.map((c) => (
                <option key={c.assetId} value={c.assetId}>
                  {c.symbol} · {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {coins.error && <ErrorNotice error={coins.error} />}
        {coins.hasMore && (
          <LoadMore
            hasMore={coins.hasMore}
            loading={coins.loading}
            onMore={coins.loadMore}
            count={coins.items.length}
          />
        )}
        <div className="row wrap">
          <label className="small">
            Category{' '}
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Event category"
            >
              <option value="">All categories</option>
              {CATEGORIES.map((item) => (
                <option key={item} value={item}>
                  {item.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          <label className="small">
            Status{' '}
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              aria-label="Event status"
            >
              <option value="">All statuses</option>
              {[
                'SCHEDULED',
                'REPORTED_UNCONFIRMED',
                'CORROBORATED',
                'ESCALATED',
                'UPDATED',
                'RESOLVED',
                'RETRACTED',
                'SUPERSEDED',
              ].map((item) => (
                <option key={item} value={item}>
                  {item.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <section className="card stack">
        <div>
          <h2>Investigate a past move</h2>
          <p className="small muted">
            Compare a move's start time with source publication, first-seen, ingestion,
            event-normalization and verified-asset-link timestamps. This is a manual research check,
            not automatic surge detection.
          </p>
        </div>
        <div className="row wrap">
          <label className="small">
            Move started at (your local time)
            <input
              type="datetime-local"
              value={moveStartedAt}
              onChange={(e) => {
                setMoveStartedAt(e.target.value);
                setAttribution(null);
              }}
            />
          </label>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={investigateMove}
            disabled={attributionLoading}
          >
            {attributionLoading ? 'Investigating…' : 'Investigate move'}
          </button>
        </div>
        {attributionError && (
          <p role="alert" className="small">
            {attributionError}
          </p>
        )}
        {attribution && (
          <div className="stack">
            <p className="small muted">
              {attribution.asset.symbol} · move start {dateTime(attribution.moveStartedAt)} ·
              causality not established · direction not inferred
            </p>
            <p className="small muted">{attribution.disclaimer}</p>
            {attribution.items.length === 0 ? (
              <EmptyState>
                No currently rights-visible event links were found for this coin.
              </EmptyState>
            ) : (
              <ul className="catalog" aria-label="Move attribution candidates">
                {attribution.items.map((item) => (
                  <li key={item.eventId} className="catalog-item">
                    <div className="signal-head">
                      <div>
                        <strong>{item.title}</strong>
                        <p className="small muted">
                          {item.category.replaceAll('_', ' ')} · {item.status.replaceAll('_', ' ')}
                        </p>
                      </div>
                      <Tag value={item.tier} />
                    </div>
                    {item.links.map((link, index) => (
                      <div key={item.eventId + '-' + index} className="stack small">
                        <p>{link.mechanism}</p>
                        <p className="muted">
                          {link.relationship} · link {link.confidence} · timing {link.timing}
                        </p>
                        {link.evidence.map((source, sourceIndex) => (
                          <p key={source.sourceName + '-' + sourceIndex} className="muted">
                            {source.sourceName} · published{' '}
                            {source.publishedAt ? dateTime(source.publishedAt) : 'unknown'}
                            {' · first seen '}
                            {dateTime(source.firstSeenAt)}
                            {' · ingested '}
                            {dateTime(source.ingestedAt)}
                            {' · '} {source.timing}
                          </p>
                        ))}
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <ErrorNotice error={list.error} />
      {list.loading && list.items.length === 0 ? (
        <SkeletonList rows={5} label="Loading fundamental events" />
      ) : list.items.length === 0 ? (
        !list.error && (
          <EmptyState>
            No rights-approved events are available yet. Official feeds remain inactive until their
            current source permissions are reviewed and enabled.
          </EmptyState>
        )
      ) : (
        <ul className="catalog" aria-label="Fundamental events">
          {list.items.map((event) => (
            <li key={event.eventId} className="card catalog-item">
              <div className="signal-head">
                <div>
                  <h2>{event.title}</h2>
                  <p className="small muted">
                    {event.category.replaceAll('_', ' ')} ·{' '}
                    {event.eventOccurredAt ? dateTime(event.eventOccurredAt) : 'Event time unknown'}
                    {event.timePrecision !== 'UNKNOWN'
                      ? ' · ' + event.timePrecision.toLowerCase() + ' time'
                      : ''}
                  </p>
                </div>
                <Tag value={event.status} />
              </div>
              <div className="row wrap small">
                <Tag value={event.sourceConfidence} />
                <Tag value={event.severity} />
                <span className="muted">Recorded {dateTime(event.recordedAt)}</span>
              </div>
              {event.assets.length > 0 && (
                <div className="stack">
                  <strong className="small">Related verified assets</strong>
                  {event.assets.map((asset) => (
                    <div key={asset.assetId} className="small">
                      <strong>{asset.symbol}</strong> · {asset.name} ·{' '}
                      {asset.relationship.toLowerCase()} ({asset.confidence.toLowerCase()})
                      <div className="muted">{asset.mechanism}</div>
                    </div>
                  ))}
                </div>
              )}
              <div className="stack small">
                <strong>Sources and attribution</strong>
                {event.sources.map((source) => (
                  <div key={source.sourceId}>
                    {source.name} · retrieved {dateTime(source.firstSeenAt)}
                    <div className="muted">{source.attribution}</div>
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {list.items.length > 0 && (
        <LoadMore
          hasMore={list.hasMore}
          loading={list.loading}
          onMore={list.loadMore}
          count={list.items.length}
        />
      )}
    </>
  );
}
