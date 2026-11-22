import type { FastifyInstance } from 'fastify';
import { evaluateDataRights } from '@synodos/domain';
import { VENUE_REGISTRY } from '@synodos/venues';
import type { Db } from '../db/pool';
import { requireAuth } from '../http/security';
import { loadDataRightsPolicy } from '../trading/referenceData';

export function registerVenueRoutes(app: FastifyInstance, db: Db, now: () => Date): void {
  app.get('/venues', { preHandler: requireAuth }, async () => {
    const items = [];
    for (const v of VENUE_REGISTRY) {
      const policy = await loadDataRightsPolicy(db, v.venue);
      const display = evaluateDataRights(policy, {
        venue: v.venue,
        category: 'ORDER_BOOKS',
        purpose: 'CUSTOMER_DISPLAY',
        form: 'NORMALIZED',
        at: now(),
      });
      items.push({
        ...v,
        dataRights: {
          policyId: policy?.policyId ?? null,
          version: policy?.version ?? null,
          status: policy?.status ?? 'MISSING',
          customerDisplay: display,
        },
      });
    }
    return { items };
  });
}
