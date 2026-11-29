import { EventEmitter } from 'node:events';

/** In-process change notifications. SSE connections listen here. With one server process this is enough; with two, replace the emit with Postgres LISTEN/NOTIFY. */
export const changes = new EventEmitter();
changes.setMaxListeners(0);
export type ChangeKind = 'orders' | 'menu' | 'places' | 'floor';
export const announce = (kind: ChangeKind) => { changes.emit('change', kind); };
