'use client';

import { useEffect, useState } from 'react';
import { registerServiceWorker, retireServiceWorkers } from '@/lib/pwa';
import { useOnline } from '@/lib/online';

/** Registers the service worker when the PWA is activated; otherwise retires any earlier one. */
export function PwaRegister({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    void (enabled ? registerServiceWorker() : retireServiceWorkers());
  }, [enabled]);
  return null;
}

/** Whether the installable app is activated for this deployment (set on <html> by the root layout). */
export function usePwaEnabled(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => setOn(document.documentElement.dataset.pwa === 'on'), []);
  return on;
}

/** App-wide connectivity banner. Data on screen is labelled as not current; paper actions are off. */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <div className="notice notice-error offline-banner" role="alert" data-testid="offline-banner">
      <strong>You are offline.</strong> Anything on screen was loaded earlier and may no longer be
      current. Paper entries and exits are disabled; nothing is queued or sent later.
    </div>
  );
}

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Install guidance: the browser's own prompt where offered, platform instructions otherwise. */
export function InstallApp() {
  const [evt, setEvt] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setEvt(e as InstallPromptEvent);
    };
    const onInstalled = () => setInstalled(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    setInstalled(window.matchMedia?.('(display-mode: standalone)').matches ?? false);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);
  return (
    <div data-testid="install-app">
      {installed ? (
        <p className="small">SYNODOS is installed on this device.</p>
      ) : evt ? (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={async () => {
            await evt.prompt();
            setEvt(null);
          }}
        >
          Install SYNODOS
        </button>
      ) : (
        <p className="small muted">
          To install: in Chrome or Edge use the install icon in the address bar; on iPhone or iPad
          open the Share menu and choose <em>Add to Home Screen</em>.
        </p>
      )}
      <p className="small muted">
        The installed app is the same website: it needs a connection for all data and cannot place
        trades offline. The only account content it keeps on the device is an analysis you choose to
        save, until you sign out.
      </p>
    </div>
  );
}
