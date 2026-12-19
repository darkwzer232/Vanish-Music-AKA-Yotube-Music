import { useAppStore } from "../store/useAppStore";
import { useT } from "../i18n/translations";

/** Phone-only strings (the shared ones come from i18n/translations via useT). */
const ru = {
  navSearch: "Поиск",
  searchHint: "Песни, исполнители, альбомы",
  playlists: "Плейлисты",
  more: "Ещё",
  share: "Поделиться",
  linkCopied: "Ссылка скопирована",
  removeFromPlaylist: "Убрать из плейлиста",
  removeFromQueue: "Убрать из очереди",
  queueUpNext: "Далее",
  nowPlayingFrom: "Сейчас играет",
  open: "Открыть",
  delete: "Удалить",
  deleteConfirm: "Удалить плейлист?",
  sync: "Синхронизировать с YouTube Music",
  importPlaylists: "Импорт плейлистов",
  emptyFavorites: "Здесь появятся понравившиеся треки",
  emptyPlaylists: "Плейлистов пока нет",
  emptyHistory: "История прослушиваний пуста",
  loadError: "Не удалось загрузить",
  retry: "Повторить",
  loading: "Загрузка…",
  tracks: "Треки",
  artists: "Исполнители",
  albums: "Альбомы",
  related: "Похожее",
  sleepActive: "Таймер сна",
  sleepLeft: "Осталось",
  eqTitle: "Эквалайзер",
  eqEnabled: "Включён",
  preamp: "Предусиление",
  bassBoost: "Усиление баса",
  presets: "Пресеты",
  close: "Закрыть",
  minimize: "Свернуть",
  lyricsShort: "Текст",
  queueShort: "Очередь",
};

const en: typeof ru = {
  navSearch: "Search",
  searchHint: "Songs, artists, albums",
  playlists: "Playlists",
  more: "More",
  share: "Share",
  linkCopied: "Link copied",
  removeFromPlaylist: "Remove from playlist",
  removeFromQueue: "Remove from queue",
  queueUpNext: "Up next",
  nowPlayingFrom: "Now playing",
  open: "Open",
  delete: "Delete",
  deleteConfirm: "Delete playlist?",
  sync: "Sync with YouTube Music",
  importPlaylists: "Import playlists",
  emptyFavorites: "Songs you like will show up here",
  emptyPlaylists: "No playlists yet",
  emptyHistory: "Nothing played yet",
  loadError: "Couldn't load",
  retry: "Retry",
  loading: "Loading…",
  tracks: "Songs",
  artists: "Artists",
  albums: "Albums",
  related: "Related",
  sleepActive: "Sleep timer",
  sleepLeft: "Left",
  eqTitle: "Equalizer",
  eqEnabled: "Enabled",
  preamp: "Preamp",
  bassBoost: "Bass boost",
  presets: "Presets",
  close: "Close",
  minimize: "Minimize",
  lyricsShort: "Lyrics",
  queueShort: "Queue",
};

export type MobileStrings = typeof ru;

/** Shared translations plus the phone ones, for the current UI language. */
export function useStrings() {
  const lang = useAppStore((s) => s.settings.language);
  const t = useT(lang);
  const m = lang === "en" ? en : ru;
  return { t, m, isEn: lang === "en" };
}
