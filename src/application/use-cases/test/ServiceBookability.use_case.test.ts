import { AppError } from '@/domain/errors/AppError';
import { RequestAppointmentUseCase } from '../RequestAppointmentUseCase';
import { CreateClinicAppointmentUseCase } from '../CreateClinicAppointmentUseCase';
import { clinicPrincipal, LUIS, makeDeps, ownerPrincipal, PET, SERVICE, SLOT_10AM, VET } from './fakes';

async function expectAppError(promise: Promise<unknown>, status: number, code: string) {
  await expect(promise).rejects.toBeInstanceOf(AppError);
  await expect(promise).rejects.toMatchObject({ status, code });
}

const ownerInput = { veterinaryId: VET, serviceId: SERVICE, petId: PET, startsAt: SLOT_10AM };
const clinicInput = { veterinaryId: VET, serviceId: SERVICE, petId: PET, employeeId: LUIS, startsAt: SLOT_10AM };

describe('reservabilidad de servicios', () => {
  describe('el dueño (reserva en línea)', () => {
    it('un servicio activo y reservable en línea se reserva', async () => {
      const useCase = new RequestAppointmentUseCase(makeDeps());
      await expect(useCase.execute(ownerPrincipal(), ownerInput)).resolves.toBeDefined();
    });

    it('un servicio desactivado → 409 SERVICE_NOT_BOOKABLE', async () => {
      const useCase = new RequestAppointmentUseCase(makeDeps({ serviceActive: false }));
      await expectAppError(useCase.execute(ownerPrincipal(), ownerInput), 409, 'SERVICE_NOT_BOOKABLE');
    });

    it('un servicio que la clínica no ofrece en línea → 409 SERVICE_NOT_BOOKABLE', async () => {
      const useCase = new RequestAppointmentUseCase(makeDeps({ serviceBookableOnline: false }));
      await expectAppError(useCase.execute(ownerPrincipal(), ownerInput), 409, 'SERVICE_NOT_BOOKABLE');
    });
  });

  describe('la clínica (reserva manual)', () => {
    it('un servicio activo aunque no esté en línea se agenda', async () => {
      const useCase = new CreateClinicAppointmentUseCase(makeDeps({ serviceBookableOnline: false }));
      await expect(useCase.execute(clinicPrincipal(), clinicInput)).resolves.toBeDefined();
    });

    it('un servicio desactivado → 409 SERVICE_INACTIVE', async () => {
      const useCase = new CreateClinicAppointmentUseCase(makeDeps({ serviceActive: false }));
      await expectAppError(useCase.execute(clinicPrincipal(), clinicInput), 409, 'SERVICE_INACTIVE');
    });
  });
});
