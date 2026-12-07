/**
 * WordPress REST API client
 * Fetches pages and options from the WordPress backend
 */

import { PageData } from '@/types/page';
import { Options } from '@/types/options';
import { PageSection } from '@/types/sections';
import { DEFAULT_LODGE_INFO, normalisePageData, normaliseOptions, normalisePageSections } from './normalise';

// =============================================================================
// CONFIGURATION
// =============================================================================

const WP_URL = process.env.WP_URL || process.env.NEXT_PUBLIC_WP_URL || 'https://backend-ilalalodge.focusonlinetravel.co.za';
const WP_API_URL = `${WP_URL}/wp-json`;

// Cache for build-time fetches
const pageCache = new Map<string, PageData>();
const slugCache: string[][] | null = null;
let optionsCache: Options | null = null;

// =============================================================================
// ERROR HANDLING
// =============================================================================

class WordPressError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
    public endpoint?: string
  ) {
    super(message);
    this.name = 'WordPressError';
  }
}

/**
 * Check if WordPress is reachable
 */
export async function checkWordPressHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${WP_API_URL}/`, {
      method: 'HEAD',
      next: { revalidate: 0 },
    });
    return response.ok;
  } catch {
    return false;
  }
}

// =============================================================================
// FETCH HELPERS
// =============================================================================

interface FetchOptions {
  revalidate?: number | false;
  tags?: string[];
  auth?: boolean; // Use WordPress authentication for draft content
}

// Cache switch: disable WP fetch cache in dev, or when WP_CACHE_DISABLED=true.
// Set WP_CACHE_DISABLED=false in .env.local to force cache on in dev.
const WP_CACHE_DISABLED =
  process.env.WP_CACHE_DISABLED === 'true' ||
  (process.env.WP_CACHE_DISABLED !== 'false' && process.env.NODE_ENV !== 'production');

async function wpFetch<T>(endpoint: string, options: FetchOptions = {}): Promise<T> {
  const url = `${WP_API_URL}${endpoint}`;
  const { revalidate = 3600, tags, auth = false } = options;

  // Build headers
  const headers: Record<string, string> = {
    'Accept': 'application/json',
  };

  // Add authentication for draft content
  if (auth) {
    const user = process.env.WP_USER;
    const password = process.env.WP_APP_PASSWORD;
    if (user && password) {
      const credentials = Buffer.from(`${user}:${password}`).toString('base64');
      headers['Authorization'] = `Basic ${credentials}`;
    }
  }

  try {
    const response = await fetch(url, {
      headers,
      ...(WP_CACHE_DISABLED || auth
        ? { cache: 'no-store' as const }
        : { next: { revalidate: revalidate === false ? 0 : revalidate, tags } }),
    });

    if (!response.ok) {
      throw new WordPressError(
        `WordPress API error: ${response.status} ${response.statusText}`,
        response.status,
        endpoint
      );
    }

    return response.json();
  } catch (error) {
    if (error instanceof WordPressError) {
      throw error;
    }
    throw new WordPressError(
      `Failed to fetch from WordPress: ${error instanceof Error ? error.message : 'Unknown error'}`,
      undefined,
      endpoint
    );
  }
}

// =============================================================================
// PAGE FETCHING
// =============================================================================

interface WPPageResponse {
  id: number;
  title: string;
  slug: string;
  status: string;
  seo: {
    title: string;
    description: string;
    og_image: WPImage | null;
  };
  page_sections: WPSection[];
  acf: Record<string, unknown>;
  acf_resolved?: Record<string, unknown>;
}

interface WPImage {
  id: number;
  url: string;
  width: number;
  height: number;
  alt: string;
  title?: string;
  sizes?: {
    thumbnail?: string;
    medium?: string;
    large?: string;
    full?: string;
  };
}

interface WPSection {
  acf_fc_layout: string;
  [key: string]: unknown;
}

interface WPPageListItem {
  id: number;
  title: string;
  slug: string;
}

/**
 * Get a page by its slug from WordPress
 */
export async function getPageBySlugFromWP(slug: string): Promise<PageData | null> {
  // Normalize slug - empty or root becomes 'home'
  const normalizedSlug = !slug || slug === '' || slug === '/' ? 'home' : slug;

  // Skip in-memory cache to ensure fresh content from WordPress
  // Next.js fetch caching with revalidate handles performance
  try {
    const response = await wpFetch<WPPageResponse>(
      `/ilala/v1/page/${encodeURIComponent(normalizedSlug)}`,
      { tags: [`page-${normalizedSlug}`], revalidate: 60 }
    );

    const pageData = normalisePageData(response);
    pageCache.set(normalizedSlug, pageData);
    return pageData;
  } catch (error) {
    if (error instanceof WordPressError && error.statusCode === 404) {
      return null;
    }

    // In production, log but don't crash - allow serving stale content
    if (process.env.NODE_ENV === 'production') {
      console.error(`[WordPress] Failed to fetch page "${normalizedSlug}":`, error);
      return null;
    }

    throw error;
  }
}

/**
 * Standard WordPress REST API page response (different from custom ilala/v1/page endpoint)
 */
interface WPStandardPageResponse {
  id: number;
  title: { rendered: string };
  slug: string;
  status: string;
  acf?: Record<string, unknown>;
}

/**
 * Get a draft/preview page by ID from WordPress
 * Requires authentication via WP_USER and WP_APP_PASSWORD
 */
export async function getDraftPageByIdFromWP(id: string | number): Promise<PageData | null> {
  try {
    // Fetch draft content with authentication using standard WP REST API
    const response = await wpFetch<WPStandardPageResponse>(
      `/wp/v2/pages/${id}?status=any&context=edit`,
      { auth: true }
    );

    // Resolve images in ACF fields
    const acfResolved = response.acf ? await resolveAcfImages(response.acf) : {};

    // Transform standard WP API response to match our custom endpoint format
    const transformedResponse: WPPageResponse = {
      id: response.id,
      title: response.title.rendered,
      slug: response.slug,
      status: response.status,
      seo: {
        title: (acfResolved.seo_title as string) || response.title.rendered,
        description: (acfResolved.seo_description as string) || '',
        og_image: acfResolved.og_image as WPImage | null || null,
      },
      page_sections: (acfResolved.page_sections || []) as WPSection[],
      acf: response.acf || {},
      acf_resolved: acfResolved,
    };

    return normalisePageData(transformedResponse);
  } catch (error) {
    console.error(`[WordPress] Failed to fetch draft page "${id}":`, error);
    return null;
  }
}

/**
 * Resolve image IDs in ACF fields to full image data
 * This mimics what the mu-plugin does on the server side
 */
async function resolveAcfImages(acf: Record<string, unknown>): Promise<Record<string, unknown>> {
  // For now, return as-is since the mu-plugin should handle this
  // The acf_resolved field from the standard API should already have resolved images
  // if the mu-plugin's rest_field registration is working
  return acf;
}

/**
 * Get a draft/preview post by ID from WordPress
 * Requires authentication via WP_USER and WP_APP_PASSWORD
 */
export async function getDraftPostByIdFromWP(id: string | number): Promise<BlogPost | null> {
  try {
    const response = await wpFetch<WPPost>(
      `/wp/v2/posts/${id}?status=any&context=edit&_embed`,
      { auth: true }
    );

    return normalisePost(response);
  } catch (error) {
    console.error(`[WordPress] Failed to fetch draft post "${id}":`, error);
    return null;
  }
}

/**
 * Get all page slugs for static generation
 */
export async function getAllPageSlugsFromWP(): Promise<string[][]> {
  try {
    const pages = await wpFetch<WPPageListItem[]>('/ilala/v1/pages', {
      tags: ['pages-list'],
    });

    return pages.map(page => {
      // 'home' becomes empty array (root route)
      if (page.slug === 'home') return [];
      // Split nested slugs into array segments
      return page.slug.split('/');
    });
  } catch (error) {
    // At build time, fail loudly if WordPress is unreachable
    if (process.env.NODE_ENV === 'production') {
      console.error('[WordPress] Failed to fetch page slugs:', error);
      throw new Error(
        'WordPress is unreachable at build time. Cannot generate static pages. ' +
        'Ensure WordPress is running and accessible.'
      );
    }

    console.warn('[WordPress] Failed to fetch page slugs, returning empty array:', error);
    return [];
  }
}

// =============================================================================
// OPTIONS FETCHING
// =============================================================================

interface WPOptionsResponse {
  site_name?: string;
  header?: Record<string, unknown>;
  footer?: Record<string, unknown>;
  contact?: Record<string, unknown>;
  social?: Record<string, unknown>;
  lodge_info?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Get global options from WordPress
 */
export async function getOptionsFromWP(): Promise<Options> {
  // Return cached options if available
  if (optionsCache) {
    return optionsCache;
  }

  try {
    const response = await wpFetch<WPOptionsResponse>('/ilala/v1/options', {
      tags: ['options'],
    });

    const options = normaliseOptions(response);
    optionsCache = options;
    return options;
  } catch (error) {
    console.error('[WordPress] Failed to fetch options:', error);

    // Return default options as fallback
    return getDefaultOptions();
  }
}

/**
 * Default options fallback
 */
function getDefaultOptions(): Options {
  return {
    site_name: 'Ilala Lodge Hotel',
    header: {
      logo: { url: '/images/logo-white.png', alt: 'Ilala Lodge Hotel' },
      nav_items: [],
      booking_url: 'https://booking.ilalalodge.com',
    },
    footer: {
      logo: { url: '/images/logo-white.png', alt: 'Ilala Lodge Hotel' },
      tagline: '',
      nav_columns: [],
      copyright: '',
    },
    contact: {
      email: '',
      phone: '',
      whatsapp: '',
      address: '',
    },
    social: {
      facebook: '',
      instagram: '',
      tripadvisor: '',
    },
    lodge_info: { ...DEFAULT_LODGE_INFO },
  };
}

// =============================================================================
// CACHE INVALIDATION
// =============================================================================

/**
 * Clear the page cache (for revalidation)
 */
export function clearPageCache(slug?: string): void {
  if (slug) {
    pageCache.delete(slug);
  } else {
    pageCache.clear();
  }
}

/**
 * Clear the options cache (for revalidation)
 */
export function clearOptionsCache(): void {
  optionsCache = null;
}

// =============================================================================
// ROOM FETCHING
// =============================================================================

export interface WPRoom {
  id: number;
  slug: string;
  title: { rendered: string };
  acf: {
    short_description?: string;
    full_description?: string;
    gallery?: number[] | WPImage[];
    hero_images?: number[] | WPImage[];
    floorplan?: string | { url: string };
    room_count?: number;
    size?: string;
    sleeps?: number;
    beds?: string;
    price_from?: string;
    amenities?: Array<{ amenity: string; icon?: number | WPImage }>;
  };
  acf_resolved?: {
    short_description?: string;
    full_description?: string;
    gallery?: WPImage[];
    hero_images?: WPImage[];
    floorplan?: string | { url: string };
    room_count?: number;
    size?: string;
    sleeps?: number;
    beds?: string;
    price_from?: string;
    amenities?: Array<{ amenity: string; icon?: WPImage }>;
  };
}

export interface Room {
  slug: string;
  title: string;
  shortDescription: string;
  description: string;
  image: string;
  heroImages: string[];
  gallery: string[];
  floorplan?: string;
  roomCount: number;
  size: string;
  sleeps: number;
  beds: string;
  priceFrom: string;
  amenities: Array<{ text: string; icon?: string }>;
}

/**
 * Normalise WordPress room data to frontend format
 */
function normaliseRoom(wpRoom: WPRoom): Room {
  const acf = wpRoom.acf_resolved || wpRoom.acf || {};

  // Helper to extract image URL
  const getImageUrl = (img: number | WPImage | undefined): string | null => {
    if (!img) return null;
    if (typeof img === 'number') return null; // Can't resolve ID without API call
    return img.url || img.sizes?.large || img.sizes?.full || null;
  };

  // Helper to extract gallery URLs
  const getGalleryUrls = (gallery: number[] | WPImage[] | undefined): string[] => {
    if (!gallery || !Array.isArray(gallery)) return [];
    return gallery
      .map(img => getImageUrl(img))
      .filter((url): url is string => url !== null);
  };

  const heroImages = getGalleryUrls(acf.hero_images);
  const gallery = getGalleryUrls(acf.gallery);

  // Get floorplan URL
  let floorplan: string | undefined;
  if (acf.floorplan) {
    if (typeof acf.floorplan === 'string') {
      floorplan = acf.floorplan;
    } else if (acf.floorplan.url) {
      floorplan = acf.floorplan.url;
    }
  }

  // Normalise amenities
  const amenities = (acf.amenities || []).map(item => ({
    text: item.amenity || '',
    icon: getImageUrl(item.icon) || undefined,
  }));

  return {
    slug: wpRoom.slug,
    title: wpRoom.title.rendered || '',
    shortDescription: acf.short_description || '',
    description: acf.full_description || '',
    image: heroImages[0] || gallery[0] || '',
    heroImages,
    gallery,
    floorplan,
    roomCount: acf.room_count || 0,
    size: acf.size || '',
    sleeps: acf.sleeps || 0,
    beds: acf.beds || '',
    priceFrom: acf.price_from || '',
    amenities,
  };
}

// Room cache
const roomCache = new Map<string, Room>();
let allRoomsCache: Room[] | null = null;

/**
 * Get all rooms from WordPress
 */
export async function getAllRoomsFromWP(): Promise<Room[]> {
  // Skip in-memory cache to ensure gallery order changes are picked up
  // Next.js fetch caching with revalidate handles performance
  try {
    const rooms = await wpFetch<WPRoom[]>('/wp/v2/room?per_page=100&_embed', {
      tags: ['rooms'],
      revalidate: 60, // Refresh every 60 seconds to pick up gallery reordering
    });

    const normalised = rooms.map(normaliseRoom);
    allRoomsCache = normalised; // Still cache for other uses
    return normalised;
  } catch (error) {
    console.error('[WordPress] Failed to fetch rooms:', error);
    return [];
  }
}

/**
 * Get a room by slug from WordPress
 */
export async function getRoomBySlugFromWP(slug: string): Promise<Room | null> {
  // Skip in-memory cache to ensure gallery order changes are picked up
  try {
    const rooms = await wpFetch<WPRoom[]>(
      `/wp/v2/room?slug=${encodeURIComponent(slug)}&_embed`,
      { tags: [`room-${slug}`], revalidate: 60 }
    );

    if (!rooms || rooms.length === 0) {
      return null;
    }

    const room = normaliseRoom(rooms[0]);
    roomCache.set(slug, room);
    return room;
  } catch (error) {
    console.error(`[WordPress] Failed to fetch room "${slug}":`, error);
    return null;
  }
}

/**
 * Get all room slugs for static generation
 */
export async function getAllRoomSlugsFromWP(): Promise<string[]> {
  try {
    const rooms = await getAllRoomsFromWP();
    return rooms.map(room => room.slug);
  } catch (error) {
    console.error('[WordPress] Failed to fetch room slugs:', error);
    return [];
  }
}

/**
 * Clear room cache
 */
export function clearRoomCache(slug?: string): void {
  if (slug) {
    roomCache.delete(slug);
  } else {
    roomCache.clear();
    allRoomsCache = null;
  }
}

// =============================================================================
// BLOG POST FETCHING
// =============================================================================

export interface WPPost {
  id: number;
  slug: string;
  title: { rendered: string };
  content: { rendered: string };
  excerpt: { rendered: string };
  date: string;
  modified: string;
  featured_media: number;
  acf?: {
    page_sections?: WPSection[];
    [key: string]: unknown;
  };
  _embedded?: {
    'wp:featuredmedia'?: Array<{
      source_url: string;
      alt_text: string;
      media_details?: {
        sizes?: {
          large?: { source_url: string };
          medium?: { source_url: string };
          full?: { source_url: string };
        };
      };
    }>;
    author?: Array<{
      name: string;
      avatar_urls?: { '96'?: string };
    }>;
    'wp:term'?: Array<Array<{
      id: number;
      name: string;
      slug: string;
      taxonomy: string;
    }>>;
  };
}

export interface BlogPost {
  id: number;
  slug: string;
  title: string;
  content: string;
  excerpt: string;
  date: string;
  modified: string;
  featuredImage: string | null;
  featuredImageAlt: string;
  author: string;
  authorAvatar: string | null;
  categories: Array<{ name: string; slug: string }>;
  pageSections?: PageSection[];
}

/**
 * Normalise WordPress post data to frontend format
 */
function normalisePost(wpPost: WPPost): BlogPost {
  const featuredMedia = wpPost._embedded?.['wp:featuredmedia']?.[0];
  const author = wpPost._embedded?.author?.[0];

  // Extract categories from embedded terms
  const terms = wpPost._embedded?.['wp:term'] || [];
  const categories = terms
    .flat()
    .filter((term) => term.taxonomy === 'category')
    .map((cat) => ({ name: cat.name, slug: cat.slug }));

  // Normalise page sections if they exist (ACF page builder)
  const pageSections = wpPost.acf?.page_sections
    ? normalisePageSections(wpPost.acf.page_sections as WPSection[])
    : undefined;

  return {
    id: wpPost.id,
    slug: wpPost.slug,
    title: wpPost.title.rendered,
    content: wpPost.content.rendered,
    excerpt: wpPost.excerpt.rendered.replace(/<[^>]+>/g, '').trim(),
    date: wpPost.date,
    modified: wpPost.modified,
    featuredImage: featuredMedia?.media_details?.sizes?.large?.source_url
      || featuredMedia?.source_url
      || null,
    featuredImageAlt: featuredMedia?.alt_text || '',
    author: author?.name || 'Ilala Lodge',
    authorAvatar: author?.avatar_urls?.['96'] || null,
    categories,
    pageSections,
  };
}

/**
 * Get all blog posts from WordPress
 */
export async function getAllPostsFromWP(page = 1, perPage = 12): Promise<{ posts: BlogPost[]; totalPages: number }> {
  try {
    const response = await fetch(
      `${WP_API_URL}/wp/v2/posts?page=${page}&per_page=${perPage}&_embed`,
      {
        headers: { Accept: 'application/json' },
        ...(WP_CACHE_DISABLED
          ? { cache: 'no-store' as const }
          : { next: { revalidate: 300, tags: ['posts'] } }),
      }
    );

    if (!response.ok) {
      throw new WordPressError(`Failed to fetch posts: ${response.status}`, response.status, '/wp/v2/posts');
    }

    const totalPages = parseInt(response.headers.get('X-WP-TotalPages') || '1', 10);
    const posts: WPPost[] = await response.json();

    return {
      posts: posts.map(normalisePost),
      totalPages,
    };
  } catch (error) {
    console.error('[WordPress] Failed to fetch posts:', error);
    return { posts: [], totalPages: 0 };
  }
}

/**
 * Get a single blog post by slug from WordPress
 */
export async function getPostBySlugFromWP(slug: string): Promise<BlogPost | null> {
  try {
    const posts = await wpFetch<WPPost[]>(
      `/wp/v2/posts?slug=${encodeURIComponent(slug)}&_embed`,
      { tags: [`post-${slug}`], revalidate: 300 }
    );

    if (!posts || posts.length === 0) {
      return null;
    }

    return normalisePost(posts[0]);
  } catch (error) {
    console.error(`[WordPress] Failed to fetch post "${slug}":`, error);
    return null;
  }
}

/**
 * Get all post slugs for static generation
 */
export async function getAllPostSlugsFromWP(): Promise<string[]> {
  try {
    const { posts } = await getAllPostsFromWP(1, 100);
    return posts.map(post => post.slug);
  } catch (error) {
    console.error('[WordPress] Failed to fetch post slugs:', error);
    return [];
  }
}

export interface Category {
  id: number;
  name: string;
  slug: string;
  count: number;
}

/**
 * Get all categories from WordPress
 */
export async function getAllCategoriesFromWP(): Promise<Category[]> {
  try {
    const categories = await wpFetch<Array<{ id: number; name: string; slug: string; count: number }>>(
      '/wp/v2/categories?per_page=100&hide_empty=true',
      { tags: ['categories'], revalidate: 3600 }
    );
    return categories.map(cat => ({
      id: cat.id,
      name: cat.name,
      slug: cat.slug,
      count: cat.count,
    }));
  } catch (error) {
    console.error('[WordPress] Failed to fetch categories:', error);
    return [];
  }
}

/**
 * Get posts by category slug
 */
export async function getPostsByCategoryFromWP(
  categorySlug: string,
  page = 1,
  perPage = 12
): Promise<{ posts: BlogPost[]; totalPages: number; category: Category | null }> {
  try {
    // First get the category ID from slug
    const categories = await wpFetch<Array<{ id: number; name: string; slug: string; count: number }>>(
      `/wp/v2/categories?slug=${encodeURIComponent(categorySlug)}`,
      { tags: [`category-${categorySlug}`], revalidate: 3600 }
    );

    if (!categories || categories.length === 0) {
      return { posts: [], totalPages: 0, category: null };
    }

    const category = {
      id: categories[0].id,
      name: categories[0].name,
      slug: categories[0].slug,
      count: categories[0].count,
    };

    // Then get posts for that category
    const response = await fetch(
      `${WP_API_URL}/wp/v2/posts?categories=${category.id}&page=${page}&per_page=${perPage}&_embed`,
      {
        headers: { Accept: 'application/json' },
        ...(WP_CACHE_DISABLED
          ? { cache: 'no-store' as const }
          : { next: { revalidate: 300, tags: ['posts', `category-${categorySlug}`] } }),
      }
    );

    if (!response.ok) {
      throw new WordPressError(`Failed to fetch posts: ${response.status}`, response.status, '/wp/v2/posts');
    }

    const totalPages = parseInt(response.headers.get('X-WP-TotalPages') || '1', 10);
    const posts: WPPost[] = await response.json();

    return {
      posts: posts.map(normalisePost),
      totalPages,
      category,
    };
  } catch (error) {
    console.error('[WordPress] Failed to fetch posts by category:', error);
    return { posts: [], totalPages: 0, category: null };
  }
}

// =============================================================================
// EXPORTS
// =============================================================================

export type { WPPageResponse, WPImage, WPSection, WPOptionsResponse };
