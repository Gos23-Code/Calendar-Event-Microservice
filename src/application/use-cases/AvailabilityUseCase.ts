import { Principal } from '@/domain/entities/Principal';
import { AppError } from '@/domain/errors/AppError';
import { IAppointmentRepository } from '@/domain/interfaces/IAppointmentRepository';
import { IClinicConfigProvider } from '@/domain/interfaces/IClinicConfigProvider';
import { IScheduleRulesProvider } from '@/domain/interfaces/IScheduleRulesProvider';
import { IServiceCatalog } from '@/domain/interfaces/IServiceCatalog';
import { AvailabilitySlot, computeAvailability } from '@/domain/services/availability';
import { zonedDateTimeToUtc } from '@/shared/utils/zonedTime';
import { APP_MIN_LEAD_MINUTES } from './RequestAppointmentUseCase';

// Máximo de días por consulta (el front pide 5 cada vez).
export const MAX_AVAILABILITY_DAYS = 31;

export interface AvailabilityDay {
  date: string; // YYYY-MM-DD en hora de la clínica
  slots: AvailabilitySlot[];
}

export interface AvailabilityInput {
  veterinaryId: string;
  serviceId: string;
  from: string | null; // YYYY-MM-DD, inclusivo
  to: string | null; // YYYY-MM-DD, inclusivo
}

interface Day {
  y: number;
  m: number;
  d: number;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseDay(value: string | null, field: string): Day {
  if (value === null || !DAY_PATTERN.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `El campo ${field} debe tener formato YYYY-MM-DD`);
  }
  const [y, m, d] = value.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new AppError(400, 'VALIDATION_ERROR', `El campo ${field} no es una fecha válida`);
  }
  return { y, m, d };
}

function addDays(day: Day, n: number): Day {
  const date = new Date(Date.UTC(day.y, day.m - 1, day.d + n));
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function formatDay(day: Day): string {
  return `${day.y}-${String(day.m).padStart(2, '0')}-${String(day.d).padStart(2, '0')}`;
}

export class AvailabilityUseCase {
  constructor(
    private readonly deps: {
      clinicConfig: IClinicConfigProvider;
      catalog: IServiceCatalog;
      rules: IScheduleRulesProvider;
      appointments: IAppointmentRepository;
      now: () => Date;
    }
  ) {}

  async execute(principal: Principal, input: AvailabilityInput): Promise<AvailabilityDay[]> {
    if (principal.kind !== 'USER') {
      throw new AppError(403, 'OWNER_TOKEN_REQUIRED', 'Esta operación requiere un token de dueño');
    }

    const config = await this.deps.clinicConfig.get(input.veterinaryId);
    if (!config) {
      throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado');
    }
    if (config.status !== 'ACTIVE') {
      throw new AppError(403, 'VETERINARY_NOT_ACTIVE', 'La clínica no está activa');
    }
    if (!config.allowOnlineBooking) {
      throw new AppError(403, 'ONLINE_BOOKING_DISABLED', 'La clínica no acepta reservas en línea');
    }

    const service = await this.deps.catalog.get(input.veterinaryId, input.serviceId);
    if (!service) {
      throw new AppError(404, 'SERVICE_NOT_FOUND', 'El servicio no existe en esta clínica');
    }
    if (!service.active || !service.bookableOnline) {
      throw new AppError(409, 'SERVICE_NOT_BOOKABLE', 'El servicio no está disponible para reservas en línea');
    }

    const from = parseDay(input.from, 'from');
    const to = parseDay(input.to, 'to');
    const span = Math.round((Date.UTC(to.y, to.m - 1, to.d) - Date.UTC(from.y, from.m - 1, from.d)) / 86_400_000) + 1;
    if (span <= 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'El campo to debe ser igual o posterior a from');
    }
    if (span > MAX_AVAILABILITY_DAYS) {
      throw new AppError(400, 'VALIDATION_ERROR', `El rango no puede superar ${MAX_AVAILABILITY_DAYS} días`);
    }

    const tz = config.timezone;
    const rangeStart = zonedDateTimeToUtc(from.y, from.m, from.d, 0, 0, tz);
    const afterTo = addDays(to, 1);
    const rangeEnd = zonedDateTimeToUtc(afterTo.y, afterTo.m, afterTo.d, 0, 0, tz);

    const [rules, appointments] = await Promise.all([
      this.deps.rules.getScheduleRules({ veterinaryId: input.veterinaryId, from: rangeStart, to: rangeEnd }),
      this.deps.appointments.findActive(input.veterinaryId, rangeStart, rangeEnd),
    ]);

    const now = this.deps.now();
    const days: AvailabilityDay[] = [];

    for (let i = 0; i < span; i++) {
      const day = addDays(from, i);
      const date = formatDay(day);
      // Solo empleados que Veterinary declara elegibles para el servicio.
      const slots = computeAvailability(
        { date, durationMinutes: service.durationMinutes, now, minLeadMinutes: APP_MIN_LEAD_MINUTES },
        rules,
        appointments
      ).filter((slot) => service.eligibleEmployeeIds.includes(slot.employeeId));
      days.push({ date, slots });
    }

    return days;
  }
}
