import { AppError } from '@/domain/errors/AppError';
import { VeterinaryClient } from '../VeterinaryClient';
import {
  toWeekday,
  VeterinaryClinicConfigProvider,
  VeterinaryScheduleRulesProvider,
  VeterinaryServiceCatalog,
  VeterinaryStaffDirectory,
} from '../VeterinaryDirectory';
import { PetAccessAdapter } from '../../pets/PetAccessAdapter';
import { PetsClient } from '../../pets/PetsClient';

const BASE = 'https://vet.example.test';
const VET = 'vet-1';
const LUIS = 'emp-luis';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// Enruta por URL. Cada ruta devuelve una respuesta fija; lo no listado responde 404.
function routes(map: Record<string, () => Response>) {
  return jest.fn(async (url: string) => {
    const path = url.replace(BASE, '').split('?')[0];
    const handler = map[path];
    return handler ? handler() : json({ code: 'NOT_FOUND' }, 404);
  }) as unknown as typeof fetch;
}

function vetClient(fetchImpl: typeof fetch) {
  return new VeterinaryClient({ baseUrl: BASE, apiKey: 'clave', fetchImpl, timeoutMs: 1000 });
}

describe('VeterinaryClient', () => {
  it('404 se devuelve como null (recurso inexistente)', async () => {
    const client = vetClient(routes({}));
    await expect(client.get('/internal/veterinaries/x')).resolves.toBeNull();
  });

  it('envía la clave interna y omite los parámetros vacíos', async () => {
    const fetchImpl = jest.fn(async () => json([]));
    await vetClient(fetchImpl as unknown as typeof fetch).get('/internal/x', { a: '1', b: undefined });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/internal/x?a=1`);
    expect((init.headers as Record<string, string>)['X-Internal-Api-Key']).toBe('clave');
  });

  it('un 400 se propaga con el code que devuelve Veterinary', async () => {
    const client = vetClient(routes({ '/internal/x': () => json({ code: 'INVALID_SCHEDULE_RANGE', message: 'rango' }, 400) }));
    await expect(client.get('/internal/x')).rejects.toMatchObject({ status: 400, code: 'INVALID_SCHEDULE_RANGE' });
  });

  it('un 500 o una respuesta inválida se convierten en 503', async () => {
    const client = vetClient(routes({ '/internal/x': () => new Response('x', { status: 500 }) }));
    await expect(client.get('/internal/x')).rejects.toMatchObject({ status: 503 });
  });

  it('sin respuesta a tiempo → 503', async () => {
    const hang = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('abort'))));
    const client = new VeterinaryClient({ baseUrl: BASE, apiKey: 'k', fetchImpl: hang as unknown as typeof fetch, timeoutMs: 10 });
    const error = await client.get('/internal/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(503);
  });
});

describe('toWeekday', () => {
  it('convierte ISO (1 lunes … 7 domingo) a getUTCDay (0 domingo … 6 sábado)', () => {
    expect(toWeekday(1)).toBe(1);
    expect(toWeekday(6)).toBe(6);
    expect(toWeekday(7)).toBe(0);
  });
});

describe('VeterinaryClinicConfigProvider', () => {
  it('mapea la clínica y reduce el estado a ACTIVE/INACTIVE', async () => {
    const client = vetClient(
      routes({
        [`/internal/veterinaries/${VET}`]: () =>
          json({
            id: VET,
            name: 'Patitas suaves',
            status: 'UNDER_REVIEW',
            allowOnlineBooking: true,
            bookingRequiresConfirmation: true,
            cancellationMinHours: 4,
            timezone: 'America/Bogota',
            address: null,
            phone: null,
          }),
      })
    );
    const config = await new VeterinaryClinicConfigProvider(client).get(VET);
    expect(config).toMatchObject({ veterinaryId: VET, status: 'INACTIVE', allowOnlineBooking: true, timezone: 'America/Bogota' });
  });

  it('clínica inexistente → null', async () => {
    expect(await new VeterinaryClinicConfigProvider(vetClient(routes({}))).get('nope')).toBeNull();
  });
});

describe('VeterinaryServiceCatalog', () => {
  it('mapea el servicio y convierte el precio a número', async () => {
    const client = vetClient(
      routes({
        [`/internal/veterinaries/${VET}/services/svc-1`]: () =>
          json({
            id: 'svc-1',
            name: 'Consulta',
            durationMinutes: 30,
            price: '50000.00',
            active: true,
            bookableOnline: false,
            requiresLicense: false,
            employeeIds: [LUIS],
          }),
      })
    );
    const service = await new VeterinaryServiceCatalog(client).get(VET, 'svc-1');
    expect(service).toEqual({
      serviceId: 'svc-1',
      name: 'Consulta',
      durationMinutes: 30,
      price: 50000,
      active: true,
      bookableOnline: false,
      requiresLicense: false,
      eligibleEmployeeIds: [LUIS],
    });
  });

  it('servicio inexistente → null', async () => {
    expect(await new VeterinaryServiceCatalog(vetClient(routes({}))).get(VET, 'nope')).toBeNull();
  });

  it('listBookable pide a Veterinary solo activos y reservables en línea', async () => {
    const fetchImpl = jest.fn(async () => json([]));
    await new VeterinaryServiceCatalog(vetClient(fetchImpl as unknown as typeof fetch)).listBookable(VET);
    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe(`${BASE}/internal/veterinaries/${VET}/services?activeOnly=true&bookableOnline=true`);
  });
});

describe('VeterinaryStaffDirectory', () => {
  it('devuelve los permisos del miembro por userId; null si no es miembro', async () => {
    const client = vetClient(
      routes({
        [`/internal/veterinaries/${VET}/members`]: () =>
          json([{ employeeId: LUIS, userId: 'user-luis', name: null, permissions: ['APPOINTMENT_MANAGE'] }]),
      })
    );
    const directory = new VeterinaryStaffDirectory(client);
    expect(await directory.getPermissions(VET, 'user-luis')).toEqual(['APPOINTMENT_MANAGE']);
    expect(await directory.getPermissions(VET, 'otro')).toBeNull();
  });
});

describe('VeterinaryScheduleRulesProvider', () => {
  const RULES = {
    timezone: 'America/Bogota',
    businessHours: [
      { dayOfWeek: 1, opensAt: '08:00', closesAt: '12:00' },
      { dayOfWeek: 7, opensAt: '08:00', closesAt: '10:00' },
    ],
    employeeHours: [
      { employeeId: LUIS, dayOfWeek: 1, opensAt: '09:00', closesAt: '13:00' },
      { employeeId: LUIS, dayOfWeek: 2, opensAt: '09:00', closesAt: '13:00' },
    ],
    blocks: [{ employeeId: null, startsAt: '2026-12-07T17:00:00Z', endsAt: '2026-12-07T18:00:00Z', reason: 'Almuerzo' }],
  };

  function provider(rules: unknown, members: unknown[] = []) {
    const client = vetClient(
      routes({
        [`/internal/veterinaries/${VET}/schedule-rules`]: () => json(rules, rules === null ? 404 : 200),
        [`/internal/veterinaries/${VET}/members`]: () => json(members),
      })
    );
    return new VeterinaryScheduleRulesProvider(client);
  }

  const query = { veterinaryId: VET, from: new Date('2026-12-07T05:00:00Z'), to: new Date('2026-12-08T05:00:00Z') };

  it('convierte dayOfWeek a weekday, agrupa las horas por empleado y devuelve los bloqueos como fechas', async () => {
    const rules = await provider(RULES, [{ employeeId: LUIS, userId: 'u', name: 'Ana Pérez', permissions: [] }]).getScheduleRules(query);

    expect(rules.timezone).toBe('America/Bogota');
    expect(rules.businessHours).toEqual([
      { weekday: 1, open: '08:00', close: '12:00' },
      { weekday: 0, open: '08:00', close: '10:00' }, // domingo: ISO 7 → 0
    ]);
    expect(rules.employees).toEqual([
      {
        employeeId: LUIS,
        employeeName: 'Ana Pérez',
        hours: [
          { weekday: 1, open: '09:00', close: '13:00' },
          { weekday: 2, open: '09:00', close: '13:00' },
        ],
      },
    ]);
    expect(rules.blocks[0].startsAt).toEqual(new Date('2026-12-07T17:00:00Z'));
    expect(rules.blocks[0].employeeId).toBeNull();
  });

  it('si el nombre del empleado no viene (null), usa su employeeId', async () => {
    const rules = await provider(RULES, [{ employeeId: LUIS, userId: 'u', name: null, permissions: [] }]).getScheduleRules(query);
    expect(rules.employees[0].employeeName).toBe(LUIS);
  });

  it('clínica inexistente → 404', async () => {
    await expect(provider(null).getScheduleRules(query)).rejects.toMatchObject({ status: 404 });
  });
});

describe('PetAccessAdapter', () => {
  const PET = 'pet-1';

  function adapter(pets: unknown[], shared: unknown) {
    const petsFetch = routes({
      '/internal/pets/batch': () => json(pets),
    });
    const vet = vetClient(
      routes({
        [`/internal/veterinaries/${VET}/patients/${PET}/shared`]: () => json(shared),
      })
    );
    const petsClient = new PetsClient({ baseUrl: BASE, apiKey: 'clave', fetchImpl: petsFetch, timeoutMs: 1000 });
    return new PetAccessAdapter(petsClient, vet);
  }

  it('getPet devuelve nombre y dueño desde Pets', async () => {
    const pet = await adapter([{ id: PET, name: 'Toby', ownerId: 'owner-1' }], { shared: true }).getPet(PET);
    expect(pet).toEqual({ petId: PET, name: 'Toby', ownerUserId: 'owner-1' });
  });

  it('getPet de una mascota que Pets no conoce → null', async () => {
    expect(await adapter([], { shared: true }).getPet(PET)).toBeNull();
  });

  it('isSharedWithClinic devuelve el valor de Veterinary', async () => {
    expect(await adapter([], { shared: true }).isSharedWithClinic(PET, VET)).toBe(true);
    expect(await adapter([], { shared: false }).isSharedWithClinic(PET, VET)).toBe(false);
  });
});
