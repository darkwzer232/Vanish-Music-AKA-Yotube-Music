import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Clock,
  Download,
  Heart,
  History,
  ListMusic,
  MoreVertical,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shuffle,
  Trash2,
  X,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import type { HomeShelf, ShelfItem, Track } from "../types/music";
import { formatRelativeTime } from "../lib/format";
import { SettingsView } from "../components/views/SettingsView";
import { ImportView } from "../components/views/ImportView";
import {
  CardShelf,
  Empty,
  Img,
  PageHeader,
  Segmented,
  ShelfCard,
  Spinner,
  SubBar,
  TrackRow,
  useIncremental,
} from "./components";
import { BottomSheet, SheetItem } from "./BottomSheet";
import { useStrings } from "./strings";

/* ------------------------------------------------------------------ helpers */

function playShuffled(tracks: Track[]) {
  if (!tracks.length) return;
  const list = [...tracks];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  void useAppStore.getState().playTrack(list[0], list, 0, { disableShuffle: true, queueIndexHint: 0 });
}

const PlayButtons: React.FC<{ tracks: Track[] }> = ({ tracks }) => {
  const { t } = useStrings();
  if (!tracks.length) return null;
  return (
    <div className="m-play-row">
      <button
        className="m-btn primary"
        onClick={() => void useAppStore.getState().playTrack(tracks[0], tracks, 0, { queueIndexHint: 0 })}
      >
        <Play size={18} fill="currentColor" /> {t.playAll}
      </button>
      <button className="m-btn tonal" onClick={() => playShuffled(tracks)}>
        <Shuffle size={18} /> {t.shufflePlay}
      </button>
    </div>
  );
};

/** A long track list rendered in chunks. */
const TrackList: React.FC<{ tracks: Track[]; numbered?: boolean }> = ({ tracks, numbered }) => {
  const [count, sentinel] = useIncremental(tracks.length);
  return (
    <div className="m-list">
      {tracks.slice(0, count).map((tr, i) => (
        <TrackRow key={`${tr.id}_${i}`} track={tr} list={tracks} index={i} number={numbered ? i + 1 : undefined} />
      ))}
      {sentinel}
    </div>
  );
};

/* --------------------------------------------------------------------- home */

/** "Quick picks": songs in swipeable columns of four rows. */
const QuickPicks: React.FC<{ shelf: HomeShelf }> = ({ shelf }) => {
  const tracks = useMemo(
    () => shelf.items.map((i) => i.track).filter((t): t is Track => !!t),
    [shelf.items]
  );
  const others = shelf.items.filter((i) => !i.track);
  return (
    <section className="m-shelf">
      <h2 className="m-shelf-title">{shelf.title}</h2>
      {tracks.length > 0 && (
        <div className="m-hscroll m-picks">
          {tracks.map((tr, i) => (
            <TrackRow key={`${tr.id}_${i}`} track={tr} list={tracks} index={i} />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="m-hscroll">
          {others.map((it) => (
            <ShelfCard key={it.id} item={it} />
          ))}
        </div>
      )}
    </section>
  );
};

export const HomePage: React.FC = () => {
  const { t, m, isEn } = useStrings();
  const shelves = useAppStore((s) => s.homeShelves);
  const loading = useAppStore((s) => s.homeLoading);
  const error = useAppStore((s) => s.homeError);
  const mood = useAppStore((s) => s.activeMood);
  const initialized = useAppStore((s) => s.initialized);
  const st = useAppStore.getState;

  useEffect(() => {
    const s = st();
    if (initialized && !s.homeShelves.length && !s.homeLoading && !s.homeError) void s.loadHome();
  }, [initialized, st]);

  const moods = [
    { id: "all", label: isEn ? "For you" : "Для вас" },
    { id: "focus", label: isEn ? "Focus" : "Фокус" },
    { id: "energy", label: isEn ? "Energy" : "Энергия" },
    { id: "chill", label: isEn ? "Chill" : "Релакс" },
    { id: "commute", label: isEn ? "Night drive" : "В дорогу" },
  ];

  return (
    <div className="m-page">
      <PageHeader
        title={t.navHome}
        actions={
          <>
            <button className="m-icon-btn" aria-label={t.refreshFeed} onClick={() => void st().loadHome(mood)}>
              <RefreshCw size={21} className={loading ? "spin" : ""} />
            </button>
            <button className="m-icon-btn" aria-label={m.navSearch} onClick={() => st().setTab("search")}>
              <Search size={22} />
            </button>
          </>
        }
      />
      <div className="m-hscroll chips">
        {moods.map((md) => (
          <button
            key={md.id}
            className={`m-chip ${mood === md.id ? "active" : ""}`}
            onClick={() => void st().loadHome(md.id)}
          >
            {md.label}
          </button>
        ))}
      </div>

      {error && !shelves.length ? (
        <Empty
          text={m.loadError}
          action={
            <button className="m-btn tonal" onClick={() => void st().loadHome(mood)}>
              {m.retry}
            </button>
          }
        />
      ) : loading && !shelves.length ? (
        <Spinner />
      ) : (
        <div className={loading ? "m-dim" : ""}>
          {shelves.map((sh) =>
            sh.items.some((i) => i.track) && sh.layout === "compact-grid" ? (
              <QuickPicks key={sh.id} shelf={sh} />
            ) : (
              <CardShelf key={sh.id} title={sh.title} items={sh.items} />
            )
          )}
        </div>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------- search */

type SearchFilter = "all" | "songs" | "artists" | "albums" | "playlists";

export const SearchPage: React.FC = () => {
  const { t, m } = useStrings();
  const result = useAppStore((s) => s.searchResult);
  const loading = useAppStore((s) => s.searchLoading);
  const storedQuery = useAppStore((s) => s.searchQuery);
  const history = useAppStore((s) => s.library.searchHistory);
  const st = useAppStore.getState;
  const [q, setQ] = useState(storedQuery);
  const [filter, setFilter] = useState<SearchFilter>("all");
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    // Fresh search screen: bring up the keyboard right away.
    if (!st().searchResult) inputRef.current?.focus();
  }, [st]);

  const submit = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setQ(clean);
    setFilter("all");
    inputRef.current?.blur();
    void st().runSearch(clean);
  };

  const showHistory = (focused && !q.trim()) || (!result && !loading);

  return (
    <div className="m-page">
      <div className="m-searchbar">
        <form
          className="m-search-field"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            submit(q);
          }}
        >
          <Search size={20} className="m-muted" />
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={m.searchHint}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
          />
          {q && (
            <button
              type="button"
              className="m-icon-btn small"
              aria-label="Clear"
              onClick={() => {
                setQ("");
                inputRef.current?.focus();
              }}
            >
              <X size={18} />
            </button>
          )}
        </form>
      </div>

      {showHistory ? (
        history.length > 0 ? (
          <div className="m-list">
            <div className="m-section-label">{t.recentSearches}</div>
            {history.slice(0, 12).map((h) => (
              <button
                key={h}
                className="m-history-item"
                onMouseDown={(e) => e.preventDefault() /* keep the tap from blurring first */}
                onClick={() => submit(h)}
              >
                <Clock size={18} className="m-muted" />
                <span>{h}</span>
              </button>
            ))}
          </div>
        ) : (
          <Empty icon={<Search size={36} strokeWidth={1.4} />} text={m.searchHint} />
        )
      ) : loading ? (
        <Spinner />
      ) : result ? (
        <SearchResults filter={filter} setFilter={setFilter} />
      ) : null}
    </div>
  );
};

const SearchResults: React.FC<{ filter: SearchFilter; setFilter: (f: SearchFilter) => void }> = ({
  filter,
  setFilter,
}) => {
  const { t, m } = useStrings();
  const result = useAppStore((s) => s.searchResult);
  if (!result) return null;
  const empty =
    !result.tracks.length && !result.artists.length && !result.albums.length && !result.playlists.length;
  if (empty) return <Empty text={t.noResults} />;

  const gridOf = (items: ShelfItem[]) => (
    <div className="m-grid">
      {items.map((it) => (
        <ShelfCard key={it.id} item={it} />
      ))}
    </div>
  );

  return (
    <>
      <div className="m-hscroll chips">
        <Segmented<SearchFilter>
          value={filter}
          onChange={setFilter}
          options={[
            { id: "all", label: t.allTab },
            ...(result.tracks.length ? [{ id: "songs" as const, label: t.songsTab }] : []),
            ...(result.artists.length ? [{ id: "artists" as const, label: t.artistsTab }] : []),
            ...(result.albums.length ? [{ id: "albums" as const, label: t.albumsTab }] : []),
            ...(result.playlists.length ? [{ id: "playlists" as const, label: m.playlists }] : []),
          ]}
        />
      </div>
      {filter === "all" && (
        <>
          {result.tracks.length > 0 && (
            <section className="m-shelf">
              <h2 className="m-shelf-title">{m.tracks}</h2>
              <div className="m-list">
                {result.tracks.slice(0, 6).map((tr, i) => (
                  <TrackRow key={tr.id} track={tr} list={result.tracks} index={i} />
                ))}
              </div>
            </section>
          )}
          <CardShelf title={m.artists} items={result.artists} />
          <CardShelf title={m.albums} items={result.albums} />
          <CardShelf title={m.playlists} items={result.playlists} />
        </>
      )}
      {filter === "songs" && <TrackList tracks={result.tracks} />}
      {filter === "artists" && gridOf(result.artists)}
      {filter === "albums" && gridOf(result.albums)}
      {filter === "playlists" && gridOf(result.playlists)}
    </>
  );
};

/* ------------------------------------------------------------------ library */

type LibTab = "favorites" | "playlists" | "history";
let lastLibTab: LibTab = "favorites";

export const LibraryPage: React.FC = () => {
  const { t } = useStrings();
  const [tab, setTabState] = useState<LibTab>(lastLibTab);
  const setTab = (v: LibTab) => {
    lastLibTab = v;
    setTabState(v);
  };

  return (
    <div className="m-page">
      <PageHeader title={t.navLibrary} />
      <div className="m-hscroll chips">
        <Segmented<LibTab>
          value={tab}
          onChange={setTab}
          options={[
            { id: "favorites", label: t.favoritesTab },
            { id: "playlists", label: t.playlistsTab },
            { id: "history", label: t.historyTab },
          ]}
        />
      </div>
      {tab === "favorites" && <FavoritesTab />}
      {tab === "playlists" && <PlaylistsTab />}
      {tab === "history" && <HistoryTab />}
    </div>
  );
};

const FavoritesTab: React.FC = () => {
  const { m } = useStrings();
  const favorites = useAppStore((s) => s.library.favorites);
  if (!favorites.length) return <Empty icon={<Heart size={36} strokeWidth={1.4} />} text={m.emptyFavorites} />;
  return (
    <>
      <PlayButtons tracks={favorites} />
      <TrackList tracks={favorites} />
    </>
  );
};

const PlaylistsTab: React.FC = () => {
  const { t, m } = useStrings();
  const playlists = useAppStore((s) => s.library.playlists);
  const loggedIn = useAppStore((s) => s.playback.loggedIn);
  const st = useAppStore.getState;
  const [creating, setCreating] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const menuPl = playlists.find((p) => p.id === menuFor);

  return (
    <>
      <div className="m-list">
        <button className="m-row action" onClick={() => setCreating(true)}>
          <div className="m-row-icon">
            <Plus size={22} />
          </div>
          <div className="m-row-text">
            <div className="m-row-title">{t.createPlaylist}</div>
          </div>
        </button>
        <button className="m-row action" onClick={() => st().setTab("import")}>
          <div className="m-row-icon">
            <Download size={20} />
          </div>
          <div className="m-row-text">
            <div className="m-row-title">{m.importPlaylists}</div>
          </div>
        </button>
        {loggedIn && (
          <button className="m-row action" onClick={() => void st().syncYtmPlaylists()}>
            <div className="m-row-icon">
              <RefreshCw size={20} />
            </div>
            <div className="m-row-text">
              <div className="m-row-title">{m.sync}</div>
            </div>
          </button>
        )}
        {playlists.map((pl) => (
          <div
            key={pl.id}
            className="m-row"
            role="button"
            tabIndex={0}
            onClick={() => st().openLocalPlaylist(pl.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenuFor(pl.id);
            }}
          >
            <Img src={pl.cover || pl.tracks[0]?.thumbnail} size={96} className="m-row-art" />
            <div className="m-row-text">
              <div className="m-row-title">{pl.name}</div>
              <div className="m-row-sub">
                {pl.isYtmSynced ? t.ytmSyncedBadge : t.localBadge}
                {pl.tracks.length ? ` · ${pl.tracks.length} ${t.tracksCount}` : ""}
              </div>
            </div>
            <button
              className="m-icon-btn m-row-more"
              aria-label={m.more}
              onClick={(e) => {
                e.stopPropagation();
                setMenuFor(pl.id);
              }}
            >
              <MoreVertical size={20} />
            </button>
          </div>
        ))}
        {!playlists.length && <Empty icon={<ListMusic size={36} strokeWidth={1.4} />} text={m.emptyPlaylists} />}
      </div>

      <BottomSheet open={creating} onClose={() => setCreating(false)} title={t.createPlaylist}>
        <form
          className="m-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            void st().createPlaylist(name.trim(), desc.trim());
            setName("");
            setDesc("");
            setCreating(false);
          }}
        >
          <input
            className="m-input"
            placeholder={t.playlistNamePlaceholder}
            value={name}
            onChange={(e) => setName(e.target.value)}
            enterKeyHint="next"
          />
          <input
            className="m-input"
            placeholder={t.playlistDescPlaceholder}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            enterKeyHint="done"
          />
          <div className="m-play-row end">
            <button type="button" className="m-btn text" onClick={() => setCreating(false)}>
              {t.cancelBtn}
            </button>
            <button type="submit" className="m-btn primary" disabled={!name.trim()}>
              {t.createBtn}
            </button>
          </div>
        </form>
      </BottomSheet>

      <BottomSheet open={!!menuPl} onClose={() => setMenuFor(null)} title={menuPl?.name}>
        {menuPl && (
          <>
            {menuPl.tracks.length > 0 && (
              <SheetItem
                icon={<Play size={20} />}
                label={t.playAll}
                onClick={() => {
                  void st().playTrack(menuPl.tracks[0], menuPl.tracks, 0, { queueIndexHint: 0 });
                  setMenuFor(null);
                }}
              />
            )}
            {menuPl.tracks.length > 1 && (
              <SheetItem
                icon={<Shuffle size={20} />}
                label={t.shufflePlay}
                onClick={() => {
                  playShuffled(menuPl.tracks);
                  setMenuFor(null);
                }}
              />
            )}
            <SheetItem
              icon={<Trash2 size={20} />}
              label={t.deletePlaylist}
              danger
              onClick={() => {
                void st().deletePlaylist(menuPl.id);
                setMenuFor(null);
              }}
            />
          </>
        )}
      </BottomSheet>
    </>
  );
};

const HistoryTab: React.FC = () => {
  const { t, m } = useStrings();
  const history = useAppStore((s) => s.library.history);
  const lang = useAppStore((s) => s.settings.language);
  const tracks = useMemo(() => history.map((h) => h.track), [history]);
  const [count, sentinel] = useIncremental(history.length);
  if (!history.length) return <Empty icon={<History size={36} strokeWidth={1.4} />} text={m.emptyHistory} />;
  return (
    <>
      <div className="m-play-row">
        <button className="m-btn text" onClick={() => void useAppStore.getState().clearHistory()}>
          <Trash2 size={17} /> {t.clearHistory}
        </button>
      </div>
      <div className="m-list">
        {history.slice(0, count).map((h, i) => (
          <TrackRow
            key={`${h.track.id}_${h.playedAt}_${i}`}
            track={h.track}
            list={tracks}
            index={i}
            subtitle={`${h.track.artist} · ${formatRelativeTime(h.playedAt, lang)}`}
          />
        ))}
        {sentinel}
      </div>
    </>
  );
};

/* --------------------------------------------------------------- collection */

export const CollectionPage: React.FC = () => {
  const { m } = useStrings();
  const col = useAppStore((s) => s.activeCollection);
  const loading = useAppStore((s) => s.collectionLoading);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => setExpanded(false), [col?.id]);

  if (loading || !col) {
    return (
      <div className="m-page">
        <SubBar />
        {loading ? <Spinner label={m.loading} /> : <Empty text={m.loadError} />}
      </div>
    );
  }

  const isArtist = col.kind === "artist";
  return (
    <div className="m-page">
      <SubBar title={col.title} />
      <div className="m-collection-head">
        <Img src={col.thumbnail} size={600} round={isArtist} className={`m-collection-art ${isArtist ? "artist" : ""}`} eager />
        <h1 className="m-collection-title">{col.title}</h1>
        {col.subtitle && <div className="m-collection-sub">{col.subtitle}</div>}
        {col.description && (
          <div
            className={`m-collection-desc ${expanded ? "open" : ""}`}
            onClick={() => setExpanded((v) => !v)}
          >
            {col.description}
          </div>
        )}
      </div>
      <PlayButtons tracks={col.tracks} />
      <TrackList tracks={col.tracks} numbered={col.kind === "album"} />
      {col.related.length > 0 && <CardShelf title={m.related} items={col.related} />}
    </div>
  );
};

/* --------------------------------------------------------- embedded screens */

export const SettingsPage: React.FC = () => (
  <div className="m-page m-embed">
    <SettingsView />
  </div>
);

export const ImportPage: React.FC = () => (
  <div className="m-page">
    <SubBar />
    <div className="m-embed">
      <ImportView />
    </div>
  </div>
);
