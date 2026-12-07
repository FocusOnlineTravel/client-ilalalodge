import { Metadata } from 'next';
import { draftMode } from 'next/headers';
import { notFound } from 'next/navigation';
import { getPageBySlug, getDraftPageById, getAllPageSlugs } from '@/lib/content';
import SectionRenderer from '@/components/sections/SectionRenderer';
import PreviewBanner from '@/components/PreviewBanner';

// ISR: Revalidate pages every hour
export const revalidate = 3600;

// Allow dynamic rendering for on-demand revalidation
export const dynamicParams = true;

interface PageProps {
  params: Promise<{ slug: string[] }>;
  searchParams: Promise<{ preview_id?: string; preview?: string }>;
}

export async function generateStaticParams() {
  const slugs = await getAllPageSlugs();
  // Filter out empty slugs (homepage) since we use app/page.tsx for that
  return slugs.filter((slug) => slug.length > 0).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const slugPath = slug.join('/');
  const page = await getPageBySlug(slugPath);

  if (!page) {
    return {
      title: 'Page Not Found',
    };
  }

  return {
    title: page.seo.title,
    description: page.seo.description,
    openGraph: page.seo.og_image
      ? {
          images: [{ url: page.seo.og_image }],
        }
      : undefined,
  };
}

export default async function Page({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const { preview_id } = await searchParams;
  const slugPath = slug.join('/');

  // Check if we're in draft/preview mode
  const draft = await draftMode();
  const isPreview = draft.isEnabled;

  // Fetch draft content if in preview mode with a preview_id, otherwise fetch published
  let page;
  if (isPreview && preview_id) {
    page = await getDraftPageById(preview_id);
  } else {
    page = await getPageBySlug(slugPath);
  }

  if (!page) {
    notFound();
  }

  return (
    <>
      {isPreview && <PreviewBanner />}
      <SectionRenderer sections={page.page_sections} pageSlug={slugPath} />
    </>
  );
}
