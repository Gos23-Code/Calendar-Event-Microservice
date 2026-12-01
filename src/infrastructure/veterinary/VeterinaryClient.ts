import { AppError } from '@/domain/errors/AppError';

// Cliente HTTP base de los endpoints internos de Veterinary (docs/FASE_5_AGENDA.md, sección 5).
// - Header X-Internal-Api-Key
// - Timeout configurable (3 s por contrato); sin respuesta o con error del servidor → 503
// - 404 → null (el recurso no existe o es de otra clínica)
// - 400 → se propaga con el code que devuelve Veterinary (p. ej. INVALID_SCHEDULE_RANGE)

export const VET_API_KEY_HEADER = 'X-Internal-Api-Key';
export const VET_DEFAULT_TIMEOUT_MS = 3000;

export interface VeterinaryClientOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function unavailable(message: string): AppError {
  return new AppError(503, 'SERVICE_UNAVAILABLE', message);
}

export class VeterinaryClient {
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: VeterinaryClientOptions) {
    this.timeoutMs = options.timeoutMs ?? VET_DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  // GET de una ruta interna. Devuelve el JSON, o null si Veterinary responde 404.
  async get(path: string, query: Record<string, string | undefined> = {}): Promise<unknown | null> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, value);
    }
    const qs = params.toString();
    const url = `${this.options.baseUrl}${path}${qs ? `?${qs}` : ''}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { [VET_API_KEY_HEADER]: this.options.apiKey },
        signal: controller.signal,
      });
    } catch {
      throw unavailable('Veterinary no respondió a tiempo');
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 404) {
      return null;
    }

    if (response.status === 400) {
      const body = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
      throw new AppError(400, body?.code ?? 'VALIDATION_ERROR', body?.message ?? 'Solicitud inválida a Veterinary');
    }

    if (!response.ok) {
      throw unavailable(`Veterinary respondió con estado ${response.status}`);
    }

    try {
      return await response.json();
    } catch {
      throw unavailable('Respuesta inválida de Veterinary');
    }
  }
}
