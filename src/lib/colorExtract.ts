const PALETTE_FALLBACKS: [number, number, number][] = [
  [139, 92, 246],  // Obsidian Violet
  [56, 189, 248],  // Cryo Cyan
  [244, 63, 94],   // Crimson Rose
  [52, 211, 153],  // Emerald Pulse
  [251, 146, 60],  // Amber Ember
  [192, 132, 252], // Lilac Aura
  [99, 102, 241],  // Indigo Glow
  [45, 212, 191],  // Teal Mist
];

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

// Small LRU so replaying / skipping back doesn't re-download and re-decode the cover each time
const RGB_CACHE_LIMIT = 120;
const rgbCache = new Map<string, Promise<[number, number, number]>>();

export function extractDominantRgb(
  imageUrl: string,
  seedKey: string
): Promise<[number, number, number]> {
  const fallback = PALETTE_FALLBACKS[hashSeed(seedKey || imageUrl) % PALETTE_FALLBACKS.length];
  if (!imageUrl) return Promise.resolve(fallback);

  const cached = rgbCache.get(imageUrl);
  if (cached) {
    rgbCache.delete(imageUrl);
    rgbCache.set(imageUrl, cached);
    return cached;
  }
  const job = computeDominantRgb(imageUrl, fallback);
  rgbCache.set(imageUrl, job);
  if (rgbCache.size > RGB_CACHE_LIMIT) {
    const oldest = rgbCache.keys().next().value;
    if (oldest !== undefined) rgbCache.delete(oldest);
  }
  return job;
}

function computeDominantRgb(
  imageUrl: string,
  fallback: [number, number, number]
): Promise<[number, number, number]> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      img.src = ""; // abort the download instead of letting it finish in the background
      rgbCache.delete(imageUrl); // don't cache a timeout as the final answer
      resolve(fallback);
    }, 2500);

    img.onload = () => {
      clearTimeout(timer);
      try {
        const canvas = document.createElement("canvas");
        const size = 28;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return resolve(fallback);

        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        let bestR = fallback[0];
        let bestG = fallback[1];
        let bestB = fallback[2];
        let bestScore = -1;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];
          if (a < 180) continue;

          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

          // Favor vibrant mid-bright colors that look electric on Obsidian Glass
          if (lum < 0.16 || lum > 0.92) continue;
          const lumBias = 1 - Math.abs(lum - 0.56) * 1.4;
          const score = sat * 2.1 + lumBias;
          if (score > bestScore) {
            bestScore = score;
            bestR = r;
            bestG = g;
            bestB = b;
          }
        }

        // Lift slightly if too muted
        const boost = (c: number) => Math.min(245, Math.max(48, Math.round(c)));
        resolve([boost(bestR), boost(bestG), boost(bestB)]);
      } catch {
        resolve(fallback);
      }
    };

    img.onerror = () => {
      clearTimeout(timer);
      resolve(fallback);
    };

    img.src = imageUrl;
  });
}
