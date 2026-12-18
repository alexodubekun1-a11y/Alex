// Client state: router, toasts, auth session, media player, likes/saves/follows.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { apiGet, apiPost, apiPut, apiDel } from './api.js';
import { normalizeTrack, extractPalette } from './util.js';

// ------------------------------------------------------------------ Router
const RouterCtx = createContext(null);

function readLocation() {
  return { pathname: window.location.pathname || '/', search: window.location.search || '' };
}

export function RouterProvider({ children }) {
  const [loc, setLoc] = useState(readLocation);
  useEffect(() => {
    const onPop = () => setLoc(readLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = useCallback((to, { replace = false } = {}) => {
    if (!to) return;
    const url = new URL(to, window.location.origin);
    if (url.origin !== window.location.origin) { window.location.href = to; return; }
    const next = url.pathname + url.search;
    if (next === window.location.pathname + window.location.search) return;
    if (replace) window.history.replaceState({}, '', next);
    else window.history.pushState({}, '', next);
    setLoc(readLocation());
    const scroller = document.querySelector('.scroll-area') || document.scrollingElement;
    if (scroller && scroller.scrollTo) scroller.scrollTo({ top: 0, behavior: 'auto' });
    window.scrollTo(0, 0);
  }, []);
  const query = useMemo(() => new URLSearchParams(loc.search), [loc.search]);
  const value = useMemo(() => ({ pathname: loc.pathname, search: loc.search, query, navigate, ...readQuery(loc.pathname) }), [loc, query, navigate]);
  return <RouterCtx.Provider value={value}>{children}</RouterCtx.Provider>;
}

function readQuery(pathname) {
  const parts = pathname.split('/').filter(Boolean);
  const head = parts[0] || 'home';
  return { head, parts: parts.slice(1) };
}

export function useRouter() {
  return useContext(RouterCtx) || { pathname: '/', search: '', query: new URLSearchParams(), navigate: () => {} };
}

export function Link({ to, children, onClick, replace, ...rest }) {
  const { navigate } = useRouter();
  return (
    <a
      href={to}
      onClick={(e) => {
        if (onClick) onClick(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0 || rest.target === '_blank') return;
        e.preventDefault();
        navigate(to, { replace: !!replace });
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

export const ROUTES = { home: '/', search: '/search', library: '/library', wishlist: '/wishlist', notifications: '/notifications', profile: '/profile', settings: '/settings', admin: '/admin' };

// ------------------------------------------------------------------ Toasts
const ToastCtx = createContext(null);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idRef = useRef(0);
  const push = useCallback((message, type = 'info', ms = 4200) => {
    if (!message) return;
    const id = ++idRef.current;
    setToasts((t) => [...t.slice(-3), { id, message: String(message), type }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
  }, []);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.type}`} onClick={() => dismiss(t.id)}>
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  return useContext(ToastCtx) || (() => {});
}

// ------------------------------------------------------------------ Auth
const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [meta, setMeta] = useState(null);
  const [ready, setReady] = useState(false);
  const [unread, setUnread] = useState(0);

  const refreshMeta = useCallback(async () => {
    try {
      const m = await apiGet('/meta');
      setMeta(m);
      return m;
    } catch { return null; }
  }, []);

  const refreshUnread = useCallback(async () => {
    try {
      const r = await apiGet('/notifications/unread-count');
      setUnread(Number(r?.unreadCount) || 0);
    } catch { /* not signed in */ }
  }, []);

  const refreshMe = useCallback(async () => {
    try {
      const r = await apiGet('/auth/me');
      setUser(r?.user || null);
      return r?.user || null;
    } catch { return null; }
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.allSettled([refreshMe(), refreshMeta()]).finally(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, [refreshMe, refreshMeta]);

  useEffect(() => {
    if (!user) { setUnread(0); return undefined; }
    refreshUnread();
    const t = window.setInterval(refreshUnread, 30000);
    return () => window.clearInterval(t);
  }, [user, refreshUnread]);

  const login = useCallback(async (identifier, password) => {
    const r = await apiPost('/auth/login', { email: identifier, password });
    setUser(r.user);
    refreshUnread();
    return r.user;
  }, [refreshUnread]);

  const register = useCallback(async (payload) => {
    const r = await apiPost('/auth/register', payload);
    setUser(r.user);
    refreshUnread();
    return r;
  }, [refreshUnread]);

  const logout = useCallback(async () => {
    try { await apiPost('/auth/logout', {}); } catch { /* ignore */ }
    setUser(null);
    setUnread(0);
  }, []);

  const value = useMemo(() => ({ user, setUser, meta, ready, refreshMeta, refreshMe, login, register, logout, unread, setUnread, refreshUnread }), [user, meta, ready, refreshMeta, refreshMe, login, register, logout, unread, refreshUnread]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  return useContext(AuthCtx) || { user: null, meta: null, ready: false, setUser: () => {}, logout: () => {} };
}

// ------------------------------------------------------------------ Player
const PlayerCtx = createContext(null);
const LAST_QUEUE_KEY = 'mood:lastQueue';

export function PlayerProvider({ children }) {
  const { user } = useAuth();
  const toast = useToast();

  const [queue, setQueue] = useState([]);
  const [index, setIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(() => {
    const v = Number(window.localStorage.getItem('mood:volume'));
    return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.8;
  });
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState('off');
  const [expanded, setExpanded] = useState(false);
  const [palette, setPalette] = useState(null);
  const [loadingTrack, setLoadingTrack] = useState(false);
  const [flags, setFlags] = useState({});
  const [follows, setFollows] = useState({});
  const [pickerTrack, setPickerTrack] = useState(null);

  const audioRef = useRef(null);
  const queueRef = useRef(queue); queueRef.current = queue;
  const indexRef = useRef(index); indexRef.current = index;
  const shuffleRef = useRef(shuffle); shuffleRef.current = shuffle;
  const repeatRef = useRef(repeat); repeatRef.current = repeat;
  const volumeRef = useRef(volume); volumeRef.current = volume;
  const mutedRef = useRef(muted); mutedRef.current = muted;
  const userRef = useRef(user); userRef.current = user;
  const flagsRef = useRef(flags); flagsRef.current = flags;
  const keyRef = useRef(null);
  const playedRef = useRef({ accum: 0, lastTime: 0, reported: false });
  const localIdsRef = useRef({});
  const importingRef = useRef(new Map());
  const handlersRef = useRef({});

  // Effective local track id (for library/history endpoints).
  const localIdForSync = useCallback((track) => {
    if (!track) return null;
    if (track.localId != null) return track.localId;
    if (!track.isAudius && track.id != null) return track.id;
    const mapped = localIdsRef.current[track.recordId];
    return mapped != null ? mapped : null;
  }, []);

  const importAudius = useCallback(async (track) => {
    if (!track || !track.isAudius || !track.audiusId || !userRef.current) return null;
    if (track.localId != null) return track.localId;
    const mapped = localIdsRef.current[track.recordId];
    if (mapped != null) return mapped;
    if (importingRef.current.has(track.recordId)) return importingRef.current.get(track.recordId);
    const p = apiPost('/audius/import', { audiusId: String(track.audiusId), track })
      .then((r) => {
        const id = r?.track?.id;
        if (id != null) {
          localIdsRef.current[track.recordId] = id;
          setQueue((q) => q.map((item) => (item.recordId === track.recordId ? { ...item, localId: id } : item)));
        }
        return id ?? null;
      })
      .catch(() => null)
      .finally(() => importingRef.current.delete(track.recordId));
    importingRef.current.set(track.recordId, p);
    return p;
  }, []);

  const ensureLocalId = useCallback(async (track) => {
    const id = localIdForSync(track);
    if (id != null) return id;
    if (track && track.isAudius) return importAudius(track);
    return null;
  }, [localIdForSync, importAudius]);

  // Report a genuine listening session (>= 3 seconds of real progress).
  const reportHistory = useCallback((completed = false) => {
    const p = playedRef.current;
    const track = queueRef.current[indexRef.current];
    const u = userRef.current;
    if (p.reported || !track || !u) return false;
    if (p.accum < 3) return false;
    const tid = localIdForSync(track);
    if (tid == null) return false;
    p.reported = true;
    apiPost('/library/history', {
      trackId: Number(tid),
      listenedSeconds: Math.min(3600 * 5, Math.max(3, Math.round(p.accum))),
      completed: !!completed,
    }).catch(() => { p.reported = false; });
    return true;
  }, [localIdForSync]);

  const loadAndPlay = useCallback((list, idx) => {
    const audio = audioRef.current;
    const track = list?.[idx];
    if (!audio || !track) return;
    const url = track.audioUrl || (track.isAudius && track.audiusId ? `/api/audius/stream/${encodeURIComponent(track.audiusId)}` : null);
    if (!url) {
      toast(`No audio source is available for “${track.title}”.`, 'error');
      return;
    }
    keyRef.current = track.recordId;
    playedRef.current = { accum: 0, lastTime: 0, reported: false };
    setCurrentTime(0);
    setDuration(track.duration || 0);
    setLoadingTrack(true);
    setPalette(null);
    if (track.isAudius && track.localId == null && userRef.current) importAudius(track);

    const art = track.artworkUrl;
    if (art) {
      const src = /^https?:\/\//i.test(art) ? `/api/media/image?url=${encodeURIComponent(art)}` : art;
      extractPalette(src, `${track.title}|${track.artistName || ''}`).then((pal) => {
        if (keyRef.current === track.recordId && pal) setPalette(pal);
      }).catch(() => {});
    }

    try {
      audio.pause();
      audio.src = url;
      audio.currentTime = 0;
      audio.volume = mutedRef.current ? 0 : volumeRef.current;
      const attempt = audio.play();
      if (attempt && typeof attempt.catch === 'function') {
        attempt.catch((e) => {
          if (e?.name === 'AbortError') return;
          setPlaying(false);
          setLoadingTrack(false);
          if (e?.name === 'NotAllowedError') {
            toast('Your browser blocked autoplay. Press play to start listening.', 'info');
          }
        });
      }
    } catch {
      setLoadingTrack(false);
      toast(`Could not start “${track.title}”.`, 'error');
    }
  }, [toast, importAudius]);

  const flushBeforeSwitch = useCallback(() => {
    reportHistory(false);
  }, [reportHistory]);

  const playQueue = useCallback((tracks, startIndex = 0, opts = {}) => {
    const list = (tracks || []).map((t) => normalizeTrack(t)).filter((t) => t && t.audioUrl || (t && t.isAudius && t.audiusId));
    if (!list.length) return;
    flushBeforeSwitch();
    if (opts.shuffle) { setShuffle(true); shuffleRef.current = true; }
    const idx = Math.max(0, Math.min(list.length - 1, Number(startIndex) || 0));
    setQueue(list); queueRef.current = list;
    setIndex(idx); indexRef.current = idx;
    loadAndPlay(list, idx);
  }, [flushBeforeSwitch, loadAndPlay]);

  const playTrack = useCallback((track, list) => {
    if (!track) return;
    if (Array.isArray(list) && list.length) {
      const normalized = list.map((t) => normalizeTrack(t));
      const targetId = track.recordId;
      let idx = normalized.findIndex((t) => (targetId && t.recordId === targetId) || (t.localId != null && track.localId != null && t.localId === track.localId));
      if (idx < 0) idx = 0;
      playQueue(normalized, idx);
    } else {
      playQueue([track], 0);
    }
  }, [playQueue]);

  const advance = useCallback((auto = false) => {
    const q = queueRef.current;
    const i = indexRef.current;
    if (!q.length) return;
    const audio = audioRef.current;
    if (auto && repeatRef.current === 'one') {
      playedRef.current = { accum: 0, lastTime: 0, reported: false };
      if (audio) { try { audio.currentTime = 0; audio.play().catch(() => {}); } catch { /* ignore */ } }
      return;
    }
    let nxt = -1;
    if (shuffleRef.current && q.length > 1) {
      do { nxt = Math.floor(Math.random() * q.length); } while (nxt === i);
    } else if (i + 1 < q.length) {
      nxt = i + 1;
    } else if (repeatRef.current === 'all' || !auto) {
      nxt = 0;
    } else {
      setPlaying(false);
      return;
    }
    setIndex(nxt); indexRef.current = nxt;
    loadAndPlay(q, nxt);
  }, [loadAndPlay]);

  const next = useCallback(() => advance(false), [advance]);

  const prev = useCallback(() => {
    const audio = audioRef.current;
    const q = queueRef.current;
    if (!q.length) return;
    if (audio && audio.currentTime > 4) { try { audio.currentTime = 0; } catch { /* ignore */ } setCurrentTime(0); return; }
    const i = indexRef.current;
    let p;
    if (shuffleRef.current && q.length > 1) {
      do { p = Math.floor(Math.random() * q.length); } while (p === i);
    } else {
      p = i - 1 >= 0 ? i - 1 : (repeatRef.current === 'all' ? q.length - 1 : 0);
    }
    flushBeforeSwitch();
    setIndex(p); indexRef.current = p;
    loadAndPlay(q, p);
  }, [flushBeforeSwitch, loadAndPlay]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const q = queueRef.current;
    if (!q.length) return;
    if (indexRef.current < 0) {
      setIndex(0); indexRef.current = 0;
      loadAndPlay(q, 0);
      return;
    }
    if (audio.paused) {
      const attempt = audio.play();
      if (attempt && typeof attempt.catch === 'function') {
        attempt.catch(() => toast('Playback could not start. Press play again.', 'error'));
      }
    } else {
      audio.pause();
    }
  }, [loadAndPlay, toast]);

  const seek = useCallback((sec) => {
    const audio = audioRef.current;
    if (!audio) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (duration || 0);
    const t = Math.max(0, Math.min(dur || sec, Number(sec) || 0));
    try { audio.currentTime = t; } catch { /* ignore */ }
    playedRef.current.lastTime = t;
    setCurrentTime(t);
  }, [duration]);

  const setVolume = useCallback((v) => {
    const nv = Math.max(0, Math.min(1, Number(v) || 0));
    setVolumeState(nv);
    volumeRef.current = nv;
    try { window.localStorage.setItem('mood:volume', String(nv)); } catch { /* ignore */ }
    if (nv > 0 && mutedRef.current) { setMuted(false); mutedRef.current = false; }
    const audio = audioRef.current;
    if (audio) audio.volume = mutedRef.current ? 0 : nv;
  }, []);

  const toggleMute = useCallback(() => {
    const nm = !mutedRef.current;
    setMuted(nm); mutedRef.current = nm;
    const audio = audioRef.current;
    if (audio) audio.volume = nm ? 0 : volumeRef.current;
  }, []);

  const toggleShuffle = useCallback(() => setShuffle((s) => { shuffleRef.current = !s; return !s; }), []);
  const cycleRepeat = useCallback(() => setRepeat((r) => {
    const nr = r === 'off' ? 'all' : r === 'all' ? 'one' : 'off';
    repeatRef.current = nr;
    return nr;
  }), []);

  const closePlayer = useCallback(() => {
    reportHistory(false);
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      try { audio.removeAttribute('src'); audio.load(); } catch { /* ignore */ }
    }
    keyRef.current = null;
    playedRef.current = { accum: 0, lastTime: 0, reported: false };
    setPlaying(false);
    setExpanded(false);
    setQueue([]); queueRef.current = [];
    setIndex(-1); indexRef.current = -1;
    setPalette(null);
    setCurrentTime(0);
    setDuration(0);
  }, [reportHistory]);

  // Audio element lifecycle + listeners.
  useEffect(() => {
    const audio = audioRef.current || new Audio();
    audioRef.current = audio;
    audio.preload = 'metadata';
    const h = {
      timeupdate: () => {
        const t = audio.currentTime || 0;
        setCurrentTime(t);
        const p = playedRef.current;
        if (!audio.paused) {
          const delta = t - p.lastTime;
          if (delta > 0 && delta < 2.5) p.accum += delta;
        }
        p.lastTime = t;
        if (!p.reported && p.accum >= 3) reportHistory(false);
      },
      loadedmetadata: () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
      },
      durationchange: () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
      },
      play: () => { setPlaying(true); setLoadingTrack(false); },
      playing: () => { setPlaying(true); setLoadingTrack(false); },
      pause: () => { setPlaying(false); },
      waiting: () => { setLoadingTrack(true); },
      canplay: () => { setLoadingTrack(false); },
      ended: () => {
        setPlaying(false);
        reportHistory(true);
        handlersRef.current.advance?.(true);
      },
      error: () => {
        if (!keyRef.current || !audio.src) return;
        setPlaying(false);
        setLoadingTrack(false);
        const track = queueRef.current[indexRef.current];
        if (track) toast(`Couldn’t play “${track.title}”. It may be unavailable right now.`, 'error');
      },
    };
    handlersRef.current = { ...handlersRef.current, ...h };
    Object.entries(h).forEach(([ev, fn]) => audio.addEventListener(ev, fn));
    return () => {
      Object.entries(h).forEach(([ev, fn]) => audio.removeEventListener(ev, fn));
      try { audio.pause(); } catch { /* ignore */ }
    };
  }, [reportHistory, toast]);
  handlersRef.current.advance = advance;

  // Reset per-user toggle caches when the account changes.
  useEffect(() => {
    setFlags({}); setFollows({});
  }, [user?.id]);

  // Persist the queue so a reload can restore the last session (paused).
  const current = index >= 0 ? queue[index] || null : null;
  useEffect(() => {
    if (!current) return;
    try {
      window.localStorage.setItem(LAST_QUEUE_KEY, JSON.stringify({ queue: queue.slice(0, 60), index, at: Date.now() }));
    } catch { /* ignore */ }
  }, [current, queue, index]);

  // ---------------------------------------------------------------- flags helpers
  const flagKey = (track) => (track && track.localId != null ? String(track.localId) : null);
  const likedOf = useCallback((track) => {
    const k = flagKey(track);
    if (k && flagsRef.current[k] && flagsRef.current[k].liked !== undefined) return !!flagsRef.current[k].liked;
    return !!(track && track.liked);
  }, []);
  const savedOf = useCallback((track) => {
    const k = flagKey(track);
    if (k && flagsRef.current[k] && flagsRef.current[k].saved !== undefined) return !!flagsRef.current[k].saved;
    return !!(track && track.saved);
  }, []);
  const likesOf = useCallback((track) => {
    const k = flagKey(track);
    if (k && flagsRef.current[k] && flagsRef.current[k].likesCount !== undefined) return flagsRef.current[k].likesCount;
    return Number(track?.likesCount) || 0;
  }, []);

  const toggleLike = useCallback(async (track) => {
    if (!track) return false;
    if (!userRef.current) { toast('Log in to like songs and save them to your library.', 'info'); return false; }
    const id = await ensureLocalId(track);
    if (id == null) { toast('This track can’t be liked right now.', 'error'); return false; }
    const k = String(id);
    const prev = flagsRef.current[k] || {};
    const cur = prev.liked !== undefined ? !!prev.liked : !!track.liked;
    const count0 = prev.likesCount !== undefined ? prev.likesCount : (Number(track.likesCount) || 0);
    const optimistic = { ...prev, liked: !cur, likesCount: Math.max(0, count0 + (cur ? -1 : 1)) };
    setFlags((f) => ({ ...f, [k]: optimistic })); flagsRef.current = { ...flagsRef.current, [k]: optimistic };
    try {
      const r = cur ? await apiDel(`/library/likes/${id}`) : await apiPut(`/library/likes/${id}`, {});
      const confirmed = { ...optimistic, liked: !!r.liked, likesCount: r.likesCount !== undefined ? r.likesCount : optimistic.likesCount };
      setFlags((f) => ({ ...f, [k]: confirmed })); flagsRef.current = { ...flagsRef.current, [k]: confirmed };
      return !!r.liked;
    } catch (e) {
      setFlags((f) => ({ ...f, [k]: prev })); flagsRef.current = { ...flagsRef.current, [k]: prev };
      toast(e.message || 'Could not update like.', 'error');
      return cur;
    }
  }, [ensureLocalId, toast]);

  const toggleSave = useCallback(async (track) => {
    if (!track) return false;
    if (!userRef.current) { toast('Log in to save songs to your library.', 'info'); return false; }
    const id = await ensureLocalId(track);
    if (id == null) { toast('This track can’t be saved right now.', 'error'); return false; }
    const k = String(id);
    const prev = flagsRef.current[k] || {};
    const cur = prev.saved !== undefined ? !!prev.saved : !!track.saved;
    const optimistic = { ...prev, saved: !cur };
    setFlags((f) => ({ ...f, [k]: optimistic })); flagsRef.current = { ...flagsRef.current, [k]: optimistic };
    try {
      const r = cur ? await apiDel(`/library/saved/${id}`) : await apiPut(`/library/saved/${id}`, {});
      const confirmed = { ...optimistic, saved: !!r.saved };
      setFlags((f) => ({ ...f, [k]: confirmed })); flagsRef.current = { ...flagsRef.current, [k]: confirmed };
      return !!r.saved;
    } catch (e) {
      setFlags((f) => ({ ...f, [k]: prev })); flagsRef.current = { ...flagsRef.current, [k]: prev };
      toast(e.message || 'Could not update saved songs.', 'error');
      return cur;
    }
  }, [ensureLocalId, toast]);

  // ---------------------------------------------------------------- follow artists
  const followingOf = useCallback((artistKey, fallback = false) => {
    if (artistKey && follows[artistKey] !== undefined) return !!follows[artistKey];
    return !!fallback;
  }, [follows]);

  const toggleFollow = useCallback(async (artistKey, { following: fallback = false, artist = null } = {}) => {
    if (!artistKey) return false;
    if (!userRef.current) { toast('Log in to follow artists.', 'info'); return false; }
    const cur = follows[artistKey] !== undefined ? !!follows[artistKey] : !!fallback;
    const nextVal = !cur;
    setFollows((f) => ({ ...f, [artistKey]: nextVal }));
    try {
      const key = encodeURIComponent(String(artistKey));
      if (nextVal) await apiPut(`/follows/${key}`, { artist: artist ? { name: artist.name, imageUrl: artist.imageUrl, genre: artist.genre, bio: artist.bio } : undefined });
      else await apiDel(`/follows/${key}`);
      return nextVal;
    } catch (e) {
      setFollows((f) => ({ ...f, [artistKey]: cur }));
      toast(e.message || 'Could not update following.', 'error');
      return cur;
    }
  }, [follows, toast]);

  const openPlaylistPicker = useCallback((track) => setPickerTrack(track || null), []);
  const closePlaylistPicker = useCallback(() => setPickerTrack(null), []);

  const value = {
    queue, index, current, playing, currentTime, duration, volume, muted, shuffle, repeat, expanded, setExpanded,
    palette, loadingTrack, flags, follows, pickerTrack, openPlaylistPicker, closePlaylistPicker,
    playQueue, playTrack, togglePlay, next, prev, seek, setVolume, toggleMute, toggleShuffle, cycleRepeat, closePlayer,
    toggleLike, toggleSave, toggleFollow, likedOf, savedOf, likesOf, followingOf, ensureLocalId,
  };
  return <PlayerCtx.Provider value={value}>{children}</PlayerCtx.Provider>;
}

export function usePlayer() {
  return useContext(PlayerCtx) || {};
}
