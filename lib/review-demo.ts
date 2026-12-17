/** 
 * Acesso de demonstração somente no PGlite isolado de revisão.
 * Não pode ser habilitado no servidor de produção, nem com um env flag acidental.
 */
export const REVIEW_DEMO_DB_NAME = 'MasterStudioReportsReview20261125';

export function isLocalReviewDemo(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'development' &&
    env.MASTER_REVIEW_DEMO === 'true' &&
    /^[\w-]{43}$/.test(env.REVIEW_DEMO_PASSWORD ?? '') &&
    !!env.REVIEW_DEMO_ADMIN_EMAIL &&
    !!env.REVIEW_DEMO_SELLER_EMAIL &&
    env.DATABASE_URL === '' &&
    env.PGLITE_PATH?.replaceAll('\\','/').split('/').at(-1) === REVIEW_DEMO_DB_NAME &&
    env.APP_URL === 'http://127.0.0.1:3100';
}
