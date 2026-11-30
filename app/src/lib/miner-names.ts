/**
 * Noms distincts des mineurs (client + serveur).
 *
 * Quatre « Bitaxe » ne se distinguent pas : chacun prend le dernier octet de
 * son adresse (« Bitaxe .71 »), ou a defaut un numero d'ordre. Un nom deja
 * unique reste tel quel. Sert a l'interface comme aux alertes et aux
 * rapports : « Bitaxe : 10 % d'erreurs » ne disait pas lequel.
 */
export function distinctNames(miners: Array<{ id: string; name: string; ip?: string }>): Map<string, string> {
  const counts = new Map<string, number>();
  for (const miner of miners) counts.set(miner.name, (counts.get(miner.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const names = new Map<string, string>();
  for (const miner of miners) {
    if ((counts.get(miner.name) ?? 0) < 2) {
      names.set(miner.id, miner.name);
      continue;
    }
    const index = (seen.get(miner.name) ?? 0) + 1;
    seen.set(miner.name, index);
    const octet = miner.ip?.split('.').pop();
    names.set(miner.id, octet && /^\d+$/.test(octet) ? `${miner.name} .${octet}` : `${miner.name} ${index}`);
  }
  return names;
}
