'use client';

import { useId, useState } from 'react';
import { Icon } from '../Icon';

const TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_BYTES = 10 * 1024 * 1024;

/**
 * A screenshot kept open beside the form so its values can be copied across. It is read by this page only:
 * no upload, no storage, and no automatic extraction (SYNODOS has no service for that yet).
 */
export function ScreenshotPanel({
  shot,
  onShot,
}: {
  shot: string | null;
  onShot: (url: string | null) => void;
}) {
  const id = useId();
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  function take(file: File | undefined) {
    if (!file) return;
    if (!TYPES.includes(file.type)) return setProblem('Use a PNG, JPEG or WebP image.');
    if (file.size > MAX_BYTES) return setProblem('Use an image smaller than 10 MB.');
    setProblem(null);
    onShot(URL.createObjectURL(file));
  }
  return (
    <section className="card" aria-labelledby={`${id}-h`}>
      <div className="panel-head">
        <h2 id={`${id}-h`}>Screenshot</h2>
        {shot && (
          <button type="button" className="btn-link" onClick={() => onShot(null)}>
            Remove
          </button>
        )}
      </div>
      {shot ? (
        <img
          src={shot}
          alt="Your screenshot, for reference while you copy its values"
          className="shot"
        />
      ) : (
        <div
          className="drop"
          data-over={over}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            take(e.dataTransfer.files[0]);
          }}
        >
          <label htmlFor={`${id}-file`} className="row">
            <Icon name="image" />
            Add an image to copy from
          </label>
          <input
            id={`${id}-file`}
            type="file"
            accept={TYPES.join(',')}
            aria-describedby={problem ? `${id}-error` : undefined}
            onChange={(e) => take(e.target.files?.[0])}
          />
        </div>
      )}
      {problem && (
        <p className="small neg" role="alert" id={`${id}-error`}>
          {problem}
        </p>
      )}
      <p className="small muted">
        Stays on this page and is never uploaded or saved. SYNODOS cannot read images yet. Tip: most
        phones and computers let you select and copy text from a picture.
      </p>
    </section>
  );
}
