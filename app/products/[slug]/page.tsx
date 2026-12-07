import React from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PRODUCTS } from '@/lib/store-data';
import ProductDetailClient from '@/components/ProductDetailClient';
import Breadcrumbs from '@/components/Breadcrumbs';
import { getProductSchema, getBreadcrumbSchema } from '@/lib/seo';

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
      images: [
        {
          url: product.images[0].startsWith('http')
            ? product.images[0]
            : `${SITE_URL}${product.images[0]}`,
          width: 1200,
          height: 900,
          alt: product.name,
        },
      ],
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
  const breadcrumbItems = [
    { name: 'Home', url: '/' },
    { name: 'Shop All', url: '/shop' },
    { name: product.name, url: `/products/${product.slug}` },
  ];
  const breadcrumbSchema = getBreadcrumbSchema(breadcrumbItems);

  return (
    <div className="bg-[#FAF8F5] min-h-screen py-8 sm:py-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Schema.org Product structured data */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(productSchema) }}
        />
        {/* Schema.org Breadcrumbs structured data */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }}
        />

        <Breadcrumbs
          items={[
            { name: 'Shop', url: '/shop' },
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
