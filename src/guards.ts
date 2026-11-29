import type { FastifyRequest } from 'fastify';
import type { Role } from './auth.ts';
import { HttpError } from './http.ts';

/** preHandler factory: logged in, and (if roles are given) one of those roles. */
export const need = (...roles: Role[]) => async (req: FastifyRequest) => {
  if (!req.user) throw new HttpError(401, 'login_required', 'Please log in');
  if (roles.length && !roles.includes(req.user.role)) throw new HttpError(403, 'forbidden', 'Your role cannot do this');
};
export const STAFF: Role[] = ['waiter', 'kitchen', 'billing', 'owner'];
export const FRONT: Role[] = ['waiter', 'billing', 'owner'];     // everyone who takes orders or money at the front
