/**
 * Ancienne page Records.
 *
 * Les records ont rejoint la page Analyse : un record et un diagnostic
 * repondent a la meme question. La route reste valide pour les liens deja
 * partages et les notifications envoyees avant la fusion.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/router';

export default function RecordsRedirect() {
  const router = useRouter();
  useEffect(() => {
    void router.replace('/advisor');
  }, [router]);
  return null;
}
