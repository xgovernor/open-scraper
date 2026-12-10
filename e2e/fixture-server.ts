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

export async function startFixtureServer(): Promise<FixtureServer> {
  let captchaResolved = false;

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    if (path === '/list/ssr') {
      res.end(renderSsrList());
      return;
    }
    if (path === '/list/spa') {
      res.end(renderSpaList());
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
  const port = addr.port;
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
