import { draftMode } from 'next/headers';
import { redirect } from 'next/navigation';
import { NextRequest } from 'next/server';

/**
 * Disable Preview/Draft Mode
 *
 * GET /api/preview/disable?redirect=<url>
 */
export async function GET(request: NextRequest) {
  const draft = await draftMode();
  draft.disable();

  const redirectUrl = request.nextUrl.searchParams.get('redirect') || '/';
  redirect(redirectUrl);
}
