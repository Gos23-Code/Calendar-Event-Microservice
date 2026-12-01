import { Principal } from '../entities/Principal';

// Quién originó la acción que genera el evento (ACTOR_TYPE_EN_EVENTOS.md).
// Notificaciones lo usa para calcular origin_app: USER/SYSTEM → MyAnimaLog, VETERINARY → MyAnimaLogVet.
export type ActorType = 'USER' | 'VETERINARY' | 'SYSTEM';

export interface EventActor {
  type: ActorType;
  id: string | null; // sub si USER, vet_id si VETERINARY, null si SYSTEM
}

// Sale siempre del token validado, nunca del body.
export function actorFromPrincipal(principal: Principal): EventActor {
  if (principal.kind === 'VETERINARY') {
    return { type: 'VETERINARY', id: principal.vetId };
  }
  return { type: 'USER', id: principal.userId };
}

// Jobs y crons: no hay petición de usuario.
export const SYSTEM_ACTOR: EventActor = { type: 'SYSTEM', id: null };

// App de origen de la notificación (ACTOR_TYPE_EN_EVENTOS.md, sección 6).
export type OriginApp = 'MyAnimaLog' | 'MyAnimaLogVet';

export function originAppFor(actor: EventActor): OriginApp {
  return actor.type === 'VETERINARY' ? 'MyAnimaLogVet' : 'MyAnimaLog';
}
