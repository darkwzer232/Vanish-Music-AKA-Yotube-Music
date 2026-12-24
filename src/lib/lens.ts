// The bent edge of a glass pane: what lies under the rim is pulled inwards, as a thick rounded
// piece of glass does it. Drawn by the browser from a map of shifts (red: across, green: down).

/** How far a ray moves at a depth of 0..1 from the rim (1 at the rim itself). */
export function bend(depth: number): number {
  const x = Math.min(1, Math.max(0, depth));
  if (x >= 1) return 0;
  const slope = (1 - x) / Math.sqrt(Math.max(1e-6, 1 - (1 - x) ** 2)); // a quarter-circle edge
  const into = Math.atan(slope);
  return Math.tan(into - Math.asin(Math.sin(into) / 1.5)) / 1.118; // glass, index 1.5
}

/** RGBA pixels of the map for a rounded box; the middle stays neutral (128, 128). */
export function lensMap(w: number, h: number, radius: number, edge: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  const r = Math.min(radius, w / 2, h / 2);
  const innerX = w / 2 - r;
  const innerY = h / 2 - r;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - w / 2;
      const dy = y + 0.5 - h / 2;
      const qx = Math.abs(dx) - innerX;
      const qy = Math.abs(dy) - innerY;
      const corner = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      const depth = r - corner - Math.min(Math.max(qx, qy), 0);
      const shift = depth < 0 ? 0 : bend(depth / edge);
      let nx = 0;
      let ny = 0;
      if (qx > 0 && qy > 0) {
        nx = qx / corner;
        ny = qy / corner;
      } else if (qx > qy) nx = 1;
      else ny = 1;
      const i = (y * w + x) * 4;
      px[i] = 128 - Math.sign(dx) * nx * shift * 127;
      px[i + 1] = 128 - Math.sign(dy) * ny * shift * 127;
      px[i + 2] = 128;
      px[i + 3] = 255;
    }
  }
  return px;
}

const NS = "http://www.w3.org/2000/svg";
let host: SVGSVGElement | null = null;
let made = 0;

/** A filter in the page for one pane; `fit` redraws it for the pane's size. */
export function createLens(edge: number, depth: number) {
  if (!host) {
    host = document.createElementNS(NS, "svg");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "position:fixed;width:0;height:0;pointer-events:none";
    document.body.append(host);
  }
  const id = `lens-${++made}`;
  const filter = document.createElementNS(NS, "filter");
  filter.id = id;
  filter.setAttribute("filterUnits", "userSpaceOnUse");
  filter.setAttribute("color-interpolation-filters", "sRGB");
  const map = document.createElementNS(NS, "feImage");
  map.setAttribute("preserveAspectRatio", "none");
  map.setAttribute("result", "map");
  const shift = document.createElementNS(NS, "feDisplacementMap");
  shift.setAttribute("in", "SourceGraphic");
  shift.setAttribute("in2", "map");
  shift.setAttribute("scale", String(depth * 2));
  shift.setAttribute("xChannelSelector", "R");
  shift.setAttribute("yChannelSelector", "G");
  filter.append(map, shift);
  host.append(filter);
  let was = "";
  return {
    id,
    fit(w: number, h: number, radius: number) {
      const key = `${w}×${h}×${radius}`;
      if (key === was || w < 8 || h < 8) return;
      was = key;
      // Half the size is enough: the shifts change smoothly.
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w / 2);
      canvas.height = Math.ceil(h / 2);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const image = ctx.createImageData(canvas.width, canvas.height);
      image.data.set(lensMap(canvas.width, canvas.height, radius / 2, edge / 2));
      ctx.putImageData(image, 0, 0);
      for (const el of [filter, map]) {
        el.setAttribute("x", "0");
        el.setAttribute("y", "0");
        el.setAttribute("width", String(w));
        el.setAttribute("height", String(h));
      }
      map.setAttribute("href", canvas.toDataURL());
    },
    remove: () => filter.remove(),
  };
}
