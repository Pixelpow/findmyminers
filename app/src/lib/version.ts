/**
 * Comparaison de numéros de version (« 0.2.0 », « v1.10.3 »).
 * Seuls les nombres comptent : un préfixe « v » ou un suffixe (« -beta »)
 * sont ignorés, et un numéro plus court vaut des zéros (« 1.2 » = « 1.2.0 »).
 */

/** Les nombres d'une version, ou null si elle n'en contient aucun. */
export function parseVersion(raw: string | null | undefined): number[] | null {
  const match = /(\d+(?:\.\d+)*)/.exec(String(raw ?? ''));
  return match ? match[1].split('.').map(Number) : null;
}

/** Négatif si a < b, zéro si égales, positif si a > b. Une version illisible est la plus petite. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return (left ? 1 : 0) - (right ? 1 : 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Forme canonique à afficher et à stocker : « 0.2.0 », sans préfixe. */
export function normaliseVersion(raw: string): string | null {
  const parts = parseVersion(raw);
  return parts ? parts.join('.') : null;
}
