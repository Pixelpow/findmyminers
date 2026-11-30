/**
 * Ping d'un mineur qui ne repond plus en HTTP.
 *
 * Sert a dire de quel cote chercher : pas de reponse au ping, c'est
 * l'alimentation ou le Wi-Fi ; une reponse au ping avec une API muette, c'est
 * le firmware qui a plante.
 *
 * On appelle la commande `ping` du systeme, sans shell (execFile), et
 * seulement pour une adresse IPv4 bien formee.
 */
import { execFile } from 'child_process';

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** true : repond ; false : muet ; null : impossible de le savoir. */
export function pingHost(ip: string | undefined): Promise<boolean | null> {
  if (!ip || !IPV4.test(ip)) return Promise.resolve(null);
  const windows = process.platform === 'win32';
  const args = windows ? ['-n', '1', '-w', '1200', ip] : ['-c', '1', '-W', '2', ip];
  return new Promise((resolve) => {
    try {
      execFile('ping', args, { timeout: 5_000, windowsHide: true }, (error, stdout) => {
        // Commande absente (conteneur minimal) : on ne conclut rien.
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') return resolve(null);
        // Windows rend 0 meme pour « hote inaccessible » : seule une ligne
        // TTL prouve la reponse.
        if (windows) return resolve(/TTL=/i.test(String(stdout)));
        resolve(!error);
      });
    } catch {
      resolve(null);
    }
  });
}
