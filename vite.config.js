import { defineConfig, loadEnv } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Dev proxy + relay.
 *
 * Většina dopravních / kamerových endpointů neposílá CORS hlavičky, takže je
 * v prohlížeči nelze číst přímo. Ve vývoji je tedy tuneluje Vite; v produkci
 * je potřeba stejné cesty vystavit vlastním reverzním proxy (viz README).
 */

// Hosty, které smí projít přes /proxy/raw. Držíme allowlist, ať z dev serveru
// nevznikne otevřená proxy do internetu.
const RELAY_ALLOWLIST = [
  'api.golemio.cz',
  'api.nextbike.net',
  'gbfs.nextbike.net',
  'overpass-api.de',
  'overpass.kumi.systems',
  'nominatim.openstreetmap.org',
  'tiles.openfreemap.org',
  'www.plzen.eu',
  'plzen.eu',
  'usk.plzen.eu',
  'kamery.plzen.eu',
  'www.dopravniinfo.cz',
  'gtfs.plzen.eu',
  'data.pmdp.cz',
  'www.pmdp.cz',
];

function relayPlugin() {
  return {
    name: 'pilsen-relay',
    configureServer(server) {
      server.middlewares.use('/proxy/raw', async (req, res) => {
        const url = new URL(req.url, 'http://localhost').searchParams.get('url');
        if (!url) {
          res.statusCode = 400;
          return res.end('missing ?url=');
        }
        let target;
        try {
          target = new URL(url);
        } catch {
          res.statusCode = 400;
          return res.end('bad url');
        }
        if (!RELAY_ALLOWLIST.includes(target.hostname)) {
          res.statusCode = 403;
          return res.end(`host not allowlisted: ${target.hostname}`);
        }
        try {
          const upstream = await fetch(target, {
            headers: {
              'User-Agent': 'pilsen-tactical-dispatch/1.0 (dev relay)',
              Accept: req.headers.accept || '*/*',
            },
            signal: AbortSignal.timeout(25000),
          });
          res.statusCode = upstream.status;
          const ct = upstream.headers.get('content-type');
          if (ct) res.setHeader('content-type', ct);
          res.setHeader('access-control-allow-origin', '*');
          res.setHeader('cache-control', 'no-store');
          const buf = Buffer.from(await upstream.arrayBuffer());
          res.end(buf);
        } catch (err) {
          res.statusCode = 502;
          res.end(String(err && err.message ? err.message : err));
        }
      });
    },
  };
}

/**
 * Jednosouborový build.
 *
 * Běžný build vydá `<script type="module">`, jenže ES moduly prohlížeč
 * z `file://` odmítne načíst (origin je `null`) — po dvojkliku na index.html
 * se pak nespustí vůbec nic. Tenhle plugin proto po sestavení vloží veškerý
 * JS i CSS přímo do HTML a udělá z něj jediný soubor, který jde otevřít
 * odkudkoli: z disku, z USB, ze sdílené složky na NASu.
 */
function singleFilePlugin(outFile) {
  return {
    name: 'pilsen-singlefile',
    enforce: 'post',
    closeBundle() {
      const dir = path.resolve('dist-single');
      const htmlPath = path.join(dir, 'index.html');
      if (!fs.existsSync(htmlPath)) return;
      let html = fs.readFileSync(htmlPath, 'utf8');

      /*
       * Skript se vytáhne z hlavičky a vloží až na konec těla.
       * Vite u klasického (nemodulového) buildu dává <script> do <head>,
       * jenže inline klasický skript se spustí okamžitě — tedy dřív, než
       * existuje <body>. Všechna getElementById by vrátila null a aplikace
       * by se tvářila, že se vůbec nespustila.
       */
      let inlineJs = '';
      html = html.replace(
        /<script[^>]*src="\.?\/?([^"]+)"[^>]*><\/script>/g,
        (_m, src) => {
          const file = path.join(dir, src);
          if (fs.existsSync(file)) inlineJs += fs.readFileSync(file, 'utf8');
          return '';
        },
      );

      // <link rel="stylesheet" href="..."> → inline <style>
      html = html.replace(
        /<link[^>]*rel="stylesheet"[^>]*href="\.?\/?([^"]+)"[^>]*>/g,
        (_m, href) => {
          const file = path.join(dir, href);
          if (!fs.existsSync(file)) return '';
          return `<style>\n${fs.readFileSync(file, 'utf8')}\n</style>`;
        },
      );

      if (inlineJs) {
        /*
         * Náhrada MUSÍ jít přes funkci. Kdyby se předal řetězec, `replace`
         * by v něm rozvinul speciální sekvence `$&`, `$\`` a `$'` — a protože
         * bundle takové znaky obsahuje uvnitř regulárních výrazů, vložil by
         * si do sebe kus dokumentu a skript by skončil na SyntaxError.
         */
        html = html.replace('</body>', () => `  <script>\n${inlineJs}\n  </script>\n  </body>`);
      }

      const target = path.join(dir, outFile);
      fs.writeFileSync(target, html);
      if (target !== htmlPath) fs.rmSync(htmlPath, { force: true });
      fs.rmSync(path.join(dir, 'assets'), { recursive: true, force: true });
      // zbylé samostatné soubory už nejsou k ničemu
      for (const leftover of fs.readdirSync(dir)) {
        if (leftover !== outFile) fs.rmSync(path.join(dir, leftover), { recursive: true, force: true });
      }

      const kb = Math.round(fs.statSync(target).size / 1024);
      console.log(`\n  ✓ jeden soubor: dist-single/${outFile} (${kb} kB) — jde otevřít i z disku\n`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const single = process.env.BUILD_SINGLE === '1';
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = (target, rewritePrefix) => ({
    target,
    changeOrigin: true,
    secure: true,
    rewrite: (p) => p.replace(rewritePrefix, ''),
  });

  return {
    plugins: [relayPlugin(), ...(single ? [singleFilePlugin('pilsen-dispatch.html')] : [])],
    server: {
      port: 5173,
      host: true,
      proxy: {
        '/proxy/golemio': proxyTarget('https://api.golemio.cz', /^\/proxy\/golemio/),
        '/proxy/nextbike': proxyTarget('https://api.nextbike.net', /^\/proxy\/nextbike/),
        '/proxy/overpass': proxyTarget('https://overpass-api.de', /^\/proxy\/overpass/),
        '/proxy/nominatim': proxyTarget('https://nominatim.openstreetmap.org', /^\/proxy\/nominatim/),
        ...(env.VITE_GTFS_RT_ORIGIN
          ? { '/proxy/gtfsrt': proxyTarget(env.VITE_GTFS_RT_ORIGIN, /^\/proxy\/gtfsrt/) }
          : {}),
      },
    },
    // relativní cesty k assetům — build pak funguje i když ho NAS servíruje
    // na podcestě (např. https://nas.local/pilsen/), ne jen v kořeni domény
    base: './',
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 2400,
      sourcemap: false,
      ...(single
        ? {
            outDir: 'dist-single',
            emptyOutDir: true,
            // klasický script místo modulu a všechno v jednom chunku,
            // jinak by se z file:// nenačetl ani hls.js
            rollupOptions: {
              output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'app.js' },
            },
            cssCodeSplit: false,
            modulePreload: false,
          }
        : {}),
    },
    define: {
      __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    },
  };
});
