import React from 'react';
import Image from 'next/image';

export function BrandMark({ className = '' }: { className?: string }) {
  return <Image src="/asala.webp" alt="" loading="eager" width={144} height={181} unoptimized
    className={`w-auto shrink-0 dark:rounded-lg dark:bg-[#faf9f6] dark:p-1 ${className}`} />;
}
