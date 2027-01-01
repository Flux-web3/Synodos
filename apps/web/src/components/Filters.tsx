'use client';

import { useId, useState, type ReactNode } from 'react';

/** Search first; the rest folds away on a phone so results stay on the first screen. */
export function Filters({
  search,
  onSearch,
  placeholder,
  testId,
  active,
  children,
}: {
  search: string;
  onSearch: (v: string) => void;
  placeholder: string;
  testId?: string;
  /** How many of the folded filters are set. */
  active: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <form className="filters card" role="search" onSubmit={(e) => e.preventDefault()}>
      <div className="filters-main">
        <label className="grow">
          <span>Search</span>
          <input
            type="search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={placeholder}
            maxLength={120}
            data-testid={testId}
          />
        </label>
        <button
          type="button"
          className="btn btn-secondary filters-toggle"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          Filters{active > 0 ? ` (${active})` : ''}
        </button>
      </div>
      <div className="filters-more" id={id} data-open={open}>
        {children}
      </div>
    </form>
  );
}

export function FilterSelect({
  label,
  value,
  onChange,
  options,
  any = 'Any',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
  /** Text of the empty option; null when a value is always required. */
  any?: string | null;
}) {
  return (
    <label>
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {any !== null && <option value="">{any}</option>}
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
