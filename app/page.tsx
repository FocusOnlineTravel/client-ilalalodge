import { Metadata } from 'next';
import { draftMode } from 'next/headers';
import { notFound } from 'next/navigation';
import { getPageBySlug, getDraftPageById } from '@/lib/content';
import SectionRenderer from '@/components/sections/SectionRenderer';
import PreviewBanner from '@/components/PreviewBanner';

export const revalidate = 60;

interface HomePageProps {
  searchParams: Promise<{ preview_id?: string; preview?: string }>;
}

export async function generateMetadata(): Promise<Metadata> {
  const page = await getPageBySlug('home');

  const defaultTitle = 'Ilala Lodge Hotel | Victoria Falls';
  const defaultDescription = 'Experience luxury accommodation at the closest hotel to Victoria Falls. Family-run hotel with exceptional service, award-winning dining, and breathtaking views.';
  const defaultImage = 'https://www.ilalalodge.com/images/HERO.png';

  if (!page) {
    return {
      title: defaultTitle,
      alternates: {
        canonical: 'https://www.ilalalodge.com',
      },
      openGraph: {
        title: defaultTitle,
        description: defaultDescription,
        url: 'https://www.ilalalodge.com',
        images: [{ url: defaultImage }],
      },
    };
  }

  const title = page.seo.title || defaultTitle;
  const description = page.seo.description || defaultDescription;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      url: 'https://www.ilalalodge.com',
      images: [{ url: page.seo.og_image || defaultImage }],
    },
    alternates: {
      canonical: 'https://www.ilalalodge.com',
    },
  };
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const { preview_id, preview } = await searchParams;

  // Check if we're in draft/preview mode
  const draft = await draftMode();
  const isPreview = draft.isEnabled || preview === 'true';

  // Fetch draft content if preview_id is present, otherwise fetch published
  let page;
  if (preview_id) {
    // Try fetching draft content first
    page = await getDraftPageById(preview_id);
    // Fall back to published if draft fetch fails
    if (!page) {
      page = await getPageBySlug('home');
    }
  } else {
    page = await getPageBySlug('home');
  }

  if (!page) notFound();

  return (
    <>
      {isPreview && <PreviewBanner />}
      <SectionRenderer sections={page.page_sections} pageSlug="home" />
    </>
  );
}
