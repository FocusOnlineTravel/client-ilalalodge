'use client';

import Link from 'next/link';

export default function PreviewBanner() {
  return (
    <div className="fixed top-0 left-0 right-0 z-[9999] bg-amber-500 text-black px-4 py-2 text-center text-sm font-medium">
      Preview Mode - You are viewing unpublished content.{' '}
      <Link
        href="/api/preview/disable"
        className="underline hover:no-underline font-bold"
      >
        Exit Preview
      </Link>
    </div>
  );
}
