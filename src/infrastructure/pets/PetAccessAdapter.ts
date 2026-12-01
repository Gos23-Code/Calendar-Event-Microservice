import { IPetAccessProvider, PetInfo } from '@/domain/interfaces/IPetAccessProvider';
import { IPetDirectory } from '@/domain/interfaces/IPetDirectory';
import { VeterinaryClient } from '../veterinary/VeterinaryClient';

// Datos de una mascota desde sus servicios reales:
// - nombre y dueño: Pets (POST /internal/pets/batch)
// - compartida con la clínica: Veterinary (GET .../patients/{petId}/shared)
export class PetAccessAdapter implements IPetAccessProvider {
  constructor(
    private readonly pets: IPetDirectory,
    private readonly vet: VeterinaryClient
  ) {}

  async getPet(petId: string): Promise<PetInfo | null> {
    const found = await this.pets.getPets([petId]);
    const pet = found.get(petId);
    return pet ? { petId: pet.id, name: pet.name, ownerUserId: pet.ownerId } : null;
  }

  async isSharedWithClinic(petId: string, veterinaryId: string): Promise<boolean> {
    const body = (await this.vet.get(
      `/internal/veterinaries/${encodeURIComponent(veterinaryId)}/patients/${encodeURIComponent(petId)}/shared`
    )) as { shared?: boolean } | null;
    return body?.shared === true;
  }
}
