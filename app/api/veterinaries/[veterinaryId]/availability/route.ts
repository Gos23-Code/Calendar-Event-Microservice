import { NextRequest, NextResponse } from 'next/server';
import { getAppointmentHttpDeps } from '@/infrastructure/composition/appointmentDependencies';
import { handleAvailability } from '@/infrastructure/http/appointmentHandlers';
import { toErrorResponse } from '@/infrastructure/http/errorBody';

// GET /api/veterinaries/{veterinaryId}/availability?serviceId=&from=YYYY-MM-DD&to=YYYY-MM-DD — franjas libres (dueño)
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ veterinaryId: string }> }
) {
  const { veterinaryId } = await params;
  const now = new Date();

  try {
    const deps = getAppointmentHttpDeps();
    const result = await handleAvailability(
      {
        authorization: request.headers.get('authorization'),
        veterinaryId,
        params: request.nextUrl.searchParams,
        now,
      },
      { authenticate: deps.authenticate, availability: deps.availability }
    );
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error('❌ GET availability:', error);
    const { status, body } = toErrorResponse(error, now);
    return NextResponse.json(body, { status });
  }
}
