// Aligns JS navigator.userAgentData with the exact Chrome Sec-CH-UA HTTP headers
// so Google Sign-In sees consistent browser client hints inside the embedded auth window.
import { webFrame } from "electron";

const chromeVer = process.versions.chrome || "134.0.6998.205";
const major = chromeVer.split(".")[0] || "134";

void webFrame
  .executeJavaScript(`
    (() => {
      try {
        const chromeVer = ${JSON.stringify(chromeVer)};
        const major = ${JSON.stringify(major)};
        const brands = [
          { brand: "Google Chrome", version: major },
          { brand: "Chromium", version: major },
          { brand: "Not:A-Brand", version: "24" },
        ];
        const fullVersionList = [
          { brand: "Google Chrome", version: chromeVer },
          { brand: "Chromium", version: chromeVer },
          { brand: "Not:A-Brand", version: "24.0.0.0" },
        ];
        if (navigator.userAgentData) {
          const orig = navigator.userAgentData;
          const patched = {
            brands,
            mobile: false,
            platform: "Windows",
            getHighEntropyValues: async (hints) => {
              const base = typeof orig.getHighEntropyValues === "function"
                ? await orig.getHighEntropyValues(hints).catch(() => ({}))
                : {};
              return {
                ...base,
                brands,
                mobile: false,
                platform: "Windows",
                fullVersionList,
                uaFullVersion: chromeVer,
              };
            },
            toJSON: () => ({ brands, mobile: false, platform: "Windows" }),
          };
          Object.defineProperty(Navigator.prototype, "userAgentData", {
            get: () => patched,
            configurable: true,
          });
        }
      } catch {}
    })();
  `)
  .catch(() => {});
