import Link from 'next/link';

/** Replaces the framework's default page, whose inline styles the content security policy blocks. */
export default function NotFound() {
  return (
    <main className="standalone">
      <p className="brand">SYNODOS</p>
      <h1>Page not found</h1>
      <p className="muted">The link may be old or mistyped.</p>
      <div className="row">
        <Link className="btn" href="/dashboard">
          Go to Home
        </Link>
        <Link className="btn btn-secondary" href="/discover">
          Find an event
        </Link>
      </div>
    </main>
  );
}
