import React, { useEffect, useId, useMemo, useRef } from 'react';

interface YTPlayerInstance {
  unloadModule?: (moduleName: string) => void;
  setOption?: (moduleName: string, option: string, value: unknown) => void;
  destroy?: () => void;
}

interface YTNamespace {
  Player: new (
    element: string | HTMLElement,
    options: {
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onApiChange?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { target: YTPlayerInstance; data: number }) => void;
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

/**
 * Attaches YouTube IFrame API listeners to an existing YouTube iframe so auto-captions are turned off
 * on load and initial playback start without preventing the viewer from toggling CC manually later.
 */
export function attachYoutubeDisableCaptions(iframe: HTMLIFrameElement): () => void {
  let disposed = false;
  let player: YTPlayerInstance | null = null;
  let handledInitialPlay = false;
  let apiChangeDisableCount = 0;
  const timers: number[] = [];

  const schedulePass = (target?: YTPlayerInstance | null) => {
    disablePlayerCaptions(target ?? player, iframe);
    const t1 = window.setTimeout(() => {
      if (!disposed) disablePlayerCaptions(target ?? player, iframe);
    }, 450);
    const t2 = window.setTimeout(() => {
      if (!disposed) disablePlayerCaptions(target ?? player, iframe);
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
}

export const YouTubeEmbed: React.FC<YouTubeEmbedProps> = ({
  videoId,
  title,
  autoplay = false,
  nocookie = false,
  className = 'w-full h-full border-0',
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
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
    return attachYoutubeDisableCaptions(iframe);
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
