import Image from 'next/image';
export function Brand({ small = false }: { small?: boolean }) {
  return <div className={`brand ${small ? 'brand-small' : ''}`} aria-label="Master Produções e Eventos"><Image loading="eager" unoptimized src="/master-logo.png" alt="Master produções e eventos" width="484" height="413" /></div>;
}
