# 📅 Calendar Event Microservice

Microservicio de calendario para una plataforma de gestión de mascotas. Administra:

- **Eventos de calendario** de usuario (recordatorios generales) y de mascota (citas, vacunas, tratamientos).
- **Citas** entre dueños y clínicas veterinarias: solicitud, confirmación, reprogramación, cancelación y agenda.

Cada cambio relevante se publica como evento en **Google Cloud Pub/Sub** para que el microservicio de notificaciones reaccione.

Construido con **Next.js (App Router)** como framework de API, **Supabase (PostgreSQL)** como persistencia, y una arquitectura por capas inspirada en **Clean Architecture**.

---

## Tabla de contenido

- [Estado actual](#estado-actual)
- [Arquitectura](#arquitectura)
- [Modelo de dominio](#modelo-de-dominio)
- [API Reference](#api-reference)
- [Reglas de negocio](#reglas-de-negocio)
- [Eventos en Pub/Sub](#eventos-en-pubsub)
- [Recordatorios automáticos](#recordatorios-automáticos)
- [Base de datos](#base-de-datos)
- [Empezando](#empezando)
- [Variables de entorno](#variables-de-entorno)
- [Testing](#testing)
- [Docker](#docker)
- [Despliegue en Google Cloud Run](#despliegue-en-google-cloud-run)
- [Documentación relacionada](#documentación-relacionada)
- [Limitaciones conocidas](#limitaciones-conocidas)
- [Estructura del proyecto](#estructura-del-proyecto)

---

## Estado actual

Calendar ya **no usa datos de prueba**. Toda la información de clínicas, servicios, horarios, equipo, mascotas y compartición se consulta en tiempo real a los servicios reales:

| Dato | Fuente |
|---|---|
| Clínica (estado, reservas en línea, zona horaria) | Veterinary |
| Servicios (duración, precio, reservables en línea, empleados elegibles) | Veterinary |
| Horarios de la clínica y de cada empleado, bloqueos | Veterinary (`schedule-rules`) |
| Equipo de la clínica | Veterinary (`members`) |
| Mascota compartida con la clínica | Veterinary (`patients/{id}/shared`) |
| Nombre y dueño de la mascota | Pets |
| Si el usuario es dueño de una mascota | Pets (`owner`) |
| Eventos y citas | Supabase |

Si Veterinary o Pets no responden dentro del tiempo límite (3 segundos por defecto, configurable), Calendar responde `503 SERVICE_UNAVAILABLE` en lugar de devolver información incompleta.

El CORS no lo maneja este servicio: lo resuelve el API gateway.

---

## Arquitectura

El servicio sigue una separación por capas (dominio → aplicación → infraestructura), donde las dependencias solo apuntan hacia adentro:

```mermaid
flowchart TB
    subgraph API["app/api — Next.js Route Handlers"]
        R1["calendar-events (CRUD y recordatorios)"]
        R2["veterinaries/{id}/appointments…"]
        R3["veterinaries/{id}/availability · services"]
        R4["me/appointments"]
    end

    subgraph APP["src/application"]
        UC["Casos de uso<br/>eventos · citas · disponibilidad · catálogo"]
        NOTIF["AppointmentNotifier · CalendarPubSubService"]
    end

    subgraph DOM["src/domain"]
        ENT["CalendarEvent · Appointment"]
        RULES["availability · eventActor · routing"]
        IFACE["Puertos (interfaces)"]
    end

    subgraph INFRA["src/infrastructure"]
        SUPA["Supabase (eventos y citas)"]
        VET["VeterinaryClient y adaptadores"]
        PETS["PetsClient y PetAccessAdapter"]
        PUB["Publicadores Pub/Sub"]
    end

    API --> APP
    APP --> DOM
    INFRA -.implementa.-> IFACE
    SUPA --> DB[(Supabase / PostgreSQL)]
    VET --> VETSVC[(Veterinary)]
    PETS --> PETSSVC[(Pets)]
    PUB --> GCP[(Google Cloud Pub/Sub)]
```

> **Nota:** las rutas de eventos de calendario (`app/api/calendar-events/**`) todavía hablan directo con Supabase y no validan token. Las rutas de citas sí pasan por casos de uso y validan token con JWKS.

---

## Modelo de dominio

### `CalendarEvent`

| Campo             | Tipo                | Descripción                                                                 |
|-------------------|---------------------|------------------------------------------------------------------------------|
| `id`              | `string` (UUID)     | Identificador único del evento                                              |
| `userId`          | `string` (UUID)     | Dueño del evento                                                             |
| `petId`           | `string \| null`    | Mascota asociada. **`null` = evento de calendario de usuario**              |
| `title`           | `string`            | Título (máx. 255 caracteres)                                                |
| `description`     | `string \| null`    | Descripción opcional                                                        |
| `eventType`       | `EventType`         | Categoría del evento                                                        |
| `startDate`       | `Date`              | Fecha/hora de inicio                                                        |
| `endDate`         | `Date`              | Fecha/hora de fin (no puede ser anterior a `startDate`)                    |
| `location`        | `string \| null`    | Lugar del evento (opcional)                                                 |
| `reminderAt`      | `Date \| null`      | Fecha/hora exacta elegida para el recordatorio                              |
| `reminderEnabled` | `boolean`           | Si el recordatorio está activo                                              |

### `Appointment`

| Campo | Descripción |
|---|---|
| `veterinaryId`, `employeeId`, `petId`, `ownerUserId` | Clínica, empleado asignado, mascota y dueño (`null` si el dueño no tiene cuenta) |
| `serviceId`, `serviceName`, `durationMinutes`, `price` | Snapshot del servicio al momento de la cita |
| `startsAt`, `endsAt` | Franja de la cita |
| `status` | `REQUESTED`, `CONFIRMED`, `CHECKED_IN`, `COMPLETED`, `CANCELLED`, `NO_SHOW` o `REJECTED` |
| `origin` | `APP` (la pidió el dueño) o `CLINIC` (la creó la clínica) |
| `cancellationReason`, `cancelledBy` | Motivo y quién canceló o rechazó (`OWNER` o `CLINIC`) |

### `EventType`

```
VET_APPOINTMENT · MEDICATION · TREATMENT · GROOMING · OTHER
```

### Dos calendarios, una sola tabla

| Calendario | Condición | Ejemplo |
|---|---|---|
| **Usuario** | `petId = null` | Recordatorio general no ligado a una mascota |
| **Mascota** | `petId` presente | Cita veterinaria de una mascota específica |

---

## API Reference

Base URL local: `http://localhost:3001/api` (ver [Empezando](#empezando)).

Las rutas de citas y disponibilidad exigen token válido (JWT) en el header `Authorization: Bearer …`. Los endpoints `/internal/**` exigen la cabecera `X-Internal-Api-Key`.

### Eventos de calendario

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/calendar-events` | Crea un evento. Sin `petId`, es de calendario de usuario. |
| `GET` | `/calendar-events?userId=&petId=&calendarType=` | Lista eventos (`calendarType`: `user` o `pet`). |
| `PUT` | `/calendar-events/{id}` | Actualiza campos. Requiere `userId` en el body. |
| `DELETE` | `/calendar-events/{id}?userId=` | Elimina el evento, validando dueño. |
| `GET` | `/calendar-events/reminders/check` | Revisa recordatorios vencidos (lo llama el scheduler). |

### Citas: dueño

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/veterinaries/{id}/services` | Servicios que el dueño puede reservar en línea. |
| `GET` | `/veterinaries/{id}/availability?serviceId=&from=&to=` | Franjas libres por día. `from` y `to` son `YYYY-MM-DD` e inclusivos; máximo 31 días. |
| `POST` | `/veterinaries/{id}/appointment-requests` | Solicita una cita para una mascota propia. |
| `GET` | `/me/appointments?from=&to=` | Citas del dueño en todas las clínicas. |
| `PATCH` | `/veterinaries/{id}/appointments/{aid}/cancel` | Cancela una cita propia. |
| `PATCH` | `/veterinaries/{id}/appointments/{aid}/reschedule` | Reprograma una cita propia. |

### Citas: clínica

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/veterinaries/{id}/appointments` | Crea una cita confirmada. |
| `GET` | `/veterinaries/{id}/appointments?from=&to=&employeeId=&status=` | Agenda por rango. |
| `PATCH` | `/veterinaries/{id}/appointments/{aid}/confirm` | Confirma. |
| `PATCH` | `/veterinaries/{id}/appointments/{aid}/reject` | Rechaza (con motivo). |
| `PATCH` | `/veterinaries/{id}/appointments/{aid}/check-in` | Marca llegada. |
| `PATCH` | `/veterinaries/{id}/appointments/{aid}/complete` | Marca como atendida. |
| `PATCH` | `/veterinaries/{id}/appointments/{aid}/no-show` | Marca no asistencia. |
| `PATCH` | `/veterinaries/{id}/appointments/{aid}/cancel` · `reschedule` | Cancela o reprograma (dueño o clínica). |

Las respuestas de cita incluyen `petName`, `serviceName`, `price`, `notes`, `cancellationReason` y `cancelledBy`. Las acciones `PATCH` devuelven la cita completa.

### Interno

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/internal/jobs/appointments/reminders` | Recordatorios de citas. Solo lo llama el scheduler, con `X-Internal-Api-Key`. |

---

## Reglas de negocio

- **Servicios:** un servicio desactivado no se puede reservar. Si la clínica no lo marca como reservable en línea, el dueño no lo ve ni lo reserva, pero la clínica sí puede agendarlo.
- **Horarios partidos:** un mismo día puede tener varios tramos (por ejemplo 08:00–12:00 y 14:00–18:00). La disponibilidad y la validación de reservas consideran todos los tramos.
- **Anticipación:** el dueño reserva con al menos 1 hora de anticipación. La clínica agenda sin ese mínimo.
- **Zona horaria:** las franjas se devuelven en UTC (`Z`). El campo `date` de cada día es la fecha en hora de la clínica.
- **Compartición:** el dueño solo reserva para mascotas compartidas con la clínica.
- **Clínica:** la clínica debe estar `ACTIVE`; para reservas del dueño, además `allowOnlineBooking`.
- **Dueño sin cuenta:** si la mascota no tiene dueño con cuenta (`ownerUserId` nulo), la cita se guarda normalmente pero no se notifica al dueño. El notificador responde `SKIPPED`.

---

## Eventos en Pub/Sub

Calendar es **publisher**: no consume sus propios temas ni la suscripción de notificaciones.

### Temas

| Tema | Eventos |
|---|---|
| `calendar-event` | `CALENDAR_PET_CREATED`, `CALENDAR_USER_CREATED`, `CALENDAR_EVENT_UPDATED`, `CALENDAR_EVENT_REMINDER` |
| `veterinary-appointments` | `APPOINTMENT_REQUESTED`, `CONFIRMED`, `REJECTED`, `RESCHEDULED`, `CANCELLED`, `COMPLETED`, `REMINDER` |

Los eventos de citas solo se publican con `EVENTS_ENABLED=true`. Por defecto están apagados.

### Metadata (versión 1.1)

Desde la versión 1.1, cada mensaje lleva en `metadata`:

| Campo | Valores | Significado |
|---|---|---|
| `actorType` | `USER`, `VETERINARY`, `SYSTEM` | Quién originó la acción |
| `actorId` | UUID o `null` | `sub` del dueño, `vet_id` de la clínica, o `null` en sistema |
| `originApp` | `MyAnimaLog` o `MyAnimaLogVet` | App de origen (lo calcula el `actorType`) |

### Ejemplo de mensaje de cita

```json
{
  "eventType": "APPOINTMENT_CONFIRMED",
  "userId": "uuid del dueño o null",
  "recipient": null,
  "payload": {
    "appointmentId": "uuid",
    "veterinaryId": "uuid",
    "veterinaryName": "Patitas suaves",
    "address": "string | null",
    "phone": "string | null",
    "petName": "Toby",
    "serviceName": "Consulta general",
    "status": "CONFIRMED",
    "startsAt": "ISO 8601 UTC",
    "endsAt": "ISO 8601 UTC",
    "timezone": "America/Bogota",
    "cancellationReason": "string | null"
  },
  "occurredAt": "ISO 8601",
  "metadata": {
    "version": "1.1",
    "source": "calendar-service",
    "veterinaryId": "uuid",
    "correlationId": "uuid",
    "actorType": "VETERINARY",
    "actorId": "vet_id",
    "originApp": "MyAnimaLogVet"
  }
}
```

### Ejemplo de mensaje de evento de calendario

Los mensajes de `calendar-event` llevan el mismo bloque `metadata` (versión 1.1, `actorType`, `actorId` y `originApp`). Los de creación y actualización van como `USER`; el recordatorio, como `SYSTEM`.

> **Pendiente:** las rutas de `calendar-events` no validan token, así que el `actorId` de esos eventos sale del `userId` del body.

---

## Recordatorios automáticos

Cada evento tiene su `reminderAt`. Un proceso periódico revisa los vencidos y los publica, con un límite de **3 intentos** por recordatorio.

Las citas también tienen su job de recordatorios (`/internal/jobs/appointments/reminders`), que avisa 23–24 horas antes.

Cómo se dispara depende del entorno, controlado por `ENABLE_INTERNAL_REMINDER_CRON`:

| Entorno | Mecanismo | Por qué |
|---|---|---|
| Docker / `docker-compose` | Cron en proceso (`node-cron`, cada minuto) | Contenedor persistente |
| `npm run dev` | Cron en proceso | Proceso de larga duración |
| Google Cloud Run | **Cloud Scheduler** → endpoints de recordatorios | Cloud Run puede escalar a cero |

---

## Base de datos

Calendar usa dos tablas en Supabase. No hay carpeta de migraciones en el repo: los cambios se aplican a mano en el dashboard de Supabase.

**`calendar_events`** necesita las columnas de recordatorio, y `pet_id` debe aceptar `null`:

```sql
ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS reminder_sent boolean NOT NULL DEFAULT false;
ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS reminder_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE calendar_events ALTER COLUMN pet_id DROP NOT NULL;
```

**`appointments`** se crea con el SQL del contrato de citas en `CALENDAR_SERVICE_CHANGES.md` (sección CAL-03).

Si un entorno nuevo falla con `column does not exist` o rechaza eventos sin mascota, casi siempre faltan estas migraciones.

---

## Empezando

### Requisitos

- Node.js 22+
- Un proyecto de [Supabase](https://supabase.com) con las tablas de la sección anterior
- Acceso a los servicios de Veterinary y Pets (URL y clave interna)
- Un proyecto de Google Cloud con Pub/Sub habilitado

### Instalación

```bash
npm install
```

### Variables de entorno

Crea `.env.local` en la raíz (ver [Variables de entorno](#variables-de-entorno)).

Autenticación con GCP en local: `gcloud auth application-default login`.

### Correr en desarrollo

```bash
npm run dev
```

El servicio queda disponible en `http://localhost:3001`.

---

## Variables de entorno

| Variable | Requerida | Descripción |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Sí | URL del proyecto Supabase (también se usa en el build de la imagen) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Sí | Anon key de Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Sí | Clave de servicio de Supabase (solo servidor) |
| `GOOGLE_CLOUD_PROJECT` | Sí | Project ID de GCP |
| `PUBSUB_CALENDAR_TOPIC` | Sí, en la práctica | Tema de eventos de calendario. Debe ser `calendar-event`. Si falta, el código usa `calendar`, que no es el tema real. |
| `ENABLE_INTERNAL_REMINDER_CRON` | No | `true` activa el cron en proceso (Docker/local) |
| `JWT_JWKS_URL`, `JWT_ISSUER`, `JWT_AUDIENCE` | Sí | Validación de tokens (JWKS del servicio User) |
| `INTERNAL_API_KEY` | Sí | Clave de los endpoints internos entre servicios |
| `VETERINARY_SERVICE_URL` | Sí | URL base de Veterinary |
| `VETERINARY_TIMEOUT_MS` | No (default: 3000) | Tiempo límite de las llamadas a Veterinary |
| `PETS_SERVICE_URL` | Sí | URL base de Pets |
| `PETS_TIMEOUT_MS` | No (default: 3000) | Tiempo límite de las llamadas a Pets |
| `EVENTS_ENABLED` | No (default: `false`) | `true` publica los eventos de citas |
| `VET_APPOINTMENTS_TOPIC` | No (default: `veterinary-appointments`) | Tema de eventos de citas |
| `GOOGLE_APPLICATION_CREDENTIALS` | Solo Docker/local | Ruta a la credencial de GCP dentro del contenedor |

Las variables `SIM_VET_ID`, `SIM_OWNER_USER_ID` y `SIM_CLINIC_USER_ID` ya no se usan.

---

## Testing

```bash
npm test              # una corrida
npm run test:watch    # modo watch
npm run test:coverage # con reporte de cobertura
```

- **42 suites y 463 tests** al momento de esta actualización.
- Cubren entidades, casos de uso, disponibilidad, adaptadores de Veterinary y Pets, y publicación de eventos.
- Ningún test llama a servicios reales: usan fakes y `fetch` simulado.

---

## Docker

### Build

No pases las variables a mano. El build toma las `NEXT_PUBLIC_*` de `.env.local`:

```bash
docker compose --env-file .env.local build
```

### Run

```bash
docker compose --env-file .env.local up -d
```

El contenedor queda en `http://localhost:3001`.

La imagen usa un build multi-stage (`deps` → `builder` → `runner`) sobre `node:22-alpine`, con salida `standalone` de Next.js y usuario no-root en runtime.

> **Importante:** si el build falla con `supabaseUrl is required`, falta `NEXT_PUBLIC_SUPABASE_URL` en el build. Usa el comando de arriba, que la toma de `.env.local`.

---

## Despliegue en Google Cloud Run

Cloud Run no necesita archivo de credenciales: la cuenta de servicio asignada necesita `roles/pubsub.publisher` para publicar.

```bash
gcloud run deploy calendar-microservice \
  --image=docker.io/tu-usuario/calendar-microservice@sha256:<digest> \
  --region=us-central1
```

Usa el digest de la imagen, no `:latest`: `gcloud run services update` no vuelve a descargar la imagen de un tag. Sin `--set-env-vars`, el servicio conserva sus variables actuales.

Para los recordatorios de calendario, programa el chequeo con Cloud Scheduler:

```bash
gcloud scheduler jobs create http calendar-reminders-check \
  --schedule="* * * * *" \
  --uri="https://<tu-servicio>.run.app/api/calendar-events/reminders/check" \
  --http-method=GET \
  --location=us-central1
```

> **Nota:** el mirror de Docker Hub que usa Cloud Run tarda en sincronizar una imagen recién subida. Si el deploy responde `not found`, espera unos minutos y vuelve a intentarlo.

---

## Documentación relacionada

Los contratos que Calendar cumple están en la carpeta de documentación del equipo:

- `CONTRATOS_COMPARTIDOS.md`: autenticación, formato de error y sobre de eventos.
- `docs/FASE_5_AGENDA.md`: endpoints internos de Veterinary que usa Calendar (catálogo, horarios, equipo, compartición).
- `CALENDAR_SERVICE_CHANGES.md`: cambios de Calendar, incluido el esquema de citas (CAL-03).
- `CALENDAR_EVENTS_FOR_NOTIFICATIONS.md`: temas y suscripciones que consume Notificaciones.
- `ACTOR_TYPE_EN_EVENTOS.md`: `actorType`, `actorId` y `originApp` en la metadata.

---

## Limitaciones conocidas

- Las rutas de `calendar-events` no validan token: el `userId` viene del body.
- No se publican eventos de citas para `check-in` ni `no-show`.
- Un dueño sin cuenta en la app no recibe notificaciones de sus citas.
- La disponibilidad y los servicios dependen de que Veterinary responda; si no responde, Calendar devuelve `503`.

---

## Estructura del proyecto

```
app/api/
  calendar-events/                       # eventos de calendario
  veterinaries/[veterinaryId]/
    appointments/                        # agenda y acciones de clínica
    appointment-requests/                # solicitud del dueño
    availability/                        # franjas libres (dueño)
    services/                            # catálogo reservable (dueño)
  me/appointments/                       # citas del dueño
  internal/jobs/appointments/reminders/  # job de recordatorios (interno)
instrumentation.ts                       # cron interno (si aplica)

src/
  domain/
    entities/        CalendarEvent, Appointment, Principal, AppointmentEvent
    services/        availability, eventActor, appointmentEventRouting
    interfaces/      puertos (repositorios, proveedores, publicadores)
  application/
    use-cases/       eventos, citas, disponibilidad, catálogo
    services/        AppointmentNotifier, CalendarPubSubService
  infrastructure/
    veterinary/      VeterinaryClient, VeterinaryDirectory, VeterinaryAccessClient
    pets/            PetsClient, PetAccessAdapter
    database/        repositorios de Supabase
    events/          publicador de citas
    pubsub/          publicador de eventos de calendario, recordatorios
    composition/     construcción de dependencias
    http/            handlers (sin Next), errores y formato de respuesta
```
