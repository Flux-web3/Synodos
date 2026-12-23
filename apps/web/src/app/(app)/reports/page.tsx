import { TradeHistory } from '@/components/TradeHistory';

export default function ReportsPage() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Trade Decision Reports</h1>
          <p className="muted">
            Every paper trade has an immutable report frozen before its order was submitted.
          </p>
        </div>
      </div>
      <TradeHistory />
    </>
  );
}
