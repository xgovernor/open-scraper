import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FixtureServer {
  baseUrl: string;
  port: number;
  setCaptchaResolved: (resolved: boolean) => void;
  close: () => Promise<void>;
}

const SSR_ITEMS = [
  { id: 1, title: 'Mechanical Keyboard Pro', category: 'Peripherals', price: '$149.00', brand: 'KeyCraft', sku: 'KC-101', rating: '4.8 / 5' },
  { id: 2, title: 'Ergonomic Vertical Mouse', category: 'Peripherals', price: '$69.00', brand: 'HandFlow', sku: 'HF-202', rating: '4.6 / 5' },
  { id: 3, title: 'USB-C Thunderbolt Dock', category: 'Accessories', price: '$199.00', brand: 'PortLab', sku: 'PL-303', rating: '4.7 / 5' },
  { id: 4, title: 'Ultrawide 34 Monitor', category: 'Displays', price: '$529.00', brand: 'ViewPeak', sku: 'VP-404', rating: '4.9 / 5' },
  { id: 5, title: 'Studio Condenser Mic', category: 'Audio', price: '$129.00', brand: 'WaveTone', sku: 'WT-505', rating: '4.5 / 5' },
  { id: 6, title: 'Noise-Cancelling Headphones', category: 'Audio', price: '$279.00', brand: 'QuietCore', sku: 'QC-606', rating: '4.8 / 5' }
];

const SPA_ITEMS = [
  { id: 101, title: 'Solar Power Bank 20K', category: 'Power', price: '$59.00', brand: 'SunCell', sku: 'SC-101', rating: '4.4 / 5' },
  { id: 102, title: 'GaN 100W Travel Charger', category: 'Power', price: '$49.00', brand: 'VoltMini', sku: 'VM-102', rating: '4.7 / 5' },
  { id: 103, title: 'NVMe 2TB External SSD', category: 'Storage', price: '$169.00', brand: 'FlashBay', sku: 'FB-103', rating: '4.9 / 5' },
  { id: 104, title: 'Smart Desk LED Bar', category: 'Lighting', price: '$39.00', brand: 'LumaBar', sku: 'LB-104', rating: '4.5 / 5' },
  { id: 105, title: 'Aluminum Laptop Stand', category: 'Desk', price: '$45.00', brand: 'LiftDesk', sku: 'LD-105', rating: '4.6 / 5' }
];

function pageShell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; color: #1a2420; }
    .catalog { display: grid; gap: 12px; }
    .product-card { border: 1px solid #d5ddd8; border-radius: 8px; padding: 12px; }
    .product-title { font-weight: 700; font-size: 15px; display: block; margin-bottom: 4px; }
    .pager { margin-top: 16px; display: flex; gap: 12px; }
    .specs { display: grid; grid-template-columns: 140px 1fr; gap: 6px; max-width: 480px; }
  </style>
</head>
<body>
  ${body}
</body>
</html>`;
}

function renderSsrList(): string {
  const cards = SSR_ITEMS.map(
    (item) => `
    <article class="product-card" data-id="${item.id}">
      <a class="product-title" href="/detail/ssr/${item.id}">${item.title}</a>
      <span class="product-category">${item.category}</span>
      <span class="product-price">${item.price}</span>
    </article>`
  ).join('\n');

  return pageShell(
    'SSR Product Catalog',
    `<h1>SSR Product Catalog</h1>
     <section class="catalog" id="ssr-catalog">${cards}</section>`
  );
}

function renderSpaList(): string {
  return pageShell(
    'SPA Product Catalog',
    `<h1>SPA Product Catalog</h1>
     <section class="catalog" id="spa-catalog"><p id="spa-loading">Loading items...</p></section>
     <script>
       const items = ${JSON.stringify(SPA_ITEMS)};
       setTimeout(() => {
         const root = document.getElementById('spa-catalog');
         root.innerHTML = items.map((item) => \`
           <article class="product-card" data-id="\${item.id}">
             <a class="product-title" href="/detail/spa/\${item.id}">\${item.title}</a>
             <span class="product-category">\${item.category}</span>
             <span class="product-price">\${item.price}</span>
           </article>
         \`).join('');
       }, 300);
     </script>`
  );
}

function renderPaginatedList(pageNum: number, totalPages = 3): string {
  const items = Array.from({ length: 4 }, (_, idx) => {
    const num = (pageNum - 1) * 4 + idx + 1;
    return `
      <article class="product-card" data-page="${pageNum}">
        <a class="product-title" href="/detail/ssr/${((num - 1) % SSR_ITEMS.length) + 1}">Catalog Item #${num}</a>
        <span class="product-category">Page ${pageNum}</span>
        <span class="product-price">$${(20 + num * 5).toFixed(2)}</span>
      </article>`;
  }).join('\n');

  const nextLink =
    pageNum < totalPages
      ? `<a class="next-page" rel="next" href="/list/page/${pageNum + 1}">Next</a>`
      : `<button class="next-page" disabled aria-disabled="true">Next</button>`;

  return pageShell(
    `Paginated Catalog - Page ${pageNum}`,
    `<h1>Paginated Catalog - Page ${pageNum}</h1>
     <section class="catalog">${items}</section>
     <nav class="pager" aria-label="Pagination">
       ${pageNum > 1 ? `<a class="prev-page" href="/list/page/${pageNum - 1}">Previous</a>` : ''}
       ${nextLink}
     </nav>`
  );
}

function renderInfiniteScrollList(): string {
  return pageShell(
    'Infinite Scroll Catalog',
    `<h1>Infinite Scroll Catalog</h1>
     <section class="catalog" id="scroll-catalog" style="min-height: 1400px;"></section>
     <script>
       const root = document.getElementById('scroll-catalog');
       let batch = 0;
       const maxBatches = 3;
       function appendBatch() {
         if (batch >= maxBatches) return;
         batch++;
         for (let i = 1; i <= 4; i++) {
           const idx = (batch - 1) * 4 + i;
           const card = document.createElement('article');
           card.className = 'product-card';
           card.style.minHeight = '140px';
           card.innerHTML =
             '<a class="product-title" href="/detail/ssr/1">Stream Item #' + idx + '</a>' +
             '<span class="product-category">Batch ' + batch + '</span>' +
             '<span class="product-price">$' + (15 + idx * 3).toFixed(2) + '</span>';
           root.appendChild(card);
         }
       }
       appendBatch();
       let loading = false;
       window.addEventListener('scroll', () => {
         if (loading || batch >= maxBatches) return;
         if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 250) {
           loading = true;
           setTimeout(() => {
             appendBatch();
             loading = false;
           }, 180);
         }
       });
     </script>`
  );
}

function renderSsrDetail(id: number): string {
  const item = SSR_ITEMS.find((x) => x.id === id) ?? SSR_ITEMS[0];
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: item.title,
    sku: item.sku,
    brand: { '@type': 'Brand', name: item.brand },
    offers: { '@type': 'Offer', price: item.price.replace('$', ''), priceCurrency: 'USD' }
  };
  return pageShell(
    item.title,
    `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
     <main>
       <h1>${item.title}</h1>
       <p class="summary">High-precision ${item.category.toLowerCase()} engineered by ${item.brand}.</p>
       <dl class="specs">
         <dt>Brand</dt><dd>${item.brand}</dd>
         <dt>SKU</dt><dd>${item.sku}</dd>
         <dt>Rating</dt><dd>${item.rating}</dd>
         <dt>Price</dt><dd>${item.price}</dd>
       </dl>
     </main>`
  );
}

function renderSpaDetail(id: number): string {
  const item = SPA_ITEMS.find((x) => x.id === id) ?? SPA_ITEMS[0];
  return pageShell(
    'Loading product...',
    `<main id="detail-root"><p>Loading specifications...</p></main>
     <script>
       const item = ${JSON.stringify(item)};
       setTimeout(() => {
         document.title = item.title;
         document.getElementById('detail-root').innerHTML = \`
           <h1>\${item.title}</h1>
           <p class="summary">Dynamic SPA detail profile for \${item.title}.</p>
           <dl class="specs">
             <dt>Brand</dt><dd>\${item.brand}</dd>
             <dt>SKU</dt><dd>\${item.sku}</dd>
             <dt>Rating</dt><dd>\${item.rating}</dd>
             <dt>Price</dt><dd>\${item.price}</dd>
           </dl>
         \`;
       }, 250);
     </script>`
  );
}

function renderCaptchaGate(resolved: boolean): string {
  if (resolved) {
    return renderPaginatedList(2, 2);
  }
  return pageShell(
    'Just a moment... Verify you are human',
    `<main class="challenge-box">
       <h1>Verify you are human</h1>
       <p>Please complete the security check to continue accessing this catalog.</p>
       <div class="g-recaptcha" data-sitekey="fixture-key">CAPTCHA Challenge</div>
     </main>`
  );
}

function renderBlockFlowPage1(): string {
  const items = [1, 2, 3, 4]
    .map(
      (n) => `
      <article class="product-card">
        <a class="product-title" href="/detail/ssr/${n}">Protected Item #${n}</a>
        <span class="product-category">Page 1</span>
        <span class="product-price">$${(40 + n * 10).toFixed(2)}</span>
      </article>`
    )
    .join('\n');

  return pageShell(
    'Protected Catalog - Page 1',
    `<h1>Protected Catalog - Page 1</h1>
     <section class="catalog">${items}</section>
     <nav class="pager"><a class="next-page" rel="next" href="/blocked/captcha">Next</a></nav>`
  );
}

function renderShadowList(): string {
  return pageShell(
    'Shadow DOM Catalog',
    `<h1>Shadow DOM Catalog</h1>
     <product-catalog id="shadow-catalog"></product-catalog>
     <script>
       const host = document.getElementById('shadow-catalog');
       const root = host.attachShadow({ mode: 'open' });
       root.innerHTML = \`
         <style>
           .shadow-grid { display: grid; gap: 10px; }
           .shadow-card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; }
         </style>
         <div class="shadow-grid">
           <article class="shadow-card">
             <a class="product-title" href="/detail/ssr/1">Shadow Keyboard S1</a>
             <span class="product-category">Input</span>
             <span class="product-price">$119.00</span>
           </article>
           <article class="shadow-card">
             <a class="product-title" href="/detail/ssr/2">Shadow Mouse M2</a>
             <span class="product-category">Input</span>
             <span class="product-price">$59.00</span>
           </article>
           <article class="shadow-card">
             <a class="product-title" href="/detail/ssr/3">Shadow Dock D3</a>
             <span class="product-category">Hubs</span>
             <span class="product-price">$189.00</span>
           </article>
         </div>
       \`;
     </script>`
  );
}

function renderIframeHost(): string {
  return pageShell(
    'Embedded Frame Host',
    `<h1>Embedded Frame Host</h1>
     <p>Main shell page embedding catalog inside an iframe.</p>
     <iframe id="catalog-frame" src="/list/iframe-frame" style="width:100%;height:560px;border:1px solid #cbd5e1;"></iframe>`
  );
}

function renderVirtualizedList(): string {
  return pageShell(
    'Virtualized List Catalog',
    `<h1>Virtualized List Catalog</h1>
     <div id="virtual-viewport" style="height: 360px; overflow-y: auto; border: 1px solid #cbd5e1; position: relative;">
       <div id="virtual-spacer" style="height: 1200px; position: relative;">
         <div id="virtual-window" style="display: grid; gap: 10px; padding: 8px;"></div>
       </div>
     </div>
     <script>
       const total = 12;
       const viewport = document.getElementById('virtual-viewport');
       const win = document.getElementById('virtual-window');
       function renderSlice() {
         const scrollTop = viewport.scrollTop;
         const start = Math.min(total - 4, Math.floor(scrollTop / 105));
         const cards = [];
         for (let i = start; i < start + 4; i++) {
           const num = i + 1;
           cards.push(\`
             <article class="virtual-row" data-idx="\${num}" style="height: 75px; border: 1px solid #d5ddd8; padding: 8px;">
               <a class="product-title" href="/detail/ssr/1">Virtual Row #\${num}</a>
               <span class="product-category">Window \${Math.floor(i / 4) + 1}</span>
               <span class="product-price">$\${(10 + num * 5).toFixed(2)}</span>
             </article>
           \`);
         }
         win.innerHTML = cards.join('');
       }
       renderSlice();
       viewport.addEventListener('scroll', renderSlice);
     </script>`
  );
}

function renderNextStateList(): string {
  const payload = {
    props: {
      pageProps: {
        products: [
          { title: 'Next Headless Monitor', category: 'Displays', price: '$499.00', url: '/detail/ssr/4' },
          { title: 'Next Mechanical Pad', category: 'Peripherals', price: '$89.00', url: '/detail/ssr/1' },
          { title: 'Next Studio Amp', category: 'Audio', price: '$249.00', url: '/detail/ssr/5' }
        ]
      }
    },
    buildId: 'fixture-next'
  };
  return pageShell(
    'Hydrated Next.js Store',
    `<h1>Hydrated Next.js Store</h1>
     <p id="hydration-note">Store catalog hydrated from state payload.</p>
     <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script>`
  );
}

function renderNuxtStateList(): string {
  // Devalue flattened array representing:
  // { catalog: [{ title: 'Nuxt Slate Tablet', category: 'Tablets', price: '$329.00' }, { title: 'Nuxt Switch Kit', category: 'Inputs', price: '$49.00' }, { title: 'Nuxt USB Hub', category: 'Accessories', price: '$79.00' }] }
  const devaluePayload = [
    { catalog: 1 },
    [2, 6, 10],
    { title: 3, category: 4, price: 5 },
    'Nuxt Slate Tablet',
    'Tablets',
    '$329.00',
    { title: 7, category: 8, price: 9 },
    'Nuxt Switch Kit',
    'Inputs',
    '$49.00',
    { title: 11, category: 12, price: 13 },
    'Nuxt USB Hub',
    'Accessories',
    '$79.00'
  ];
  return pageShell(
    'Hydrated Nuxt.js Store',
    `<h1>Hydrated Nuxt.js Store</h1>
     <ul class="mini-highlights">
       <li class="mini-highlight"><span class="hl-title">Free Shipping</span><span class="hl-note">Orders over $50</span></li>
       <li class="mini-highlight"><span class="hl-title">Warranty</span><span class="hl-note">2-year coverage</span></li>
     </ul>
     <script id="__NUXT_DATA__" type="application/json">${JSON.stringify(devaluePayload)}</script>`
  );
}

function renderCrossOriginIframeHost(port: number): string {
  return pageShell(
    'Cross-Origin Embedded Frame Host',
    `<h1>Cross-Origin Embedded Frame Host</h1>
     <p>This page embeds a catalog served from a distinct hostname origin.</p>
     <iframe id="cross-catalog-frame" src="http://localhost:${port}/list/iframe-frame" style="width:100%;height:560px;border:1px solid #cbd5e1;"></iframe>`
  );
}

function renderLoadMoreAndActionsList(): string {
  return pageShell(
    'Load More & Pre-Action Catalog',
    `<h1>Load More & Pre-Action Catalog</h1>
     <div style="margin-bottom: 12px;">
       <button type="button" class="reveal-btn">Reveal prices</button>
     </div>
     <section class="catalog" id="lm-catalog"></section>
     <div class="pager">
       <button type="button" class="load-more-btn">Load More</button>
     </div>
     <script>
       const allItems = [
         { id: 1, title: 'Bundle Item 1', category: 'Kit', price: '$30.00' },
         { id: 2, title: 'Bundle Item 2', category: 'Kit', price: '$45.00' },
         { id: 3, title: 'Bundle Item 3', category: 'Kit', price: '$60.00' },
         { id: 4, title: 'Bundle Item 4', category: 'Pro', price: '$75.00' },
         { id: 5, title: 'Bundle Item 5', category: 'Pro', price: '$90.00' },
         { id: 6, title: 'Bundle Item 6', category: 'Pro', price: '$105.00' }
       ];
       let count = 3;
       let revealed = false;
       const root = document.getElementById('lm-catalog');
       const loadMoreBtn = document.querySelector('.load-more-btn');
       function renderCards() {
         root.innerHTML = allItems.slice(0, count).map((item) => \`
           <article class="product-card" data-id="\${item.id}">
             <a class="product-title" href="/detail/ssr/\${item.id}">\${item.title}</a>
             <span class="product-category">\${item.category}</span>
             <span class="product-price">\${revealed ? item.price : 'Locked'}</span>
           </article>
         \`).join('');
       }
       renderCards();
       document.querySelector('.reveal-btn').addEventListener('click', () => {
         revealed = true;
         renderCards();
       });
       loadMoreBtn.addEventListener('click', () => {
         if (count >= allItems.length) return;
         count = allItems.length;
         renderCards();
         loadMoreBtn.disabled = true;
         loadMoreBtn.setAttribute('aria-disabled', 'true');
       });
     </script>`
  );
}

export async function startFixtureServer(): Promise<FixtureServer> {
  let captchaResolved = false;
  let boundPort = 0;

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const path = reqUrl.pathname;
    res.setHeader('Cache-Control', 'no-store');

    if (path === '/sitemap.xml') {
      const hostHeader = req.headers.host || '127.0.0.1';
      const origin = `http://${hostHeader}`;
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.end(`<?xml version="1.0" encoding="UTF-8"?>
        <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <url><loc>${origin}/list/page/1</loc></url>
          <url><loc>${origin}/list/page/2</loc></url>
          <url><loc>${origin}/list/page/3</loc></url>
        </urlset>`);
      return;
    }

    if (path === '/feed.xml') {
      const hostHeader = req.headers.host || '127.0.0.1';
      const origin = `http://${hostHeader}`;
      res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
      res.end(`<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0">
          <channel>
            <title>Catalog Feed</title>
            <link>${origin}/list/page/1</link>
            <description>Catalog updates</description>
            <item><title>Page 1</title><link>${origin}/list/page/1</link></item>
            <item><title>Page 2</title><link>${origin}/list/page/2</link></item>
            <item><title>Page 3</title><link>${origin}/list/page/3</link></item>
          </channel>
        </rss>`);
      return;
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    if (path === '/list/ssr') {
      res.end(renderSsrList());
      return;
    }
    if (path === '/list/spa') {
      res.end(renderSpaList());
      return;
    }
    if (path === '/list/shadow') {
      res.end(renderShadowList());
      return;
    }
    if (path === '/list/iframe-host') {
      res.end(renderIframeHost());
      return;
    }
    if (path === '/list/cross-iframe-host') {
      res.end(renderCrossOriginIframeHost(boundPort));
      return;
    }
    if (path === '/list/iframe-frame') {
      res.end(renderSsrList());
      return;
    }
    if (path === '/list/virtual') {
      res.end(renderVirtualizedList());
      return;
    }
    if (path === '/list/next-state') {
      res.end(renderNextStateList());
      return;
    }
    if (path === '/list/nuxt-state') {
      res.end(renderNuxtStateList());
      return;
    }
    if (path === '/list/load-more') {
      res.end(renderLoadMoreAndActionsList());
      return;
    }
    const pageMatch = path.match(/^\/list\/page\/(\d+)$/);
    if (pageMatch) {
      res.end(renderPaginatedList(Number(pageMatch[1]), 3));
      return;
    }
    if (path === '/list/infinite-scroll') {
      res.end(renderInfiniteScrollList());
      return;
    }
    const ssrDetailMatch = path.match(/^\/detail\/ssr\/(\d+)$/);
    if (ssrDetailMatch) {
      res.end(renderSsrDetail(Number(ssrDetailMatch[1])));
      return;
    }
    const spaDetailMatch = path.match(/^\/detail\/spa\/(\d+)$/);
    if (spaDetailMatch) {
      res.end(renderSpaDetail(Number(spaDetailMatch[1])));
      return;
    }
    if (path === '/blocked/start') {
      res.end(renderBlockFlowPage1());
      return;
    }
    if (path === '/blocked/captcha') {
      res.end(renderCaptchaGate(captchaResolved));
      return;
    }

    res.statusCode = 404;
    res.end(pageShell('Not Found', '<h1>404 Not Found</h1>'));
  };

  const server = createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  boundPort = addr.port;
  const port = boundPort;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    setCaptchaResolved(resolved: boolean) {
      captchaResolved = resolved;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}
