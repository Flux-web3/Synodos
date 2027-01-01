'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { EmptyState, ErrorNotice, Loading, StatusBadge, TableScroll } from '@/components/ui';
import { api } from '@/lib/api';
import type { RiskPolicy } from '@/lib/types';
import { label } from '@/lib/labels';
import { useApi } from '@/lib/useApi';
import { ThemeControl } from '@/components/ThemeControl';
import { InstallApp, usePwaEnabled } from '@/components/Pwa';

interface Settings {
  profile: { email: string; displayName: string | null; emailVerified: boolean };
  preferences: {
    displayName: string | null;
    timezone: string;
    defaultTimeInForce: 'IOC' | 'FOK';
    emailNotifications: boolean;
  };
  riskPolicy: RiskPolicy;
  executionMode: { mode: string; liveTradingAvailable: boolean; note: string };
}
interface Venue {
  venue: string;
  displayName: string;
  role: string;
  adapterStatus: string;
  connectorStage: string;
  commercialDataUse: string;
  multiCustomerPermission: string;
  executionEligible: boolean;
  openIssues: string[];
  lastVerified: string;
  dataRights: { status: string; customerDisplay: { outcome: string; reasonCodes: string[] } };
}

const MONEY_FIELDS: [keyof RiskPolicy, string, string][] = [
  ['maxPositionNotional', 'Max position cost', 'Total cost of one entry incl. fees'],
  ['maxLossPerTrade', 'Max loss per trade', 'Worst-case loss of one entry'],
  ['maxMarketExposure', 'Max exposure per market', 'Across all open positions in a market'],
  ['dailyLossLimit', 'Daily loss limit', 'Realized loss (UTC day) that blocks new entries'],
];
const FRACTION_FIELDS: [keyof RiskPolicy, string, string][] = [
  ['maxSpread', 'Max spread', 'Price units, e.g. 0.05'],
  ['minFillRatio', 'Min expected fill ratio', '0–1'],
  ['minNetEdgePerUnit', 'Min net edge per contract', 'Probability trades only'],
];

function Saved({ show }: { show: boolean }) {
  return show ? (
    <span className="small pos" role="status">
      Saved
    </span>
  ) : null;
}

export default function SettingsPage() {
  const pwa = usePwaEnabled();
  const router = useRouter();
  const settings = useApi<Settings>('/settings');
  const venues = useApi<{ items: Venue[] }>('/venues');
  const [prefs, setPrefs] = useState<Settings['preferences'] | null>(null);
  const [policy, setPolicy] = useState<RiskPolicy | null>(null);
  const [errors, setErrors] = useState<Record<string, unknown>>({});
  const [saved, setSaved] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (settings.data) {
      setPrefs(settings.data.preferences);
      setPolicy(settings.data.riskPolicy);
    }
  }, [settings.data]);

  async function save(key: string, fn: () => Promise<unknown>) {
    setErrors((e) => ({ ...e, [key]: null }));
    setSaved((s) => ({ ...s, [key]: false }));
    try {
      await fn();
      setSaved((s) => ({ ...s, [key]: true }));
    } catch (err) {
      setErrors((e) => ({ ...e, [key]: err }));
    }
  }

  async function savePolicy(e: FormEvent) {
    e.preventDefault();
    if (!policy) return;
    const { policyId: _id, version: _v, ...body } = policy;
    await save('policy', async () => {
      const r = await api<{ riskPolicy: RiskPolicy }>('/settings/risk-policy', {
        method: 'PUT',
        body,
      });
      setPolicy(r.riskPolicy);
    });
  }

  async function changePassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    await save('password', async () => {
      await api('/auth/password/change', {
        method: 'POST',
        body: { currentPassword: f.get('current'), newPassword: f.get('next') },
      });
      form.reset();
    });
  }

  if (settings.loading && !settings.data)
    return (
      <>
        <h1>Settings</h1>
        <Loading />
      </>
    );
  if (settings.error || !settings.data || !prefs || !policy)
    return (
      <>
        <h1>Settings</h1>
        <ErrorNotice error={settings.error} />
      </>
    );
  const s = settings.data;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">
            {s.profile.email}
            {s.profile.emailVerified
              ? ''
              : ' · email not verified (verification is not available yet)'}
          </p>
        </div>
      </div>

      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          <a href="#profile">Profile</a>
          <a href="#display">Display</a>
          <a href="#risk">Risk policy</a>
          <a href="#notifications">Notifications</a>
          <a href="#security">Security</a>
          <a href="#venues">Data and venues</a>
        </nav>
        <div className="stack">
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              void save('prefs', async () => {
                await api('/settings/preferences', { method: 'PUT', body: prefs });
                router.refresh(); // re-render the shell so the new time zone applies everywhere
              });
            }}
            id="profile"
            aria-labelledby="prefs-h"
          >
            <h2 id="prefs-h">Profile and preferences</h2>
            <ErrorNotice error={errors.prefs} />
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="dn">Display name</label>
                <input
                  id="dn"
                  value={prefs.displayName ?? ''}
                  onChange={(e) => setPrefs({ ...prefs, displayName: e.target.value || null })}
                  maxLength={100}
                />
              </div>
              <div className="field">
                <label htmlFor="tz">
                  Time zone <span className="hint">IANA name, e.g. Africa/Lagos</span>
                </label>
                <input
                  id="tz"
                  value={prefs.timezone}
                  onChange={(e) => setPrefs({ ...prefs, timezone: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="tif">Default time in force</label>
                <select
                  id="tif"
                  value={prefs.defaultTimeInForce}
                  onChange={(e) =>
                    setPrefs({ ...prefs, defaultTimeInForce: e.target.value as 'IOC' | 'FOK' })
                  }
                >
                  <option>IOC</option>
                  <option>FOK</option>
                </select>
              </div>
            </div>
            <p className="small muted">
              Time zone applies to every date shown in SYNODOS. Default time in force pre-selects
              the order type in both workspaces. Email notifications are not offered yet: no
              notification emails are sent in this release.
            </p>
            <div className="row">
              <button className="btn" type="submit">
                Save preferences
              </button>
              <Saved show={!!saved.prefs} />
            </div>
          </form>

          <section className="card" id="display" aria-labelledby="display-h">
            <h2 id="display-h">Display</h2>
            <ThemeControl name="theme" />
            <p className="small muted">Saved on this device. “System” follows your device.</p>
          </section>
          <form className="card" onSubmit={savePolicy} id="risk" aria-labelledby="risk-h">
            <h2 id="risk-h">
              Risk policy <span className="badge badge-neutral">version {policy.version}</span>
            </h2>
            <p className="small muted">
              Saving creates a new version. Past reports keep the version they were decided under.
              Amounts are in simulated USD.
            </p>
            <ErrorNotice error={errors.policy} />
            <div className="grid grid-3">
              {[...MONEY_FIELDS, ...FRACTION_FIELDS].map(([k, label, hint]) => (
                <div className="field" key={k}>
                  <label htmlFor={k}>
                    {label} <span className="hint">{hint}</span>
                  </label>
                  <input
                    id={k}
                    inputMode="decimal"
                    value={String(policy[k])}
                    onChange={(e) => setPolicy({ ...policy, [k]: e.target.value })}
                  />
                </div>
              ))}
              <div className="field">
                <label htmlFor="qa">Max quote age (seconds)</label>
                <input
                  id="qa"
                  inputMode="numeric"
                  value={String(policy.maxQuoteAgeMs / 1000)}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      maxQuoteAgeMs: Math.round(Number(e.target.value) * 1000) || 0,
                    })
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="mh">Scalp max hold (minutes)</label>
                <input
                  id="mh"
                  inputMode="numeric"
                  value={String(policy.scalpMaxHoldSeconds / 60)}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      scalpMaxHoldSeconds: Math.round(Number(e.target.value) * 60) || 0,
                    })
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="rb">Scalp pre-resolution buffer (hours)</label>
                <input
                  id="rb"
                  inputMode="numeric"
                  value={String(policy.scalpResolutionBufferSeconds / 3600)}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      scalpResolutionBufferSeconds: Math.round(Number(e.target.value) * 3600) || 0,
                    })
                  }
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="se">
                <input
                  id="se"
                  type="checkbox"
                  checked={policy.scalpEntriesEnabled}
                  onChange={(e) => setPolicy({ ...policy, scalpEntriesEnabled: e.target.checked })}
                  className="checkbox"
                />{' '}
                Allow paper scalp entries
                <span className="hint">
                  {' '}
                  — off by default until simulation shows adequate execution and exits
                </span>
              </label>
            </div>
            <div className="row">
              <button className="btn" type="submit">
                Save new policy version
              </button>
              <Saved show={!!saved.policy} />
            </div>
          </form>

          <section className="card" id="notifications" aria-labelledby="notif-h">
            <h2 id="notif-h">Notifications</h2>
            <p>
              Alert types, quiet hours and browser notifications are managed with your{' '}
              <Link href="/alerts">alert inbox</Link>. SYNODOS sends no email or push notifications.
            </p>
          </section>
          <form className="card" onSubmit={changePassword} id="security" aria-labelledby="pw-h">
            <h2 id="pw-h">Change password</h2>
            <ErrorNotice error={errors.password} />
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="current">Current password</label>
                <input
                  id="current"
                  name="current"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="next">
                  New password <span className="hint">12+ characters</span>
                </label>
                <input
                  id="next"
                  name="next"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                />
              </div>
            </div>
            <div className="row">
              <button className="btn" type="submit">
                Change password
              </button>
              <Saved show={!!saved.password} />
              <span className="small muted">
                This signs out every other session. A list of sessions is not available yet.
              </span>
            </div>
          </form>

          <section className="card" aria-labelledby="acc-h">
            <h2 id="acc-h">Connected accounts</h2>
            <p>
              None, and none can be connected in this release. Your SYNODOS account is the only
              login. SYNODOS never asks for venue passwords, seed phrases or private keys.
            </p>
          </section>
          <section className="card" id="venues" aria-labelledby="venues-h">
            <h2 id="venues-h">Venue permissions</h2>
            <p className="small muted">
              API availability is not permission. Each venue needs written commercial data-use
              approval before its data can be shown, and separate approvals before any live
              execution. None is execution-eligible in this release.
            </p>
            <ErrorNotice error={venues.error} />
            {venues.data?.items.length ? (
              <TableScroll label="Venue permissions" records>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Venue</th>
                      <th scope="col">Role</th>
                      <th scope="col">Adapter</th>
                      <th scope="col">Commercial data use</th>
                      <th scope="col">Display permission</th>
                      <th scope="col">Open issues</th>
                    </tr>
                  </thead>
                  <tbody>
                    {venues.data.items.map((v) => (
                      <tr key={v.venue}>
                        <td className="cell-key">
                          {v.displayName}
                          <div className="small muted">verified {v.lastVerified}</div>
                        </td>
                        <td className="small">{label(v.role)}</td>
                        <td className="small">{label(v.adapterStatus)}</td>
                        <td className="small">{label(v.commercialDataUse)}</td>
                        <td>
                          <StatusBadge status={v.dataRights.customerDisplay.outcome} />
                        </td>
                        <td className="small cell-wide">
                          <ul>
                            {v.openIssues.map((i) => (
                              <li key={i}>{i}</li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            ) : (
              !venues.error && <EmptyState>Loading venues…</EmptyState>
            )}
          </section>
          {pwa && (
            <section className="card" aria-labelledby="install-h">
              <h2 id="install-h">Install on this device</h2>
              <InstallApp />
            </section>
          )}
          <section className="card" aria-labelledby="mode-h">
            <h2 id="mode-h">Execution mode</h2>
            <p>
              <span className="badge badge-paper">{s.executionMode.mode}</span>{' '}
              {s.executionMode.note} There is no setting that enables real-money trading.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
