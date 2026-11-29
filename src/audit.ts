import type { Db, Tx } from './db.ts';

export type AuditEntry = { actorId?: string | null; actorRole?: string | null; action: string; entity?: string; entityId?: string; detail?: Record<string, unknown>; ip?: string };

export async function audit(db: Db | Tx, e: AuditEntry): Promise<void> {
  await db.query(
    'insert into audit_log (actor_id, actor_role, action, entity, entity_id, detail, ip) values ($1, $2, $3, $4, $5, $6, $7)',
    [e.actorId ?? null, e.actorRole ?? null, e.action, e.entity ?? null, e.entityId ?? null, JSON.stringify(e.detail ?? {}), e.ip ?? null],
  );
}
