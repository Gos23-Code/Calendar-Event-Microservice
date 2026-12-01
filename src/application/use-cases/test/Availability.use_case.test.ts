import { AppError } from '@/domain/errors/AppError';
import { AvailabilityUseCase, MAX_AVAILABILITY_DAYS } from '../AvailabilityUseCase';
import { clinicPrincipal, LUIS, makeDeps, makeRecord, NOW, ownerPrincipal, SERVICE, SLOT_10AM, VET } from './fakes';

async function expectAppError(promise: Promise<unknown>, status: number, code: string) {
  await expect(promise).rejects.toBeInstanceOf(AppError);
  await expect(promise).rejects.toMatchObject({ status, code });
}

function useCaseWith(options: Parameters<typeof makeDeps>[0] = {}) {
  const deps = makeDeps(options);
  return new AvailabilityUseCase({
    clinicConfig: deps.clinicConfig,
    catalog: deps.catalog,
    rules: deps.rules,
    appointments: deps.appointments,
    now: () => NOW,
  });
}

// Lunes 2026-12-07 (la fixture: Luis y Sara de 8 a 17 con almuerzo de 12 a 13; Camila no es elegible).
const MON = { veterinaryId: VET, serviceId: SERVICE, from: '2026-12-07', to: '2026-12-07' };

describe('AvailabilityUseCase', () => {
  it('devuelve los días con sus franjas libres (32 para el lunes: Luis 16 + Sara 16)', async () => {
    const days = await useCaseWith().execute(ownerPrincipal(), MON);

    expect(days).toHaveLength(1);
    expect(days[0].date).toBe('2026-12-07');
    expect(days[0].slots).toHaveLength(32);
  });

  it('solo ofrece empleados elegibles para el servicio (Camila no aparece)', async () => {
    const [day] = await useCaseWith().execute(ownerPrincipal(), MON);
    expect(day.slots.every((s) => s.employeeId === LUIS || s.employeeId !== 'cccccccc-0000-4000-8000-000000000003')).toBe(true);
    expect(day.slots.some((s) => s.employeeId === 'cccccccc-0000-4000-8000-000000000003')).toBe(false);
  });

  it('una cita activa quita su franja', async () => {
    const repo = (await import('./fakes')).InMemoryAppointmentRepository;
    const useCase = useCaseWith({ repo: new repo([makeRecord({ employeeId: LUIS })]) });

    const [day] = await useCase.execute(ownerPrincipal(), MON);
    expect(day.slots).toHaveLength(31);
    expect(day.slots.some((s) => s.employeeId === LUIS && s.startsAt.getTime() === SLOT_10AM.getTime())).toBe(false);
  });

  it('el rango "to" es inclusivo y devuelve un día por cada fecha', async () => {
    const days = await useCaseWith().execute(ownerPrincipal(), { ...MON, from: '2026-12-07', to: '2026-12-08' });
    expect(days.map((d) => d.date)).toEqual(['2026-12-07', '2026-12-08']);
  });

  it('un día cerrado (domingo) viene con slots vacíos, no se omite', async () => {
    const days = await useCaseWith().execute(ownerPrincipal(), { ...MON, from: '2026-12-06', to: '2026-12-07' });
    expect(days[0]).toEqual({ date: '2026-12-06', slots: [] });
    expect(days[1].slots.length).toBeGreaterThan(0);
  });

  it('las franjas son instantes UTC (la app convierte a Bogotá)', async () => {
    const [day] = await useCaseWith().execute(ownerPrincipal(), MON);
    expect(day.slots[0].startsAt.toISOString().endsWith('Z')).toBe(true);
  });

  it('token de clínica → 403 OWNER_TOKEN_REQUIRED', async () => {
    await expectAppError(useCaseWith().execute(clinicPrincipal(), MON), 403, 'OWNER_TOKEN_REQUIRED');
  });

  it('clínica no activa → 403 VETERINARY_NOT_ACTIVE', async () => {
    await expectAppError(
      useCaseWith({ config: { status: 'INACTIVE' } }).execute(ownerPrincipal(), MON),
      403,
      'VETERINARY_NOT_ACTIVE'
    );
  });

  it('reservas en línea apagadas → 403 ONLINE_BOOKING_DISABLED', async () => {
    await expectAppError(
      useCaseWith({ config: { allowOnlineBooking: false } }).execute(ownerPrincipal(), MON),
      403,
      'ONLINE_BOOKING_DISABLED'
    );
  });

  it('servicio no reservable en línea → 409 SERVICE_NOT_BOOKABLE', async () => {
    await expectAppError(
      useCaseWith({ serviceBookableOnline: false }).execute(ownerPrincipal(), MON),
      409,
      'SERVICE_NOT_BOOKABLE'
    );
  });

  it('servicio inexistente → 404 SERVICE_NOT_FOUND', async () => {
    await expectAppError(
      useCaseWith().execute(ownerPrincipal(), { ...MON, serviceId: 'no-existe' }),
      404,
      'SERVICE_NOT_FOUND'
    );
  });

  it('sin from o to, o con formato inválido → 400 VALIDATION_ERROR', async () => {
    const useCase = useCaseWith();
    await expectAppError(useCase.execute(ownerPrincipal(), { ...MON, from: null }), 400, 'VALIDATION_ERROR');
    await expectAppError(useCase.execute(ownerPrincipal(), { ...MON, to: '07/12/2026' }), 400, 'VALIDATION_ERROR');
    await expectAppError(useCase.execute(ownerPrincipal(), { ...MON, to: '2026-02-30' }), 400, 'VALIDATION_ERROR');
  });

  it('to anterior a from → 400 VALIDATION_ERROR', async () => {
    await expectAppError(
      useCaseWith().execute(ownerPrincipal(), { ...MON, from: '2026-12-08', to: '2026-12-07' }),
      400,
      'VALIDATION_ERROR'
    );
  });

  it(`rango mayor a ${MAX_AVAILABILITY_DAYS} días → 400 VALIDATION_ERROR`, async () => {
    await expectAppError(
      useCaseWith().execute(ownerPrincipal(), { ...MON, from: '2026-12-01', to: '2027-01-15' }),
      400,
      'VALIDATION_ERROR'
    );
  });
});
