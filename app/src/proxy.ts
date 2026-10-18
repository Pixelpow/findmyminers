/**
 * Garde d'entree de l'API.
 *
 * FindMyMiners pilote du materiel et, en mode local, sans connexion : toute
 * requete qui atteint /api/* agit avec les droits du proprietaire. Deux
 * attaques en decoulent, que ce fichier ferme :
 *
 *  - CSRF : une page web visitee depuis le PC peut poster un formulaire vers
 *    http://localhost:3000/api/miner/control. On refuse donc toute ecriture
 *    venue d'un autre site (Sec-Fetch-Site, Origin) et tout corps qu'un
 *    formulaire sait envoyer sans verification prealable du navigateur
 *    (urlencoded, multipart, text/plain) : l'interface n'envoie que du JSON.
 *  - DNS rebinding : un domaine piege qui se resout ensuite sur 127.0.0.1
 *    parle a l'appli « en meme origine ». On n'accepte donc que les noms
 *    d'hote d'un reseau local (IP, localhost, nom court, .local, .lan…), plus
 *    ceux listes dans ALLOWED_HOSTS.
 *
 * Les clients hors navigateur (curl, scripts) n'envoient ni Origin ni
 * Sec-Fetch-Site : ils passent, tant qu'ils parlent JSON.
 */
import { NextResponse, type NextRequest } from 'next/server';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Les seuls corps qu'un formulaire HTML peut envoyer d'un autre site. */
const FORM_CONTENT_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];

/** Suffixes de noms qui ne se resolvent que sur un reseau prive. */
const PRIVATE_SUFFIXES = ['.local', '.lan', '.home', '.internal', '.localhost', '.home.arpa', '.ts.net'];

function hostnameOf(host: string): string {
  // « [::1]:3000 » → « ::1 », « 192.168.1.10:3000 » → « 192.168.1.10 »
  if (host.startsWith('[')) return host.slice(1, host.indexOf(']')).toLowerCase();
  return host.split(':')[0].toLowerCase();
}

function isAllowedHost(hostHeader: string | null): boolean {
  if (!hostHeader) return true;
  const extra = (process.env.ALLOWED_HOSTS || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (extra.includes('*')) return true;

  const name = hostnameOf(hostHeader);
  if (extra.includes(name)) return true;
  if (name === 'localhost') return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return true;
  if (name.includes(':')) return true;
  // Nom court du reseau local (« mon-pc », « nas ») : sans point, aucun
  // domaine public ne peut le porter.
  if (!name.includes('.')) return true;
  return PRIVATE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

function refuse(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export function proxy(request: NextRequest) {
  const host = request.headers.get('host');
  if (!isAllowedHost(host)) {
    return refuse(
      403,
      `Nom d'hôte « ${host} » refusé. Pour ouvrir FindMyMiners sous ce nom, ajoute-le à la variable ALLOWED_HOSTS.`,
    );
  }

  if (SAFE_METHODS.has(request.method)) return NextResponse.next();

  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return refuse(403, 'Requête refusée : elle vient d’un autre site.');
  }

  const origin = request.headers.get('origin');
  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      // « null » (iframe isolée, fichier local) ou origine illisible.
    }
    const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0].trim().toLowerCase();
    if (!originHost || (originHost !== (host || '').toLowerCase() && originHost !== forwardedHost)) {
      return refuse(403, 'Requête refusée : son origine n’est pas FindMyMiners.');
    }
  }

  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (FORM_CONTENT_TYPES.some((type) => contentType.startsWith(type))) {
    return refuse(415, 'Format refusé : l’API n’accepte que du JSON.');
  }

  return NextResponse.next();
}

export const config = {
  matcher: '/api/:path*',
};
