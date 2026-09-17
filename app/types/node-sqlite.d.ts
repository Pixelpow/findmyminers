/**
 * Surcharges de types pour `node:sqlite`.
 *
 * Depuis @types/node 22, le module est typé officiellement — mais ses méthodes
 * `all()` et `get()` sont déclarées sans générique et renvoient des
 * `Record<string, SQLOutputValue>`. Le code de FindMyMiners les appelle avec
 * le type de ligne attendu (`all<AgentCommandRow>(...)`). On ajoute ici ces
 * surcharges par fusion de déclarations, plutôt que de réécrire les accès base.
 *
 * Le contrat reste à la charge de l'appelant : le type annoncé doit correspondre
 * aux colonnes réellement sélectionnées par la requête.
 */
import 'node:sqlite';

declare module 'node:sqlite' {
  interface StatementSync {
    all<T>(...params: unknown[]): T[];
    get<T>(...params: unknown[]): T | undefined;
  }
}
