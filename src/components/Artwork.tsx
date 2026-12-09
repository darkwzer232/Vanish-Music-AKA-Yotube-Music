import React, { useEffect, useRef, useState } from "react";
import { Music2 } from "lucide-react";

interface ArtworkProps {
  src?: string | null;
  alt?: string;
  className?: string;
  style?: React.CSSProperties;
  iconSize?: number;
}

export const Artwork: React.FC<ArtworkProps> = ({
  src,
  alt = "",
  className = "",
  style,
  iconSize = 20,
}) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [src]);

  if (!src || failed) {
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
        ref={imgRef}
        src={src}
        alt={alt}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          display: "block",
          opacity: loaded ? 1 : 0,
          transition: "opacity 0.24s ease",
        }}
      />
    </div>
  );
};
