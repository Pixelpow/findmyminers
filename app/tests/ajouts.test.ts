/**
 * Tests des ajouts : veille expliquee, reglages mesures, QR code, formats.
 * Lancer avec `npm test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idleReason, resumeMoment } from '@/lib/idle-reason';
import { summariseTunings, type TuningSample } from '@/lib/tuning-history';
import { qrMatrix, qrPath } from '@/lib/qr';
import { fmtEur, fmtHash, num, setNumberLocale, shortAddress } from '@/lib/format';
import { isTempoOffPeak } from '@/server/tempo';
import { buildFleetRecommendations } from '@/lib/advisor';

const fr = (text: string) => text;
const en = (_fr: string, text: string) => text;

test('veille : la cause et l’heure de reprise tiennent en une phrase', () => {
  const now = new Date(2026, 10, 30, 20, 50);
  const tomorrow6 = new Date(2026, 11, 1, 6, 0).getTime();
  const tonight22 = new Date(2026, 10, 30, 22, 0).getTime();
  assert.equal(resumeMoment(tonight22, fr, now), 'à 22 h');
  assert.equal(resumeMoment(tomorrow6, fr, now), 'demain à 6 h');
  assert.equal(resumeMoment(tomorrow6, en, now), 'tomorrow at 06:00');
  assert.equal(idleReason({ cause: 'tempo', colour: 'rouge', again: false, until: tomorrow6 }, fr, now), 'Jour Tempo rouge · reprise demain à 6 h');
  assert.equal(idleReason({ cause: 'tempo', colour: 'rouge', nextColour: 'blanc', again: true, until: tomorrow6 }, fr, now), 'Jour Tempo rouge · veille prolongée : demain est blanc aussi');
  // Couleur du lendemain pas encore publiee : la reprise reste conditionnelle.
  assert.match(idleReason({ cause: 'tempo', colour: 'rouge', again: null, until: tomorrow6 }, fr, now), /si demain n’est pas un jour de veille/);
  assert.equal(idleReason({ cause: 'tempo', colour: 'rouge', peakOnly: true, until: tonight22 }, fr, now), 'Jour Tempo rouge, heures pleines · reprise à 22 h');
  assert.equal(idleReason({ cause: 'schedule', label: 'nuit', until: tomorrow6 }, fr, now), 'Créneau « nuit » · reprise demain à 6 h');
  assert.match(idleReason({ cause: 'user' }, fr, now), /à la main/);
  assert.equal(idleReason(undefined, fr, now), '');
});

test('Tempo : les heures creuses vont de 22 h à 6 h', () => {
  const at = (hour: number) => new Date(2026, 10, 30, hour, 30);
  assert.equal(isTempoOffPeak(at(5)), true);
  assert.equal(isTempoOffPeak(at(6)), false);
  assert.equal(isTempoOffPeak(at(21)), false);
  assert.equal(isTempoOffPeak(at(22)), true);
});

test('conseils : un mineur en veille mais muet est en panne', () => {
  const miner = (id: string, online: boolean, powerMode: string) => ({ id, name: 'Bitaxe', ip: `192.168.1.${id}`, online, powerMode, latest: { hashrateTHs: 0 }, stats: { avgHashrate24h: 1, healthScore: 90 } });
  const recs = buildFleetRecommendations([miner('71', true, 'idle'), miner('42', false, 'idle'), miner('43', false, 'stopped')], 3, fr);
  const panne = recs.filter((item) => item.id.startsWith('offline-'));
  assert.equal(panne.length, 1);
  assert.ok(panne[0].title.includes('.42'), 'le mineur en veille et muet est signalé');
  assert.ok(!panne[0].title.includes('.43'), 'un mineur arrêté à la main ne l’est pas');
});

test('réglages mesurés : le plus efficace vient en tête, la veille ne compte pas', () => {
  const points: TuningSample[] = [];
  const add = (startMin: number, minutes: number, frequencyMHz: number, coreVoltageMV: number, hashrateTHs: number, powerW: number) => {
    for (let i = 0; i < minutes * 3; i++) {
      points.push({ ts: 1_800_000_000_000 + startMin * 60_000 + i * 20_000, hashrateTHs, powerW, tempAvg: 55, frequencyMHz, coreVoltageMV });
    }
  };
  add(0, 120, 490, 1100, 1.0, 15);    // 15 J/TH
  add(120, 180, 575, 1200, 1.2, 21.6); // 18 J/TH
  add(300, 600, 575, 1200, 0, 5);      // veille : ignoree
  add(900, 20, 625, 1250, 1.3, 27);    // 20 minutes : trop court
  add(920, 60, 490, 1100, 1.0, 15);    // retour au premier reglage
  const rows = summariseTunings(points);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].frequencyMHz, rows[0].best, rows[0].current], [490, true, true]);
  assert.ok(Math.abs(rows[0].jPerTh - 15) < 0.01);
  assert.ok(Math.abs(rows[0].hours - 3) < 0.05, `3 h attendues, ${rows[0].hours} trouvées`);
  assert.deepEqual([rows[1].frequencyMHz, rows[1].best, rows[1].current], [575, false, false]);
  assert.ok(Math.abs(rows[1].hours - 3) < 0.05);
  // Un seul reglage : rien a comparer, donc pas de « plus efficace ».
  assert.equal(summariseTunings(points.slice(0, 360))[0].best, false);
  assert.deepEqual(summariseTunings([]), []);
});

test('QR code : taille, repères et bits de format valides', () => {
  const uri = 'otpauth://totp/FindMyMiners:pixel%40example.org?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=FindMyMiners&algorithm=SHA1&digits=6&period=30';
  const modules = qrMatrix(uri);
  const size = modules.length;
  assert.equal((size - 17) % 4, 0);
  assert.ok(size >= 21 && size <= 65);
  assert.ok(modules.every((row) => row.length === size));
  // Les trois reperes de coin : un carre noir de 7, un anneau blanc, un coeur noir de 3.
  for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
        assert.equal(modules[oy + y][ox + x], ring !== 2, `repère en ${ox},${oy}`);
      }
    }
  }
  // Lignes de synchronisation et module noir fixe.
  for (let i = 8; i < size - 8; i++) {
    assert.equal(modules[6][i], i % 2 === 0);
    assert.equal(modules[i][6], i % 2 === 0);
  }
  assert.equal(modules[size - 8][8], true);
  // Bits de format relus dans la matrice : niveau M, et un code BCH valide.
  const bit = (x: number, y: number) => (modules[y][x] ? 1 : 0);
  let format = 0;
  for (let i = 0; i <= 5; i++) format |= bit(8, i) << i;
  format |= bit(8, 7) << 6;
  format |= bit(8, 8) << 7;
  format |= bit(7, 8) << 8;
  for (let i = 9; i < 15; i++) format |= bit(14 - i, 8) << i;
  const raw = format ^ 0x5412;
  assert.equal(raw >>> 13, 0, 'niveau de correction M');
  let rem = raw >>> 10;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  assert.equal(rem, raw & 0x3ff, 'code BCH du format');
  // La seconde copie du format dit la meme chose.
  let copy = 0;
  for (let i = 0; i < 8; i++) copy |= bit(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) copy |= bit(8, size - 15 + i) << i;
  assert.equal(copy, format);
  assert.ok(qrPath(modules).startsWith('M'));
  // Un texte court tient dans la plus petite version ; un texte trop long est refuse.
  assert.equal(qrMatrix('abc').length, 21);
  assert.throws(() => qrMatrix('x'.repeat(400)));
});

/**
 * Lecteur de QR code minimal, ecrit a part du generateur (tables de la norme
 * recopiees, corps de Galois par tables exp/log) : il relit le format, retire
 * le masque, suit le zigzag, defait l'entrelacement, verifie chaque bloc par
 * ses syndromes Reed-Solomon et rend le texte.
 */
function readQr(modules: boolean[][]): string {
  const size = modules.length;
  const version = (size - 17) / 4;
  const ALIGN: Record<number, number[]> = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50], 11: [6, 30, 54], 12: [6, 32, 58] };
  const TOTAL = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404, 466];
  const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22];
  const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8];

  const reserved = (x: number, y: number) => {
    if (x === 6 || y === 6) return true;
    if (x <= 8 && y <= 8) return true;
    if (x >= size - 8 && y <= 8) return true;
    if (x <= 8 && y >= size - 8) return true;
    if (version >= 7 && ((x >= size - 11 && y <= 5) || (y >= size - 11 && x <= 5))) return true;
    const centres = ALIGN[version];
    return centres.some((cx, i) => centres.some((cy, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === centres.length - 1) || (i === centres.length - 1 && j === 0)) return false;
      return Math.abs(x - cx) <= 2 && Math.abs(y - cy) <= 2;
    }));
  };

  const bit = (x: number, y: number) => (modules[y][x] ? 1 : 0);
  let format = 0;
  for (let i = 0; i <= 5; i++) format |= bit(8, i) << i;
  format |= (bit(8, 7) << 6) | (bit(8, 8) << 7) | (bit(7, 8) << 8);
  for (let i = 9; i < 15; i++) format |= bit(14 - i, 8) << i;
  const mask = ((format ^ 0x5412) >>> 10) & 7;
  const masked = [
    (x: number, y: number) => (x + y) % 2 === 0,
    (_x: number, y: number) => y % 2 === 0,
    (x: number) => x % 3 === 0,
    (x: number, y: number) => (x + y) % 3 === 0,
    (x: number, y: number) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
    (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ][mask];

  // Zigzag : colonnes par paires depuis la droite, en montant puis en descendant.
  const stream: number[] = [];
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < size; step++) {
      const y = up ? size - 1 - step : step;
      for (const x of [col, col - 1]) {
        if (!reserved(x, y)) stream.push(bit(x, y) ^ (masked(x, y) ? 1 : 0));
      }
    }
    up = !up;
  }
  const total = TOTAL[version];
  const codewords: number[] = [];
  for (let i = 0; i < total; i++) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | stream[i * 8 + j];
    codewords.push(byte);
  }

  // Entrelacement : d'abord les donnees de chaque bloc, puis leur correction.
  const blocks = BLOCKS[version];
  const ecc = ECC[version];
  const dataTotal = total - ecc * blocks;
  const shortData = Math.floor(dataTotal / blocks);
  const longBlocks = dataTotal % blocks;
  const dataOf = Array.from({ length: blocks }, () => [] as number[]);
  const eccOf = Array.from({ length: blocks }, () => [] as number[]);
  let at = 0;
  for (let i = 0; i < shortData + 1; i++) {
    for (let b = 0; b < blocks; b++) {
      const length = shortData + (b >= blocks - longBlocks ? 1 : 0);
      if (i < length) dataOf[b].push(codewords[at++]);
    }
  }
  for (let i = 0; i < ecc; i++) for (let b = 0; b < blocks; b++) eccOf[b].push(codewords[at++]);
  assert.equal(at, total);

  // Syndromes Reed-Solomon : un bloc intact les a tous nuls.
  const exp: number[] = [];
  const log: number[] = new Array(256).fill(0);
  for (let i = 0, v = 1; i < 255; i++) {
    exp.push(v);
    log[v] = i;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
  for (let b = 0; b < blocks; b++) {
    const word = [...dataOf[b], ...eccOf[b]];
    for (let s = 0; s < ecc; s++) {
      let syndrome = 0;
      word.forEach((coef, j) => {
        if (coef) syndrome ^= exp[(log[coef] + s * (word.length - 1 - j)) % 255];
      });
      assert.equal(syndrome, 0, `syndrome ${s} du bloc ${b} (version ${version})`);
    }
  }

  const bits: number[] = [];
  for (const byte of dataOf.flat()) for (let j = 7; j >= 0; j--) bits.push((byte >>> j) & 1);
  let pos = 0;
  const take = (n: number) => {
    let value = 0;
    for (let i = 0; i < n; i++) value = (value << 1) | bits[pos++];
    return value;
  };
  assert.equal(take(4), 0b0100, 'mode octet');
  const length = take(version < 10 ? 8 : 16);
  const bytes = Array.from({ length }, () => take(8));
  return new TextDecoder().decode(new Uint8Array(bytes));
}

test('QR code : relu par un lecteur indépendant, le texte est intact', () => {
  const uri = 'otpauth://totp/FindMyMiners:pixel%40example.org?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=FindMyMiners&algorithm=SHA1&digits=6&period=30';
  // Du plus petit code aux versions a plusieurs blocs, avec et sans information de version.
  const texts = ['a', 'FindMyMiners', 'é€ accents', 'x'.repeat(30), 'x'.repeat(60), 'y'.repeat(90), 'z'.repeat(120), uri, 'w'.repeat(200), 'v'.repeat(287)];
  const versions = new Set<number>();
  for (const text of texts) {
    const modules = qrMatrix(text);
    versions.add((modules.length - 17) / 4);
    assert.equal(readQr(modules), text);
  }
  assert.ok(versions.has(1) && versions.has(12) && versions.size >= 7, `versions couvertes : ${[...versions].join(', ')}`);
  // Information de version (a partir de la 7) : la valeur de la norme pour la version 7.
  const seven = qrMatrix('y'.repeat(110));
  assert.equal((seven.length - 17) / 4, 7);
  let info = 0;
  for (let i = 0; i < 18; i++) info |= (seven[Math.floor(i / 3)][seven.length - 11 + (i % 3)] ? 1 : 0) << i;
  assert.equal(info, 0x07c94);
});

test('formats : virgule en français, point en anglais, adresses raccourcies', () => {
  setNumberLocale('fr');
  assert.equal(num(21.25, 1), '21,3');
  assert.equal(fmtHash(1.234), '1,23 TH/s');
  assert.equal(fmtEur(1.2), '1,20 €');
  assert.equal(fmtEur(312.4), '312 €');
  setNumberLocale('en');
  assert.equal(num(21.25, 1), '21.3');
  assert.equal(fmtEur(1.2), '€1.20');
  setNumberLocale('fr');
  assert.equal(shortAddress('bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh.bitaxe'), 'bc1qxy…hx0wlh.bitaxe');
  assert.equal(shortAddress('court'), 'court');
  assert.equal(shortAddress(''), '—');
});
