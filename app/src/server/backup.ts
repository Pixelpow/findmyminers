/**
 * Sauvegarde automatique, une fois par nuit.
 *
 * Copie dans `data/backups/AAAA-MM-JJ/` la configuration (mineurs, pools,
 * tarif, alertes, creneaux) et les deux bases (telemetrie, records), et ne
 * garde que les sept dernieres nuits. Les bases sont copiees par
 * `VACUUM INTO`, qui produit un fichier coherent meme pendant que le serveur
 * ecrit ; un simple copier-coller d'une base ouverte peut etre illisible.
 *
 * Appelee par la boucle serveur. Tout reste dans `data/`, deja exclu du
 * depot Git et du build : les sauvegardes contiennent les memes secrets
 * (webhook, jeton Telegram) que la configuration.
 */
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.join(process.cwd(), 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
/** Pas avant 4 h : la flotte et le PC sont en general au calme. */
const BACKUP_HOUR = 4;
const KEEP = 7;

const pad2 = (n: number) => String(n).padStart(2, '0');
const dayOf = (date: Date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

let lastAttemptDay = '';

/** Fichiers de configuration a copier tels quels. */
function configFiles(): string[] {
  return fs.readdirSync(DATA_DIR).filter((name) => /^(dashboard-config-.+|autotune|saas-auth|push-vapid)\.json$/.test(name));
}

function backupDatabase(name: string, targetDir: string): void {
  const source = path.join(DATA_DIR, name);
  if (!fs.existsSync(source)) return;
  const target = path.join(targetDir, name);
  if (fs.existsSync(target)) fs.rmSync(target);
  const database = new DatabaseSync(source);
  try {
    database.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    database.close();
  }
}

/** Ne garde que les `KEEP` sauvegardes les plus recentes. */
function prune(): void {
  const days = fs.readdirSync(BACKUP_DIR).filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort();
  for (const day of days.slice(0, Math.max(0, days.length - KEEP))) {
    fs.rmSync(path.join(BACKUP_DIR, day), { recursive: true, force: true });
  }
}

/**
 * Fait la sauvegarde du jour si elle n'existe pas encore et qu'il est plus de
 * 4 h. Rend le dossier cree, ou null. Ne leve jamais : une sauvegarde ratee ne
 * doit pas arreter la surveillance.
 */
export function maybeRunNightlyBackup(now = new Date()): string | null {
  if (process.env.DEMO_MODE === '1' || now.getHours() < BACKUP_HOUR) return null;
  const day = dayOf(now);
  if (lastAttemptDay === day) return null;
  lastAttemptDay = day;
  const targetDir = path.join(BACKUP_DIR, day);
  try {
    if (fs.existsSync(path.join(targetDir, 'termine.txt'))) return null;
    fs.mkdirSync(targetDir, { recursive: true });
    for (const name of configFiles()) fs.copyFileSync(path.join(DATA_DIR, name), path.join(targetDir, name));
    backupDatabase('app-store.sqlite', targetDir);
    backupDatabase('miner-diff-records.sqlite', targetDir);
    // Marque de fin : un dossier sans elle est une sauvegarde interrompue.
    fs.writeFileSync(path.join(targetDir, 'termine.txt'), new Date().toISOString());
    prune();
    console.log(`[sauvegarde] ${day} : configuration et bases copiées dans data/backups/${day}.`);
    return targetDir;
  } catch (error) {
    console.warn(`[sauvegarde] ${day} : ${(error as Error).message}`);
    return null;
  }
}
