import { AppError } from '@/domain/errors/AppError';
import { ListBookableServicesUseCase } from '../ListBookableServicesUseCase';
import { clinicPrincipal, makeDeps, ownerPrincipal, VET } from './fakes';

async function expectAppError(promise: Promise<unknown>, status: number, code: string) {
  await expect(promise).rejects.toBeInstanceOf(AppError);
  await expect(promise).rejects.toMatchObject({ status, code });
}

function useCaseWith(options: Parameters<typeof makeDeps>[0] = {}) {
  const deps = makeDeps(options);
  return { useCase: new ListBookableServicesUseCase({ clinicConfig: deps.clinicConfig, catalog: deps.catalog }), deps };
}

describe('ListBookableServicesUseCase', () => {
  it('el dueño recibe solo los servicios activos y reservables en línea', async () => {
    const { useCase } = useCaseWith({ serviceActive: true, serviceBookableOnline: true });
    const services = await useCase.execute(ownerPrincipal(), VET);
    expect(services.length).toBeGreaterThan(0);
    expect(services.every((s) => s.active && s.bookableOnline)).toBe(true);
  });

  it('si ningún servicio es reservable en línea, la lista queda vacía (no es error)', async () => {
    const { useCase } = useCaseWith({ serviceBookableOnline: false });
    await expect(useCase.execute(ownerPrincipal(), VET)).resolves.toEqual([]);
  });

  it('un token de clínica no puede listar para el dueño → 403 OWNER_TOKEN_REQUIRED', async () => {
    const { useCase } = useCaseWith();
    await expectAppError(useCase.execute(clinicPrincipal(), VET), 403, 'OWNER_TOKEN_REQUIRED');
  });

  it('clínica inexistente → 404', async () => {
    const { useCase } = useCaseWith({ config: null });
    await expectAppError(useCase.execute(ownerPrincipal(), VET), 404, 'NOT_FOUND');
  });

  it('clínica no activa → 403 VETERINARY_NOT_ACTIVE', async () => {
    const { useCase } = useCaseWith({ config: { status: 'INACTIVE' } });
    await expectAppError(useCase.execute(ownerPrincipal(), VET), 403, 'VETERINARY_NOT_ACTIVE');
  });

  it('clínica que no acepta reservas en línea → 403 ONLINE_BOOKING_DISABLED', async () => {
    const { useCase } = useCaseWith({ config: { allowOnlineBooking: false } });
    await expectAppError(useCase.execute(ownerPrincipal(), VET), 403, 'ONLINE_BOOKING_DISABLED');
  });
});
