import { AppError } from '@/domain/errors/AppError';
import { ClinicConfig, IClinicConfigProvider } from '@/domain/interfaces/IClinicConfigProvider';
import { IServiceCatalog, ServiceInfo } from '@/domain/interfaces/IServiceCatalog';
import { GetScheduleRulesQuery, IScheduleRulesProvider } from '@/domain/interfaces/IScheduleRulesProvider';
import { IStaffDirectory } from '@/domain/interfaces/IStaffDirectory';
import { DailyHours, EmployeeSchedule, ScheduleRules } from '@/domain/services/availability';
import { VeterinaryClient } from './VeterinaryClient';

// Adaptadores de los puertos de agenda hacia los endpoints internos de Veterinary
// (docs/FASE_5_AGENDA.md, sección 5). Reemplazan los datos de prueba de la semilla.

interface ClinicBody {
  id: string;
  name: string;
  status: string;
  allowOnlineBooking: boolean;
  bookingRequiresConfirmation: boolean;
  cancellationMinHours: number;
  timezone: string;
  address: string | null;
  phone: string | null;
}

interface ServiceBody {
  id: string;
  name: string;
  durationMinutes: number;
  price: number | null;
  active: boolean;
  bookableOnline: boolean;
  requiresLicense: boolean;
  employeeIds: string[];
}

interface MemberBody {
  employeeId: string;
  userId: string;
  name: string | null;
  permissions: string[];
}

interface HoursRow {
  dayOfWeek: number;
  opensAt: string;
  closesAt: string;
}

interface ScheduleBody {
  timezone: string;
  businessHours: HoursRow[];
  employeeHours: ({ employeeId: string } & HoursRow)[];
  blocks: { employeeId: string | null; startsAt: string; endsAt: string }[];
}

const enc = encodeURIComponent;

// Veterinary usa ISO (1 = lunes … 7 = domingo); la disponibilidad usa el getUTCDay() de JS (0 = domingo … 6 = sábado).
export function toWeekday(dayOfWeek: number): number {
  return dayOfWeek % 7;
}

async function fetchMembers(vet: VeterinaryClient, veterinaryId: string): Promise<MemberBody[]> {
  const body = (await vet.get(`/internal/veterinaries/${enc(veterinaryId)}/members`)) as MemberBody[] | null;
  return body ?? [];
}

export class VeterinaryClinicConfigProvider implements IClinicConfigProvider {
  constructor(private readonly vet: VeterinaryClient) {}

  async get(veterinaryId: string): Promise<ClinicConfig | null> {
    const body = (await this.vet.get(`/internal/veterinaries/${enc(veterinaryId)}`)) as ClinicBody | null;
    if (!body) return null;
    return {
      veterinaryId: body.id,
      name: body.name,
      address: body.address,
      phone: body.phone,
      // Veterinary tiene 6 estados; para reservas solo importa si la clínica está ACTIVE.
      status: body.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
      allowOnlineBooking: body.allowOnlineBooking,
      bookingRequiresConfirmation: body.bookingRequiresConfirmation,
      cancellationMinHours: body.cancellationMinHours,
      timezone: body.timezone,
    };
  }
}

function toServiceInfo(body: ServiceBody): ServiceInfo {
  return {
    serviceId: body.id,
    name: body.name,
    durationMinutes: body.durationMinutes,
    price: body.price === null ? null : Number(body.price),
    active: body.active,
    bookableOnline: body.bookableOnline,
    requiresLicense: body.requiresLicense,
    eligibleEmployeeIds: [...body.employeeIds],
  };
}

export class VeterinaryServiceCatalog implements IServiceCatalog {
  constructor(private readonly vet: VeterinaryClient) {}

  async get(veterinaryId: string, serviceId: string): Promise<ServiceInfo | null> {
    const body = (await this.vet.get(
      `/internal/veterinaries/${enc(veterinaryId)}/services/${enc(serviceId)}`
    )) as ServiceBody | null;
    return body ? toServiceInfo(body) : null;
  }

  async listBookable(veterinaryId: string): Promise<ServiceInfo[]> {
    const body = (await this.vet.get(`/internal/veterinaries/${enc(veterinaryId)}/services`, {
      activeOnly: 'true',
      bookableOnline: 'true',
    })) as ServiceBody[] | null;
    return (body ?? []).map(toServiceInfo);
  }
}

export class VeterinaryStaffDirectory implements IStaffDirectory {
  constructor(private readonly vet: VeterinaryClient) {}

  async getPermissions(veterinaryId: string, userId: string): Promise<string[] | null> {
    const members = await fetchMembers(this.vet, veterinaryId);
    const member = members.find((m) => m.userId === userId);
    return member ? [...member.permissions] : null;
  }
}

export class VeterinaryScheduleRulesProvider implements IScheduleRulesProvider {
  constructor(private readonly vet: VeterinaryClient) {}

  async getScheduleRules(query: GetScheduleRulesQuery): Promise<ScheduleRules> {
    const [body, members] = await Promise.all([
      this.vet.get(`/internal/veterinaries/${enc(query.veterinaryId)}/schedule-rules`, {
        from: query.from.toISOString(),
        to: query.to.toISOString(),
        employeeId: query.employeeId,
      }) as Promise<ScheduleBody | null>,
      fetchMembers(this.vet, query.veterinaryId),
    ]);

    if (!body) {
      throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado');
    }

    // Veterinary ya aplica la regla de horas efectivas: si el empleado no tiene filas propias,
    // trae una copia del horario de la clínica con su employeeId. Aquí solo se agrupa por empleado.
    const names = new Map(members.map((m) => [m.employeeId, m.name]));
    const grouped = new Map<string, DailyHours[]>();
    for (const row of body.employeeHours) {
      const hours = grouped.get(row.employeeId) ?? [];
      hours.push({ weekday: toWeekday(row.dayOfWeek), open: row.opensAt, close: row.closesAt });
      grouped.set(row.employeeId, hours);
    }
    const employees: EmployeeSchedule[] = [...grouped].map(([employeeId, hours]) => ({
      employeeId,
      employeeName: names.get(employeeId) ?? employeeId,
      hours,
    }));

    return {
      timezone: body.timezone,
      businessHours: body.businessHours.map((h) => ({
        weekday: toWeekday(h.dayOfWeek),
        open: h.opensAt,
        close: h.closesAt,
      })),
      employees,
      blocks: body.blocks.map((b) => ({
        employeeId: b.employeeId,
        startsAt: new Date(b.startsAt),
        endsAt: new Date(b.endsAt),
      })),
    };
  }
}
