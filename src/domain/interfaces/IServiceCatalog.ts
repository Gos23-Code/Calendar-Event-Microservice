// Catálogo de servicios de una clínica. Lo define cada clínica en Veterinary (Fase 5):
// duración, precio, si exige licencia y qué empleados pueden prestarlo.
export interface ServiceInfo {
  serviceId: string;
  name: string;
  durationMinutes: number;
  price: number | null;
  requiresLicense: boolean;
  active: boolean; // false = desactivado por la clínica: no se puede reservar, pero las citas existentes sí
  bookableOnline: boolean; // false = la clínica no lo ofrece para reservas desde la app
  eligibleEmployeeIds: string[]; // solo estos empleados ofrecen franjas para el servicio
}

export interface IServiceCatalog {
  get(veterinaryId: string, serviceId: string): Promise<ServiceInfo | null>;
  // Servicios que el dueño puede reservar en línea (activos y bookableOnline).
  listBookable(veterinaryId: string): Promise<ServiceInfo[]>;
}
