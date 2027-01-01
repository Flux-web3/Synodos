'use client';

/** A screen failed to render. Nothing is retried or sent on the person's behalf. */
export default function RenderError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="standalone">
      <p className="brand">SYNODOS</p>
      <h1>This page could not be shown</h1>
      <p className="muted">
        Something went wrong while drawing it. Anything you had already saved is unaffected.
      </p>
      <div className="row">
        <button type="button" className="btn" onClick={reset}>
          Try again
        </button>
        <a className="btn btn-secondary" href="/dashboard">
          Go to Home
        </a>
      </div>
    </main>
  );
}
