import { GetServerSideProps } from 'next';

// La rentabilité est intégrée au tableau de bord (carte « Brut / jour »).
// Redirection serveur pour les anciens liens.
export const getServerSideProps: GetServerSideProps = async () => {
  return { redirect: { destination: '/dashboard', permanent: false } };
};

export default function ProfitabilityPage() { return null; }
