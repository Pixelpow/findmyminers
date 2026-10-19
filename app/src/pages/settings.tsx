import { useState, useEffect } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import Link from 'next/link';
import { Download, Upload, Wallet, Plus, Trash2, Settings2, Bot, ShieldAlert, Zap, Bell, Languages, Info, TrendingUp, MessageSquare, Send, Thermometer, Palette, Check } from 'lucide-react';
import { useToast } from '@/components/ToastProvider';
import { useLang } from '@/lib/i18n';
import { TARIFFS, findTariff, effectiveEurKwh, TARIFF_GRID_DATE } from '@/lib/energy-tariffs';
import { notifyConfigChanged } from '@/lib/use-smart-polling';
import PageTabs from '@/components/PageTabs';
import { THEMES, useTheme } from '@/lib/theme';
import { SettingSection, Switch, SaveBar, Hint } from '@/components/ui';
import { TEMP_CRIT_C } from '@/lib/temperature';

/** Canaux et seuils d'alerte tels qu'édités dans l'onglet Notifications. */
type AlertsForm = {
  webhookUrl: string;
  telegramBotToken: string;
  telegramChatId: string;
  thermalThresholdC: number;
  /** En pourcentage de la moyenne (70 = alerte sous 70 %). Stocké en ratio côté serveur. */
  hashrateDropPct: number;
  reportHourLocal: number;
};

const DEFAULT_ALERTS: AlertsForm = {
  webhookUrl: '', telegramBotToken: '', telegramChatId: '',
  thermalThresholdC: 75, hashrateDropPct: 70, reportHourLocal: 9,
};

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
  const { theme, setTheme } = useTheme();
  const [tab, setTab] = useState<SettingsTab>('general');
  const [orgName, setOrgName] = useState('MiningFarm');
  const [savedOrgName, setSavedOrgName] = useState('MiningFarm');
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
  // La veille des jours rouges est-elle active ? (null : pas encore lu)
  const [tempoRedIdle, setTempoRedIdle] = useState<boolean | null>(null);
  const [tariffDiscount, setTariffDiscount] = useState('0');
  const [customEurKwh, setCustomEurKwh] = useState('0.25');
  const [savingTariff, setSavingTariff] = useState(false);
  const [savingProfit, setSavingProfit] = useState(false);
  const [alertsForm, setAlertsForm] = useState<AlertsForm>(DEFAULT_ALERTS);
  const [savedAlerts, setSavedAlerts] = useState<AlertsForm>(DEFAULT_ALERTS);
  // Langue des messages envoyes par le serveur ; sans choix enregistre, l'anglais.
  const [savedAlertLang, setSavedAlertLang] = useState<'fr' | 'en' | null | undefined>(undefined);
  const [fixingAlertLang, setFixingAlertLang] = useState(false);
  const [testingAlerts, setTestingAlerts] = useState(false);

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
        setSavedAlertLang(config.alerts?.language === 'fr' || config.alerts?.language === 'en' ? config.alerts.language : null);
        if (config.alerts) {
          const loadedAlerts: AlertsForm = {
            webhookUrl: config.alerts.webhookUrl || '',
            telegramBotToken: config.alerts.telegramBotToken || '',
            telegramChatId: config.alerts.telegramChatId || '',
            thermalThresholdC: Number(config.alerts.thermalThresholdC) || 75,
            hashrateDropPct: Math.round((Number(config.alerts.hashrateDropRatio) || 0.7) * 100),
            reportHourLocal: Number.isFinite(Number(config.alerts.reportHourLocal)) ? Number(config.alerts.reportHourLocal) : 9,
          };
          setAlertsForm(loadedAlerts);
          setSavedAlerts(loadedAlerts);
        }
        const tempo = config.minerPower?.tempo;
        setTempoRedIdle(Boolean(tempo?.enabled && (!tempo.colours?.length || tempo.colours.includes('rouge'))));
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

  const orgDirty = orgName !== savedOrgName;
  const alertsDirty = JSON.stringify(alertsForm) !== JSON.stringify(savedAlerts);

  /** Un seul enregistrement pour la page : nom de la ferme et alertes. */
  const saveAll = async () => {
    setSavingGeneral(true);
    try {
      const body: Record<string, unknown> = {};
      if (orgDirty) body.orgName = orgName;
      if (alertsDirty) {
        body.alerts = {
          webhookUrl: alertsForm.webhookUrl.trim(),
          telegramBotToken: alertsForm.telegramBotToken.trim(),
          telegramChatId: alertsForm.telegramChatId.trim(),
          thermalThresholdC: alertsForm.thermalThresholdC,
          hashrateDropRatio: alertsForm.hashrateDropPct / 100,
          reportHourLocal: alertsForm.reportHourLocal,
          // Les messages Discord, Telegram et push suivent la langue de l'interface.
          language: lang,
        };
      }
      const res = await fetch('/api/miner/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error('save failed');
      setSavedOrgName(orgName);
      setSavedAlerts(alertsForm);
      if (alertsDirty) setSavedAlertLang(lang);
      toast('success', t('Réglages enregistrés', 'Settings saved'));
    } catch {
      toast('error', t('Échec de l’enregistrement', 'Save failed'));
    } finally {
      setSavingGeneral(false);
    }
  };

  /**
   * Les messages Discord, Telegram et push suivent la langue enregistree avec
   * les alertes, pas celle du navigateur : sans enregistrement, ils partaient
   * en anglais. Un clic l'aligne sur l'interface, sans toucher au reste.
   */
  const alignAlertLanguage = async () => {
    setFixingAlertLang(true);
    try {
      const res = await fetch('/api/miner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alerts: { language: lang } }),
      });
      if (!res.ok) throw new Error('save failed');
      setSavedAlertLang(lang);
      toast('success', t('Les alertes partiront désormais en français.', 'Alerts will now be sent in English.'));
    } catch {
      toast('error', t('Échec de l’enregistrement', 'Save failed'));
    } finally {
      setFixingAlertLang(false);
    }
  };
  const alertLangMismatch = savedAlertLang !== undefined && (savedAlertLang ?? 'en') !== lang;

  /** Envoie un message sur les canaux saisis, enregistrés ou non. */
  const testNotifications = async () => {
    setTestingAlerts(true);
    try {
      const res = await fetch('/api/alerts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: alertsForm.webhookUrl,
          telegramBotToken: alertsForm.telegramBotToken,
          telegramChatId: alertsForm.telegramChatId,
          language: lang,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const channels: Array<[string, { ok: boolean; error?: string } | undefined]> = [
        ['Discord / Slack', json.webhook],
        ['Telegram', json.telegram],
      ];
      // Codes réseau et réponses des services, dits en clair.
      const explain = (error = '') => {
        if (error === 'ENOTFOUND' || error === 'EAI_AGAIN') return t('adresse introuvable, vérifie l’URL', 'address not found, check the URL');
        if (error === 'ECONNREFUSED') return t('connexion refusée', 'connection refused');
        if (error === 'timeout') return t('pas de réponse', 'no answer');
        if (/HTTP 40[134]|Unauthorized|Not Found/i.test(error)) return t('refusé : l’adresse ou le jeton est incorrect', 'refused: the address or token is wrong');
        if (/chat not found/i.test(error)) return t('conversation introuvable : écris d’abord un message à ton bot', 'chat not found: send your bot a message first');
        return error;
      };
      for (const [name, outcome] of channels) {
        if (!outcome) continue;
        if (outcome.ok) toast('success', t(`${name} : message de test envoyé`, `${name}: test message sent`));
        else toast('error', `${name} : ${explain(outcome.error)}`);
      }
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Test impossible', 'Test failed'));
    } finally {
      setTestingAlerts(false);
    }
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
    general: t('Le nom de ta ferme, l’apparence, la langue, la sauvegarde de ta configuration.', 'Your farm name, appearance, language, and a backup of your configuration.'),
    energy: t('Le prix de ton électricité, pour calculer ce que coûte vraiment ta flotte.', 'Your electricity price, to work out what your fleet really costs.'),
    notifications: t('Être prévenu quand un mineur tombe, chauffe ou bat un record : sur cet appareil, et sur Discord ou Telegram.', 'Get told when a miner goes down, overheats or sets a record: on this device, and on Discord or Telegram.'),
    wallets: t('Les adresses Bitcoin dont tu veux suivre le solde. Lecture seule : aucune clé privée n’est demandée.', 'Bitcoin addresses whose balance you want to follow. Read-only: no private key is ever asked for.'),
    agent: t('Un petit programme à installer sur un autre réseau, pour surveiller des mineurs que ce serveur ne peut pas joindre. Inutile si tous tes mineurs sont sur le même réseau.', 'A small program to install on another network, to watch miners this server can’t reach. Not needed if all your miners are on the same network.'),
  };

  const pillButton = (on: boolean) =>
    `focus-ring h-9 px-4 rounded-md text-[12.5px] font-semibold border whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
      on ? 'bg-emerald-400/10 border-emerald-400/30 text-emerald-400' : 'bg-btc-500/10 border-btc-500/30 text-btc-400 hover:bg-btc-500/20'
    }`;

  const infoRow = (label: string, value: React.ReactNode) => (
    <div key={label} className="flex items-center justify-between gap-3 px-4 py-3 rounded-md bg-white/[0.02] border border-white/[0.07]">
      <span className="text-[13px] text-slate-400">{label}</span>
      <span className="text-[13px] text-slate-100 font-semibold text-right break-all">{value || '—'}</span>
    </div>
  );

  return (
    <>
      <Head><title>{t('Paramètres', 'Settings')} · FindMyMiners</title></Head>
      {/* grid-cols-1 = minmax(0, 1fr) : sans lui, la colonne implicite prenait la
          largeur de la barre d'onglets et tout le contenu debordait sur mobile. */}
      <div className="grid grid-cols-1 gap-5 max-w-4xl pb-24">
        <PageTabs tabs={tabMeta} active={tab} onChange={switchTab} layoutId="settings-tabs" />
        <p key={tab} className="page-intro -mt-1 fade-in">{tabIntro[tab]}</p>

        {tab === 'general' && (
          <div className="grid grid-cols-1 gap-4 stagger">
            <SettingSection
              icon={Settings2}
              title={t('Nom de la ferme', 'Farm name')}
              description={t('Affiché en haut de chaque page et dans les notifications.', 'Shown at the top of every page and in notifications.')}
            >
              <input
                value={orgName}
                onChange={(event) => setOrgName(event.target.value)}
                aria-label={t('Nom de la ferme', 'Farm name')}
                className="ui-input w-full max-w-md"
              />
            </SettingSection>

            <SettingSection
              icon={Palette}
              title={t('Apparence', 'Appearance')}
              description={t('Le thème de l’interface, sur cet appareil. Change immédiatement, sans enregistrer.', 'The interface theme, on this device. Applies instantly, no need to save.')}
            >
              <div className="theme-options" role="radiogroup" aria-label={t('Thème', 'Theme')}>
                {THEMES.map((option) => {
                  const [bg, panel, ink, accent] = option.swatches;
                  const active = theme === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setTheme(option.id)}
                      className={`theme-option focus-ring ${active ? 'is-active' : ''}`}
                    >
                      <span className="theme-option-preview" aria-hidden="true">
                        <span style={{ background: bg }} />
                        <span style={{ background: panel }}>
                          <i style={{ background: ink, width: '70%' }} />
                          <i style={{ background: accent, width: '45%' }} />
                          <i style={{ background: ink, width: '55%', opacity: 0.4 }} />
                        </span>
                      </span>
                      <span className="theme-option-name">
                        {option.label}
                        {active && <Check className="w-4 h-4 text-btc-500" />}
                      </span>
                      <span className="theme-option-desc">{t(option.desc, option.descEn)}</span>
                    </button>
                  );
                })}
              </div>
            </SettingSection>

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

            <SettingSection
              icon={Download}
              title={t('Sauvegarde de la configuration', 'Configuration backup')}
              description={t(
                'Mineurs, pools, tarif, alertes et créneaux dans un seul fichier, à garder au chaud ou à restaurer sur une autre machine. L’état de veille en cours n’y est pas : le restaurer arrêterait des mineurs qui tournent.',
                'Miners, pools, tariff, alerts and windows in a single file, to keep safe or restore on another machine. The current idle state is left out: restoring it would stop running miners.',
              )}
            >
              <div className="flex gap-2 flex-wrap">
                <button type="button" onClick={exportConfig} className="btn-primary focus-ring">
                  <Download className="w-4 h-4" /> {t('Télécharger la sauvegarde', 'Download backup')}
                </button>
                <label className={`btn-secondary focus-ring ${restoring ? 'opacity-50 pointer-events-none' : ''}`}>
                  <Upload className="w-4 h-4" />
                  {restoring ? t('Restauration…', 'Restoring…') : t('Restaurer un fichier', 'Restore a file')}
                  <input
                    type="file"
                    accept="application/json,.json"
                    disabled={restoring}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) void importConfig(file);
                    }}
                    className="hidden"
                  />
                </label>
              </div>
            </SettingSection>

            <SettingSection
              icon={Info}
              title={t('Version', 'Version')}
              description={t('La version de FindMyMiners installée sur ce serveur.', 'The FindMyMiners version installed on this server.')}
              aside={<span className="font-mono text-[13px] text-slate-100">{appVersion ? `v${appVersion}` : '—'}</span>}
            />

            <SettingSection
              icon={ShieldAlert}
              tone="danger"
              title={t('Tout réinitialiser', 'Reset everything')}
              description={t('Retire tous les mineurs et remet la configuration à zéro. Impossible à annuler : télécharge une sauvegarde avant.', 'Removes every miner and resets the configuration. Cannot be undone: download a backup first.')}
            >
              {!deleteConfirm ? (
                <button type="button" className="btn-secondary focus-ring !text-rose-300 !border-rose-400/30 !bg-rose-400/[0.06]" onClick={() => setDeleteConfirm(true)}>
                  {t('Tout réinitialiser…', 'Reset everything…')}
                </button>
              ) : (
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-[13px] text-rose-300">{t('Sûr ? Les mineurs seront retirés.', 'Sure? The miners will be removed.')}</span>
                  <button type="button" className="btn-secondary focus-ring !text-rose-200 !border-rose-400/40 !bg-rose-400/[0.12]" onClick={deleteOrg}>
                    {t('Oui, tout réinitialiser', 'Yes, reset everything')}
                  </button>
                  <button type="button" className="btn-secondary focus-ring" onClick={() => setDeleteConfirm(false)}>{t('Annuler', 'Cancel')}</button>
                </div>
              )}
            </SettingSection>
          </div>
        )}

        {tab === 'energy' && (
          <div className="grid grid-cols-1 gap-4 stagger">
            <SettingSection
              icon={Zap}
              title={t('Tarif de l’électricité', 'Electricity tariff')}
              description={t(
                'Un mineur tourne 24 h/24 : ce qui compte, c’est la moyenne réellement payée sur l’année, pas le prix d’une heure creuse. Choisis ton offre, le calcul est fait pour toi. Enregistré automatiquement.',
                'A miner runs around the clock: what matters is the average actually paid over a year, not an off-peak rate. Pick your offer and the maths is done for you. Saved automatically.',
              )}
            >
              <div className="grid gap-4">
                <label className="grid gap-1.5">
                  <span className="text-[12.5px] text-slate-400">{t('Fournisseur et offre', 'Supplier and offer')}</span>
                  <select
                    value={tariffId}
                    onChange={(event) => { setTariffId(event.target.value); void saveTariff(event.target.value, tariffDiscount, customEurKwh); }}
                    className="ui-input w-full max-w-md cursor-pointer"
                  >
                    {TARIFFS.map((tariff) => (
                      <option key={tariff.id} value={tariff.id} style={{ background: 'var(--background-elevated)' }}>
                        {tariff.provider === '—' ? '' : `${tariff.provider} · `}{t(tariff.offer, tariff.offerEn)}
                      </option>
                    ))}
                  </select>
                </label>

                {/* Ce tarif suppose l'arret les jours rouges : le prix moyen
                    ci-dessous n'est vrai que si la veille Tempo est active. */}
                {tariffId === 'edf-tempo-pause-rouge' && tempoRedIdle === false && (
                  <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200">
                    <span className="flex-1 min-w-[14rem]">
                      {t(
                        'Ce tarif suppose que la flotte s’arrête les jours rouges, mais la veille Tempo n’est pas activée : de novembre à mars, elle minerait au prix rouge (jusqu’à €0.73/kWh).',
                        'This tariff assumes the fleet stops on red days, but Tempo idle is not on: from November to March it would mine at the red price (up to €0.73/kWh).',
                      )}
                    </span>
                    <Link href="/automation" className="focus-ring px-3 py-1.5 rounded border border-amber-500/40 text-amber-200 hover:bg-amber-500/10 transition-colors">
                      {t('L’activer dans Automatisation', 'Turn it on in Automation')} →
                    </Link>
                  </div>
                )}

                {selectedTariff && selectedTariff.id !== 'custom' && (
                  <label className="grid gap-1.5">
                    <span className="text-[12.5px] text-slate-400">{t('Remise fournisseur sur le kWh (%)', 'Supplier discount on the kWh (%)')}</span>
                    <input
                      type="number" step="0.5" min="0" max="30"
                      value={tariffDiscount}
                      onChange={(event) => setTariffDiscount(event.target.value)}
                      onBlur={() => void saveTariff(tariffId, tariffDiscount, customEurKwh)}
                      className="ui-input w-32"
                    />
                    <span className="text-[12px] text-slate-500">
                      {t('Beaucoup d’offres se vendent « tarif réglementé moins X % ». Laisse 0 si tu es au tarif réglementé.', 'Many offers are sold as “regulated tariff minus X%”. Leave 0 if you are on the regulated tariff.')}
                    </span>
                  </label>
                )}

                {selectedTariff && selectedTariff.id === 'custom' && (
                  <label className="grid gap-1.5">
                    <span className="text-[12.5px] text-slate-400">{t('Prix moyen du kWh (€)', 'Average price per kWh (€)')}</span>
                    <input
                      type="number" step="0.0001" min="0"
                      value={customEurKwh}
                      onChange={(event) => setCustomEurKwh(event.target.value)}
                      onBlur={() => void saveTariff(tariffId, tariffDiscount, customEurKwh)}
                      className="ui-input w-40"
                    />
                  </label>
                )}

                {effectivePrice != null && (
                  <div className="pt-4 border-t border-white/[0.07]">
                    <div className="kicker-sm">{t('Prix moyen retenu', 'Effective price used')}</div>
                    <div className="flex items-baseline gap-2.5 mt-1">
                      <span className="num-hero" style={{ fontSize: 32 }}>€{effectivePrice.toFixed(4)}</span>
                      <span className="text-[13px] text-slate-400">/ kWh</span>
                      {savingTariff && <span className="text-[12px] text-slate-500">{t('enregistrement…', 'saving…')}</span>}
                    </div>
                  </div>
                )}

                {selectedTariff && selectedTariff.rates.length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-[12.5px] text-slate-400 hover:text-slate-200 transition-colors">
                      {t('Voir le détail de la grille', 'Show the rate breakdown')}
                    </summary>
                    <div className="grid gap-1 mt-3">
                      {selectedTariff.rates.map((rate) => (
                        <div key={rate.labelEn} className="flex justify-between gap-3 text-[12.5px]">
                          <span className="text-slate-400">{t(rate.label, rate.labelEn)}</span>
                          <span className="font-mono text-slate-200">
                            €{rate.eurKwh.toFixed(4)}
                            <span className="text-slate-500"> · {Math.round(rate.hoursPerYear).toLocaleString('fr-FR')} h/{t('an', 'yr')}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="text-[12px] text-slate-500 mt-2.5">{t(selectedTariff.note, selectedTariff.noteEn)}</div>
                    <div className="text-[11.5px] text-slate-500 mt-2">
                      {t('Grille TTC 6 kVA du tarif réglementé, en vigueur depuis le', 'Regulated tariff, 6 kVA incl. tax, in force since')} {TARIFF_GRID_DATE}.
                    </div>
                  </details>
                )}
              </div>
            </SettingSection>

            <SettingSection
              icon={TrendingUp}
              title={t('Estimations de gains', 'Earnings estimates')}
              description={t(
                'Affiche un revenu estimé par jour et par mois. Masqué par défaut : en solo, on trouve un bloc entier ou rien, et une moyenne ne reflète pas ça. Le tableau de bord met plutôt en avant ton meilleur diff.',
                'Shows an estimated revenue per day and per month. Hidden by default: in solo you find a whole block or nothing, and an average doesn’t reflect that. The dashboard highlights your best diff instead.',
              )}
              aside={<Switch checked={showProfitability} onChange={() => void toggleProfitability()} disabled={savingProfit} label={t('Estimations de gains', 'Earnings estimates')} />}
            />
          </div>
        )}

        {tab === 'notifications' && (
          <div className="grid grid-cols-1 gap-4 stagger">
            <SettingSection
              icon={Bell}
              title={t('Notifications sur cet appareil', 'Notifications on this device')}
              description={
                <>
                  {t('Un mineur qui tombe, un nouveau record de share, un événement important : tu es prévenu même quand l’onglet est fermé. À activer sur chaque appareil (ordinateur, téléphone).', 'A miner going down, a new share record, an important event: you get told even when the tab is closed. Turn it on for each device (computer, phone).')}
                  {!pushSupported && (
                    <span className="block mt-1.5 text-amber-400">
                      {t('Ce navigateur ne le permet pas ici : il faut une adresse en HTTPS ou localhost.', 'This browser can’t do it here: it needs an HTTPS or localhost address.')}
                    </span>
                  )}
                </>
              }
              aside={
                <button type="button" onClick={() => void togglePush()} disabled={!pushSupported || pushBusy} className={pillButton(pushEnabled)}>
                  {pushBusy ? '…' : pushEnabled ? t('Activées ✓', 'Enabled ✓') : t('Activer', 'Enable')}
                </button>
              }
            />

            <SettingSection
              icon={MessageSquare}
              title={t('Discord, Slack ou Telegram', 'Discord, Slack or Telegram')}
              description={t(
                'Les alertes arrivent aussi dans ta messagerie, envoyées par le serveur : ça marche même si aucun navigateur n’est ouvert. Remplis un canal ou les deux, puis envoie un test.',
                'Alerts also land in your chat app, sent by the server: it works even with no browser open. Fill in one channel or both, then send a test.',
              )}
            >
              <div className="grid gap-4">
                {alertLangMismatch && (
                  <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200">
                    <span className="flex-1 min-w-[14rem]">
                      {t('Tes alertes (Discord, Telegram, notifications) partent encore en anglais.', 'Your alerts (Discord, Telegram, notifications) are still sent in French.')}
                    </span>
                    <button
                      type="button"
                      onClick={() => void alignAlertLanguage()}
                      disabled={fixingAlertLang}
                      className="focus-ring px-3 py-1.5 rounded border border-amber-500/40 text-amber-200 hover:bg-amber-500/10 transition-colors disabled:opacity-50"
                    >
                      {fixingAlertLang ? '…' : t('Les envoyer en français', 'Send them in English')}
                    </button>
                  </div>
                )}
                <label className="grid gap-1.5">
                  <span className="text-[12.5px] text-slate-400">
                    {t('Webhook Discord ou Slack', 'Discord or Slack webhook')}
                    <Hint>{t('Discord : Paramètres du salon › Intégrations › Webhooks › Nouveau webhook › Copier l’URL. Slack : une app « Incoming Webhooks ».', 'Discord: Channel settings › Integrations › Webhooks › New webhook › Copy URL. Slack: an “Incoming Webhooks” app.')}</Hint>
                  </span>
                  <input
                    value={alertsForm.webhookUrl}
                    onChange={(e) => setAlertsForm((f) => ({ ...f, webhookUrl: e.target.value }))}
                    placeholder="https://discord.com/api/webhooks/…"
                    className="ui-input w-full font-mono text-[12.5px]"
                    autoComplete="off"
                  />
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="grid gap-1.5">
                    <span className="text-[12.5px] text-slate-400">
                      {t('Jeton du bot Telegram', 'Telegram bot token')}
                      <Hint>{t('Écris à @BotFather sur Telegram, commande /newbot : il te donne ce jeton. Écris ensuite un message à ton bot.', 'Message @BotFather on Telegram, command /newbot: it gives you this token. Then send your bot a message.')}</Hint>
                    </span>
                    <input
                      type="password"
                      value={alertsForm.telegramBotToken}
                      onChange={(e) => setAlertsForm((f) => ({ ...f, telegramBotToken: e.target.value }))}
                      placeholder="123456789:AA…"
                      className="ui-input w-full font-mono text-[12.5px]"
                      autoComplete="off"
                    />
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-[12.5px] text-slate-400">
                      {t('Identifiant de la conversation', 'Chat ID')}
                      <Hint>{t('Écris à @userinfobot sur Telegram : il te répond ton identifiant (un nombre).', 'Message @userinfobot on Telegram: it replies with your ID (a number).')}</Hint>
                    </span>
                    <input
                      value={alertsForm.telegramChatId}
                      onChange={(e) => setAlertsForm((f) => ({ ...f, telegramChatId: e.target.value }))}
                      placeholder="123456789"
                      className="ui-input w-full font-mono text-[12.5px]"
                      autoComplete="off"
                    />
                  </label>
                </div>
                <div>
                  <button
                    type="button"
                    className="btn-secondary focus-ring"
                    onClick={() => void testNotifications()}
                    disabled={testingAlerts || (!alertsForm.webhookUrl.trim() && !(alertsForm.telegramBotToken.trim() && alertsForm.telegramChatId.trim()))}
                  >
                    <Send className="w-4 h-4" />
                    {testingAlerts ? t('Envoi…', 'Sending…') : t('Envoyer un test', 'Send a test')}
                  </button>
                </div>
              </div>
            </SettingSection>

            <SettingSection
              icon={Thermometer}
              title={t('Quand prévenir', 'When to alert')}
              description={t('Les seuils qui déclenchent une alerte, pour toute la flotte.', 'The thresholds that trigger an alert, for the whole fleet.')}
            >
              <div className="grid gap-5">
                <label className="grid gap-2">
                  <span className="flex items-center justify-between gap-3 text-[13px] text-slate-300">
                    {t('Température trop haute', 'Temperature too high')}
                    <span className="font-mono text-btc-400">{alertsForm.thermalThresholdC} °C</span>
                  </span>
                  <input
                    type="range" min={60} max={105} step={1}
                    value={alertsForm.thermalThresholdC}
                    onChange={(e) => setAlertsForm((f) => ({ ...f, thermalThresholdC: Number(e.target.value) }))}
                    className="ui-range"
                  />
                  <span className="text-[12px] text-slate-500">{t('Les puces d’un ASIC supportent en général jusqu’à 85–90 °C ; un Bitaxe préfère rester sous 70 °C.', 'ASIC chips usually handle up to 85–90 °C; a Bitaxe prefers to stay under 70 °C.')}</span>
                </label>
                {alertsForm.thermalThresholdC > TEMP_CRIT_C && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-[12.5px] text-amber-200">
                    <span className="flex-1 min-w-[14rem]">
                      {t(
                        `À ${alertsForm.thermalThresholdC} °C, l’alerte arrive tard : l’application juge une puce critique dès ${TEMP_CRIT_C} °C, et son garde-fou d’overclock ramène les Bitaxe et NerdQAxe sous ce seuil.`,
                        `At ${alertsForm.thermalThresholdC} °C the alert comes late: the app treats a chip as critical from ${TEMP_CRIT_C} °C, and its overclock guard brings Bitaxe and NerdQAxe back under it.`,
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAlertsForm((f) => ({ ...f, thermalThresholdC: TEMP_CRIT_C }))}
                      className="focus-ring shrink-0 rounded-md border border-amber-400/40 bg-amber-400/10 px-2.5 py-1 text-[12px] font-semibold text-amber-100 hover:bg-amber-400/20"
                    >
                      {t(`Passer le seuil à ${TEMP_CRIT_C} °C`, `Set the threshold to ${TEMP_CRIT_C} °C`)}
                    </button>
                  </div>
                )}
                <label className="grid gap-2">
                  <span className="flex items-center justify-between gap-3 text-[13px] text-slate-300">
                    {t('Chute de hashrate', 'Hashrate drop')}
                    <span className="font-mono text-btc-400">{t(`sous ${alertsForm.hashrateDropPct} %`, `below ${alertsForm.hashrateDropPct}%`)}</span>
                  </span>
                  <input
                    type="range" min={30} max={95} step={5}
                    value={alertsForm.hashrateDropPct}
                    onChange={(e) => setAlertsForm((f) => ({ ...f, hashrateDropPct: Number(e.target.value) }))}
                    className="ui-range"
                  />
                  <span className="text-[12px] text-slate-500">{t('Alerte quand un mineur tombe sous ce pourcentage de sa moyenne récente.', 'Alert when a miner falls below this share of its recent average.')}</span>
                </label>
                <label className="flex items-center justify-between gap-3 text-[13px] text-slate-300">
                  <span>
                    {t('Rapport quotidien à', 'Daily report at')}
                    <span className="block text-[12px] text-slate-500">{t('Un résumé de la veille, chaque jour, sur Discord ou Telegram.', 'A summary of the day before, every day, on Discord or Telegram.')}</span>
                  </span>
                  <select
                    value={alertsForm.reportHourLocal}
                    onChange={(e) => setAlertsForm((f) => ({ ...f, reportHourLocal: Number(e.target.value) }))}
                    className="ui-input w-24 cursor-pointer"
                  >
                    {Array.from({ length: 24 }, (_, hour) => (
                      <option key={hour} value={hour} style={{ background: 'var(--background-elevated)' }}>{String(hour).padStart(2, '0')} h</option>
                    ))}
                  </select>
                </label>
              </div>
            </SettingSection>
          </div>
        )}

        {tab === 'wallets' && (
          <div className="grid grid-cols-1 gap-4 stagger">
          <SettingSection
            icon={Wallet}
            title={t('Adresses suivies', 'Tracked addresses')}
            description={t('Colle une adresse Bitcoin (bc1…, 3… ou 1…) : son solde s’affiche ici. Si tu trouves un bloc, c’est là que tu le verras arriver.', 'Paste a Bitcoin address (bc1…, 3… or 1…): its balance shows up here. If you find a block, this is where you’ll see it land.')}
          >
            <form
              className="flex gap-2 mb-4 flex-wrap"
              onSubmit={(event) => { event.preventDefault(); void addWallet(); }}
            >
              <input
                value={walletAddress}
                onChange={(event) => setWalletAddress(event.target.value)}
                placeholder="bc1q…"
                aria-label={t('Adresse Bitcoin', 'Bitcoin address')}
                className="ui-input flex-1 min-w-[240px] font-mono"
              />
              <button type="submit" className="btn-primary focus-ring" disabled={!walletAddress.trim()}>
                <Plus className="w-4 h-4" /> {t('Ajouter', 'Add')}
              </button>
            </form>
            <div className="grid grid-cols-1 gap-2">
              {wallets.length === 0 ? (
                <div className="text-[13px] text-slate-500">{t('Aucune adresse suivie pour l’instant.', 'No address tracked yet.')}</div>
              ) : wallets.map((wallet) => (
                <div key={wallet.address} className="flex items-center justify-between gap-3 px-4 py-3 rounded-md bg-white/[0.02] border border-white/[0.07]">
                  <div className="min-w-0">
                    <div className="text-[13px] text-slate-100 font-mono truncate">{wallet.address}</div>
                    <div className={`text-[12.5px] ${wallet.error ? 'text-rose-400' : 'text-slate-400'}`}>{wallet.error || `${wallet.balanceBtc.toFixed(8)} BTC`}</div>
                  </div>
                  <button
                    type="button"
                    className="focus-ring shrink-0 p-2.5 text-slate-500 hover:text-rose-400 transition-colors"
                    onClick={() => void removeWallet(wallet.address)}
                    aria-label={t('Retirer cette adresse', 'Remove this address')}
                    title={t('Retirer cette adresse', 'Remove this address')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </SettingSection>
          </div>
        )}

        {tab === 'agent' && (
          <div className="grid grid-cols-1 gap-4 stagger">
            <SettingSection
              icon={Bot}
              title={t('État de l’agent', 'Agent status')}
              description={t('Le dernier signal reçu de ton agent. Il est considéré hors ligne après deux minutes de silence.', 'The last signal received from your agent. It counts as offline after two minutes of silence.')}
              aside={agentData && (
                <span className={`inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-[12px] font-semibold border ${
                  agentData.online ? 'bg-emerald-400/10 border-emerald-400/25 text-emerald-400' : 'bg-rose-400/10 border-rose-400/25 text-rose-400'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${agentData.online ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                  {agentData.online ? t('En ligne', 'Online') : t('Hors ligne', 'Offline')}
                </span>
              )}
            >
              {agentData ? (
                <div className="grid grid-cols-1 gap-2">
                  {infoRow(t('Nom de la machine', 'Hostname'), agentData.hostname)}
                  {infoRow(t('Version', 'Version'), agentData.version)}
                  {infoRow(t('Dernière version dispo', 'Latest available'), agentData.latestVersion || agentVersion || '—')}
                  {infoRow(t('Système', 'Platform'), agentData.platform)}
                  {infoRow(t('IP locale', 'Local IP'), agentData.localIp)}
                  {infoRow(t('IP publique', 'Public IP'), agentData.publicIp)}
                  {infoRow(t('Dernier signal', 'Last seen'), agentData.lastSeen ? new Date(agentData.lastSeen).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US') : '—')}
                  {agentData.updateAvailable && (
                    <div className="px-4 py-3 rounded-md bg-btc-500/[0.08] border border-btc-500/20 text-btc-400 text-[13px] font-semibold">
                      {t(`Mise à jour disponible : v${agentData.latestVersion || agentVersion}. Télécharge-la ci-dessous puis relance le service.`, `Update available: v${agentData.latestVersion || agentVersion}. Download it below, then restart the service.`)}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[13px] text-slate-500">{t('Aucun agent connecté. Tant que tous tes mineurs sont sur le réseau de ce serveur, tu n’en as pas besoin.', 'No agent connected. As long as all your miners are on this server’s network, you don’t need one.')}</div>
              )}
            </SettingSection>

            <SettingSection
              icon={Download}
              title={t('Télécharger l’agent', 'Download the agent')}
              description={t('Utile seulement pour des mineurs CGMiner ou sur un autre réseau. Les Bitaxe et autres AxeOS du même réseau sont trouvés directement.', 'Only useful for CGMiner devices or miners on another network. Bitaxe and other AxeOS miners on the same network are found directly.')}
            >
              {agentVersion && <p className="text-[12.5px] text-slate-400 mb-3">{t('Dernière version', 'Latest version')} : <strong className="text-slate-100">v{agentVersion}</strong></p>}
              <div className="flex gap-2 flex-wrap">
                {[
                  ['win-x64', 'Windows (x64)'],
                  ['linux-x64', 'Linux (x64)'],
                  ['linux-arm64', 'Linux (ARM64)'],
                ].map(([platformKey, label]) => {
                  const platform = agentPlatforms[platformKey];
                  if (!platform?.available) {
                    return <span key={platformKey} className="btn-secondary opacity-50 cursor-default" title={t('Pas encore publié sur ce serveur', 'Not published on this server yet')}>{label}</span>;
                  }
                  return <a key={platformKey} href={platform.downloadUrl} className="btn-secondary focus-ring"><Download className="w-4 h-4" />{label}</a>;
                })}
              </div>
              <p className="mt-3 text-[12.5px] text-slate-500 leading-relaxed">
                {t('Service Windows déjà installé ? Lance', 'Windows service already installed? Run')} <code className="text-slate-300">service/update-service.ps1</code> {t('après avoir publié un nouvel agent sur le serveur.', 'after publishing a new agent build to the server.')}
              </p>
            </SettingSection>
          </div>
        )}
      </div>

      <SaveBar
        dirty={orgDirty || alertsDirty}
        saving={savingGeneral}
        onSave={() => void saveAll()}
        onReset={() => { setOrgName(savedOrgName); setAlertsForm(savedAlerts); }}
      />
    </>
  );
}
