import React from "react";
import { Home, Disc3, Heart, ArrowDownToLine, Settings } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n/translations";
import type { NavTab } from "../types/music";

/** Bottom tab bar on phones (the sidebar is hidden there by CSS; hidden itself on desktop). */
export const MobileNav: React.FC = () => {
  const { activeTab, setTab, language } = useAppStore(
    useShallow((s) => ({ activeTab: s.activeTab, setTab: s.setTab, language: s.settings.language }))
  );
  const t = useT(language);

  const items: { id: NavTab; label: string; icon: React.ReactNode; also?: NavTab[] }[] = [
    { id: "home", label: t.navHome, icon: <Home size={21} />, also: ["search", "collection"] },
    { id: "now-playing", label: t.navNowPlaying, icon: <Disc3 size={21} />, also: ["lyrics"] },
    { id: "library", label: t.navLibrary, icon: <Heart size={21} /> },
    { id: "import", label: t.navImport, icon: <ArrowDownToLine size={21} /> },
    { id: "settings", label: t.navSettings, icon: <Settings size={21} /> },
  ];

  return (
    <nav className="mobile-nav">
      {items.map((item) => {
        const active = activeTab === item.id || (item.also?.includes(activeTab) ?? false);
        return (
          <button
            key={item.id}
            className={`mobile-nav-item ${active ? "active" : ""}`}
            onClick={() => setTab(item.id)}
            aria-current={active ? "page" : undefined}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
};
