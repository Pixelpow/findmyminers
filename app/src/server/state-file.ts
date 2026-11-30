/**
 * Petit etat du serveur conserve d'un redemarrage a l'autre.
 *
 * L'etat des alertes et celui du filet de reglage vivaient en memoire : a
 * chaque redemarrage, les pannes en cours etaient annoncees de nouveau (avec
 * une heure de debut fausse) et une surveillance de reglage etait oubliee.
 * Ils sont desormais ecrits dans `data/runtime-<nom>.json`, sous la forme
 * `{ savedAt, value }`, et relus au demarrage s'ils ne sont pas trop vieux.
 *
 * Ecriture atomique (fichier temporaire puis renommage) et seulement quand le
 * contenu a change : un poll toutes les 20 s ne reecrit rien pour rien.
 */
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.join(process.cwd(), 'data');
const fileOf = (name: string) => path.join(DATA_DIR, `runtime-${name}.json`);
const lastWritten = new Map<string, string>();

/** Relit un etat, ou null s'il manque, est illisible ou date de plus de `maxAgeMs`. */
export function loadState<T>(name: string, maxAgeMs: number): T | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(fileOf(name), 'utf8')) as { savedAt?: number; value?: T };
    if (typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > maxAgeMs) return null;
    return parsed.value ?? null;
  } catch {
    return null;
  }
}

/** Ecrit un etat s'il a change depuis la derniere ecriture. Ne leve jamais. */
export function saveState(name: string, value: unknown): void {
  try {
    const body = JSON.stringify(value);
    if (lastWritten.get(name) === body) return;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const file = fileOf(name);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), value }));
    fs.renameSync(tmp, file);
    lastWritten.set(name, body);
  } catch (error) {
    console.warn(`[etat] ${name} : ${(error as Error).message}`);
  }
}
