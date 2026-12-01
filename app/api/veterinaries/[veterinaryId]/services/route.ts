import { NextRequest, NextResponse } from 'next/server';
import { getAppointmentHttpDeps } from '@/infrastructure/composition/appointmentDependencies';
import { handleListBookableServices } from '@/infrastructure/http/appointmentHandlers';
import { toErrorResponse } from '@/infrastructure/http/errorBody';

// GET /api/veterinaries/{veterinaryId}/services — servicios que el dueño puede reservar en línea
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ veterinaryId: string }> }
) {
  const { veterinaryId } = await params;
  const now = new Date();

  try {
    const deps = getAppointmentHttpDeps();
    const result = await handleListBookableServices(
      {
        authorization: request.headers.get('authorization'),
        veterinaryId,
        now,
      },
      { authenticate: deps.authenticate, services: deps.services }
    );
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error('❌ GET services:', error);
    const { status, body } = toErrorResponse(error, now);
    return NextResponse.json(body, { status });
  }
}
