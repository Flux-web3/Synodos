'use client';

import { useEffect, useState } from 'react';
import { parseTheme, saveTheme, type Theme } from '@/lib/theme';

const OPTIONS: [Theme, string][] = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
];

/** Theme choice for this device. `name` keeps radio groups apart when two are mounted. */
export function ThemeControl({ name }: { name: string }) {
  const [theme, setTheme] = useState<Theme>('system');
  useEffect(() => setTheme(parseTheme(document.documentElement.dataset.theme)), []);
  return (
    <fieldset>
      <legend>Theme</legend>
      <div className="row">
        {OPTIONS.map(([value, label]) => (
          <label key={value} className="row">
            <input
              type="radio"
              name={name}
              value={value}
              checked={theme === value}
              onChange={() => {
                saveTheme(value);
                setTheme(value);
              }}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
