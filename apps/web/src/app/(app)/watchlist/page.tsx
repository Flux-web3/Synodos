'use client';

import { ErrorNotice, Loading } from '@/components/ui';
import { ExperimentalNotice, ReasonList, Tag, WatchToggle } from '@/components/Signals';
import { dateTime } from '@/lib/format';
import { VENUE_LABEL } from '@/lib/intel';
import { useApi } from '@/lib/useApi';

interface Proposition {
  proposition_id: string;
  title: string;
  observe_at: string;
  watched: boolean;
  resolution: string | null;
  listings: {
    listingId: string;
    venueId: string;
    wording: string;
    grade: string;
    actionable: boolean;
    reasons: string[] | null;
  }[];
}

export default function WatchlistPage() {
  const props = useApi<{ items: Proposition[] }>('/propositions');
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Watchlist &amp; venue comparison</h1>
          <p className="muted">
            Watch a proposition to receive alerts for its signals (once alerts are enabled). Each
            venue listing is matched against the canonical terms; only EXACT or reviewed EQUIVALENT
            listings can ever be actionable.
          </p>
        </div>
      </div>
      <ExperimentalNotice />
      <ErrorNotice error={props.error} />
      {props.loading && !props.data ? (
        <Loading />
      ) : (
        props.data?.items.map((p) => (
          <article
            key={p.proposition_id}
            className="card"
            data-testid={`proposition-${p.proposition_id}`}
          >
            <div className="signal-head">
              <div>
                <h2>{p.title}</h2>
                <p className="small muted">
                  Observed {dateTime(p.observe_at)}
                  {p.resolution ? ` · resolved ${p.resolution} (synthetic)` : ''}
                </p>
              </div>
              <WatchToggle propositionId={p.proposition_id} watched={p.watched} />
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Venue</th>
                    <th scope="col">Listing wording</th>
                    <th scope="col">Match</th>
                    <th scope="col">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {p.listings.map((l) => (
                    <tr key={l.listingId}>
                      <td>{VENUE_LABEL[l.venueId] ?? l.venueId}</td>
                      <td>{l.wording}</td>
                      <td>
                        <Tag value={l.grade} />
                      </td>
                      <td>
                        {l.reasons?.length ? (
                          <ReasonList codes={l.reasons} max={3} />
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </article>
        ))
      )}
    </>
  );
}
