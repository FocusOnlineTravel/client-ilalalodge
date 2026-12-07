import { draftMode } from 'next/headers';
import { redirect } from 'next/navigation';
import { NextRequest } from 'next/server';

/**
 * Preview Mode API Route
 *
 * Called by WordPress when clicking "Preview" on a post/page
 *
 * GET /api/preview?secret=<PREVIEW_SECRET>&slug=<page-slug>&type=<page|post|room>&id=<post_id>
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;

  const secret = searchParams.get('secret');
  const slug = searchParams.get('slug');
  const type = searchParams.get('type') || 'page';
  const id = searchParams.get('id');

  // Validate the secret
  if (secret !== process.env.PREVIEW_SECRET) {
    return new Response('Invalid preview secret', { status: 401 });
  }

  if (!slug) {
    return new Response('Missing slug parameter', { status: 400 });
  }

  // Enable Draft Mode
  const draft = await draftMode();
  draft.enable();

  // Build the redirect URL based on content type
  let redirectUrl = '/';

  switch (type) {
    case 'post':
      redirectUrl = `/blog/${slug}`;
      break;
    case 'room':
      redirectUrl = `/accommodation/${slug}`;
      break;
    case 'page':
    default:
      redirectUrl = slug === 'home' ? '/' : `/${slug}`;
      break;
  }

  // Add preview params for draft content fetching
  const previewParams = new URLSearchParams();
  if (id) previewParams.set('preview_id', id);
  previewParams.set('preview', 'true');

  redirect(`${redirectUrl}?${previewParams.toString()}`);
}
