/**
 * Envoi d'e-mails du serveur central (mot de passe oublié).
 *
 * Aucune bibliothèque : un appel HTTP à l'API d'un service d'envoi, choisi
 * par variables d'environnement.
 *   MAIL_PROVIDER = resend | brevo
 *   MAIL_API_KEY  = clé du service
 *   MAIL_FROM     = adresse d'expédition vérifiée chez ce service
 *
 * Sans ces variables, rien n'est envoyé : le message est écrit dans le
 * journal du serveur, pour que la personne qui l'héberge puisse transmettre
 * le lien elle-même. Suffisant pour un serveur à usage personnel.
 */

const TIMEOUT_MS = 15_000;

export type Mail = { to: string; subject: string; text: string };

export function mailConfigured(): boolean {
  return Boolean(process.env.MAIL_PROVIDER && process.env.MAIL_API_KEY && process.env.MAIL_FROM);
}

/** true : le service a accepté le message ; false : non configuré ou refusé. */
export async function sendMail(mail: Mail): Promise<boolean> {
  if (!mailConfigured()) {
    console.log(`[e-mail non configuré] À : ${mail.to}\nObjet : ${mail.subject}\n${mail.text}`);
    return false;
  }
  const provider = String(process.env.MAIL_PROVIDER).toLowerCase();
  const key = String(process.env.MAIL_API_KEY);
  const from = String(process.env.MAIL_FROM);
  const request: { url: string; headers: Record<string, string>; body: unknown } | null = provider === 'brevo'
    ? {
        url: 'https://api.brevo.com/v3/smtp/email',
        headers: { 'api-key': key },
        body: { sender: { email: from, name: 'FindMyMiners' }, to: [{ email: mail.to }], subject: mail.subject, textContent: mail.text },
      }
    : provider === 'resend'
      ? {
          url: 'https://api.resend.com/emails',
          headers: { Authorization: `Bearer ${key}` },
          body: { from: `FindMyMiners <${from}>`, to: [mail.to], subject: mail.subject, text: mail.text },
        }
      : null;
  if (!request) {
    console.warn(`[e-mail] service inconnu : ${provider} (attendu : resend ou brevo).`);
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(request.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...request.headers },
      body: JSON.stringify(request.body),
      signal: controller.signal,
    });
    if (!response.ok) console.warn(`[e-mail] ${provider} a répondu ${response.status}.`);
    return response.ok;
  } catch (error) {
    console.warn(`[e-mail] envoi impossible : ${(error as Error).message}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Lien de confirmation d'adresse, envoye a l'inscription. Bati sur
 * PUBLIC_URL, jamais sur l'en-tete Host de la requete (voir api/auth/forgot).
 */
export async function sendVerificationMail(email: string, token: string): Promise<boolean> {
  const base = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  const link = `${base || '[adresse du serveur]'}/verify?token=${token}`;
  return sendMail({
    to: email,
    subject: 'FindMyMiners : confirme ton adresse e-mail',
    text: [
      'Bonjour,',
      '',
      'Un compte FindMyMiners vient d’être créé avec cette adresse.',
      'Pour la confirmer, ouvre ce lien dans les 48 heures :',
      '',
      link,
      '',
      'Si tu n’es pas à l’origine de cette inscription, ignore ce message.',
    ].join('\n'),
  });
}
