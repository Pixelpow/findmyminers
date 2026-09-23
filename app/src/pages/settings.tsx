import { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { Download, Wallet, Plus, Trash2, Settings2, Bot, ShieldAlert, Zap, Bell, Languages } from 'lucide-react';
import { useToast } from '@/components/ToastProvider';
import { appCardStyle } from '@/lib/styles';
import { useLang } from '@/lib/i18n';
import { TARIFFS, findTariff, effectiveEurKwh, TARIFF_GRID_DATE } from '@/lib/energy-tariffs';
import { notifyConfigChanged } from '@/lib/use-smart-polling';
import PageTabs from '@/components/PageTabs';
import { SettingSection } from '@/components/ui';

type SettingsTab = 'general' | 'energy' | 'notifications' | 'wallets' | 'agent';

const SETTINGS_TABS: SettingsTab[] = ['general', 'energy', 'notifications', 'wallets', 'agent'];
type AgentData = {
  type?: string;
  version?: string;
  platform?: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  hostname?: string;
  publicIp?: string;
  localIp?: string;
  lastSeen?: number;
  online?: boolean;
};

type AgentPlatform = {
  filename: string;
  available: boolean;
  size?: number | null;
  downloadUrl: string;
};

type AgentVersionResponse = {
  version: string;
  platforms: Record<string, AgentPlatform>;
};

type AppVersionResponse = {
  name: string;
  version: string;
  deployment: string;
  ts: number;
};


export default function SettingsPage() {
  const router = useRouter();
  const { toast } = useToast();
  const { t, lang, setLang } = useLang();
  const [tab, setTab] = useState<SettingsTab>('general');
  const [orgName, setOrgName] = useState('MiningFarm');
  const [, setSavedOrgName] = useState('MiningFarm');
  const [agentData, setAgentData] = useState<AgentData | null>(null);
  const [agentVersion, setAgentVersion] = useState<string>('');
  const [agentPlatforms, setAgentPlatforms] = useState<Record<string, AgentPlatform>>({});
  const [appVersion, setAppVersion] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [walletAddress, setWalletAddress] = useState('');
  const [wallets, setWallets] = useState<Array<{ address: string; balanceBtc: number; error?: string | null }>>([]);
  const [restoring, setRestoring] = useState(false);
  const [showProfitability, setShowProfitability] = useState(false);
  const [tariffId, setTariffId] = useState('custom');
  const [tariffDiscount, setTariffDiscount] = useState('0');
  const [customEurKwh, setCustomEurKwh] = useState('0.25');
  const [savingTariff, setSavingTariff] = useState(false);
  const [savingProfit, setSavingProfit] = useState(false);

  // Notifications push navigateur (records, pannes, événements importants)
  const [pushSupported, setPushSupported] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    setPushSupported(supported);
    if (!supported) return;
    (async () => {
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        setPushEnabled(!!sub);
      } catch { /* ignore */ }
    })();
  }, []);

  const base64ToUint8Array = (value: string) => {
    const padding = '='.repeat((4 - value.length % 4) % 4);
    const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = window.atob(base64);
    return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
  };

  const togglePush = async () => {
    if (!pushSupported || pushBusy) return;
    setPushBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await fetch('/api/push/subscription', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: existing.endpoint }),
        });
        await existing.unsubscribe();
        setPushEnabled(false);
        toast('success', t('Notifications désactivées', 'Notifications disabled'));
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        toast('warning', t('Permission refusée par le navigateur', 'Permission denied by the browser'));
        return;
      }
      const keyRes = await fetch('/api/push/public-key');
      if (!keyRes.ok) throw new Error(t('Clé publique indisponible', 'Public key unavailable'));
      const { publicKey } = await keyRes.json();
      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64ToUint8Array(publicKey),
      });
      await fetch('/api/push/subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription }),
      });
      setPushEnabled(true);
      toast('success', t('Notifications activées sur cet appareil', 'Notifications enabled on this device'));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Activation échouée', 'Activation failed'));
    } finally {
      setPushBusy(false);
    }
  };

  useEffect(() => {
    if (!router.isReady) return;
    const current = router.query.tab as string;
    // L'automatisation a sa propre page : les anciens liens y menent.
    if (current === 'automation') {
      void router.replace('/automation');
      return;
    }
    // « Préférences » a été scindé ; ses anciens liens ouvrent l'électricité.
    if (current === 'preferences') {
      setTab('energy');
      return;
    }
    setTab(SETTINGS_TABS.includes(current as SettingsTab) ? current as SettingsTab : 'general');
  }, [router, router.isReady, router.query.tab]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/auth/me');
        if (!res.ok) return;
        const json = await res.json();
        const org = json.organization || json.organizations?.[0];
        if (org) {
          setOrgName(org.name || 'MiningFarm');
          setSavedOrgName(org.name || 'MiningFarm');
        }
      } catch { /* ignore */ }
    })();

    (async () => {
      try {
        const res = await fetch('/api/miner/config');
        if (!res.ok) return;
        const config = await res.json();
        setShowProfitability(!!config.ui?.showProfitability);
        if (config.profitability) {
          setTariffId(config.profitability.tariffId || 'custom');
          setTariffDiscount(String(config.profitability.tariffDiscountPct ?? 0));
          setCustomEurKwh(String(config.profitability.elecCostEurKwh ?? 0.25));
        }
      } catch { /* ignore */ }
    })();

    (async () => {
      try {
        const res = await fetch('/api/miner/wallet');
        if (!res.ok) return;
        const json = await res.json();
        setWallets(json.wallets || []);
      } catch { /* ignore */ }
    })();

    (async () => {
      try {
        const res = await fetch('/api/agent/heartbeat');
        if (!res.ok) return;
        const json = await res.json();
        const agents = json.agents || [];
        if (agents.length > 0) {
          const agent = agents[0];
          setAgentData({
            type: agent.type || 'Software',
            version: agent.version || '—',
            platform: agent.platform || '—',
            latestVersion: agent.latestVersion || undefined,
            updateAvailable: agent.updateAvailable === true,
            hostname: agent.hostname || agent.name || '—',
            publicIp: agent.publicIp || '—',
            localIp: agent.localIp || agent.ip || '—',
            lastSeen: agent.lastSeen || agent.ts,
            online: Date.now() - (agent.lastSeen || agent.ts || 0) < 120_000,
          });
        }
      } catch { /* ignore */ }
    })();

    (async () => {
      try {
        const res = await fetch('/api/agent/version');
        if (!res.ok) return;
        const json = await res.json() as AgentVersionResponse;
        setAgentVersion(json.version || '');
        setAgentPlatforms(json.platforms || {});
      } catch { /* ignore */ }
    })();

    (async () => {
      try {
        const res = await fetch('/api/app/version');
        if (!res.ok) return;
        const json = await res.json() as AppVersionResponse;
        setAppVersion(json.version || '');
      } catch { /* ignore */ }
    })();
  }, []);

  const saveGeneral = async () => {
    setSavingGeneral(true);
    try {
      setSavedOrgName(orgName);
      await fetch('/api/miner/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orgName }) });
    } catch { /* ignore */ }
    finally { setSavingGeneral(false); toast('success', t('Réglages enregistrés', 'Settings saved')); }
  };

  /** Telecharge la configuration complete dans un fichier. */
  const exportConfig = () => {
    // L'API renvoie deja le bon Content-Disposition : le navigateur s'occupe
    // du telechargement.
    window.location.href = '/api/miner/backup';
  };

  /** Restaure une configuration depuis un fichier choisi par l'utilisateur. */
  const importConfig = async (file: File) => {
    setRestoring(true);
    try {
      const payload = JSON.parse(await file.text());
      const res = await fetch('/api/miner/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || t('Restauration échouée', 'Restore failed'));
      notifyConfigChanged();
      toast('success', t(`Configuration restaurée — ${json.miners} mineur(s)`, `Configuration restored — ${json.miners} miner(s)`));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Fichier illisible', 'Unreadable file'));
    } finally {
      setRestoring(false);
    }
  };

  const saveTariff = async (nextId: string, nextDiscount: string, nextCustom: string) => {
    const tariff = findTariff(nextId);
    const computed = tariff && tariff.id !== 'custom'
      ? effectiveEurKwh(tariff, Number(nextDiscount) || 0)
      : Number(nextCustom);
    if (computed == null || !Number.isFinite(computed) || computed < 0) {
      toast('error', t('Prix du kWh invalide', 'Invalid price per kWh'));
      return;
    }
    setSavingTariff(true);
    try {
      const res = await fetch('/api/miner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profitability: {
            elecCostEurKwh: Number(computed.toFixed(4)),
            tariffId: nextId,
            tariffDiscountPct: Number(nextDiscount) || 0,
          },
        }),
      });
      if (!res.ok) throw new Error('save failed');
      // Le bandeau et le dashboard relisent la rentabilite sans attendre leur
      // prochain tour de boucle : le nouveau tarif s'applique sous les yeux.
      notifyConfigChanged();
      toast('success', `${t('Tarif enregistré', 'Tariff saved')} — €${computed.toFixed(4)}/kWh`);
    } catch {
      toast('error', t('Échec de l\u2019enregistrement', 'Save failed'));
    } finally {
      setSavingTariff(false);
    }
  };

  const toggleProfitability = async () => {
    const next = !showProfitability;
    setShowProfitability(next);
    setSavingProfit(true);
    try {
      await fetch('/api/miner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ui: { showProfitability: next } }),
      });
      notifyConfigChanged();
      toast('success', next ? t('Estimations de rentabilité affichées', 'Profitability estimates shown') : t('Estimations de rentabilité masquées', 'Profitability estimates hidden'));
    } catch {
      setShowProfitability(!next);
      toast('error', t('Échec de l’enregistrement', 'Save failed'));
    } finally {
      setSavingProfit(false);
    }
  };

  const addWallet = async () => {
    if (!walletAddress.trim()) return;
    try {
      const res = await fetch('/api/miner/wallet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: walletAddress.trim() }),
      });
      if (!res.ok) return;
      const refreshed = await fetch('/api/miner/wallet');
      if (refreshed.ok) {
        const json = await refreshed.json();
        setWallets(json.wallets || []);
      }
      setWalletAddress('');
    } catch { /* ignore */ }
  };

  const removeWallet = async (address: string) => {
    try {
      const res = await fetch('/api/miner/wallet', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address }),
      });
      if (!res.ok) return;
      setWallets((current) => current.filter((wallet) => wallet.address !== address));
    } catch { /* ignore */ }
  };

  const deleteOrg = async () => {
    try {
      await fetch('/api/miner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ miners: [], selectedMinerId: '' }),
      });
      setDeleteConfirm(false);
      router.push('/');
    } catch { /* ignore */ }
  };

  const switchTab = (nextTab: SettingsTab) => {
    setTab(nextTab);
    void router.replace({ pathname: router.pathname, query: nextTab === 'general' ? {} : { tab: nextTab } }, undefined, { shallow: true });
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    height: 44,
    padding: '0 14px',
    borderRadius: 14,
    border: '1px solid var(--border-1)',
    background: 'rgba(255,255,255,0.03)',
    color: 'var(--foreground)',
    outline: 'none',
  };

  const primaryButton: React.CSSProperties = {
    height: 44,
    padding: '0 18px',
    borderRadius: 14,
    border: '1px solid rgba(247,147,26,0.22)',
    background: 'linear-gradient(180deg, rgba(247,147,26,0.94) 0%, rgba(214,118,11,0.94) 100%)',
    color: '#11131a',
    fontWeight: 800,
    cursor: 'pointer',
  };

  const ghostButton: React.CSSProperties = {
    height: 42,
    padding: '0 16px',
    borderRadius: 14,
    border: '1px solid var(--border-1)',
    background: 'rgba(255,255,255,0.04)',
    color: 'var(--foreground)',
    cursor: 'pointer',
  };

  const selectedTariff = findTariff(tariffId);
  const effectivePrice = selectedTariff && selectedTariff.id !== 'custom'
    ? effectiveEurKwh(selectedTariff, Number(tariffDiscount) || 0)
    : (Number(customEurKwh) || null);

  const tabMeta = [
    { id: 'general' as const, label: t('Général', 'General'), icon: Settings2 },
    { id: 'energy' as const, label: t('Électricité', 'Electricity'), icon: Zap },
    { id: 'notifications' as const, label: t('Notifications', 'Notifications'), icon: Bell },
    { id: 'wallets' as const, label: t('Portefeuilles', 'Wallets'), icon: Wallet },
    { id: 'agent' as const, label: t('Agent distant', 'Remote agent'), icon: Bot },
  ];

  const tabIntro: Record<SettingsTab, string> = {
    general: t('Le nom de ta ferme, la langue, la sauvegarde de ta configuration.', 'Your farm name, the language, and a backup of your configuration.'),
    energy: t('Le prix de ton électricité, pour calculer ce que coûte vraiment ta flotte.', 'Your electricity price, to work out what your fleet really costs.'),
    notifications: t('Être prévenu quand un mineur tombe ou bat un record, même application fermée.', 'Get told when a miner goes down or sets a record, even with the app closed.'),
    wallets: t('Les adresses Bitcoin dont tu veux suivre le solde. Lecture seule : aucune clé privée n’est demandée.', 'Bitcoin addresses whose balance you want to follow. Read-only: no private key is ever asked for.'),
    agent: t('Un petit programme à installer sur un autre réseau, pour surveiller des mineurs que ce serveur ne peut pas joindre. Inutile si tous tes mineurs sont sur le même réseau.', 'A small program to install on another network, to watch miners this server can’t reach. Not needed if all your miners are on the same network.'),
  };

  return (
    <>
      <Head><title>{t('Paramètres', 'Settings')} · FindMyMiners</title></Head>
      <div className="grid gap-5 max-w-4xl">
        <PageTabs tabs={tabMeta} active={tab} onChange={switchTab} layoutId="settings-tabs" />
        <p className="page-intro -mt-1">{tabIntro[tab]}</p>
        <section>
          <div style={{ display: 'grid', gap: 16 }}>
            {tab === 'general' && (
              <>
                <section style={appCardStyle(28, '24px')}>
                  <div style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--muted-2)', marginBottom: 8 }}>{t('Organisation', 'Organization')}</div>
                  <h2 style={{ margin: '0 0 8px', fontSize: 22, color: 'var(--foreground)' }}>{t('Identité de l’espace', 'Workspace identity')}</h2>
                  <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.65 }}>{t('Un nom propre et reconnaissable, repris sur le dashboard, les alertes et les pages agent.', 'A clean, recognizable name, reused across the dashboard, alerts and agent pages.')}</p>
                  <label style={{ display: 'block', fontSize: 12.5, color: 'var(--muted)', marginBottom: 8 }}>{t('Nom de la ferme', 'Farm name')}</label>
                  <input value={orgName} onChange={(event) => setOrgName(event.target.value)} style={{ ...inputStyle, maxWidth: 440 }} />
                  <div style={{ marginTop: 18 }}>
                    <button onClick={saveGeneral} disabled={savingGeneral} style={primaryButton}>{savingGeneral ? t('Enregistrement...', 'Saving...') : t('Enregistrer', 'Save')}</button>
                  </div>
                </section>

                <SettingSection
                  icon={Languages}
                  title={t('Langue', 'Language')}
                  description={t('La langue de toute l’interface. Change immédiatement, sans enregistrer.', 'The language of the whole interface. Applies instantly, no need to save.')}
                  aside={
                    <div className="segmented" role="group" aria-label={t('Langue', 'Language')}>
                      {([['fr', 'Français'], ['en', 'English']] as const).map(([code, name]) => (
                        <button key={code} type="button" aria-pressed={lang === code} className={`focus-ring ${lang === code ? 'is-active' : ''}`} onClick={() => setLang(code)}>
                          {name}
                        </button>
                      ))}
                    </div>
                  }
                />

                <section style={appCardStyle(28, '24px')}>
                  <div style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--muted-2)', marginBottom: 8 }}>{t('Déploiement', 'Deployment')}</div>
                  <h2 style={{ margin: '0 0 8px', fontSize: 22, color: 'var(--foreground)' }}>{t('Version de l’application', 'Application version')}</h2>
                  <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.65 }}>{t('Version du dashboard actuellement déployée. Les mises à jour sont appliquées côté serveur et récupérées automatiquement.', 'The dashboard version currently deployed. Updates are applied server-side and fetched automatically.')}</p>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '14px 16px', borderRadius: 18, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-1)' }}>
                    <span style={{ fontSize: 13, color: 'var(--muted)' }}>{t('Build du dashboard', 'Dashboard build')}</span>
                    <span style={{ fontSize: 13, color: 'var(--foreground)', fontWeight: 700 }}>{appVersion ? `v${appVersion}` : '—'}</span>
                  </div>
                </section>

                <section style={appCardStyle(28, '24px')}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <Download style={{ width: 18, height: 18, color: 'var(--accent-strong)' }} />
                    <h2 style={{ margin: 0, fontSize: 22, color: 'var(--foreground)' }}>{t('Sauvegarde de la configuration', 'Configuration backup')}</h2>
                  </div>
                  <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.65 }}>
                    {t('Mineurs, pools, tarifs, alertes et créneaux dans un fichier. La veille en cours n’y est pas : elle décrit ce que fait la flotte maintenant, pas comment elle est réglée, et la restaurer arrêterait des machines qui tournent.', 'Miners, pools, tariffs, alerts and windows in one file. Current idle state is left out: it describes what the fleet is doing now, not how it is set up, and restoring it would stop running machines.')}
                  </p>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <button onClick={exportConfig} style={primaryButton}>{t('Télécharger', 'Download')}</button>
                    <label style={{ ...ghostButton, display: 'inline-flex', alignItems: 'center', cursor: restoring ? 'default' : 'pointer', opacity: restoring ? 0.5 : 1 }}>
                      {restoring ? t('Restauration...', 'Restoring...') : t('Restaurer un fichier', 'Restore a file')}
                      <input
                        type="file"
                        accept="application/json,.json"
                        disabled={restoring}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = '';
                          if (file) void importConfig(file);
                        }}
                        style={{ display: 'none' }}
                      />
                    </label>
                  </div>
                </section>

                <section style={{ ...appCardStyle(28, '24px'), border: '1px solid rgba(248,113,113,0.18)', background: 'linear-gradient(180deg, rgba(53,18,21,0.55) 0%, rgba(21,13,16,0.92) 100%)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                    <ShieldAlert style={{ width: 16, height: 16, color: '#fca5a5' }} />
                    <h2 style={{ margin: 0, fontSize: 20, color: 'var(--foreground)' }}>{t('Zone dangereuse', 'Danger zone')}</h2>
                  </div>
                  <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.65 }}>{t('Réinitialise les mineurs et la configuration locale de cette organisation. Action irréversible.', 'Resets the miners and local configuration of this organization. This cannot be undone.')}</p>
                  {!deleteConfirm ? (
                    <button style={{ ...ghostButton, border: '1px solid rgba(248,113,113,0.22)', color: '#fecaca', background: 'rgba(248,113,113,0.08)' }} onClick={() => setDeleteConfirm(true)}>{t('Tout réinitialiser', 'Reset everything')}</button>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 13, color: '#fca5a5' }}>{t('Confirmer ?', 'Confirm?')}</span>
                      <button style={{ ...ghostButton, border: '1px solid rgba(248,113,113,0.22)', color: '#fecaca', background: 'rgba(248,113,113,0.08)' }} onClick={deleteOrg}>{t('Oui, tout réinitialiser', 'Yes, reset everything')}</button>
                      <button style={ghostButton} onClick={() => setDeleteConfirm(false)}>{t('Annuler', 'Cancel')}</button>
                    </div>
                  )}
                </section>
              </>
            )}

            {tab === 'wallets' && (
              <section style={appCardStyle(28, '24px')}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <Wallet style={{ width: 18, height: 18, color: 'var(--accent-strong)' }} />
                  <h2 style={{ margin: 0, fontSize: 22, color: 'var(--foreground)' }}>{t('Wallets de paiement', 'Payout wallets')}</h2>
                </div>
                <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.65 }}>{t('Suis plusieurs adresses Bitcoin directement depuis le dashboard, soldes affichés sur l’accueil.', 'Track multiple Bitcoin addresses straight from the dashboard, balances shown on the home page.')}</p>
                <div style={{ display: 'flex', gap: 10, marginBottom: 18, flexWrap: 'wrap' }}>
                  <input value={walletAddress} onChange={(event) => setWalletAddress(event.target.value)} placeholder="bc1... or 1..." style={{ ...inputStyle, flex: 1, minWidth: 280 }} />
                  <button style={primaryButton} onClick={addWallet}><Plus style={{ width: 14, height: 14, display: 'inline', marginRight: 6, verticalAlign: 'text-bottom' }} />{t('Ajouter', 'Add')}</button>
                </div>
                <div style={{ display: 'grid', gap: 10 }}>
                  {wallets.length === 0 ? (
                    <div style={{ fontSize: 13.5, color: 'var(--muted-2)' }}>{t('Aucune adresse suivie pour l’instant.', 'No address tracked yet.')}</div>
                  ) : wallets.map((wallet) => (
                    <div key={wallet.address} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '14px 16px', borderRadius: 18, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-1)' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, color: 'var(--foreground)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{wallet.address}</div>
                        <div style={{ fontSize: 12.5, color: wallet.error ? 'var(--danger)' : 'var(--muted)' }}>{wallet.error || `${wallet.balanceBtc.toFixed(8)} BTC`}</div>
                      </div>
                      <button style={{ ...ghostButton, width: 42, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => void removeWallet(wallet.address)}>
                        <Trash2 style={{ width: 14, height: 14 }} />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {tab === 'agent' && (
              <>
                <section style={appCardStyle(28, '24px')}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, gap: 12 }}>
                    <div>
                      <h2 style={{ margin: 0, fontSize: 22, color: 'var(--foreground)' }}>{t('Statut de l’agent', 'Agent status')}</h2>
                      <p style={{ margin: '8px 0 0', fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.65 }}>{t('Heartbeat en temps réel de ton agent de minage local.', 'Real-time heartbeat for your local mining agent.')}</p>
                    </div>
                    {agentData && (
                      <span style={{ height: 34, padding: '0 12px', borderRadius: 999, display: 'inline-flex', alignItems: 'center', background: agentData.online ? 'rgba(74,222,128,0.12)' : 'rgba(248,113,113,0.12)', border: agentData.online ? '1px solid rgba(74,222,128,0.18)' : '1px solid rgba(248,113,113,0.18)', color: agentData.online ? 'var(--success)' : 'var(--danger)', fontSize: 12.5, fontWeight: 700 }}>
                        {agentData.online ? t('En ligne', 'Online') : t('Hors ligne', 'Offline')}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'grid', gap: 10 }}>
                    {agentData ? [
                      ['Type', agentData.type],
                      ['Version', agentData.version],
                      [t('Dernière dispo', 'Latest available'), agentData.latestVersion || agentVersion || '—'],
                      [t('Plateforme', 'Platform'), agentData.platform || '—'],
                      [t('Nom d’hôte', 'Hostname'), agentData.hostname],
                      [t('IP publique', 'Public IP'), agentData.publicIp],
                      [t('IP locale', 'Local IP'), agentData.localIp],
                      [t('Vu en ligne', 'Last seen'), agentData.lastSeen ? new Date(agentData.lastSeen).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US') : '—'],
                    ].map(([label, value]) => (
                      <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '14px 16px', borderRadius: 18, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-1)' }}>
                        <span style={{ fontSize: 13, color: 'var(--muted)' }}>{label}</span>
                        <span style={{ fontSize: 13, color: 'var(--foreground)', fontWeight: 700 }}>{value || '—'}</span>
                      </div>
                    )) : <div style={{ fontSize: 13.5, color: 'var(--muted-2)' }}>{t('Aucun agent connecté. Installe et relie l’agent pour voir son statut ici.', 'No agent connected. Install and link the agent to see its status here.')}</div>}
                    {agentData?.updateAvailable && (
                      <div style={{ padding: '14px 16px', borderRadius: 18, background: 'rgba(247,147,26,0.08)', border: '1px solid rgba(247,147,26,0.18)', color: 'var(--accent-strong)', fontSize: 13, fontWeight: 700 }}>
                        {t(`Mise à jour disponible : v${agentData.latestVersion || agentVersion}. Télécharge le dernier binaire et lance le script de mise à jour du service Windows.`, `Update available: v${agentData.latestVersion || agentVersion}. Download the latest binary and run the Windows service update script.`)}
                      </div>
                    )}
                  </div>
                </section>
                <section style={appCardStyle(28, '24px')}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <Download style={{ width: 18, height: 18, color: 'var(--accent-strong)' }} />
                    <h2 style={{ margin: 0, fontSize: 22, color: 'var(--foreground)' }}>{t('Télécharger l’agent', 'Download the agent')}</h2>
                  </div>
                  <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.65 }}>{t('Nécessaire uniquement pour les appareils CGMiner ou la découverte multi-réseaux. Les mineurs AxeOS sont scannés directement depuis le dashboard.', 'Only needed for CGMiner devices or multi-network discovery. AxeOS miners are scanned directly from the dashboard.')}</p>
                  {agentVersion && <p style={{ margin: '0 0 14px', fontSize: 12.5, color: 'var(--muted)' }}>{t('Dernière version', 'Latest version')} : <strong style={{ color: 'var(--foreground)' }}>v{agentVersion}</strong></p>}
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {[
                      ['win-x64', 'Windows (x64)'],
                      ['linux-x64', 'Linux (x64)'],
                      ['linux-arm64', 'Linux (ARM64)'],
                    ].map(([platformKey, label]) => {
                      const platform = agentPlatforms[platformKey];
                      const style = {
                        ...ghostButton,
                        textDecoration: 'none',
                        opacity: platform?.available === false ? 0.55 : 1,
                        cursor: platform?.available === false ? 'default' : 'pointer',
                      } as React.CSSProperties;

                      if (!platform?.available) {
                        return <span key={platformKey} style={style}>{label}</span>;
                      }

                      return <a key={platformKey} href={platform.downloadUrl} style={style}>{label}</a>;
                    })}
                  </div>
                  <p style={{ margin: '14px 0 0', fontSize: 12.5, color: 'var(--muted-2)', lineHeight: 1.6 }}>{t('Pour les services Windows installés, lance', 'For installed Windows services, run')} <strong style={{ color: 'var(--foreground)' }}>service/update-service.ps1</strong> {t('après la publication d’un nouveau build de l’agent sur le serveur.', 'after publishing a new agent build to the server.')}</p>
                </section>
              </>
            )}

            {tab === 'notifications' && (
              <>
                <section style={appCardStyle(28, '24px')}>
                  <div style={{ display: 'grid', gap: 16 }}>
                    <div style={{ padding: '16px 18px', borderRadius: 16, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-1)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--foreground)', marginBottom: 4 }}>{t('Notifications navigateur', 'Browser notifications')}</div>
                          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                            {t('Reçois une notification pour les nouveaux records de share, les mineurs qui tombent et les événements importants — même quand l’onglet est fermé.', 'Get notified about new share records, miners going down and important events — even when the tab is closed.')}
                          </div>
                          {!pushSupported && (
                            <div style={{ fontSize: 12, color: 'var(--warning)', marginTop: 6 }}>
                              {t('Non supporté par ce navigateur (HTTPS ou localhost requis).', 'Not supported by this browser (HTTPS or localhost required).')}
                            </div>
                          )}
                        </div>
                        <button
                          onClick={() => void togglePush()}
                          disabled={!pushSupported || pushBusy}
                          style={{
                            height: 36,
                            padding: '0 16px',
                            borderRadius: 12,
                            border: pushEnabled ? '1px solid rgba(74,222,128,0.3)' : '1px solid rgba(247,147,26,0.3)',
                            background: pushEnabled ? 'rgba(74,222,128,0.12)' : 'rgba(247,147,26,0.12)',
                            color: pushEnabled ? 'var(--success)' : 'var(--accent-strong)',
                            fontSize: 12.5,
                            fontWeight: 700,
                            cursor: pushSupported && !pushBusy ? 'pointer' : 'not-allowed',
                            opacity: pushSupported ? 1 : 0.5,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {pushBusy ? '...' : pushEnabled ? t('✓ Activées — désactiver', '✓ Enabled — disable') : t('Activer', 'Enable')}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              </>
            )}

            {tab === 'energy' && (
              <>
                <section style={appCardStyle(28, '24px')}>
                  <div style={{ display: 'grid', gap: 14 }}>
                    {/* Tarif d'électricité */}
                    <div style={{ padding: '16px 18px', borderRadius: 16, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-1)' }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--foreground)', marginBottom: 4 }}>
                        {t('Tarif de l’électricité', 'Electricity tariff')}
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 14 }}>
                        {t(
                          'Un mineur tourne 24 h/24 : ce qui compte n’est pas le prix affiché d’un poste horaire, mais la moyenne réellement payée sur l’année. C’est ce que calcule ce sélecteur.',
                          'A miner runs around the clock: what matters is not a headline rate but the average actually paid over a year. That is what this selector computes.',
                        )}
                      </div>

                      <label style={{ display: 'block', fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
                        {t('Fournisseur et offre', 'Supplier and offer')}
                      </label>
                      <select
                        value={tariffId}
                        onChange={(event) => { setTariffId(event.target.value); void saveTariff(event.target.value, tariffDiscount, customEurKwh); }}
                        style={{ ...inputStyle, cursor: 'pointer' }}
                      >
                        {TARIFFS.map((tariff) => (
                          <option key={tariff.id} value={tariff.id} style={{ background: 'var(--background-elevated)' }}>
                            {tariff.provider === '—' ? '' : `${tariff.provider} · `}{t(tariff.offer, tariff.offerEn)}
                          </option>
                        ))}
                      </select>

                      {selectedTariff && selectedTariff.id !== 'custom' && (
                        <div style={{ marginTop: 12 }}>
                          <label style={{ display: 'block', fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
                            {t('Remise fournisseur sur le kWh (%)', 'Supplier discount on the kWh (%)')}
                          </label>
                          <input
                            type="number" step="0.5" min="0" max="30"
                            value={tariffDiscount}
                            onChange={(event) => setTariffDiscount(event.target.value)}
                            onBlur={() => void saveTariff(tariffId, tariffDiscount, customEurKwh)}
                            style={{ ...inputStyle, maxWidth: 200 }}
                          />
                          <div style={{ fontSize: 12, color: 'var(--muted-2)', marginTop: 6 }}>
                            {t(
                              'Beaucoup d’offres de marché se vendent comme « tarif réglementé moins X % ». Laisse 0 si tu es au tarif réglementé.',
                              'Many market offers are sold as “regulated tariff minus X%”. Leave 0 if you are on the regulated tariff.',
                            )}
                          </div>
                        </div>
                      )}

                      {selectedTariff && selectedTariff.id === 'custom' && (
                        <div style={{ marginTop: 12 }}>
                          <label style={{ display: 'block', fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
                            {t('Prix moyen du kWh (€)', 'Average price per kWh (€)')}
                          </label>
                          <input
                            type="number" step="0.0001" min="0"
                            value={customEurKwh}
                            onChange={(event) => setCustomEurKwh(event.target.value)}
                            onBlur={() => void saveTariff(tariffId, tariffDiscount, customEurKwh)}
                            style={{ ...inputStyle, maxWidth: 200 }}
                          />
                        </div>
                      )}

                      {effectivePrice != null && (
                        <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border-1)' }}>
                          <div className="kicker-sm">{t('Prix moyen retenu', 'Effective price used')}</div>
                          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 4 }}>
                            <span className="num-hero" style={{ fontSize: 32 }}>€{effectivePrice.toFixed(4)}</span>
                            <span style={{ fontSize: 13, color: 'var(--muted)' }}>/ kWh</span>
                            {savingTariff && <span style={{ fontSize: 12, color: 'var(--muted-2)' }}>{t('enregistrement…', 'saving…')}</span>}
                          </div>
                        </div>
                      )}

                      {selectedTariff && selectedTariff.rates.length > 0 && (
                        <div style={{ marginTop: 14 }}>
                          <div className="kicker-sm" style={{ marginBottom: 8 }}>{t('Détail de la grille', 'Rate breakdown')}</div>
                          <div style={{ display: 'grid', gap: 4 }}>
                            {selectedTariff.rates.map((rate) => (
                              <div key={rate.labelEn} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 12.5 }}>
                                <span style={{ color: 'var(--muted)' }}>{t(rate.label, rate.labelEn)}</span>
                                <span style={{ color: 'var(--foreground)', fontFamily: 'var(--font-jb-mono), monospace' }}>
                                  €{rate.eurKwh.toFixed(4)}
                                  <span style={{ color: 'var(--muted-2)' }}> · {Math.round(rate.hoursPerYear).toLocaleString('fr-FR')} h/an</span>
                                </span>
                              </div>
                            ))}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--muted-2)', marginTop: 10 }}>
                            {t(selectedTariff.note, selectedTariff.noteEn)}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--muted-2)', marginTop: 8 }}>
                            {t('Grille TTC 6 kVA du tarif réglementé, en vigueur depuis le', 'Regulated tariff, 6 kVA incl. tax, in force since')} {TARIFF_GRID_DATE}.
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Rentabilité */}
                    <div style={{ padding: '16px 18px', borderRadius: 16, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-1)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--foreground)', marginBottom: 4 }}>{t('Estimations de rentabilité', 'Profitability estimates')}</div>
                          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                            {t('Affiche le revenu estimé (jour/mois) dans le bandeau et le tableau de bord. Masqué par défaut, car peu pertinent en solo mining. En solo, la carte « Brut / jour » est remplacée par « Meilleur diff ».', 'Shows estimated revenue (day/month) in the top bar and dashboard. Hidden by default, as it’s of little relevance for solo mining. In solo, the “Gross / day” card is replaced by “Best diff”.')}
                          </div>
                        </div>
                        <button
                          onClick={() => void toggleProfitability()}
                          disabled={savingProfit}
                          style={{
                            height: 36,
                            padding: '0 16px',
                            borderRadius: 12,
                            border: showProfitability ? '1px solid rgba(74,222,128,0.3)' : '1px solid var(--border-1)',
                            background: showProfitability ? 'rgba(74,222,128,0.12)' : 'rgba(255,255,255,0.03)',
                            color: showProfitability ? 'var(--success)' : 'var(--muted)',
                            fontSize: 12.5,
                            fontWeight: 700,
                            cursor: savingProfit ? 'not-allowed' : 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {savingProfit ? '...' : showProfitability ? t('✓ Affichées — masquer', '✓ Shown — hide') : t('Afficher', 'Show')}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              </>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
