/**
 * Bornes materielles appliquees a TOUTES les commandes envoyees aux mineurs.
 *
 * Avant, seules la page Overclock et le planificateur bornaient frequence et
 * tension ; la route de controle, les actions groupees et la reprise de veille
 * transmettaient la valeur telle quelle. Le controle se fait desormais ici, au
 * seul point de passage de toutes les commandes (`executeMinerAction`).
 *
 * La plage depend de la puce. On la deduit, par ordre de confiance :
 *   1. du modele ASIC que le mineur a lui-meme declare au dernier poll ;
 *   2. du nom de la carte ;
 *   3. d'une indication fournie par l'appelant ;
 *   4. a defaut, de valeurs prudentes (« generic »).
 */
import type { MinerNode } from '@/server/miner-config';
import {
  CHIP_FREQ_RANGE,
  CHIP_MAX_VOLTAGE,
  CHIP_MIN_VOLTAGE,
  FAN_MIN_PERCENT,
  clamp,
  detectChipFamily,
  type ChipFamily,
} from '@/lib/overclock';
import { tuningUnsupportedReason } from '@/lib/miner-models';

/** Valeur de commande hors de la plage sure : refusee, rien n'est envoye. */
export class UnsafeHardwareValueError extends Error {}

/** Modele ASIC declare par chaque mineur, tel que vu au dernier poll. */
const reportedChips = new Map<string, string>();

const keyOf = (orgId: string, minerId: string) => `${orgId}:${minerId}`;

export function rememberChipType(orgId: string, minerId: string, chipType?: string): void {
  if (chipType) reportedChips.set(keyOf(orgId, minerId), chipType);
}

export function reportedChipType(orgId: string, minerId: string): string | undefined {
  return reportedChips.get(keyOf(orgId, minerId));
}

export function chipFamilyFor(miner: Pick<MinerNode, 'id' | 'model'>, orgId: string, hint?: string): ChipFamily {
  const reported = reportedChips.get(keyOf(orgId, miner.id));
  if (reported) return detectChipFamily({ chipType: reported, model: miner.model });
  const byModel = detectChipFamily({ model: miner.model });
  if (byModel !== 'generic') return byModel;
  return detectChipFamily({ chipType: hint, model: miner.model });
}

/** Ramene un reglage frequence/tension dans la plage sure de la puce. */
export function clampToChip(
  chip: ChipFamily,
  values: { frequencyMHz?: number; coreVoltageMV?: number },
): { frequencyMHz?: number; coreVoltageMV?: number } {
  const range = CHIP_FREQ_RANGE[chip];
  return {
    frequencyMHz: Number.isFinite(values.frequencyMHz)
      ? clamp(Math.round(values.frequencyMHz as number), range.min, range.max)
      : undefined,
    coreVoltageMV: Number.isFinite(values.coreVoltageMV)
      ? clamp(Math.round(values.coreVoltageMV as number), CHIP_MIN_VOLTAGE[chip], CHIP_MAX_VOLTAGE[chip])
      : undefined,
  };
}

/** Les drivers qui parlent l'API cgminer (Avalon, Antminer, Whatsminer). */
function isCgminerFamily(miner: Pick<MinerNode, 'protocol'>): boolean {
  return !miner.protocol || miner.protocol === 'cgminer' || miner.protocol === 'antminer' || miner.protocol === 'whatsminer';
}

/**
 * Verifie la valeur d'une commande et la renvoie normalisee. Leve une erreur
 * explicite si elle sort de la plage sure : une commande refusee vaut mieux
 * qu'une puce grillee.
 */
export function checkHardwareValue(args: {
  miner: Pick<MinerNode, 'id' | 'model' | 'protocol'>;
  orgId: string;
  action: string;
  value?: string;
}): string | undefined {
  const { miner, orgId, action, value } = args;
  const number = Number(value);

  // Modele sans fiche (THOR P2…) : aucune frequence ni tension ne part, d'ou
  // qu'elle vienne (palier, planning, veille, reglage manuel, annulation).
  if (action === 'frequency' || action === 'voltage') {
    const unsupported = tuningUnsupportedReason(miner.model);
    if (unsupported) throw new UnsafeHardwareValueError(unsupported.fr);
  }

  switch (action) {
    case 'frequency': {
      const chip = chipFamilyFor(miner, orgId);
      const range = CHIP_FREQ_RANGE[chip];
      if (!Number.isFinite(number) || number < range.min || number > range.max) {
        throw new UnsafeHardwareValueError(`Fréquence refusée : ${value} MHz sort de la plage sûre de la puce ${chip} (${range.min} à ${range.max} MHz).`);
      }
      return String(Math.round(number));
    }
    case 'voltage': {
      const chip = chipFamilyFor(miner, orgId);
      const min = CHIP_MIN_VOLTAGE[chip];
      const max = CHIP_MAX_VOLTAGE[chip];
      if (!Number.isFinite(number) || number < min || number > max) {
        throw new UnsafeHardwareValueError(`Tension refusée : ${value} mV sort de la plage sûre de la puce ${chip} (${min} à ${max} mV).`);
      }
      return String(Math.round(number));
    }
    case 'fan': {
      // Avalon : -1 rend la main a la regulation automatique.
      if (isCgminerFamily(miner) && number === -1) return '-1';
      if (!Number.isFinite(number) || number < FAN_MIN_PERCENT || number > 100) {
        throw new UnsafeHardwareValueError(`Ventilation refusée : ${value} % (de ${FAN_MIN_PERCENT} à 100 %). Pour laisser le mineur réguler seul, active le mode auto.`);
      }
      return String(Math.round(number));
    }
    case 'target-temp': {
      if (!Number.isFinite(number) || number < 40 || number > 90) {
        throw new UnsafeHardwareValueError(`Température cible refusée : ${value} °C (de 40 à 90 °C).`);
      }
      return String(Math.round(number));
    }
    case 'mode': {
      if (value !== '0' && value !== '1' && value !== '2') {
        throw new UnsafeHardwareValueError(`Mode refusé : « ${value} » (0 = éco, 1 = normal, 2 = performance).`);
      }
      return value;
    }
    case 'smart-speed': {
      if (value !== '0' && value !== '1') {
        throw new UnsafeHardwareValueError(`Valeur refusée pour la régulation automatique : « ${value} ».`);
      }
      return value;
    }
    case 'switchpool': {
      if (!Number.isInteger(number) || number < 0 || number > 9) {
        throw new UnsafeHardwareValueError(`Emplacement de pool refusé : « ${value} ».`);
      }
      return String(number);
    }
    default:
      return value;
  }
}
