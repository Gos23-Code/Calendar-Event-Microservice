import { PubSubMessageType } from '../enums/PubSubMessageType';
import { ActorType, OriginApp } from '../services/eventActor';

// Forma exacta del `DomainEvent` que espera el notification-microservice:
// eventType a nivel raíz enruta al handler, payload queda abierto por dominio.
export interface CalendarEventMessage {
  eventType: PubSubMessageType;
  userId: string;
  payload: Record<string, unknown>;
  occurredAt: string;
  metadata: {
    version: '1.1';
    actorType: ActorType;
    actorId: string | null;
    originApp: OriginApp;
  };
}

export interface IEventPublisher {
  publish(message: CalendarEventMessage): Promise<string>;
}
