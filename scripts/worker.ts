import { loadEnvFile } from 'node:process';
import { processJobs } from '../lib/server/jobs';
try{loadEnvFile('.env.local');}catch{/* Host environment. */}
if(!process.env.DATABASE_URL)throw new Error('O worker separado exige DATABASE_URL. PGlite local deve ser aberto por um único processo; o painel local gera lembretes ao consultar notificações.');
console.log('Processando a fila de integrações e lembretes.');console.log(await processJobs());process.exit(0);
