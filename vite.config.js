import { defineConfig, loadEnv } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Dev proxy + relay.
 *
 * Most transit / camera endpoints don't send CORS headers, so they can't
 * be read directly in the browser. In development Vite tunnels them; in
 * production the same paths must be exposed via your own reverse proxy
 * (see README).
 */

// Hosts allowed through /proxy/raw. We keep an allowlist so the dev server
// doesn't turn into an open proxy to the internet.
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
 * Single-file build.
 *
 * A regular build emits `<script type="module">`, but browsers refuse to
 * load ES modules from `file://` (the origin is `null`) — so after
 * double-clicking index.html nothing runs at all. This plugin therefore
 * inlines all JS and CSS into the HTML after the build, producing a single
 * file that can be opened from anywhere: from disk, from a USB stick, from
 * a shared folder on a NAS.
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
       * The script is pulled out of the head and inserted at the end of the body.
       * For a classic (non-module) build Vite puts the <script> in <head>,
       * but an inline classic script runs immediately — i.e. before <body>
       * exists. Every getElementById would return null and the app would
       * look like it never started at all.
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
         * The replacement MUST go through a function. If a string were passed,
         * `replace` would expand the special sequences `$&`, `$\`` and `$'` in
         * it — and since the bundle contains such characters inside regular
         * expressions, it would splice a piece of the document into itself and
         * the script would end in a SyntaxError.
         */
        html = html.replace('</body>', () => `  <script>\n${inlineJs}\n  </script>\n  </body>`);
      }

      const target = path.join(dir, outFile);
      fs.writeFileSync(target, html);
      if (target !== htmlPath) fs.rmSync(htmlPath, { force: true });
      fs.rmSync(path.join(dir, 'assets'), { recursive: true, force: true });
      // leftover standalone files are no longer useful
      for (const leftover of fs.readdirSync(dir)) {
        if (leftover !== outFile) fs.rmSync(path.join(dir, leftover), { recursive: true, force: true });
      }

      const kb = Math.round(fs.statSync(target).size / 1024);
      console.log(`\n  ✓ single file: dist-single/${outFile} (${kb} kB) — can be opened straight from disk\n`);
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
    // relative asset paths — the build then also works when a NAS serves it
    // from a subpath (e.g. https://nas.local/pilsen/), not just the domain root
    base: './',
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 2400,
      sourcemap: false,
      ...(single
        ? {
            outDir: 'dist-single',
            emptyOutDir: true,
            // classic script instead of a module and everything in one chunk,
            // otherwise not even hls.js would load from file://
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
