import { Principal } from '@/domain/entities/Principal';
import { AppError } from '@/domain/errors/AppError';
import { IClinicConfigProvider } from '@/domain/interfaces/IClinicConfigProvider';
import { IServiceCatalog, ServiceInfo } from '@/domain/interfaces/IServiceCatalog';

// GET /api/veterinaries/{id}/services (dueño): servicios que puede reservar en línea.
// Solo si la clínica está ACTIVE y acepta reservas en línea.
export class ListBookableServicesUseCase {
  constructor(
    private readonly deps: {
      clinicConfig: IClinicConfigProvider;
      catalog: IServiceCatalog;
    }
  ) {}

  async execute(principal: Principal, veterinaryId: string): Promise<ServiceInfo[]> {
    if (principal.kind !== 'USER') {
      throw new AppError(403, 'OWNER_TOKEN_REQUIRED', 'Esta operación requiere un token de dueño');
    }

    const config = await this.deps.clinicConfig.get(veterinaryId);
    if (!config) {
      throw new AppError(404, 'NOT_FOUND', 'Recurso no encontrado');
    }
    if (config.status !== 'ACTIVE') {
      throw new AppError(403, 'VETERINARY_NOT_ACTIVE', 'La clínica no está activa');
    }
    if (!config.allowOnlineBooking) {
      throw new AppError(403, 'ONLINE_BOOKING_DISABLED', 'La clínica no acepta reservas en línea');
    }

    return this.deps.catalog.listBookable(veterinaryId);
  }
}
