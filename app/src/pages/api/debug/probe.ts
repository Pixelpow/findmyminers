/**
 * GET /api/debug/probe?ip=192.168.1.130
 *
 * Route de diagnostic TEMPORAIRE : interroge une adresse sur les protocoles
 * connus et renvoie les réponses brutes, pour identifier un mineur que la
 * détection automatique ne reconnaît pas.
 *
 * À supprimer une fois le driver écrit.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import net from 'node:net';

function cgminerRaw(ip: string, port: number, command: string, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: ip, port, timeout: timeoutMs });
    let buffer = '';
    socket.on('connect', () => socket.write(JSON.stringify({ command })));
    socket.on('data', (chunk) => { buffer += chunk.toString(); });
    socket.on('close', () => resolve(buffer || '(réponse vide)'));
    socket.on('timeout', () => { socket.destroy(); resolve('TIMEOUT'); });
    socket.on('error', (err: NodeJS.ErrnoException) => resolve(`ERREUR ${err.code}`));
  });
}

async function httpProbe(url: string, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const text = await res.text();
    return {
      status: res.status,
      contentType: res.headers.get('content-type'),
      server: res.headers.get('server'),
      wwwAuthenticate: res.headers.get('www-authenticate'),
      body: text.slice(0, 1200),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const ip = String(req.query.ip || '').trim();
  if (!/^[\d.]+$/.test(ip)) return res.status(400).json({ error: 'paramètre ip manquant ou invalide' });

  // Mode « sequence » : teste l'hypothese d'un serveur mono-connexion.
  if (req.query.seq) {
    const { axeosDriver } = await import('@/server/drivers/axeos-driver');
    const { thorosDriver } = await import('@/server/drivers/thoros-driver');
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    const hammerSeul = await thorosDriver.detect(ip, 80, 2500);
    await wait(500);

    await axeosDriver.detect(ip, 80, 2500);
    const hammerApresAxeos = await thorosDriver.detect(ip, 80, 2500);
    await wait(500);

    await axeosDriver.detect(ip, 80, 2500);
    await wait(300);
    const hammerApresAxeosEtPause = await thorosDriver.detect(ip, 80, 2500);

    return res.status(200).json({
      ip,
      hammerSeul: hammerSeul ? 'DETECTE' : 'null',
      hammerJusteApresAxeos: hammerApresAxeos ? 'DETECTE' : 'null',
      hammerApresAxeosAvecPause300ms: hammerApresAxeosEtPause ? 'DETECTE' : 'null',
    });
  }

  // Mode « hammer » : deroule la detection etape par etape.
  if (req.query.hammer) {
    const { httpGetJson } = await import('@/server/drivers/transport');
    const { thorosDriver } = await import('@/server/drivers/thoros-driver');
    const json = await httpGetJson(`http://${ip}:80/v2/device/info`, 2500);
    const detected = await thorosDriver.detect(ip, 80, 2500);
    return res.status(200).json({
      ip,
      httpGetJsonResult: json,
      typeofJson: typeof json,
      okField: json && typeof json === 'object' ? (json as Record<string, unknown>).ok : '(pas d objet)',
      detectResult: detected,
    });
  }

  // Mode « brut » : ce que voit http.get, client utilise par les drivers.
  if (req.query.raw) {
    const http = await import('node:http');
    const result = await new Promise((resolve) => {
      const request = http.get(`http://${ip}:80/v2/device/info`, { timeout: 3000 }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
        response.on('end', () => {
          const raw = Buffer.concat(chunks);
          resolve({
            status: response.statusCode,
            headers: response.headers,
            length: raw.length,
            firstBytesHex: raw.subarray(0, 16).toString('hex'),
            asText: raw.toString('utf8').slice(0, 400),
          });
        });
      });
      request.on('timeout', () => { request.destroy(); resolve({ error: 'TIMEOUT' }); });
      request.on('error', (e) => resolve({ error: String(e) }));
    });
    return res.status(200).json({ ip, httpGetRaw: result });
  }

  // Mode « identification » : rejoue chaque driver sur l'adresse et rapporte.
  if (req.query.identify) {
    const { DRIVERS, identifyMiner } = await import('@/server/drivers');
    const perDriver: Record<string, unknown> = {};
    for (const driver of DRIVERS) {
      for (const p of driver.ports) {
        try {
          perDriver[`${driver.protocol}:${p}`] = await driver.detect(ip, p, 2500);
        } catch (error) {
          perDriver[`${driver.protocol}:${p}`] = `THROW ${error instanceof Error ? error.message : String(error)}`;
        }
      }
    }
    const combined = await identifyMiner(ip, 2500);
    return res.status(200).json({
      ip,
      driversLoaded: DRIVERS.map((d) => d.protocol),
      perDriver,
      identifyMiner: combined,
    });
  }

  const tcpCommands = ['version', 'summary', 'stats', 'devs', 'pools'];
  const tcp: Record<string, string> = {};
  for (const command of tcpCommands) {
    tcp[command] = (await cgminerRaw(ip, 4028, command)).slice(0, 1500);
  }

  // Mode « lecture de bundle » : extrait les chemins d'API du JavaScript servi.
  const jsPath = typeof req.query.js === 'string' ? req.query.js : null;
  if (jsPath) {
    const probe = await httpProbe(`http://${ip}${jsPath}`, 15000);
    const body = 'body' in probe ? String(probe.body || '') : '';
    const full = await (async () => {
      try {
        const r = await fetch(`http://${ip}${jsPath}`);
        return await r.text();
      } catch { return body; }
    })();
    const paths = Array.from(new Set(full.match(/["'`]\/(?:api|cgi-bin|rpc|v\d)[^"'`\s]{0,80}/g) || []))
      .map((s) => s.slice(1));
    const words = Array.from(new Set(full.match(/["'`](?:get|post|fetch)[A-Za-z]{2,30}["'`]/g) || [])).slice(0, 40);
    return res.status(200).json({ ip, jsPath, size: full.length, apiPaths: paths, callNames: words });
  }

  const httpPaths = String(req.query.paths || '/v2/device/info,/v2/device/status,/v2/miner/status,/v2/miner/hashrate,/v2/miner/config').split(',');
  const http: Record<string, unknown> = {};
  for (const path of httpPaths) {
    http[path] = await httpProbe(`http://${ip}${path}`);
  }

  return res.status(200).json({ ip, tcp4028: tcp, http });
}
