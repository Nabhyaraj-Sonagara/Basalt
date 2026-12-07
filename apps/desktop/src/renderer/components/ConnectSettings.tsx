import { useEffect, useState } from 'react';
import { Button, SettingRow, SettingsGroup } from '@basalt/ui';
import type { ConnectStatus } from '../../shared/api';
import { api, errorToast } from '../lib/actions';
import { toast } from '../lib/store';

/** One-click setup for AI apps the person already pays for. Shown in Settings → Connect with MCP. */
export function ConnectApps() {
  const [clients, setClients] = useState<ConnectStatus[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => void api().connect.status().then(setClients);
  useEffect(refresh, []);
  if (!clients) return null;
  const act = async (c: ConnectStatus) => {
    setBusy(c.id);
    try {
      if (c.connected) {
        await api().connect.remove(c.id);
        toast({ tone: 'neutral', title: `Removed this hive from ${c.label}` });
      } else {
        const next = await api().connect.add(c.id);
        toast({ tone: 'success', title: `Connected to ${c.label}`, body: next }, 9000);
      }
    } catch (e) {
      errorToast(`Couldn't update ${c.label}`, e);
    } finally {
      setBusy(null);
      refresh();
    }
  };
  return (
    <SettingsGroup
      title="Your AI apps"
      description="Basalt starts in the background when the app needs it; nothing to install."
    >
      {clients.map((c) => (
        <SettingRow key={c.id} label={c.label} description={c.connected ? `Connected · uses your ${c.plan} plan` : c.installed ? `Uses your ${c.plan} plan` : `Not found on this computer. Install it, then come back.`}>
          <Button size="sm" variant={c.connected ? 'quiet' : 'primary'} disabled={busy === c.id || (!c.installed && !c.connected)} onClick={() => void act(c)}>
            {c.connected ? 'Disconnect' : 'Connect'}
          </Button>
        </SettingRow>
      ))}
      <SettingRow label="ChatGPT desktop" description="ChatGPT's app only connects to online servers. Use Codex, which signs in with your ChatGPT plan.">
        <span />
      </SettingRow>
    </SettingsGroup>
  );
}
