import React from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PRODUCTS } from '@/lib/store-data';
import ProductDetailClient from '@/components/ProductDetailClient';
import Breadcrumbs from '@/components/Breadcrumbs';
import { getProductSchema } from '@/lib/seo';

import { SITE_URL } from '@/lib/site-url';

interface Props {
  params: Promise<{ slug: string }>;
}

function findProductBySlug(slug: string) {
  return PRODUCTS.find(
    (p) =>
      p.slug === slug ||
      ((slug === 'cozy-co-robe' || slug === 'the-everyday-cozy-robe') && p.slug === 'cozy-co-robes')
  );
}

export async function generateStaticParams() {
  const params = PRODUCTS.map((product) => ({
    slug: product.slug,
  }));
  params.push({ slug: 'cozy-co-robe' });
  params.push({ slug: 'the-everyday-cozy-robe' });
  return params;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const product = findProductBySlug(slug);

  if (!product) {
    return {
      title: 'Product Not Found | CozyCorobes',
    };
  }

  const metaTitle = `${product.name} | Heated Wearable Robe & Loungewear UK | CozyCorobes`;
  const metaDesc = product.description.slice(0, 155);
  const ogImageUrl = product.images[0].startsWith('http')
    ? product.images[0]
    : `${SITE_URL}${product.images[0]}`;

  return {
    title: metaTitle,
    description: metaDesc,
    alternates: {
      canonical: `/products/${product.slug}`,
    },
    openGraph: {
      title: metaTitle,
      description: metaDesc,
      url: `${SITE_URL}/products/${product.slug}`,
      type: 'website',
      images: [
        {
          url: ogImageUrl,
          width: 1200,
          height: 900,
          alt: product.name,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: metaTitle,
      description: metaDesc,
      images: [ogImageUrl],
    },
  };
}

export default async function ProductPage({ params }: Props) {
  const { slug } = await params;
  const product = findProductBySlug(slug);

  if (!product) {
    notFound();
  }

  const relatedProducts = PRODUCTS.filter((p) => p.id !== product.id).slice(0, 3);
  const productSchema = getProductSchema(product);

  return (
    <div className="bg-[#FAF8F5] min-h-screen py-8 sm:py-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Schema.org Product structured data */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(productSchema) }}
        />

        <Breadcrumbs
          items={[
            { name: 'Shop All', url: '/shop' },
            { name: product.name, url: `/products/${product.slug}` },
          ]}
        />

        <div className="mt-4">
          <ProductDetailClient
            product={product}
            relatedProducts={relatedProducts}
          />
        </div>

      </div>
    </div>
  );
}
