import React, { useEffect } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Play,
  ListEnd,
  ListPlus,
  Radio,
  Mic,
  Heart,
  Link2,
  User,
  FolderPlus,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { knownOriginal } from "../lib/originals";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n/translations";

export const ContextMenu: React.FC = () => {
  const {
    contextMenu,
    closeContextMenu,
    settings,
    library,
    playTrack,
    addToQueue,
    startRadioFromTrack,
    toggleOriginal,
    toggleFavorite,
    addToPlaylist,
    openCollection,
    pushToast,
  } = useAppStore(
    useShallow((s) => ({
      contextMenu: s.contextMenu,
      closeContextMenu: s.closeContextMenu,
      settings: s.settings,
      library: s.library,
      playTrack: s.playTrack,
      addToQueue: s.addToQueue,
      startRadioFromTrack: s.startRadioFromTrack,
      toggleOriginal: s.toggleOriginal,
      toggleFavorite: s.toggleFavorite,
      addToPlaylist: s.addToPlaylist,
      openCollection: s.openCollection,
      pushToast: s.pushToast,
    }))
  );
  const t = useT(settings.language);

  useEffect(() => {
    const close = () => closeContextMenu();
    window.addEventListener("click", close);
    window.addEventListener("keydown", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("resize", close);
    };
  }, [closeContextMenu]);

  const track = contextMenu?.track;
  const isFav = track ? library.favorites.some((f) => f.id === track.id) : false;
  const localPlaylists = library.playlists.filter((p) => !p.isYtmSynced);

  return (
    <AnimatePresence>
      {contextMenu && track && (
        <motion.div
          className="context-menu"
          // How tall and wide it is depends on the font, the theme and the playlists in it.
          ref={(el) => {
            if (!el) return;
            const at = (from: number, size: number, room: number) => `${Math.max(8, Math.min(from, room - size - 8))}px`;
            el.style.left = at(contextMenu.x, el.offsetWidth, window.innerWidth);
            el.style.top = at(contextMenu.y, el.offsetHeight, window.innerHeight);
          }}
          initial={{ opacity: 0, scale: 0.95, y: -4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95 }}
          transition={{ duration: 0.14 }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            className="context-item"
            onClick={() => {
              void playTrack(track);
              closeContextMenu();
            }}
          >
            <Play size={14} /> {t.playNow}
          </button>
          <button
            className="context-item"
            onClick={() => {
              addToQueue(track, true);
              closeContextMenu();
            }}
          >
            <ListPlus size={14} /> {t.playNext}
          </button>
          <button
            className="context-item"
            onClick={() => {
              addToQueue(track, false);
              closeContextMenu();
            }}
          >
            <ListEnd size={14} /> {t.addToQueue}
          </button>
          <button
            className="context-item"
            onClick={() => {
              void startRadioFromTrack(track);
              closeContextMenu();
            }}
          >
            <Radio size={14} /> {t.startRadio}
          </button>
          <button
            className="context-item"
            onClick={() => {
              void toggleOriginal(track);
              closeContextMenu();
            }}
          >
            <Mic size={14} />
            {knownOriginal(track.id, settings.uncensored !== false) ? t.regularVersion : t.findUncensored}
          </button>

          <div className="context-sep" />

          <button
            className="context-item"
            onClick={() => {
              void toggleFavorite(track);
              closeContextMenu();
            }}
          >
            <Heart size={14} fill={isFav ? "currentColor" : "none"} />
            {isFav ? t.removeFavorite : t.toggleFavorite}
          </button>

          {localPlaylists.length > 0 && (
            <>
              <div className="context-sep" />
              <div style={{ padding: "4px 10px", fontSize: 11, color: "var(--text-muted)" }}>
                {t.addToPlaylist}
              </div>
              {localPlaylists.slice(0, 5).map((pl) => (
                <button
                  key={pl.id}
                  className="context-item"
                  onClick={() => {
                    void addToPlaylist(pl.id, track);
                    closeContextMenu();
                  }}
                >
                  <FolderPlus size={14} /> {pl.name}
                </button>
              ))}
            </>
          )}

          <div className="context-sep" />

          {track.artistId && (
            <button
              className="context-item"
              onClick={() => {
                void openCollection(track.artistId!, "artist");
                closeContextMenu();
              }}
            >
              <User size={14} /> {t.goToArtist}
            </button>
          )}

          <button
            className="context-item"
            onClick={() => {
              const isEn = settings.language === "en";
              const url = `https://music.youtube.com/watch?v=${track.id}`;
              // Toast only after the copy really happened (clipboard can be missing or denied).
              const copy = navigator.clipboard?.writeText(url) ?? Promise.reject(new Error("no clipboard"));
              copy.then(
                () => pushToast(isEn ? "Link copied" : "Ссылка скопирована"),
                () => pushToast(isEn ? "Could not copy the link" : "Не удалось скопировать ссылку", "error")
              );
              closeContextMenu();
            }}
          >
            <Link2 size={14} /> {t.copyLink}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
