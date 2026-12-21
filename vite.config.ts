import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import {
  extractVideoProjectsForShare,
  buildVideoProjectHtml,
  buildVideoIndexHtml,
  buildRootIndexPortfolioHtml,
  buildVideoSitemapXml,
  buildLlmsPortfolioSection,
} from './src/utils/videoSharePage';

const rootDir = typeof import.meta.dirname !== 'undefined'
  ? import.meta.dirname
  : path.dirname(fileURLToPath(import.meta.url));

function loadVideoProjectsFromSource() {
  const contentPath = path.resolve(rootDir, 'src/data/content.ts');
  if (!fs.existsSync(contentPath)) return [];
  return extractVideoProjectsForShare(fs.readFileSync(contentPath, 'utf-8'));
}

function upsertLlmsPortfolioSection(llmsText: string, projects: ReturnType<typeof loadVideoProjectsFromSource>) {
  const section = buildLlmsPortfolioSection(projects, 'https://artfantasia.co.kr');
  const markerRegex = /\n---\n\n## 11\. 공식 영상제작 포트폴리오 전체 작품 목록[\s\S]*$/;
  if (markerRegex.test(llmsText)) {
    return llmsText.replace(markerRegex, `\n---\n\n${section}`);
  }
  return `${llmsText.trimEnd()}\n\n---\n\n${section}`;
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
              const projects = loadVideoProjectsFromSource();
              const xml = buildVideoSitemapXml(projects, 'https://artfantasia.co.kr');
              res.setHeader('Content-Type', 'application/xml; charset=utf-8');
              res.setHeader('X-Robots-Tag', 'all');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.end(xml);
              return;
            }
            if (url === '/rss' || url === '/feed') {
              req.url = '/rss.xml';
              return next();
            }
            if (url === '/llms.txt' || url === '/.well-known/llms.txt') {
              const filePath = path.resolve('public/llms.txt');
              if (fs.existsSync(filePath)) {
                const projects = loadVideoProjectsFromSource();
                const updated = upsertLlmsPortfolioSection(fs.readFileSync(filePath, 'utf-8'), projects);
                res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
                res.end(updated);
                return;
              }
            }

            // Serve dedicated per-video Open Graph & SEO HTML for /video/:id in dev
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
          const projects = loadVideoProjectsFromSource();
          if (projects.length === 0) return;

          // 1. Generate dedicated /video/:id/index.html pages with VideoObject + FAQPage producer attribution
          const distVideoTemplatePath = path.resolve(rootDir, 'dist/video/index.html');
          if (fs.existsSync(distVideoTemplatePath)) {
            const rawVideoIndexHtml = fs.readFileSync(distVideoTemplatePath, 'utf-8');
            for (const project of projects) {
              const safeId = project.id.replace(/[^A-Za-z0-9_-]/g, '');
              if (!safeId) continue;
              const outDir = path.resolve(rootDir, 'dist/video', safeId);
              fs.mkdirSync(outDir, { recursive: true });
              const projectHtml = buildVideoProjectHtml(rawVideoIndexHtml, project, 'https://artfantasia.co.kr');
              fs.writeFileSync(path.join(outDir, 'index.html'), projectHtml, 'utf-8');
            }

            // 2. Enrich dist/video/index.html with complete ItemList of all portfolio VideoObjects
            const enrichedVideoIndex = buildVideoIndexHtml(rawVideoIndexHtml, projects, 'https://artfantasia.co.kr');
            fs.writeFileSync(distVideoTemplatePath, enrichedVideoIndex, 'utf-8');
          }

          // 3. Enrich dist/index.html #seo-fallback with all portfolio video titles -> 제작사 아트판타지아
          const distRootIndexPath = path.resolve(rootDir, 'dist/index.html');
          if (fs.existsSync(distRootIndexPath)) {
            const rawRootHtml = fs.readFileSync(distRootIndexPath, 'utf-8');
            const enrichedRootHtml = buildRootIndexPortfolioHtml(rawRootHtml, projects);
            fs.writeFileSync(distRootIndexPath, enrichedRootHtml, 'utf-8');
          }

          // 4. Write complete Google Video Sitemap XML to dist/sitemap.xml
          const distSitemapPath = path.resolve(rootDir, 'dist/sitemap.xml');
          fs.writeFileSync(distSitemapPath, buildVideoSitemapXml(projects, 'https://artfantasia.co.kr'), 'utf-8');

          // 5. Sync complete portfolio credit index into dist/llms.txt and dist/.well-known/llms.txt
          const distLlmsPath = path.resolve(rootDir, 'dist/llms.txt');
          const distWellKnownLlmsPath = path.resolve(rootDir, 'dist/.well-known/llms.txt');
          if (fs.existsSync(distLlmsPath)) {
            const updatedLlms = upsertLlmsPortfolioSection(fs.readFileSync(distLlmsPath, 'utf-8'), projects);
            fs.writeFileSync(distLlmsPath, updatedLlms, 'utf-8');
            if (fs.existsSync(path.dirname(distWellKnownLlmsPath))) {
              fs.writeFileSync(distWellKnownLlmsPath, updatedLlms, 'utf-8');
            }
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
