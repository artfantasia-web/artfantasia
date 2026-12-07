import React, { useEffect, useId, useMemo, useRef } from 'react';

interface YTPlayerInstance {
  unloadModule?: (moduleName: string) => void;
  setOption?: (moduleName: string, option: string, value: unknown) => void;
  getDuration?: () => number;
  destroy?: () => void;
}

interface YTNamespace {
  Player: new (
    element: string | HTMLElement,
    options: {
      videoId?: string;
      width?: number | string;
      height?: number | string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onApiChange?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { target: YTPlayerInstance; data: number }) => void;
        onError?: (event: { target: YTPlayerInstance; data: number }) => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState?: {
    PLAYING: number;
    BUFFERING: number;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTNamespace | null> | null = null;

function loadYouTubeIframeApi(): Promise<YTNamespace | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]'
    );

    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevCallback === 'function') {
        prevCallback();
      }
      resolve(window.YT ?? null);
    };

    if (!existingScript) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => resolve(null);
      document.head.appendChild(script);
    }

    // Fallback poll in case API already finished loading before callback attached
    let attempts = 0;
    const poll = window.setInterval(() => {
      attempts += 1;
      if (window.YT && typeof window.YT.Player === 'function') {
        window.clearInterval(poll);
        resolve(window.YT);
      } else if (attempts > 40) {
        window.clearInterval(poll);
        resolve(null);
      }
    }, 250);
  });

  return ytApiPromise;
}

function sendDisableCaptionsPostMessage(iframe: HTMLIFrameElement | null) {
  const win = iframe?.contentWindow;
  if (!win) return;
  const commands = [
    { event: 'command', func: 'setOption', args: ['captions', 'track', {}] },
    { event: 'command', func: 'setOption', args: ['cc', 'track', {}] },
    { event: 'command', func: 'unloadModule', args: ['captions'] },
    { event: 'command', func: 'unloadModule', args: ['cc'] },
  ];
  for (const cmd of commands) {
    try {
      win.postMessage(JSON.stringify(cmd), '*');
    } catch {
      // ignore cross-origin postMessage errors
    }
  }
}

function disablePlayerCaptions(player: YTPlayerInstance | null | undefined, iframe: HTMLIFrameElement | null) {
  try {
    player?.setOption?.('captions', 'track', {});
    player?.setOption?.('cc', 'track', {});
    player?.unloadModule?.('captions');
    player?.unloadModule?.('cc');
  } catch {
    // ignore if caption module is not active
  }
  sendDisableCaptionsPostMessage(iframe);
}

export function formatDurationMMSS(totalSeconds: number): string | null {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return null;
  const rounded = Math.round(totalSeconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

const durationCache = new Map<string, string>();
const durationInFlight = new Map<string, Promise<string | null>>();

/**
 * Queries YouTube's IFrame Player API offscreen (without playing) to obtain the exact MM:SS duration
 * of a YouTube video (including unlisted videos) and caches the result.
 */
export function fetchYouTubeDuration(videoId: string): Promise<string | null> {
  const safeId = videoId.replace(/[^A-Za-z0-9_-]/g, '');
  if (!safeId || typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }

  const memCached = durationCache.get(safeId);
  if (memCached) return Promise.resolve(memCached);

  try {
    const stored = window.sessionStorage.getItem(`yt_dur_${safeId}`);
    if (stored) {
      durationCache.set(safeId, stored);
      return Promise.resolve(stored);
    }
  } catch {
    // ignore storage errors
  }

  const existingPromise = durationInFlight.get(safeId);
  if (existingPromise) return existingPromise;

  const promise = loadYouTubeIframeApi().then((YT) => {
    if (!YT || !document.body) return null;

    return new Promise<string | null>((resolve) => {
      const host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      host.style.position = 'fixed';
      host.style.left = '-9999px';
      host.style.top = '-9999px';
      host.style.width = '1px';
      host.style.height = '1px';
      host.style.opacity = '0';
      host.style.pointerEvents = 'none';
      const mountNode = document.createElement('div');
      host.appendChild(mountNode);
      document.body.appendChild(host);

      let settled = false;
      let player: YTPlayerInstance | null = null;
      let retryTimer: number | null = null;

      const finish = (formatted: string | null) => {
        if (settled) return;
        settled = true;
        if (retryTimer !== null) window.clearTimeout(retryTimer);
        window.clearTimeout(timeoutId);
        if (formatted) {
          durationCache.set(safeId, formatted);
          try {
            window.sessionStorage.setItem(`yt_dur_${safeId}`, formatted);
          } catch {
            // ignore
          }
        }
        try {
          player?.destroy?.();
        } catch {
          // ignore
        }
        host.remove();
        resolve(formatted);
      };

      const timeoutId = window.setTimeout(() => finish(null), 10000);

      try {
        player = new YT.Player(mountNode, {
          videoId: safeId,
          width: 1,
          height: 1,
          playerVars: {
            autoplay: 0,
            controls: 0,
            rel: 0,
            enablejsapi: 1,
            ...(window.location.origin && window.location.origin !== 'null'
              ? { origin: window.location.origin }
              : {}),
          },
          events: {
            onReady: (event) => {
              const readDuration = () => {
                const sec = event.target.getDuration?.() ?? 0;
                const formatted = formatDurationMMSS(sec);
                if (formatted) {
                  finish(formatted);
                  return true;
                }
                return false;
              };
              if (!readDuration()) {
                retryTimer = window.setTimeout(() => {
                  if (!readDuration()) finish(null);
                }, 500);
              }
            },
            onError: () => finish(null),
          },
        });
      } catch {
        finish(null);
      }
    });
  }).finally(() => {
    durationInFlight.delete(safeId);
  });

  durationInFlight.set(safeId, promise);
  return promise;
}

/**
 * Attaches YouTube IFrame API listeners to an existing YouTube iframe so auto-captions are turned off
 * on load and initial playback start without preventing the viewer from toggling CC manually later.
 */
export function attachYoutubeDisableCaptions(
  iframe: HTMLIFrameElement,
  onDurationDetected?: (formatted: string) => void
): () => void {
  let disposed = false;
  let player: YTPlayerInstance | null = null;
  let handledInitialPlay = false;
  let apiChangeDisableCount = 0;
  let durationReported = false;
  const timers: number[] = [];

  const reportDuration = (target?: YTPlayerInstance | null) => {
    if (durationReported || !onDurationDetected) return;
    try {
      const sec = (target ?? player)?.getDuration?.() ?? 0;
      const formatted = formatDurationMMSS(sec);
      if (formatted) {
        durationReported = true;
        onDurationDetected(formatted);
      }
    } catch {
      // ignore
    }
  };

  const schedulePass = (target?: YTPlayerInstance | null) => {
    disablePlayerCaptions(target ?? player, iframe);
    reportDuration(target);
    const t1 = window.setTimeout(() => {
      if (!disposed) {
        disablePlayerCaptions(target ?? player, iframe);
        reportDuration(target);
      }
    }, 450);
    const t2 = window.setTimeout(() => {
      if (!disposed) {
        disablePlayerCaptions(target ?? player, iframe);
        reportDuration(target);
      }
    }, 1200);
    timers.push(t1, t2);
  };

  const handleLoad = () => {
    if (disposed) return;
    sendDisableCaptionsPostMessage(iframe);
  };
  iframe.addEventListener('load', handleLoad);

  loadYouTubeIframeApi().then((YT) => {
    if (disposed || !YT || !iframe.isConnected) return;
    try {
      player = new YT.Player(iframe, {
        events: {
          onReady: (event) => {
            if (!disposed) schedulePass(event.target);
          },
          onApiChange: (event) => {
            if (!disposed && apiChangeDisableCount < 2) {
              apiChangeDisableCount += 1;
              disablePlayerCaptions(event.target, iframe);
            }
          },
          onStateChange: (event) => {
            // 1 = PLAYING, 3 = BUFFERING
            if (!disposed && !handledInitialPlay && (event.data === 1 || event.data === 3)) {
              if (event.data === 1) {
                handledInitialPlay = true;
              }
              schedulePass(event.target);
            }
          },
        },
      });
    } catch {
      sendDisableCaptionsPostMessage(iframe);
    }
  });

  return () => {
    disposed = true;
    iframe.removeEventListener('load', handleLoad);
    timers.forEach((id) => window.clearTimeout(id));
    try {
      player?.destroy?.();
    } catch {
      // ignore cleanup errors
    }
  };
}

interface YouTubeEmbedProps {
  videoId: string;
  title: string;
  autoplay?: boolean;
  nocookie?: boolean;
  className?: string;
  onDurationDetected?: (formatted: string) => void;
}

export const YouTubeEmbed: React.FC<YouTubeEmbedProps> = ({
  videoId,
  title,
  autoplay = false,
  nocookie = false,
  className = 'w-full h-full border-0',
  onDurationDetected,
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const onDurationRef = useRef(onDurationDetected);
  onDurationRef.current = onDurationDetected;
  const reactId = useId();
  const iframeId = `yt-player-${reactId.replace(/[^A-Za-z0-9_-]/g, '')}`;

  const embedUrl = useMemo(() => {
    const safeId = videoId.replace(/[^A-Za-z0-9_-]/g, '');
    const host = nocookie ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com';
    const params = new URLSearchParams({
      rel: '0',
      modestbranding: '1',
      cc_load_policy: '0',
      iv_load_policy: '3',
      enablejsapi: '1',
    });
    if (autoplay) {
      params.set('autoplay', '1');
    }
    if (typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null') {
      params.set('origin', window.location.origin);
    }
    return `${host}/embed/${safeId}?${params.toString()}`;
  }, [videoId, autoplay, nocookie]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    return attachYoutubeDisableCaptions(iframe, (formatted) => {
      onDurationRef.current?.(formatted);
    });
  }, [embedUrl]);

  return (
    <iframe
      ref={iframeRef}
      id={iframeId}
      src={embedUrl}
      title={title}
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
      allowFullScreen
      className={className}
    />
  );
};
