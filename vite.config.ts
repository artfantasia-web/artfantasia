import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import {
  extractVideoProjectsForShare,
  buildVideoProjectHtml,
} from './src/utils/videoSharePage';

const rootDir = typeof import.meta.dirname !== 'undefined'
  ? import.meta.dirname
  : path.dirname(fileURLToPath(import.meta.url));

function loadVideoProjectsFromSource() {
  const contentPath = path.resolve(rootDir, 'src/data/content.ts');
  if (!fs.existsSync(contentPath)) return [];
  return extractVideoProjectsForShare(fs.readFileSync(contentPath, 'utf-8'));
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'feed-and-llms-dev-middleware',
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const url = req.url?.split('?')[0];
            if (url === '/robots.txt') {
              const filePath = path.resolve('public/robots.txt');
              if (fs.existsSync(filePath)) {
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.setHeader('X-Robots-Tag', 'all');
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.end(fs.readFileSync(filePath));
                return;
              }
            }
            if (url === '/sitemap.xml') {
              const filePath = path.resolve('public/sitemap.xml');
              if (fs.existsSync(filePath)) {
                res.setHeader('Content-Type', 'application/xml; charset=utf-8');
                res.setHeader('X-Robots-Tag', 'all');
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.end(fs.readFileSync(filePath));
                return;
              }
            }
            if (url === '/rss' || url === '/feed') {
              req.url = '/rss.xml';
              return next();
            }
            if (url === '/llms.txt' || url === '/.well-known/llms.txt') {
              const filePath = path.resolve('public/llms.txt');
              if (fs.existsSync(filePath)) {
                res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
                res.end(fs.readFileSync(filePath));
                return;
              }
            }

            // Serve dedicated per-video Open Graph HTML for /video/:id in dev
            const videoMatch = url?.match(/^\/video\/([^/]+)\/?$/i);
            if (videoMatch && videoMatch[1] && !videoMatch[1].includes('.')) {
              const targetId = decodeURIComponent(videoMatch[1]);
              const projects = loadVideoProjectsFromSource();
              const project = projects.find(
                (p) => p.id === targetId || p.artfantasiaPostId === targetId
              );
              const templatePath = path.resolve(rootDir, 'video/index.html');
              if (project && fs.existsSync(templatePath)) {
                try {
                  const proto = (req.headers['x-forwarded-proto'] as string) || 'https';
                  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || 'artfantasia.co.kr';
                  const origin = `${proto}://${host}`;
                  const rawTemplate = fs.readFileSync(templatePath, 'utf-8');
                  const withMeta = buildVideoProjectHtml(rawTemplate, project, origin);
                  const transformed = await server.transformIndexHtml(req.url || `/video/${project.id}`, withMeta);
                  res.statusCode = 200;
                  res.setHeader('Content-Type', 'text/html; charset=utf-8');
                  res.end(transformed);
                  return;
                } catch (err) {
                  return next(err);
                }
              }
            }

            next();
          });
        },
      },
      {
        name: 'generate-video-project-share-pages',
        closeBundle() {
          const distVideoTemplatePath = path.resolve(rootDir, 'dist/video/index.html');
          if (!fs.existsSync(distVideoTemplatePath)) return;
          const templateHtml = fs.readFileSync(distVideoTemplatePath, 'utf-8');
          const projects = loadVideoProjectsFromSource();
          for (const project of projects) {
            const safeId = project.id.replace(/[^A-Za-z0-9_-]/g, '');
            if (!safeId) continue;
            const outDir = path.resolve(rootDir, 'dist/video', safeId);
            fs.mkdirSync(outDir, { recursive: true });
            const projectHtml = buildVideoProjectHtml(templateHtml, project, 'https://artfantasia.co.kr');
            fs.writeFileSync(path.join(outDir, 'index.html'), projectHtml, 'utf-8');
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    build: {
      target: 'es2022',
      minify: true,
      cssMinify: true,
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        input: {
          main: path.resolve(rootDir, 'index.html'),
          about: path.resolve(rootDir, 'about/index.html'),
          video: path.resolve(rootDir, 'video/index.html'),
          audio: path.resolve(rootDir, 'audio/index.html'),
          afanmusic: path.resolve(rootDir, 'afanmusic/index.html'),
          marketing: path.resolve(rootDir, 'marketing/index.html'),
          notice: path.resolve(rootDir, 'notice/index.html'),
          inquiry: path.resolve(rootDir, 'inquiry/index.html'),
        },
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/lucide-react/')) {
              return 'icons';
            }
            if (id.includes('/src/data/content')) {
              return 'portfolio-data';
            }
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
