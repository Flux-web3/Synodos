/** The product's icon set: one 24-unit grid, one stroke. Always decorative; the control carries the name. */
const PATHS = {
  home: 'M4 11 12 4l8 7M6 10v9h12v-9M10 19v-5h4v5',
  analyse: 'M5 4h9l5 5v5M5 4v16h6M14 4v5h5M16.5 21a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM19 20l2 2',
  discover: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM15.5 8.5l-2 5-5 2 2-5 5-2Z',
  signals: 'M3 13h4l3-8 4 14 3-6h4',
  watchlist: 'm12 4 2.4 5 5.6.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.6-.8L12 4Z',
  alerts: 'M6 10a6 6 0 1 1 12 0c0 6 2 7 2 7H4s2-1 2-7ZM10 20h4',
  portfolio: 'M4 8h16v11H4V8ZM9 8V5h6v3M4 13h16',
  performance: 'M4 20V4M4 20h16M8 16v-4M12.5 16V8M17 16v-6',
  settings:
    'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2',
  menu: 'M4 7h16M4 12h16M4 17h16',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM15.5 15.5 20 20',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  image: 'M4 5h16v14H4V5ZM4 16l5-5 4 4 2-2 5 5M15 9.5h.01',
  theme: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM12 4v16M14 6v12M16.5 8v8',
  signout: 'M10 4H5v16h5M14 8l4 4-4 4M18 12H9',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
