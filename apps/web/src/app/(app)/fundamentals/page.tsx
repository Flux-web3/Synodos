'use client';

import { useState } from 'react';
import { EmptyState, ErrorNotice } from '@/components/ui';
import { Tag } from '@/components/Signals';
import { LoadMore, SkeletonList } from '@/components/Paging';
import { dateTime } from '@/lib/format';
import { qs } from '@/lib/intel';
import { usePaged } from '@/lib/usePaged';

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
  'CEX_LISTING', 'CEX_DELISTING', 'CEX_RESTRICTION', 'TOKEN_LAUNCH', 'TOKEN_UNLOCK',
  'TOKEN_EMISSION', 'TOKEN_BURN', 'TOKEN_BUYBACK', 'TREASURY_ACTIVITY', 'PROTOCOL_LAUNCH',
  'PROTOCOL_UPGRADE', 'INTEGRATION', 'GOVERNANCE', 'EXPLOIT', 'OUTAGE', 'REGULATORY',
  'MACRO', 'INSTITUTIONAL_FLOW', 'ONCHAIN_FLOW', 'DERIVATIVES_POSITIONING', 'GEOPOLITICAL',
  'NATURAL_HAZARD', 'OTHER',
] as const;

export default function FundamentalsPage() {
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [assetId, setAssetId] = useState('');
  const [coinSearchInput, setCoinSearchInput] = useState('');
  const [coinSearch, setCoinSearch] = useState('');
  const coinsPath = '/fundamental/assets' + qs({ q: coinSearch || undefined, limit: '25' });
  const coins = usePaged<VerifiedCoin>(coinsPath, (coin) => coin.assetId);
  const path = '/fundamental/events' + qs({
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
            Rights-checked event intelligence and source attribution. Events are context, not proof of
            a price driver and not a trade recommendation.
          </p>
          <p className="small muted">
            Real exchange prices and coin-volume surveillance are not connected yet. Asset relationships
            appear only when a verified coin identity and rights-approved event link exist.
          </p>
        </div>
      </div>
      <div className="card stack filters">
        <div className="row wrap">
          <label className="small">
            Search verified coins{' '}
            <input value={coinSearchInput} maxLength={100} onChange={(e) => setCoinSearchInput(e.target.value)} placeholder="Search symbol, name or alias" />
          </label>
          <button type="button" className="btn btn-secondary" onClick={() => setCoinSearch(coinSearchInput.trim())}>Search coins</button>
          <label className="small">
            Coin filter{' '}
            <select value={assetId} onChange={(e) => setAssetId(e.target.value)} aria-label="Filter events by coin">
              <option value="">All verified coins</option>
              {coins.items.map((coin) => (
                <option key={coin.assetId} value={coin.assetId}>{coin.symbol} · {coin.name}</option>
              ))}
            </select>
          </label>
        </div>
        {coins.error && <ErrorNotice error={coins.error} />}
        {coins.hasMore && <LoadMore hasMore={coins.hasMore} loading={coins.loading} onMore={coins.loadMore} count={coins.items.length} />}
        <div className="row wrap">
          <label className="small">
          Category{' '}
          <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Event category">
            <option value="">All categories</option>
            {CATEGORIES.map((item) => <option key={item} value={item}>{item.replaceAll('_', ' ')}</option>)}
          </select>
        </label>
        <label className="small">
          Status{' '}
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Event status">
            <option value="">All statuses</option>
            {['SCHEDULED', 'REPORTED_UNCONFIRMED', 'CORROBORATED', 'ESCALATED', 'UPDATED', 'RESOLVED', 'RETRACTED', 'SUPERSEDED']
              .map((item) => <option key={item} value={item}>{item.replaceAll('_', ' ')}</option>)}
          </select>
          </label>
        </div>
      </div>
      <ErrorNotice error={list.error} />
      {list.loading && list.items.length === 0 ? (
        <SkeletonList rows={5} label="Loading fundamental events" />
      ) : list.items.length === 0 ? (
        <EmptyState>
          No rights-approved events are available yet. Official feeds remain inactive until their current
          source permissions are reviewed and enabled.
        </EmptyState>
      ) : (
        <ul className="catalog" aria-label="Fundamental events">
          {list.items.map((event) => (
            <li key={event.eventId} className="card catalog-item">
              <div className="signal-head">
                <div>
                  <h2>{event.title}</h2>
                  <p className="small muted">
                    {event.category.replaceAll('_', ' ')} · {event.eventOccurredAt ? dateTime(event.eventOccurredAt) : 'Event time unknown'}
                    {event.timePrecision !== 'UNKNOWN' ? ' · ' + event.timePrecision.toLowerCase() + ' time' : ''}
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
                      <strong>{asset.symbol}</strong> · {asset.name} · {asset.relationship.toLowerCase()} ({asset.confidence.toLowerCase()})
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
        <LoadMore hasMore={list.hasMore} loading={list.loading} onMore={list.loadMore} count={list.items.length} />
      )}
    </>
  );
}
