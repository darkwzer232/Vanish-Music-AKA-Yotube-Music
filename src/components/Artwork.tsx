import React, { useEffect, useRef, useState } from "react";
import { Music2 } from "lucide-react";

interface ArtworkProps {
  src?: string | null;
  fallbackSrc?: string | null;
  alt?: string;
  className?: string;
  style?: React.CSSProperties;
  iconSize?: number;
}

export const Artwork: React.FC<ArtworkProps> = ({
  src,
  fallbackSrc = null,
  alt = "",
  className = "",
  style,
  iconSize = 20,
}) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [useFallback, setUseFallback] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const activeSrc = useFallback ? fallbackSrc : src || fallbackSrc;

  useEffect(() => {
    setUseFallback(false);
    setFailed(false);
  }, [src, fallbackSrc]);

  useEffect(() => {
    if (failed) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [activeSrc, failed]);

  if (!activeSrc || failed) {
    return (
      <div className={`artwork-fallback ${className}`} style={style} aria-hidden="true">
        <Music2 size={iconSize} strokeWidth={1.6} />
      </div>
    );
  }

  return (
    <div className={`artwork-frame ${className}`} style={style}>
      {!loaded && <div className="artwork-shimmer" />}
      <img
        key={activeSrc}
        ref={imgRef}
        src={activeSrc}
        alt={alt}
        referrerPolicy="no-referrer"
        // Off-screen covers in long lists load when scrolled to; decoding off the main thread.
        loading="lazy"
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={() => {
          if (!useFallback && fallbackSrc && fallbackSrc !== src) {
            setUseFallback(true);
            setLoaded(false);
          } else {
            setFailed(true);
          }
        }}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          display: "block",
          opacity: loaded ? 1 : 0,
          transition: "opacity 0.2s ease",
        }}
      />
    </div>
  );
};
