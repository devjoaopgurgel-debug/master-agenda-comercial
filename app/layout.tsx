import type { Metadata, Viewport } from 'next';
import './globals.css';
import './workspace-refresh.css';
import './ux-simplify.css';
import './master-studio.css';
import './studio-theme.css';
import './technical-settings.css';
import './lead-center.css';
export const metadata: Metadata = { title: 'Master • Agenda Comercial', description: 'Agenda do setor comercial da Master Produções e Eventos.', manifest: '/manifest.webmanifest', robots: { index: false, follow: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#111111' };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="pt-BR"><body>{children}</body></html>; }
