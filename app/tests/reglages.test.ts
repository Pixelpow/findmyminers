/**
 * Tests des reglages : la partie du code qui peut abimer du materiel.
 * Lancer avec `npm test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectMinerModel, isUnknownHammer, tuningUnsupportedReason } from '@/lib/miner-models';
import { detectChipFamily, implausibleSettings, resolveProfile, CHIP_MAX_VOLTAGE, CHIP_MIN_VOLTAGE, CHIP_FREQ_RANGE, TIER_ORDER } from '@/lib/overclock';
import { MINER_MODELS } from '@/lib/miner-models';
import { distinctNames } from '@/lib/miner-names';
import { catalogEntryFor, detectCoin } from '@/lib/coins';
import { buildFleetRecommendations, getEfficiencyWatchlist, isMeantToMine } from '@/lib/advisor';
import { compareVersions, normaliseVersion } from '@/lib/version';
import { base32Decode, base32Encode, totpCode, totpStep, verifyTotp } from '@/lib/totp';
import {
  ERRORS_CONFIRM_MS,
  GRACE_MS,
  GRACE_REBOOT_MS,
  OFFLINE_CONFIRM_MS,
  TUNING_WATCH_MS,
  judgeTuningWatch,
  openTuningWatch,
} from '@/lib/tuning-judge';

const MIN = 60_000;

test('conseils : un mineur en veille n’est ni en panne ni en baisse', () => {
  const idle = (id: string, online: boolean) => ({ id, name: 'Bitaxe', ip: `192.168.1.${id}`, online, powerMode: 'idle', latest: { hashrateTHs: 0 }, stats: { avgHashrate24h: 1, healthScore: 90 } });
  const veille = buildFleetRecommendations([idle('71', true), idle('89', true), idle('42', false)], 3, (fr) => fr);
  // Il ne reste que le message « tout va bien » : ni panne, ni baisse.
  assert.deepEqual(veille.filter((item) => /^(offline|hashrate)-/.test(item.id)), [], 'ni panne ni baisse pour une flotte en veille');
  assert.deepEqual(getEfficiencyWatchlist([idle('71', true)]), []);
  // Les memes mineurs, censes miner : la baisse et la panne sont signalees, avec des noms distincts.
  const mining = (id: string, online: boolean) => ({ ...idle(id, online), powerMode: 'mining' });
  const actif = buildFleetRecommendations([mining('71', true), mining('89', false), mining('42', false)], 3, (fr) => fr);
  assert.ok(actif.some((item) => item.id === 'hashrate-71' && item.title.includes('Bitaxe .71')));
  const panne = actif.find((item) => item.id.startsWith('offline-'));
  assert.ok(panne && panne.title.includes('2 mineurs') && panne.title.includes('Bitaxe .89') && panne.title.includes('Bitaxe .42'));
  assert.equal(isMeantToMine({ miningPaused: true }), false);
  assert.equal(isMeantToMine({}), true);
});

test('versions : la plus récente est reconnue', () => {
  assert.ok(compareVersions('0.2.0', '0.1.0') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0, 'comparaison numérique, pas alphabétique');
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
  assert.equal(compareVersions('v1.2', '1.2.0'), 0);
  assert.equal(compareVersions('1.2.0-beta', '1.2.0'), 0);
  assert.ok(compareVersions('0.1.0', '0.1.1') < 0);
  // Une version illisible ne declenche jamais d'avis.
  assert.ok(compareVersions('n’importe quoi', '0.1.0') < 0);
  assert.equal(normaliseVersion('v0.3.0'), '0.3.0');
  assert.equal(normaliseVersion('sans numéro'), null);
});

test('codes à usage unique : vecteurs de la RFC 6238', () => {
  // Secret de la RFC : « 12345678901234567890 » en ASCII.
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  const at = (seconds: number) => totpCode(secret, totpStep(seconds * 1000));
  assert.equal(at(59), '287082');
  assert.equal(at(1111111109), '081804');
  assert.equal(at(1111111111), '050471');
  assert.equal(at(1234567890), '005924');
  assert.equal(at(2000000000), '279037');
});

test('codes à usage unique : fenêtre, rejeu et saisie', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  const now = 1234567890_000;
  const step = totpStep(now);
  assert.equal(verifyTotp(secret, '005924', now), step);
  assert.equal(verifyTotp(secret, '005 924', now), step, 'espaces tolérés');
  // Le pas voisin est accepte (horloge decalee), pas celui d'avant.
  assert.equal(verifyTotp(secret, totpCode(secret, step - 1), now), step - 1);
  assert.equal(verifyTotp(secret, totpCode(secret, step - 2), now), null);
  // Un code deja accepte ne ressert pas.
  assert.equal(verifyTotp(secret, '005924', now, step), null);
  assert.equal(verifyTotp(secret, '000000', now), null);
  assert.equal(verifyTotp(secret, 'abcdef', now), null);
  // Aller-retour base 32.
  assert.deepEqual([...base32Decode(secret)], [...Buffer.from('12345678901234567890')]);
});

test('la monnaie minée se reconnaît à l’adresse, au nom du pool, puis à son hôte', () => {
  // L'hote suffit pour les pools qui nomment leur chaine.
  assert.equal(detectCoin({ url: 'stratum+tcp://eu.bch.findmyblock.xyz:4335' }).ticker, 'BCH');
  assert.deepEqual(detectCoin({ url: 'stratum+tcp://eu.findmyblock.xyz:3335', wallet: 'bc1qexample.bitaxe' }), { coin: 'BTC', ticker: 'BTC', guessed: false });
  // L'adresse de paiement tranche quand son format est propre a une monnaie.
  assert.equal(detectCoin({ url: 'stratum+tcp://pool.example:3333', wallet: 'bitcoincash:qpexample.worker' }).coin, 'BCH');
  assert.equal(detectCoin({ url: 'stratum+tcp://pool.example:3333', wallet: 'ecash:qqexample' }).ticker, 'XEC');
  // Le nom donne au pool passe avant une adresse au format Bitcoin.
  assert.deepEqual(detectCoin({ url: 'stratum+tcp://eu.molepool.com:8088', wallet: 'bc1qexample', name: 'ecash' }), { coin: 'other', ticker: 'XEC', guessed: false });
  assert.deepEqual(detectCoin({ url: 'stratum+tcp://mine.ecpool.tech:3336', wallet: 'bc1qexample', name: 'ECX' }), { coin: 'other', ticker: 'ECX', guessed: false });
  assert.equal(detectCoin({ url: 'stratum+tcp://eu.findmyblock.xyz:3335', name: 'FindMyBlock · BTC' }).ticker, 'BTC');
  // Sans aucun indice : Bitcoin, mais marque comme devine.
  assert.deepEqual(detectCoin({ url: 'stratum+tcp://pool.example:3333' }), { coin: 'BTC', ticker: 'BTC', guessed: true });
});

test('un mineur retrouve son pool dans le catalogue', () => {
  const catalog = [
    { name: 'FindMyBlock · BTC', url: 'stratum+tcp://eu.findmyblock.xyz:3335', username: 'bc1qaaa' },
    { name: 'ecash', url: 'stratum+tcp://eu.molepool.com:8088', username: 'bc1qbbb' },
  ];
  assert.equal(catalogEntryFor(catalog, 'eu.molepool.com:8088', 'bc1qbbb.worker')?.name, 'ecash');
  assert.equal(catalogEntryFor(catalog, 'stratum+tcp://eu.findmyblock.xyz:3335', undefined)?.name, 'FindMyBlock · BTC');
  assert.equal(catalogEntryFor(catalog, 'stratum+tcp://ailleurs.example:1', 'bc1qaaa'), undefined);
});

test('un THOR P2 n’hérite jamais de la fiche du THOR X1', () => {
  assert.equal(isUnknownHammer('THOR P2'), true);
  assert.equal(detectMinerModel({ model: 'THOR P2' }), null);
  // Ni par sa puce, ni par son nombre de puces.
  assert.equal(detectMinerModel({ model: 'THOR P2', chipType: 'BM1373' }), null);
  assert.equal(detectMinerModel({ model: 'THOR P2', chipCount: 1 }), null);
  assert.ok(tuningUnsupportedReason('THOR P2'));
});

test('le THOR X1 garde sa fiche', () => {
  assert.equal(isUnknownHammer('THOR X1'), false);
  assert.equal(isUnknownHammer('Hammer THOR X1'), false);
  assert.equal(detectMinerModel({ model: 'THOR X1' })?.id, 'thor-x1');
  assert.equal(tuningUnsupportedReason('THOR X1'), null);
});

test('les modèles de la flotte sont reconnus', () => {
  assert.equal(detectMinerModel({ model: 'Bitaxe', chipType: 'BM1370' })?.id, 'gamma');
  assert.equal(detectMinerModel({ model: 'GammaGT' })?.id, 'gt');
  assert.equal(detectMinerModel({ model: 'NerdQAxe++' })?.id, 'nerdqaxe-pp');
  assert.equal(detectMinerModel({ model: 'NerdQX' })?.id, 'nerdqx');
  assert.equal(detectMinerModel({ model: 'NerdOctaxe' })?.id, 'nerdoctaxe');
  assert.equal(tuningUnsupportedReason('Bitaxe'), null);
});

test('le NerdQX est un BM1370 même sans puce déclarée', () => {
  assert.equal(detectChipFamily({ model: 'NerdQX' }), 'BM1370');
});

test('des valeurs en cours invraisemblables bloquent le réglage', () => {
  // Le THOR P2 pris pour un X1 : 728 MHz / 2252 mV pour une puce bornee a 1000 mV.
  assert.ok(implausibleSettings('BM1373', { frequencyMHz: 728, coreVoltageMV: 2252 }));
  assert.equal(implausibleSettings('BM1373', { frequencyMHz: 300, coreVoltageMV: 916 }), null);
  assert.equal(implausibleSettings('BM1370', { frequencyMHz: 490, coreVoltageMV: 1100 }), null);
  assert.equal(implausibleSettings('BM1370', { frequencyMHz: 700, coreVoltageMV: 1200 }), null);
  // Sans mesure, on ne conclut rien.
  assert.equal(implausibleSettings('BM1370', null), null);
  assert.equal(implausibleSettings('BM1370', {}), null);
});

test('le palier Éco du Gamma garde la tension d’usine', () => {
  const eco = resolveProfile('BM1370', 'eco', 'Bitaxe');
  assert.deepEqual({ f: eco.freqMHz, v: eco.coreVoltageMV }, { f: 490, v: 1150 });
});

test('aucun palier d’aucune fiche ne sort des bornes de sa puce', () => {
  for (const spec of Object.values(MINER_MODELS)) {
    const range = CHIP_FREQ_RANGE[spec.chip];
    for (const tier of TIER_ORDER) {
      const point = spec.tiers[tier];
      assert.ok(point.freqMHz >= range.min && point.freqMHz <= range.max, `${spec.label} ${tier} : ${point.freqMHz} MHz`);
      assert.ok(point.coreVoltageMV >= CHIP_MIN_VOLTAGE[spec.chip] && point.coreVoltageMV <= CHIP_MAX_VOLTAGE[spec.chip], `${spec.label} ${tier} : ${point.coreVoltageMV} mV`);
    }
    // Les paliers montent : Eco <= Usine <= Turbo <= Extreme.
    const freqs = TIER_ORDER.map((tier) => spec.tiers[tier].freqMHz);
    assert.deepEqual(freqs, [...freqs].sort((a, b) => a - b), `${spec.label} : paliers dans le désordre`);
  }
});

test('quatre « Bitaxe » prennent le dernier octet de leur adresse', () => {
  const names = distinctNames([
    { id: 'a', name: 'Bitaxe', ip: '192.168.1.71' },
    { id: 'b', name: 'Bitaxe', ip: '192.168.1.89' },
    { id: 'c', name: 'NerdQX', ip: '192.168.1.42' },
  ]);
  assert.equal(names.get('a'), 'Bitaxe .71');
  assert.equal(names.get('b'), 'Bitaxe .89');
  assert.equal(names.get('c'), 'NerdQX');
});

const open = (rebootsOnChange = false) => openTuningWatch({ batch: 'b1', labelFr: 'Éco', labelEn: 'Eco', rebootsOnChange }, 0);

test('filet : rien pendant le délai de prise d’effet', () => {
  const watch = open();
  assert.equal(judgeTuningWatch(watch, { online: false }, GRACE_MS - 1).action, 'none');
  // ThorOS redemarre a chaque reglage : son delai est plus long.
  const thor = open(true);
  assert.equal(judgeTuningWatch(thor, { online: false }, GRACE_REBOOT_MS - 1).action, 'none');
});

test('filet : un mineur tombé est signalé, puis remis à ses valeurs à son retour', () => {
  const watch = open();
  const t0 = GRACE_MS + 1;
  assert.equal(judgeTuningWatch(watch, { online: false }, t0).action, 'none');
  assert.equal(judgeTuningWatch(watch, { online: false }, t0 + OFFLINE_CONFIRM_MS).action, 'announce-offline');
  // Toujours muet des heures plus tard : on attend, sans rien renvoyer.
  assert.equal(judgeTuningWatch(watch, { online: false }, t0 + 5 * 60 * MIN).action, 'none');
  const back = judgeTuningWatch(watch, { online: true }, t0 + 6 * 60 * MIN);
  assert.deepEqual(back, { action: 'revert', reason: 'back-online' });
});

test('filet : un mineur tombé qui ne revient pas en 24 h est abandonné', () => {
  const watch = open();
  const t0 = GRACE_MS + 1;
  judgeTuningWatch(watch, { online: false }, t0);
  judgeTuningWatch(watch, { online: false }, t0 + OFFLINE_CONFIRM_MS);
  assert.equal(judgeTuningWatch(watch, { online: false }, t0 + 25 * 60 * MIN).action, 'expire');
});

test('filet : des erreurs de puce qui durent font revenir en arrière', () => {
  const watch = open();
  const t0 = GRACE_MS + 1;
  assert.equal(judgeTuningWatch(watch, { online: true, errorRatePct: 21 }, t0).action, 'none');
  const verdict = judgeTuningWatch(watch, { online: true, errorRatePct: 22 }, t0 + ERRORS_CONFIRM_MS);
  assert.equal(verdict.action, 'revert');
  assert.equal(verdict.action === 'revert' && verdict.reason, 'errors');
});

test('filet : un pic d’erreurs isolé ne déclenche rien', () => {
  const watch = open();
  const t0 = GRACE_MS + 1;
  judgeTuningWatch(watch, { online: true, errorRatePct: 30 }, t0);
  // Retombe sous le seuil : le compteur repart de zero.
  assert.equal(judgeTuningWatch(watch, { online: true, errorRatePct: 2 }, t0 + MIN).action, 'none');
  assert.equal(judgeTuningWatch(watch, { online: true, errorRatePct: 30 }, t0 + ERRORS_CONFIRM_MS).action, 'none');
});

test('filet : un réglage qui tient se termine par un bilan', () => {
  const watch = open();
  assert.equal(judgeTuningWatch(watch, { online: true, errorRatePct: 0.4 }, GRACE_MS + 5 * MIN).action, 'none');
  assert.equal(judgeTuningWatch(watch, { online: true, errorRatePct: 0.4 }, GRACE_MS + TUNING_WATCH_MS + 1).action, 'summary');
});
