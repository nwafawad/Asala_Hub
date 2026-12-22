import React from 'react';
import { HomeEntry } from '@/components/HomeEntry';
import { TAB_KEY } from '@/lib/tabSession';

// Runs before the landing markup paints. A signed-in reload or a direct sign-in link gets the skeleton.
const boot = `try{if(location.hash==='#sign-in'||sessionStorage.getItem('${TAB_KEY}'))document.documentElement.setAttribute('data-boot','')}catch(e){}`;

export default function Home() {
  return <>
    <script dangerouslySetInnerHTML={{ __html: boot }} />
    <HomeEntry />
  </>;
}
