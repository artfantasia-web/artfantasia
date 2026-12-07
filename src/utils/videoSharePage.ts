export interface VideoProjectShareMeta {
  id: string;
  artfantasiaPostId?: string;
  title: string;
  client: string;
  categoryLabel?: string;
  year?: string;
  duration?: string;
  youtubeId?: string;
  thumbnailUrl?: string;
  badge?: string;
  description: string;
  role?: string[];
  keyHighlights?: string[];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Parses the VIDEO_PROJECTS JSON array directly from src/data/content.ts
 * so Vite build/dev and server.ts can generate per-video share HTML pages.
 */
export function extractVideoProjectsForShare(contentTsSource: string): VideoProjectShareMeta[] {
  const startMatch = contentTsSource.match(/export const VIDEO_PROJECTS[^=]*=\s*/);
  if (!startMatch || startMatch.index === undefined) return [];
  const arrStart = startMatch.index + startMatch[0].length;
  const endIdx = contentTsSource.indexOf('\nexport const AUDIO_TRACKS', arrStart);
  if (endIdx === -1) return [];
  const raw = contentTsSource.slice(arrStart, endIdx).trim().replace(/;\s*$/, '');
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getProjectThumbnailUrl(project: VideoProjectShareMeta, origin: string): string {
  const normalizedOrigin = origin.replace(/\/+$/, '');
  if (project.thumbnailUrl) {
    if (/^https?:\/\//i.test(project.thumbnailUrl)) {
      return project.thumbnailUrl;
    }
    return `${normalizedOrigin}${project.thumbnailUrl.startsWith('/') ? '' : '/'}${project.thumbnailUrl}`;
  }
  if (project.youtubeId) {
    return `https://img.youtube.com/vi/${project.youtubeId}/hqdefault.jpg`;
  }
  return `${normalizedOrigin}/og-video.jpg`;
}

function replaceMetaContent(html: string, attrName: 'name' | 'property', attrValue: string, content: string): string {
  const escapedContent = escapeHtml(content);
  const regex = new RegExp(
    `(<meta\\s+${attrName}="${attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s+content=")[^"]*("\\s*/?>)`,
    'i'
  );
  if (regex.test(html)) {
    return html.replace(regex, `$1${escapedContent}$2`);
  }
  return html;
}

/**
 * Transforms the /video/index.html template into a dedicated shareable HTML page for a specific video project
 * so KakaoTalk and SNS scrapers render this project's own screen/thumbnail and title instead of og-video.jpg.
 */
export function buildVideoProjectHtml(
  templateHtml: string,
  project: VideoProjectShareMeta,
  origin: string = 'https://artfantasia.co.kr'
): string {
  const normalizedOrigin = origin.replace(/\/+$/, '');
  const pageUrl = `${normalizedOrigin}/video/${encodeURIComponent(project.id)}`;
  const thumbUrl = getProjectThumbnailUrl(project, normalizedOrigin);
  const isPng = /\.png(\?|$)/i.test(thumbUrl);
  const thumbMime = isPng ? 'image/png' : 'image/jpeg';
  const isMaxRes = /maxresdefault\.jpg/i.test(thumbUrl);
  const isHqDefault = /hqdefault\.jpg/i.test(thumbUrl);

  const pageTitle = `${project.title} - ${project.client}`;
  const ogTitle = project.title;
  const ogDescription = `${project.client}${project.year ? ` (${project.year})` : ''} · ${project.description}`;

  let html = templateHtml;

  // Title & Canonical
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`);
  html = html.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
    `<link rel="canonical" href="${escapeHtml(pageUrl)}" />`
  );

  // Standard Meta
  html = replaceMetaContent(html, 'name', 'description', ogDescription);
  html = replaceMetaContent(html, 'name', 'author', project.client);
  html = replaceMetaContent(html, 'name', 'publisher', project.client);

  // Open Graph (KakaoTalk, Naver, Facebook, Slack, iMessage)
  html = replaceMetaContent(html, 'property', 'og:type', 'website');
  html = replaceMetaContent(html, 'property', 'og:site_name', project.client);
  html = replaceMetaContent(html, 'property', 'og:title', ogTitle);
  html = replaceMetaContent(html, 'property', 'og:description', ogDescription);
  html = replaceMetaContent(html, 'property', 'og:url', pageUrl);
  html = replaceMetaContent(html, 'property', 'og:image', thumbUrl);
  html = replaceMetaContent(html, 'property', 'og:image:secure_url', thumbUrl);
  html = replaceMetaContent(html, 'property', 'og:image:type', thumbMime);
  html = replaceMetaContent(html, 'property', 'og:image:alt', project.title);

  if (isMaxRes) {
    html = replaceMetaContent(html, 'property', 'og:image:width', '1280');
    html = replaceMetaContent(html, 'property', 'og:image:height', '720');
  } else if (isHqDefault) {
    html = replaceMetaContent(html, 'property', 'og:image:width', '480');
    html = replaceMetaContent(html, 'property', 'og:image:height', '360');
  } else {
    html = html.replace(/\s*<meta\s+property="og:image:width"[^>]*\/?>/gi, '');
    html = html.replace(/\s*<meta\s+property="og:image:height"[^>]*\/?>/gi, '');
  }

  // Twitter / X Cards
  html = replaceMetaContent(html, 'name', 'twitter:title', ogTitle);
  html = replaceMetaContent(html, 'name', 'twitter:description', ogDescription);
  html = replaceMetaContent(html, 'name', 'twitter:image', thumbUrl);
  html = replaceMetaContent(html, 'name', 'twitter:url', pageUrl);
  html = html.replace(/\s*<meta\s+name="twitter:domain"[^>]*\/?>/gi, '');

  // Structured Data JSON-LD specific to this video project
  const videoJsonLd = {
    '@context': 'https://schema.org',
    '@type': project.youtubeId ? 'VideoObject' : 'CreativeWork',
    name: project.title,
    description: ogDescription,
    thumbnailUrl: thumbUrl,
    url: pageUrl,
    ...(project.youtubeId
      ? { embedUrl: `https://www.youtube.com/embed/${project.youtubeId}` }
      : {}),
  };
  html = html.replace(
    /<script\s+type="application\/ld\+json">[\s\S]*?<\/script>/i,
    `<script type="application/ld+json">\n${JSON.stringify(videoJsonLd, null, 2)}\n    </script>`
  );

  // Replace #seo-fallback with clean project-only markup (no company address or division boilerplate)
  const highlightsHtml = (project.keyHighlights || [])
    .map((item) => `<li>${escapeHtml(item)}</li>`)
    .join('');
  const rolesHtml = (project.role || []).map((r) => escapeHtml(r)).join(' · ');

  const projectFallback = `<main id="seo-fallback">
        <article>
          <p>${escapeHtml(project.client)}${project.year ? ` · ${escapeHtml(project.year)}년 제작` : ''}</p>
          <h1>${escapeHtml(project.title)}</h1>
          <img src="${escapeHtml(thumbUrl)}" alt="${escapeHtml(project.title)}" style="max-width:100%;border-radius:12px;margin:16px 0;" />
          <p>${escapeHtml(project.description)}</p>
          ${highlightsHtml ? `<ul>${highlightsHtml}</ul>` : ''}
          ${rolesHtml ? `<p>${rolesHtml}</p>` : ''}
        </article>
      </main>`;

  html = html.replace(/<main\s+id="seo-fallback">[\s\S]*?<\/main>/i, projectFallback);

  return html;
}
