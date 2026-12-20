// ============================================================================
// MUSIX — Cloudflare Worker (YouTube Music full stack)
// Backend: adapted from VamxAPI YouTube Music Complete Scraper
// Frontend: iOS Liquid Glass SPA (mirrors https://www.rizky.web.id / MUSIX)
// Deploy: wrangler deploy  OR  upload index.js to Cloudflare Workers dashboard
// ============================================================================

/* ---------------------------- YOUTUBE MUSIC SCRAPER ---------------------------- */

const WEB_REMIX_CTX = {
  client: {
    clientName: 'WEB_REMIX',
    clientVersion: '1.20260401.01.00',
    hl: 'id',
    gl: 'ID',
  },
};

const ANDROID_MUSIC_CTX = {
  client: {
    clientName: 'ANDROID_MUSIC',
    clientVersion: '9.50.51',
    androidSdkVersion: 33,
    hl: 'id',
    gl: 'ID',
  },
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function ytMusicPost(endpoint, body, userAgent = UA) {
  const url = 'https://music.youtube.com/youtubei/v1/' + endpoint + '?prettyPrint=false';
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': userAgent,
      'Origin': 'https://music.youtube.com',
      'Referer': 'https://music.youtube.com/',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error('HTTP ' + res.status + ' on ' + endpoint);
  }
  return res.json();
}

function getText(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (obj.simpleText) return obj.simpleText;
  if (Array.isArray(obj.runs)) return obj.runs.map(function (r) { return r.text || ''; }).join('');
  return '';
}

function getThumbnails(obj) {
  if (!obj) return [];
  return (
    obj?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    obj?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    obj?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
    obj?.thumbnail?.thumbnails ||
    obj?.thumbnails ||
    []
  );
}

function pickBestBanner(thumbnails) {
  if (!Array.isArray(thumbnails) || !thumbnails.length) return null;
  return thumbnails[thumbnails.length - 1]?.url || thumbnails[0]?.url || null;
}

function parseMusicItem(item) {
  if (!item) return null;

  if (item.musicNavigationButtonRenderer) {
    const b = item.musicNavigationButtonRenderer;
    return {
      title: getText(b.buttonText),
      browseId: b.clickCommand?.browseEndpoint?.browseId || null,
      params: b.clickCommand?.browseEndpoint?.params || null,
      color: b.solid?.leftStripeColor || null,
    };
  }

  const r = item?.musicResponsiveListItemRenderer || item?.musicTwoRowItemRenderer;
  if (!r) return null;

  if (item.musicTwoRowItemRenderer) {
    const nav = r.navigationEndpoint || {};
    const videoId = nav.watchEndpoint?.videoId || null;
    const browseId = nav.browseEndpoint?.browseId || null;
    const playlistId = nav.watchEndpoint?.playlistId || nav.browseEndpoint?.browseId || null;
    const thumbs = getThumbnails(r.thumbnailRenderer);
    return {
      title: getText(r.title),
      subtitle: getText(r.subtitle),
      ...(videoId ? { videoId: videoId } : {}),
      ...(browseId ? { browseId: browseId } : {}),
      ...(playlistId ? { playlistId: playlistId } : {}),
      banner: pickBestBanner(thumbs),
      thumbnails: thumbs,
    };
  }

  const cols = r.flexColumns || [];
  const title = getText(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
  const subtitle = getText(cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
  const extra = getText(cols[2]?.musicResponsiveListItemFlexColumnRenderer?.text);

  const nav = r.navigationEndpoint || {};
  const overlayWatch = r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint;
  const flexNav = cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint;

  const videoId = overlayWatch?.videoId || flexNav?.watchEndpoint?.videoId || nav?.watchEndpoint?.videoId || r.playlistItemData?.videoId || null;
  const browseId = nav?.browseEndpoint?.browseId || flexNav?.browseEndpoint?.browseId || null;

  const artists = [];
  let album = null;
  for (const run of (cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [])) {
    const bId = run.navigationEndpoint?.browseEndpoint?.browseId;
    const pageType = run.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;
    if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || (bId && bId.startsWith('UC'))) {
      artists.push({ name: run.text, browseId: bId });
    } else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' || (bId && bId.startsWith('MPREb_'))) {
      album = { name: run.text, browseId: bId };
    }
  }

  const thumbs = getThumbnails(r.thumbnail);
  return {
    title: title,
    subtitle: subtitle,
    ...(extra ? { extra: extra } : {}),
    ...(videoId ? { videoId: videoId } : {}),
    ...(browseId ? { browseId: browseId } : {}),
    ...(artists.length ? { artists: artists } : {}),
    ...(album ? { album: album } : {}),
    banner: pickBestBanner(thumbs),
    thumbnails: thumbs,
  };
}

function parseShelvesFromContents(contents = []) {
  const sections = [];
  for (const sec of contents) {
    const shelf =
      sec.musicCarouselShelfRenderer ||
      sec.musicImmersiveCarouselShelfRenderer ||
      sec.musicShelfRenderer ||
      sec.gridRenderer;
    if (!shelf) continue;

    let title = '';
    let seeAllBrowseId = null;
    if (shelf.header?.musicCarouselShelfBasicHeaderRenderer) {
      const h = shelf.header.musicCarouselShelfBasicHeaderRenderer;
      title = getText(h.title);
      seeAllBrowseId = h.moreContentButton?.buttonRenderer?.navigationEndpoint?.browseEndpoint?.browseId || null;
    } else if (shelf.header?.gridHeaderRenderer) {
      title = getText(shelf.header.gridHeaderRenderer.title);
    } else {
      title = getText(shelf.title) || 'Items';
      seeAllBrowseId = shelf.bottomEndpoint?.browseEndpoint?.browseId || null;
    }

    const rawItems = shelf.contents || shelf.items || [];
    const items = rawItems.map(parseMusicItem).filter(Boolean);
    const shelfBanner = getThumbnails(shelf.backgroundImage);

    if (items.length) {
      sections.push({
        title: title,
        ...(seeAllBrowseId ? { seeAllBrowseId: seeAllBrowseId } : {}),
        ...(shelfBanner.length ? { banner: pickBestBanner(shelfBanner), bannerThumbnails: shelfBanner } : {}),
        count: items.length,
        items: items,
      });
    }
  }
  return sections;
}

async function getBrowseWithContinuations(browseId, maxContinuations, params) {
  const body = { context: WEB_REMIX_CTX, browseId: browseId };
  if (params) body.params = params;
  const data = await ytMusicPost('browse', body);

  const bgThumbnails = getThumbnails(data?.background);
  const sl =
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer;
  const sections = parseShelvesFromContents(sl?.contents || []);

  let continuation = sl?.continuations?.[0]?.nextContinuationData?.continuation || null;
  let pages = 0;
  while (continuation && pages < maxContinuations) {
    pages++;
    const contData =
      (await ytMusicPost('browse', { context: WEB_REMIX_CTX, continuation: continuation }).catch(function () { return null; })) || null;
    const contSl = contData?.continuationContents?.sectionListContinuation;
    if (!contSl) break;
    sections.push.apply(sections, parseShelvesFromContents(contSl.contents || []));
    continuation = contSl.continuations?.[0]?.nextContinuationData?.continuation || null;
  }

  return { data: data, bgThumbnails: bgThumbnails, sections: sections };
}

async function getHome() {
  const r = await getBrowseWithContinuations('FEmusic_home', 2);
  return {
    status: true,
    mode: 'home',
    banner: pickBestBanner(r.bgThumbnails),
    bannerThumbnails: r.bgThumbnails,
    totalSections: r.sections.length,
    sections: r.sections,
  };
}

async function getExplore() {
  const r = await getBrowseWithContinuations('FEmusic_explore', 1);
  return {
    status: true,
    mode: 'explore',
    banner: pickBestBanner(r.bgThumbnails),
    totalSections: r.sections.length,
    sections: r.sections,
  };
}

async function getCharts() {
  const r = await getBrowseWithContinuations('FEmusic_charts', 1);
  return {
    status: true,
    mode: 'charts',
    banner: pickBestBanner(r.bgThumbnails),
    totalSections: r.sections.length,
    sections: r.sections,
  };
}

async function getMoods() {
  const r = await getBrowseWithContinuations('FEmusic_moods_and_genres', 0);
  return {
    status: true,
    mode: 'moods',
    banner: pickBestBanner(r.bgThumbnails),
    totalSections: r.sections.length,
    sections: r.sections,
  };
}

async function getSearchSuggestions(input) {
  const data = await ytMusicPost('music/get_search_suggestions', {
    context: WEB_REMIX_CTX,
    input: input,
  });

  const textSuggestions = [];
  const entitySuggestions = [];

  for (const sec of (data?.contents || [])) {
    const items = sec?.searchSuggestionsSectionRenderer?.contents || [];
    for (const it of items) {
      if (it.searchSuggestionRenderer) {
        textSuggestions.push(getText(it.searchSuggestionRenderer.suggestion));
      } else if (it.musicResponsiveListItemRenderer) {
        const parsed = parseMusicItem(it);
        if (parsed) entitySuggestions.push(parsed);
      }
    }
  }

  return {
    status: true,
    mode: 'suggest',
    input: input,
    suggestions: textSuggestions,
    entities: entitySuggestions,
  };
}

const FILTER_PARAMS = {
  all: undefined,
  songs: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
  videos: 'EgWKAQIQAWoMEAMQBBAJEAoQBRAV',
  albums: 'EgWKAQIYAWoMEAMQBBAJEAoQBRAV',
  artists: 'EgWKAQIgAWoMEAMQBBAJEAoQBRAV',
  playlists: 'EgWKAQIoAWoMEAMQBBAJEAoQBRAV',
};

async function searchMusic(query, filter) {
  const body = { context: WEB_REMIX_CTX, query: query };
  if (FILTER_PARAMS[filter]) body.params = FILTER_PARAMS[filter];

  const data = await ytMusicPost('search', body);
  const sectionsRaw =
    data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];

  let topResult = null;
  const items = [];
  const shelves = [];

  for (const sec of sectionsRaw) {
    if (sec.musicCardShelfRenderer) {
      const card = sec.musicCardShelfRenderer;
      const cardThumbs = getThumbnails(card.thumbnail);
      topResult = {
        title: getText(card.title),
        subtitle: getText(card.subtitle),
        browseId: (card.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || card.onTap?.browseEndpoint?.browseId) || null,
        videoId: (card.title?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId || card.onTap?.watchEndpoint?.videoId) || null,
        banner: pickBestBanner(cardThumbs),
        thumbnails: cardThumbs,
      };
      for (const c of (card.contents || [])) {
        const parsed = parseMusicItem(c);
        if (parsed) items.push(parsed);
      }
    } else if (sec.musicShelfRenderer) {
      const shelf = sec.musicShelfRenderer;
      const shelfItems = (shelf.contents || []).map(parseMusicItem).filter(Boolean);
      if (shelfItems.length) {
        shelves.push({ category: getText(shelf.title) || 'Results', count: shelfItems.length, items: shelfItems });
      }
    } else if (sec.itemSectionRenderer) {
      for (const c of (sec.itemSectionRenderer.contents || [])) {
        const parsed = parseMusicItem(c);
        if (parsed) items.push(parsed);
      }
    }
  }

  return {
    status: true,
    mode: 'search',
    query: query,
    filter: filter,
    ...(topResult ? { topResult: topResult } : {}),
    totalResults: shelves.length ? shelves.reduce(function (a, b) { return a + b.count; }, 0) : items.length,
    ...(shelves.length ? { shelves: shelves } : { items: items }),
  };
}

async function fetchLyricsByBrowseId(lyricsBrowseId) {
  if (!lyricsBrowseId) return null;
  const lyrData =
    (await ytMusicPost('browse', { context: WEB_REMIX_CTX, browseId: lyricsBrowseId }).catch(function () { return null; })) || null;
  const sec = lyrData?.contents?.sectionListRenderer?.contents?.[0];
  if (!sec) return null;

  if (sec.musicDescriptionShelfRenderer) {
    return {
      browseId: lyricsBrowseId,
      synced: false,
      text: getText(sec.musicDescriptionShelfRenderer.description),
      source: getText(sec.musicDescriptionShelfRenderer.footer),
    };
  }

  if (sec.musicTimedLyricsRenderer) {
    const timed = sec.musicTimedLyricsRenderer;
    const lines = (timed.timedLyricsData || []).map(function (l) {
      return {
        text: l.lyricLine || '',
        startMs: Number(l.cueRange?.startTimeMilliseconds || 0),
        endMs: Number(l.cueRange?.endTimeMilliseconds || 0),
      };
    });
    return {
      browseId: lyricsBrowseId,
      synced: true,
      text: lines.map(function (l) { return l.text; }).join('\n'),
      lines: lines,
      source: getText(timed.sourceMessage),
    };
  }

  return null;
}

async function fetchRelatedByBrowseId(relatedBrowseId) {
  if (!relatedBrowseId) return [];
  const relData =
    (await ytMusicPost('browse', { context: WEB_REMIX_CTX, browseId: relatedBrowseId }).catch(function () { return null; })) || null;
  return parseShelvesFromContents(relData?.contents?.sectionListRenderer?.contents || []);
}

async function getLyrics(videoId) {
  const nextData = await ytMusicPost('next', {
    context: WEB_REMIX_CTX,
    videoId: videoId,
    isAudioOnly: true,
  });

  const tabs = nextData?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
  const current = tabs[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents?.[0]?.playlistPanelVideoRenderer;
  const lyricsBrowseId = tabs[1]?.tabRenderer?.endpoint?.browseEndpoint?.browseId || null;
  const lyrics = await fetchLyricsByBrowseId(lyricsBrowseId);
  const thumbs = getThumbnails(current?.thumbnail);

  return {
    status: true,
    mode: 'lyrics',
    videoId: videoId,
    title: getText(current?.title) || null,
    artist: getText(current?.longBylineText || current?.shortBylineText) || null,
    banner: pickBestBanner(thumbs),
    hasLyrics: Boolean(lyrics),
    lyrics: lyrics,
  };
}

async function fetchPlayableAudioUrl(videoId, format) {
  const targetUrl = 'https://music.youtube.com/watch?v=' + videoId;
  const domains = ['p.savenow.to', 'p.lbserver.xyz'];
  const headers = {
    'User-Agent': UA,
    'Origin': 'https://loader.to',
    'Referer': 'https://loader.to/',
  };

  for (const d of domains) {
    try {
      const q = new URLSearchParams({ format: format, url: targetUrl });
      const initRes = await fetch('https://' + d + '/api/v2/download?' + q.toString(), { headers: headers });
      if (!initRes.ok) continue;
      const initJson = await initRes.json();
      const progressUrl = initJson.progress_url || (initJson.id ? 'https://' + d + '/api/progress?id=' + initJson.id : null);
      if (!progressUrl) continue;

      for (let i = 0; i < 20; i++) {
        await new Promise(function (r) { setTimeout(r, 1200); });
        const pRes = await fetch(progressUrl, { headers: headers }).catch(function () { return null; });
        if (!pRes?.ok) continue;
        const pJson = await pRes.json().catch(function () { return null; });
        if (pJson?.success === 1 && pJson?.download_url) {
          return { format: format, url: pJson.download_url, provider: d };
        }
      }
    } catch (e) {}
  }
  return null;
}

async function playTrack(videoId, format) {
  const [nextData, playerData] = await Promise.all([
    ytMusicPost('next', {
      context: WEB_REMIX_CTX,
      videoId: videoId,
      isAudioOnly: true,
    }),
    ytMusicPost(
      'player',
      { context: ANDROID_MUSIC_CTX, videoId: videoId },
      'com.google.android.apps.youtube.music/9.50.51 (Linux; U; Android 13) gzip'
    ).catch(function () { return null; }),
  ]);

  const tabs = nextData?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
  const queueRaw = tabs[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];
  const queue = queueRaw
    .map(function (q) {
      const v = q.playlistPanelVideoRenderer;
      if (!v) return null;
      const thumbs = getThumbnails(v.thumbnail);
      return {
        videoId: v.videoId,
        title: getText(v.title),
        artist: getText(v.longBylineText || v.shortBylineText),
        duration: getText(v.lengthText),
        banner: pickBestBanner(thumbs),
        thumbnails: thumbs,
      };
    })
    .filter(Boolean);

  const lyricsBrowseId = tabs[1]?.tabRenderer?.endpoint?.browseEndpoint?.browseId || null;
  const relatedBrowseId = tabs[3]?.tabRenderer?.endpoint?.browseEndpoint?.browseId || tabs[2]?.tabRenderer?.endpoint?.browseEndpoint?.browseId || null;

  const [lyrics, related] = await Promise.all([
    fetchLyricsByBrowseId(lyricsBrowseId),
    fetchRelatedByBrowseId(relatedBrowseId),
  ]);

  const streaming = playerData?.streamingData;
  const audioFormats = (streaming?.adaptiveFormats || [])
    .filter(function (f) { return (f.mimeType || '').startsWith('audio/') && f.url; })
    .map(function (f) {
      return {
        itag: f.itag,
        mimeType: f.mimeType,
        bitrate: f.bitrate,
        audioQuality: f.audioQuality,
        contentLength: f.contentLength ? Number(f.contentLength) : null,
        url: f.url,
      };
    });

  let streamUrl = audioFormats[0]?.url || null;
  let streamInfo = null;
  if (!streamUrl) {
    streamInfo = await fetchPlayableAudioUrl(videoId, format);
    streamUrl = streamInfo?.url || null;
  }

  const currentTrack = queue[0] || {};
  const vd = playerData?.videoDetails || {};
  const thumbs = vd.thumbnail?.thumbnails?.length ? vd.thumbnail.thumbnails : (currentTrack.thumbnails || []);

  return {
    status: true,
    mode: 'play',
    videoId: videoId,
    title: vd.title || currentTrack.title || null,
    artist: vd.author || currentTrack.artist || null,
    duration: currentTrack.duration || null,
    banner: pickBestBanner(thumbs),
    thumbnails: thumbs,
    streamUrl: streamUrl,
    ...(streamInfo ? { streamInfo: streamInfo } : {}),
    audioFormats: audioFormats,
    lyrics: lyrics,
    queue: queue,
    related: related,
  };
}

async function getPlaylistOrAlbum(browseId) {
  let normalizedId = browseId;
  if (
    (browseId.startsWith('PL') || browseId.startsWith('RD') || browseId.startsWith('OL')) &&
    !browseId.startsWith('VL')
  ) {
    normalizedId = 'VL' + browseId;
  }

  const data = await ytMusicPost('browse', {
    context: WEB_REMIX_CTX,
    browseId: normalizedId,
  });

  const twoCol = data?.contents?.twoColumnBrowseResultsRenderer;
  const headerObj =
    twoCol?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.musicResponsiveHeaderRenderer ||
    data?.header?.musicDetailHeaderRenderer ||
    data?.header?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicDetailHeaderRenderer;

  const title = getText(headerObj?.title);
  const subtitle = getText(headerObj?.subtitle);
  const secondSubtitle = getText(headerObj?.secondSubtitle);
  const description = getText(headerObj?.description?.musicDescriptionShelfRenderer?.description || headerObj?.description);
  const thumbs = getThumbnails(headerObj?.thumbnail);
  const bgThumbs = getThumbnails(data?.background);

  const listSections =
    twoCol?.secondaryContents?.sectionListRenderer?.contents ||
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ||
    [];

  const tracks = [];
  for (const sec of listSections) {
    const shelf = sec.musicPlaylistShelfRenderer || sec.musicShelfRenderer;
    if (!shelf) continue;
    for (const item of (shelf.contents || [])) {
      const parsed = parseMusicItem(item);
      if (parsed) tracks.push(parsed);
    }
  }

  return {
    status: true,
    mode: 'list',
    browseId: normalizedId,
    title: title,
    subtitle: subtitle,
    secondSubtitle: secondSubtitle,
    description: description,
    banner: pickBestBanner(thumbs) || pickBestBanner(bgThumbs),
    backgroundBanner: pickBestBanner(bgThumbs),
    thumbnails: thumbs,
    totalTracks: tracks.length,
    tracks: tracks,
  };
}

async function getArtist(browseId) {
  const data = await ytMusicPost('browse', {
    context: WEB_REMIX_CTX,
    browseId: browseId,
  });

  const header = data?.header?.musicImmersiveHeaderRenderer || data?.header?.musicVisualHeaderRenderer;
  const name = getText(header?.title);
  const description = getText(header?.description);
  const subscribers = getText(header?.subscriptionButton?.subscribeButtonRenderer?.subscriberCountText);
  const monthlyListeners = getText(header?.monthlyListenerCount);
  const bannerThumbs = getThumbnails(header?.thumbnail);
  const avatarThumbs = getThumbnails(header?.foregroundThumbnail);
  const shuffleId = header?.playButton?.buttonRenderer?.navigationEndpoint?.watchEndpoint?.playlistId || null;
  const radioId = header?.startRadioButton?.buttonRenderer?.navigationEndpoint?.watchEndpoint?.playlistId || null;

  const sectionsRaw =
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
  const sections = parseShelvesFromContents(sectionsRaw);

  return {
    status: true,
    mode: 'artist',
    browseId: browseId,
    name: name,
    subscribers: subscribers,
    ...(monthlyListeners ? { monthlyListeners: monthlyListeners } : {}),
    description: description,
    ...(shuffleId ? { shuffleId: shuffleId } : {}),
    ...(radioId ? { radioId: radioId } : {}),
    banner: pickBestBanner(bannerThumbs),
    bannerThumbnails: bannerThumbs,
    ...(avatarThumbs.length ? { avatar: pickBestBanner(avatarThumbs), avatarThumbnails: avatarThumbnails } : {}),
    totalSections: sections.length,
    sections: sections,
  };
}

const ytmusic = {
  getHome: getHome,
  getExplore: getExplore,
  getCharts: getCharts,
  getMoods: getMoods,
  getSearchSuggestions: getSearchSuggestions,
  searchMusic: searchMusic,
  playTrack: playTrack,
  getLyrics: getLyrics,
  getPlaylistOrAlbum: getPlaylistOrAlbum,
  getArtist: getArtist,
  fetchPlayableAudioUrl: fetchPlayableAudioUrl,
};

/* ---------------------------- ANTI-SCRAPE ---------------------------- */

const IP_LIMITS = new Map();      // ip -> { n, reset }
const TOKENS = new Map();         // token -> expiryMs
const TOKEN_TTL = 30 * 60 * 1000; // 30 menit

function getIP(request) {
  const cf = request.headers.get('cf-connecting-ip');
  if (cf) return cf;
  const xf = request.headers.get('x-forwarded-for');
  if (xf) return xf.split(',')[0].trim();
  return 'unknown';
}

function now() {
  return Date.now();
}

function rateLimit(ip, max, windowMs) {
  const entry = IP_LIMITS.get(ip) || { n: 0, reset: now() + windowMs };
  if (now() > entry.reset) {
    entry.n = 1;
    entry.reset = now() + windowMs;
  } else {
    entry.n++;
  }
  IP_LIMITS.set(ip, entry);
  return entry.n <= max;
}

function cleanupMaps() {
  const t = now();
  for (const [ip, e] of IP_LIMITS.entries()) {
    if (t > e.reset + 60000) IP_LIMITS.delete(ip);
  }
  for (const [tok, exp] of TOKENS.entries()) {
    if (t > exp) TOKENS.delete(tok);
  }
}

const BAD_UA = /curl|wget|python-requests|node-fetch|axios|scrapy|http\.client|guzzle|gunicorn|java\//i;

function isBadUA(ua) {
  if (!ua) return true;
  return BAD_UA.test(ua);
}

function genToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24))).map(function (b) {
    return b.toString(16).padStart(2, '0');
  }).join('');
}

/* ---------------------------- JSON HELPERS ---------------------------- */

function json(status, body, extraHeaders) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'x-visit-token, content-type',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  };
  for (const k in (extraHeaders || {})) headers[k] = extraHeaders[k];
  return new Response(JSON.stringify(body), { status: status, headers: headers });
}

/* ---------------------------- FRONTEND (embedded) ---------------------------- */

const PAGE = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"/>
<meta name="theme-color" content="#08090b"/>
<meta name="apple-mobile-web-app-capable" content="yes"/>
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"/>
<title>MUSIX — Spatial Music</title>
<style>
:root{
  --bg:#08090b;
  --bg2:#0f1117;
  --surface:rgba(255,255,255,0.035);
  --surfaceStrong:rgba(255,255,255,0.07);
  --border:rgba(255,255,255,0.09);
  --borderStrong:rgba(255,255,255,0.18);
  --ink:#0b0c10;
  --muted:#8a8f98;
  --text:#e6e8ee;
  --textSoft:#a6aeb8;
  --primary:#6366f1;
  --primarySoft:rgba(99,102,241,0.16);
  --danger:#ef4444;
}
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif; overflow-x: hidden; }
body { min-height: 100vh; }
a { color: inherit; text-decoration: none; }
button { background: none; border: none; color: inherit; font: inherit; cursor: pointer; }
ul { list-style: none; margin: 0; padding: 0; }

.glass{
  background: var(--surface);
  backdrop-filter: blur(24px) saturate(190%);
  -webkit-backdrop-filter: blur(24px) saturate(190%);
  border: 1px solid var(--border);
}
.glassStrong{
  background: var(--surfaceStrong);
  backdrop-filter: blur(28px) saturate(200%);
  -webkit-backdrop-filter: blur(28px) saturate(200%);
  border: 1px solid var(--borderStrong);
}
.noScroll::-webkit-scrollbar { display: none; }
.noScroll { -ms-overflow-style: none; scrollbar-width: none; }

/* Layout */
#app { display: flex; flex-direction: column; height: 100vh; }
.main { flex: 1; overflow-y: auto; padding-bottom: 90px; position: relative; }

/* Top header (mobile) */
.topHeader{ position: sticky; top: 0; z-index: 40; height: 52px; display: flex; align-items: center; justify-content: space-between; padding: 0 10px; background: rgba(8,9,11,0.82); backdrop-filter: blur(20px); border-bottom: 1px solid var(--border); }
.brand { font-weight: 800; letter-spacing: -0.5px; font-size: 19px; color: #fff; }

/* Desktop sidebar */
.sidebarDesk { display: none; position: sticky; top: 12px; height: calc(100vh - 24px); width: 260px; flex-shrink: 0; margin-top: 4px; }
@media (min-width: 1024px){
  .sidebarDesk { display: block; }
  .main { padding-left: 280px; }
  #app { flex-direction: row; }
  .topHeader { display: none; }
}

/* Bottom dock (mobile) */
.dock { position: fixed; left: 5%; right: 5%; bottom: max(0.75rem, env(safe-area-inset-bottom)); z-index: 50; display: flex; justify-content: center; pointer-events: none; }
.dockCard { width: 100%; max-width: 420px; pointer-events: auto; display: flex; flex-direction: column; gap: 8px; }
.dockBar{ height: 56px; border-radius: 999px; padding: 4px 10px; display: flex; align-items: center; gap: 10px; overflow: hidden; position: relative; }
.dockArt{ width: 44px; height: 44px; border-radius: 12px; background: #111; border: 1px solid rgba(255,255,255,0.25); flex-shrink: 0; overflow: hidden; position: relative; }
.dockArt img { width: 100%; height: 100%; object-fit: cover; display: block; }
.dockArtPlaceholder{ width: 100%; height: 100%; display: grid; place-items: center; font-weight: 800; color: #fff; font-size: 15px; }
.dockInfo{ flex: 1; min-width: 0; padding-right: 8px; }
.dockTitle{ font-weight: 700; font-size: 15px; line-height: 1.15; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dockArtist{ font-size: 12.5px; color: var(--textSoft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
.dockCtrl{ display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.iconBtn{ width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; color: #fff; background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.18); }
.iconBtn svg { width: 20px; height: 20px; fill: none; stroke: #fff; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.iconBtn:active { transform: scale(0.92); }

/* Now playing full overlay */
#playerOverlay{ position: fixed; inset: 0; z-index: 60; display: none; flex-direction: column; background: var(--bg); }
.playerHeader{ height: 56px; display: flex; align-items: center; justify-content: space-between; padding: 0 16px; border-bottom: 1px solid var(--border); }
.playerClose{ width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; color: #fff; }
.playerArtWrap{ flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; }
.playerArt{ width: 290px; height: 290px; border-radius: 40px; border: 1px solid var(--border); box-shadow: 0 24px 60px rgba(0,0,0,0.5); overflow: hidden; background: #000; }
.playerArt img{ width: 100%; height: 100%; object-fit: cover; display: block; }
.playerArtPlaceholder{ width: 100%; height: 100%; display: grid; place-items: center; font-weight: 800; color: #fff; font-size: 26px; }
.playerMeta{ padding: 0 24px 10px; text-align: center; }
.playerTitle{ font-weight: 800; font-size: 24px; line-height: 1.15; color: #fff; margin: 0 0 4px; }
.playerSub{ font-size: 15px; color: var(--textSoft); margin: 0 0 12px; }
.progressWrap{ padding: 0 24px; margin-bottom: 14px; }
.range{ width: 100%; accent-color: var(--primary); cursor: pointer; }
.timeRow{ display: flex; justify-content: space-between; font-size: 11px; color: var(--muted); margin-bottom: 6px; }
.playerActions{ display: flex; justify-content: center; gap: 14px; padding: 0 24px 24px; }
.actionBtn{ width: 56px; height: 56px; border-radius: 50%; display: grid; place-items: center; color: #fff; background: rgba(255,255,255,0.10); border: 1px solid rgba(255,255,255,0.14); }
.actionBtn svg{ width: 26px; height: 26px; }
.actionBtn:active{ transform: scale(0.9); }
.actionBtn.primary{ background: #fff; color: #000; border-color: #fff; box-shadow: 0 10px 30px rgba(255,255,255,0.25); }
.actionBtn.primary svg{ stroke: #000; }
.lyricsBox{ flex: 1; overflow-y: auto; padding: 0 24px 20px; text-align: center; font-size: 17px; line-height: 1.7; color: var(--textSoft); }
.lyricsBox .line{ margin: 10px 0; opacity: 0.45; transition: opacity 0.2s, color 0.2s; }
.lyricsBox .line.active{ opacity: 1; color: #fff; font-weight: 700; text-shadow: 0 0 16px rgba(99,102,241,0.45); }
.empty{ padding: 40px 16px; text-align: center; color: var(--textSoft); }

/* Sections */
.section{ padding: 16px 16px 8px; }
.sectionTitle{ display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.sectionTitle h2{ font-size: 19px; font-weight: 800; letter-spacing: -0.4px; color: #fff; margin: 0; }
.seeAll{ font-size: 12.5px; font-weight: 700; color: var(--primary); padding: 6px 10px; border-radius: 10px; border: 1px solid var(--primarySoft); background: var(--primarySoft); }

/* Chip row */
.chipRow{ display: flex; gap: 8px; overflow-x: auto; padding-bottom: 4px; margin-bottom: 12px; scrollbar-width: none; }
.chipRow::-webkit-scrollbar { display: none; }
.chip{ padding: 7px 14px; border-radius: 999px; font-size: 12.5px; font-weight: 700; border: 1px solid rgba(255,255,255,0.16); color: var(--textSoft); background: rgba(0,0,0,0.25); white-space: nowrap; flex-shrink: 0; transition: all 0.2s; }
.chip.active{ background: var(--primary); color: #fff; border-color: var(--primary); }
.chip:not(.active):hover{ border-color: rgba(255,255,255,0.35); color: #fff; }

/* Shelf */
.shelf{ display: flex; gap: 10px; overflow-x: auto; padding-bottom: 8px; scrollbar-width: none; }
.shelf::-webkit-scrollbar { display: none; }
.shelfCard{ width: 156px; height: 210px; border-radius: 24px; overflow: hidden; position: relative; background: #101218; border: 1px solid var(--border); flex-shrink: 0; }
.shelfImg{ width: 100%; height: 100%; object-fit: cover; display: block; }
.shelfGrad{ position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,0), rgba(0,0,0,0.75) 60%, #000); }
.shelfTitle{ position: absolute; left: 10px; right: 10px; bottom: 10px; font-weight: 800; font-size: 14px; color: #fff; line-height: 1.25; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; text-shadow: 0 2px 8px rgba(0,0,0,0.6); }
.shelfSub{ position: absolute; left: 10px; right: 10px; bottom: 46px; font-size: 11.5px; color: rgba(255,255,255,0.7); display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
.shelfPlay{ position: absolute; right: 10px; bottom: 10px; width: 34px; height: 34px; border-radius: 50%; background: #fff; color: #000; display: grid; place-items: center; opacity: 0; transform: translateY(6px); transition: all 0.25s cubic-bezier(0.2,0,0,1); box-shadow: 0 6px 16px rgba(0,0,0,0.35); }
.shelfCard:hover .shelfPlay{ opacity: 1; transform: translateY(0); }
.shelfPlay svg{ width: 18px; height: 18px; fill: #000; }

/* List row */
.listRow{ display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-radius: 18px; border: 1px solid transparent; transition: all 0.2s; }
.listRow:hover{ background: rgba(255,255,255,0.04); border-color: var(--border); }
.listThumb{ width: 52px; height: 52px; border-radius: 14px; background: #111; border: 1px solid rgba(255,255,255,0.16); flex-shrink: 0; overflow: hidden; }
.listThumb img{ width: 100%; height: 100%; object-fit: cover; display: block; }
.listThumbPlaceholder{ width: 100%; height: 100%; display: grid; place-items: center; font-weight: 800; color: #fff; font-size: 13px; }
.listInfo{ flex: 1; min-width: 0; }
.listTitle{ font-weight: 700; font-size: 14.5px; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.2; }
.listSub{ font-size: 12.5px; color: var(--textSoft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
.listBtn{ width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; color: #fff; background: rgba(255,255,255,0.10); flex-shrink: 0; }
.listBtn svg{ width: 18px; height: 18px; fill: #fff; }
.listBtn.primary{ background: #fff; color: #000; }
.listBtn.primary svg{ fill: #000; }

/* Search */
.searchWrap{ padding: 12px 16px 4px; }
.searchBar{ position: relative; }
.searchInput{ width: 100%; padding: 12px 14px 12px 44px; border-radius: 14px; border: 1px solid var(--border); background: rgba(255,255,255,0.05); color: #fff; font-size: 16px; font-weight: 600; outline: none; }
.searchInput::placeholder{ color: var(--muted); }
.searchIcon{ position: absolute; left: 14px; top: 50%; transform: translateY(-50%); width: 20px; height: 20px; fill: none; stroke: var(--textSoft); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.suggestions{ margin-top: 8px; border-radius: 16px; border: 1px solid var(--border); background: var(--surface); overflow: hidden; display: none; }
.suggItem{ display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid rgba(255,255,255,0.04); cursor: pointer; }
.suggItem:last-child{ border-bottom: none; }
.suggThumb{ width: 40px; height: 40px; border-radius: 10px; background: #111; flex-shrink: 0; overflow: hidden; }
.suggThumb img{ width: 100%; height: 100%; object-fit: cover; display: block; }
.suggThumbPlaceholder{ width: 100%; height: 100%; display: grid; place-items: center; font-weight: 800; color: #fff; font-size: 12px; }
.suggText{ flex: 1; min-width: 0; }
.suggTitle{ font-weight: 700; font-size: 14px; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.suggSub{ font-size: 12px; color: var(--textSoft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
.emptySugg{ padding: 14px 16px; font-size: 13px; color: var(--muted); text-align: center; }

/* Toast */
#toast{ position: fixed; left: 50%; bottom: 92px; transform: translateX(-50%); z-index: 70; padding: 10px 16px; border-radius: 12px; background: rgba(15,17,23,0.92); color: #fff; font-size: 13px; font-weight: 600; border: 1px solid var(--border); backdrop-filter: blur(12px); opacity: 0; pointer-events: none; transition: opacity 0.2s, transform 0.2s; }
#toast.show{ opacity: 1; transform: translateX(-50%) translateY(-4px); }

/* Loader */
.loader{ position: fixed; inset: 0; z-index: 100; display: none; flex-direction: column; align-items: center; justify-content: center; background: rgba(8,9,11,0.85); backdrop-filter: blur(8px); }
.spinner{ width: 40px; height: 40px; border: 3px solid rgba(255,255,255,0.12); border-top-color: var(--primary); border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
<div id="app">
  <header class="topHeader">
    <div class="brand">MUSIX</div>
    <button class="iconBtn" onclick="app.openSearch()"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21 -4.3-4.3"/></svg></button>
  </header>

  <aside class="sidebarDesk glass">
    <div style="padding: 16px; display: flex; align-items: center; gap: 10px;">
      <div style="width:36px;height:36px;border-radius:10px;background:var(--primary);display:grid;place-items:center;font-weight:800;color:#fff;">M</div>
      <div class="brand" style="font-size:17px;">MUSIX</div>
    </div>
    <nav style="padding: 0 14px; display: flex; flex-direction: column; gap: 6px;">
      <button class="deskItem active" onclick="app.route('home')" style="width:100%;padding:10px 12px;border-radius:14px;text-align:left;display:flex;align-items:center;gap:10px;color:#fff;font-weight:700;background:var(--primary);"><svg width="20" height="20" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M5 19l7-6 7 6"/><path d="M12 2v20"/><path d="M3 10h18v10H3z"/></svg><span>Home</span></button>
      <button class="deskItem" onclick="app.route('search')" style="width:100%;padding:10px 12px;border-radius:14px;text-align:left;display:flex;align-items:center;gap:10px;color:var(--textSoft);"><svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21 -4.3-4.3"/></svg><span>Search</span></button>
      <button class="deskItem" onclick="app.route('explore')" style="width:100%;padding:10px 12px;border-radius:14px;text-align:left;display:flex;align-items:center;gap:10px;color:var(--textSoft);"><svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M7.8 16.2l1.8-5.4a2 2 0 0 1 1.3-1.3l5.4-1.8"/><path d="M12 2v20"/><path d="M3 10h18v10H3z"/></svg><span>Explore</span></button>
    </nav>
  </aside>

  <div class="main">
    <div id="viewHome" class="view section" style="display:none;"></div>
    <div id="viewSearch" class="view section" style="display:none;"></div>
    <div id="viewExplore" class="view section" style="display:none;"></div>
    <div id="viewDetail" class="view section" style="display:none;"></div>
  </div>

  <div class="dock">
    <div class="dockCard glassStrong">
      <div class="dockBar" onclick="app.openPlayer()">
        <div class="dockArt"><div class="dockArtPlaceholder">♪</div></div>
        <div class="dockInfo">
          <div class="dockTitle" id="dockTitle">Tidak diputar</div>
          <div class="dockArtist" id="dockArtist">—</div>
        </div>
        <div class="dockCtrl">
          <button class="iconBtn" id="dockPlay" onclick="app.togglePlay()" style="width:34px;height:34px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg></button>
          <button class="iconBtn" onclick="app.nextTrack()" style="width:32px;height:32;"><svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M21 4v16"/><path d="M6 20V4l12 8"/></svg></button>
        </div>
      </div>
    </div>
  </div>

  <div id="playerOverlay">
    <div class="playerHeader">
      <button class="playerClose" onclick="app.closePlayer()"><svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg></button>
      <div style="font-weight:800;font-size:15px;color:#fff;">Sekarang diputar</div>
      <div style="width:28px;"></div>
    </div>
    <div class="playerArtWrap"><div class="playerArt"><div class="playerArtPlaceholder">♪</div></div></div>
    <div class="playerMeta"><div class="playerTitle" id="pTitle">—</div><div class="playerSub" id="pArtist">—</div></div>
    <div class="progressWrap"><div class="timeRow"><span id="pTimeCur">0:00</span><span id="pTimeDur">0:00</span></div><input type="range" class="range" id="pRange" min="0" max="100" value="0"/></div>
    <div class="playerActions">
      <button class="actionBtn" onclick="app.prevTrack()"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4V2l-7 7 7 7v-2"/><path d="M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9z"/></svg></button>
      <button class="actionBtn primary" id="pPlayBtn" onclick="app.togglePlay()"><svg width="26" height="26" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg></button>
      <button class="actionBtn" onclick="app.nextTrack()"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 20V4l7 7-7 7z"/><path d="M3 12a9 9 0 1 1 9-9 9 9 0 0 1-9 9z"/></svg></button>
    </div>
    <div class="lyricsBox" id="pLyrics">Buka lirik dari detail lagu.</div>
  </div>

  <div id="toast"></div>
  <div class="loader" id="loader"><div class="spinner"></div></div>
</div>

<script>
const API = '/api';
var audio = new Audio();
audio.preload = 'metadata';
var state = { current: null, queue: [], playing: false, duration: 0, view: 'home', token: '' };

function $ (sel){ return document.querySelector(sel); }
function $$ (sel){ return Array.from(document.querySelectorAll(sel)); }

function getCookie(name){
  var v = document.cookie.match('(?:^|; )' + name.replace(/([\.$?*|{}\(\)\[\]\\\/\+^])/g, '\\$1') + '=([^;]*)');
  return v ? decodeURIComponent(v[1]) : '';
}
function setCookie(name, value, days){
  var d = new Date();
  d.setTime(d.getTime() + days * 86400000);
  document.cookie = name + '=' + encodeURIComponent(value) + '; expires=' + d.toUTCString() + '; path=/; SameSite=Lax';
}

function showToast(msg){
  var t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(function(){ t.classList.remove('show'); }, 2200);
}

function setLoading(show){
  $('#loader').style.display = show ? 'flex' : 'none';
}

async function api(path, opts){
  opts = opts || {};
  var headers = opts.headers || {};
  headers['x-visit-token'] = state.token;
  headers['Accept'] = 'application/json';
  if (opts.body && !(opts.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  var res = await fetch(API + path, { headers: headers, method: opts.method || 'GET', body: opts.body });
  if (res.status === 403) {
    // token expired, refresh
    await ensureToken();
    headers['x-visit-token'] = state.token;
    res = await fetch(API + path, { headers: headers, method: opts.method || 'GET', body: opts.body });
  }
  if (!res.ok) throw new Error('API ' + res.status);
  return res.json();
}

async function ensureToken(){
  var t = getCookie('vt');
  if (t) { state.token = t; return t; }
  var data = await fetch(API + '/token', { headers: { Accept: 'application/json' } }).then(function(r){ return r.json(); });
  if (data && data.token) {
    state.token = data.token;
    setCookie('vt', data.token, 30);
  }
  return state.token;
}

var app = {
  init: function(){
    ensureToken().then(function(){
      app.route('home');
    });
    $('#dockPlay').addEventListener('click', function(e){ e.stopPropagation(); app.togglePlay(); });
    $('#pRange').addEventListener('input', function(){
      var v = Number(this.value);
      if (state.duration) audio.currentTime = (v / 100) * state.duration;
    });
    audio.addEventListener('timeupdate', function(){
      if (!state.duration) return;
      var pct = (audio.currentTime / state.duration) * 100;
      $('#pRange').value = pct;
      $('#pTimeCur').textContent = app.fmt(audio.currentTime);
    });
    audio.addEventListener('loadedmetadata', function(){
      state.duration = audio.duration;
      $('#pTimeDur').textContent = app.fmt(state.duration);
      $('#pRange').max = 100;
    });
    audio.addEventListener('error', function(){
      showToast('Stream audio tidak dapat dimuat (sumber eksternal terbatas).');
    });
    audio.addEventListener('ended', function(){ app.nextTrack(); });
    window.addEventListener('popstate', function(){
      var hash = location.hash.replace('#/', '') || 'home';
      app.route(hash);
    });
    if (!location.hash) location.hash = '#/home';
    else app.route(location.hash.replace('#/', ''));
  },
  fmt: function(s){
    if (!s && s !== 0) return '0:00';
    s = Math.max(0, Math.floor(s));
    var m = Math.floor(s / 60), sec = s % 60;
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  },
  route: function(name){
    state.view = name;
    location.hash = '#/' + name;
    $$('.view').forEach(function(v){ v.style.display = 'none'; });
    $$('.deskItem').forEach(function(b){ b.style.background = ''; b.style.color = 'var(--textSoft)'; });
    if (name === 'home') { $('#viewHome').style.display = 'block'; app.loadHome(); }
    else if (name === 'search') { $('#viewSearch').style.display = 'block'; app.loadSearch(); app.openSearchInput(); }
    else if (name === 'explore') { $('#viewExplore').style.display = 'block'; app.loadExplore(); }
    if (state.current) app.syncDock();
  },
  openSearch: function(){ app.route('search'); },
  openSearchInput: function(){
    var inp = $('#searchInput');
    if (inp) setTimeout(function(){ inp.focus(); }, 50);
  },
  loadHome: function(){
    setLoading(true);
    api('/home').then(function(data){
      setLoading(false);
      app.renderHome(data);
    }).catch(function(e){ setLoading(false); showToast('Gagal memuat beranda'); console.error(e); });
  },
  renderHome: function(data){
    var cont = $('#viewHome');
    cont.innerHTML = '';
    // banner
    if (data.banner) {
      var band = document.createElement('div');
      band.style.cssText = 'height:200px;border-radius:30px;overflow:hidden;position:relative;margin-bottom:16px;background:#0f1117;border:1px solid var(--border);';
      var img = document.createElement('img');
      img.src = data.banner; img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;opacity:0.55;filter:blur(24px);';
      cont.appendChild(band); band.appendChild(img);
    }
    if (!data.sections || data.sections.length === 0) { cont.innerHTML += '<div class="empty">Tidak ada konten.</div>'; return; }
    data.sections.forEach(function(sec){
      var h = document.createElement('div');
      h.className = 'sectionTitle';
      h.innerHTML = '<h2>' + app.esc(sec.title) + '</h2>' + (sec.seeAllBrowseId ? '<div class="seeAll" onclick="app.openList(\'' + app.escAttr(sec.seeAllBrowseId) + '\')">Lihat semua</div>' : '');
      cont.appendChild(h);
      var row = document.createElement('div');
      row.className = 'shelf';
      sec.items.forEach(function(it){
        var card = document.createElement('div');
        card.className = 'shelfCard';
        card.onclick = function(){ if (it.videoId) app.play(it.videoId, it.title, it.artist, it.banner); else if (it.browseId) app.openList(it.browseId); };
        var bg = it.banner ? ('url(\'' + it.banner + '\')') : 'none';
        card.innerHTML = '<img class="shelfImg" src="' + (it.banner || '') + '" onerror="this.style.display=\'none\';this.parentElement.style.background=\'#101218\';" alt=""/><div class="shelfGrad"></div><div class="shelfTitle">' + app.esc(it.title) + '</div><div class="shelfSub">' + app.esc(it.subtitle || '') + '</div><div class="shelfPlay" onclick="event.stopPropagation(); app.play(\'' + app.escAttr(it.videoId || '') + '\',\'' + app.escAttr(it.title || '') + '\',\'' + app.escAttr((it.artist && it.artist[0] && it.artist[0].name) || '') + '\',\'' + app.escAttr(it.banner || '') + '\')"><svg width="18" height="18" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg></div>';
        row.appendChild(card);
      });
      cont.appendChild(row);
    });
  },
  loadSearch: function(){
    var cont = $('#viewSearch');
    cont.innerHTML = '<div class="searchWrap"><div class="searchBar"><svg class="searchIcon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21 -4.3-4.3"/></svg><input type="text" id="searchInput" placeholder="Cari lagu, artis, album…" autocapitalize="words"/></div><div class="suggestions" id="suggList"><div class="emptySugg">Ketik untuk mencari</div></div></div><div id="searchResults" style="padding:0 16px;"></div>';
    var inp = $('#searchInput');
    var list = $('#suggList');
    var results = $('#searchResults');
    var timer = null;
    inp.addEventListener('input', function(){
      clearTimeout(timer);
      var q = inp.value.trim();
      list.style.display = q ? 'block' : 'none';
      if (!q) { list.innerHTML = '<div class="emptySugg">Ketik untuk mencari</div>'; results.innerHTML = ''; return; }
      timer = setTimeout(function(){
        app.searchSuggest(q);
      }, 250);
    });
    inp.addEventListener('keydown', function(e){ if (e.key === 'Enter') { e.preventDefault(); app.doSearch(inp.value.trim()); } });
  },
  searchSuggest: function(q){
    api('/suggest?q=' + encodeURIComponent(q)).then(function(data){
      var list = $('#suggList');
      if (!data.suggestions && !data.entities) { list.innerHTML = '<div class="emptySugg">Tidak ada saran</div>'; return; }
      var html = '';
      if (data.suggestions) {
        data.suggestions.slice(0, 6).forEach(function(s){
          html += '<div class="suggItem" onclick="app.doSearch(\'' + app.escAttr(s) + '\');"><div class="suggThumbPlaceholder">?</div><div class="suggText"><div class="suggTitle">' + app.esc(s) + '</div><div class="suggSub">Cari "' + app.esc(s) + '"</div></div></div>';
        });
      }
      if (data.entities) {
        data.entities.slice(0, 4).forEach(function(e){
          html += '<div class="suggItem" onclick="app.pickEntity(' + JSON.stringify(e).replace(/'/g, "\\'") + ');"><div class="suggThumb"><img src="' + (e.banner || '') + '" onerror="this.style.display=\'none\';this.parentElement.style.background=\'#111\';this.parentElement.innerHTML=\'♪\';" alt=""/></div><div class="suggText"><div class="suggTitle">' + app.esc(e.title || e.name) + '</div><div class="suggSub">' + app.esc(e.subtitle || (e.artist ? e.artist.map(function(a){ return a.name; }).join(', ') : '')) + '</div></div></div>';
        });
      }
      list.innerHTML = html || '<div class="emptySugg">Tidak ada saran</div>';
    }).catch(function(){ $('#suggList').innerHTML = '<div class="emptySugg">Gagal memuat saran</div>'; });
  },
  doSearch: function(q){
    if (!q) return;
    $('#suggList').style.display = 'none';
    setLoading(true);
    api('/search?q=' + encodeURIComponent(q) + '&filter=all').then(function(data){
      setLoading(false);
      app.renderSearch(data, q);
    }).catch(function(e){ setLoading(false); showToast('Gagal mencari'); });
  },
  renderSearch: function(data, q){
    var cont = $('#searchResults');
    cont.innerHTML = '<div class="sectionTitle"><h2>Hasil untuk "' + app.esc(q) + '"</h2></div>';
    if (data.topResult) {
      var tr = document.createElement('div');
      tr.className = 'listRow';
      tr.onclick = function(){ if (data.topResult.videoId) app.play(data.topResult.videoId, data.topResult.title, data.topResult.subtitle, data.topResult.banner); else if (data.topResult.browseId) app.openList(data.topResult.browseId); };
      tr.innerHTML = '<div class="listThumb"><img src="' + (data.topResult.banner || '') + '" onerror="this.style.display=\'none\';this.parentElement.style.background=\'#111\';this.parentElement.innerHTML=\'♪\';" alt=""/><div class="listThumbPlaceholder">♪</div></div><div class="listInfo"><div class="listTitle">' + app.esc(data.topResult.title) + '</div><div class="listSub">' + app.esc(data.topResult.subtitle || '') + '</div></div><div class="listBtn primary"><svg width="18" height="18" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg></div>';
      cont.appendChild(tr);
    }
    if (data.shelves) {
      data.shelves.forEach(function(sh){
        var h = document.createElement('div');
        h.className = 'sectionTitle'; h.innerHTML = '<h2>' + app.esc(sh.category) + '</h2>';
        cont.appendChild(h);
        var row = document.createElement('div'); row.className = 'shelf';
        sh.items.forEach(function(it){
          var card = document.createElement('div');
          card.className = 'shelfCard';
          card.onclick = function(){ if (it.videoId) app.play(it.videoId, it.title, it.artist, it.banner); else if (it.browseId) app.openList(it.browseId); };
          card.innerHTML = '<img class="shelfImg" src="' + (it.banner || '') + '" onerror="this.style.display=\'none\';this.parentElement.style.background=\'#101218\';" alt=""/><div class="shelfGrad"></div><div class="shelfTitle">' + app.esc(it.title) + '</div><div class="shelfSub">' + app.esc(it.subtitle || '') + '</div><div class="shelfPlay" onclick="event.stopPropagation(); app.play(\'' + app.escAttr(it.videoId || '') + '\',\'' + app.escAttr(it.title || '') + '\',\'' + app.escAttr((it.artist && it.artist[0] && it.artist[0].name) || '') + '\',\'' + app.escAttr(it.banner || '') + '\')"><svg width="18" height="18" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg></div>';
          row.appendChild(card);
        });
        cont.appendChild(row);
      });
    } else if (data.items) {
      data.items.forEach(function(it){
        var row = document.createElement('div');
        row.className = 'listRow';
        row.onclick = function(){ if (it.videoId) app.play(it.videoId, it.title, it.artist, it.banner); else if (it.browseId) app.openList(it.browseId); };
        row.innerHTML = '<div class="listThumb"><img src="' + (it.banner || '') + '" onerror="this.style.display=\'none\';this.parentElement.style.background=\'#111\';this.parentElement.innerHTML=\'♪\';" alt=""/><div class="listThumbPlaceholder">♪</div></div><div class="listInfo"><div class="listTitle">' + app.esc(it.title) + '</div><div class="listSub">' + app.esc((it.artist && it.artist.map(function(a){ return a.name; }).join(', ')) || it.subtitle || '') + '</div></div><div class="listBtn" onclick="event.stopPropagation(); app.play(\'' + app.escAttr(it.videoId || '') + '\',\'' + app.escAttr(it.title || '') + '\',\'' + app.escAttr((it.artist && it.artist[0] && it.artist[0].name) || '') + '\',\'' + app.escAttr(it.banner || '') + '\')"><svg width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg></div>';
        cont.appendChild(row);
      });
    }
    if (cont.children.length <= 1) cont.innerHTML += '<div class="empty">Tidak ada hasil.</div>';
  },
  pickEntity: function(e){
    $('#suggList').style.display = 'none';
    if (e.videoId) app.play(e.videoId, e.title, e.artist && e.artist[0] ? e.artist[0].name : '', e.banner);
    else if (e.browseId) app.openList(e.browseId);
  },
  loadExplore: function(){
    setLoading(true);
    api('/explore').then(function(data){
      setLoading(false);
      app.renderHome(data); // explore uses same shelf layout
      $('#viewExplore').querySelectorAll('.sectionTitle h2').forEach(function(h, i){
        if (data.sections[i]) h.textContent = data.sections[i].title;
      });
    }).catch(function(e){ setLoading(false); showToast('Gagal memuat explore'); });
  },
  openList: function(browseId){
    setLoading(true);
    api('/list?id=' + encodeURIComponent(browseId)).then(function(data){
      setLoading(false);
      app.renderDetail(data);
      app.route('detail');
    }).catch(function(e){ setLoading(false); showToast('Gagal memuat daftar'); });
  },
  renderDetail: function(data){
    var cont = $('#viewDetail');
    var html = '';
    if (data.banner) {
      html += '<div style="height:260px;border-radius:34px;overflow:hidden;position:relative;margin-bottom:16px;background:#0f1117;border:1px solid var(--border);"><img src="' + data.banner + '" style="width:100%;height:100%;object-fit:cover;display:block;opacity:0.5;filter:blur(28px);"/><div style="position:absolute;inset:0;background:linear-gradient(to bottom, rgba(0,0,0,0.35), rgba(0,0,0,0.85) 70%);"></div><div style="position:absolute;left:20px;bottom:20px;right:20px;"><div style="font-weight:900;font-size:26px;color:#fff;line-height:1.15;text-shadow:0 2px 10px rgba(0,0,0,0.6);">' + app.esc(data.title || 'Daftar Putar') + '</div><div style="color:rgba(255,255,255,0.8);margin-top:6px;text-shadow:0 1px 6px rgba(0,0,0,0.6);">' + app.esc(data.subtitle || '') + '</div></div></div>';
    } else {
      html += '<div style="margin-bottom:16px;"><div style="font-weight:900;font-size:26px;color:#fff;">' + app.esc(data.title || 'Daftar Putar') + '</div><div style="color:rgba(255,255,255,0.8);margin-top:6px;">' + app.esc(data.subtitle || '') + '</div></div>';
    }
    html += '<div class="chip" onclick="app.shuffleList(\'' + app.escAttr(data.browseId) + '\')">Putar acak</div>';
    html += '<div class="chip" style="border-color:rgba(255,255,255,0.3);" onclick="app.playList(\'' + app.escAttr(data.browseId) + '\')">Putar semua</div>';
    html += '<div class="sectionTitle"><h2>Lagu (' + data.totalTracks + ')</h2></div>';
    if (!data.tracks || data.tracks.length === 0) html += '<div class="empty">Kosong.</div>';
    data.tracks.forEach(function(it, i){
      html += '<div class="listRow" onclick="app.play(\'' + app.escAttr(it.videoId || '') + '\',\'' + app.escAttr(it.title || '') + '\',\'' + app.escAttr((it.artist && it.artist[0] && it.artist[0].name) || '') + '\',\'' + app.escAttr(it.banner || '') + '\')"><div class="listThumb" style="justify-content:center;"><div class="listThumbPlaceholder" style="font-size:13px;">' + (i + 1) + '</div></div><div class="listInfo"><div class="listTitle">' + app.esc(it.title) + '</div><div class="listSub">' + app.esc((it.artist && it.artist.map(function(a){ return a.name; }).join(', ')) || it.subtitle || '') + '</div></div><div class="listBtn" onclick="event.stopPropagation(); app.play(\'' + app.escAttr(it.videoId || '') + '\',\'' + app.escAttr(it.title || '') + '\',\'' + app.escAttr((it.artist && it.artist[0] && it.artist[0].name) || '') + '\',\'' + app.escAttr(it.banner || '') + '\')"><svg width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg></div></div>';
    });
    cont.innerHTML = html;
  },
  shuffleList: function(browseId){
    showToast('Putar acak segera hadir');
  },
  playList: function(browseId){
    showToast('Antrean segera hadir');
  },
  play: function(videoId, title, artist, banner){
    if (!videoId) { showToast('Tidak bisa memutar'); return; }
    setLoading(true);
    api('/play?v=' + encodeURIComponent(videoId) + '&format=mp3').then(function(data){
      setLoading(false);
      if (!data.streamUrl) { showToast('Stream tidak tersedia'); return; }
      state.current = { videoId: videoId, title: title || data.title, artist: artist || data.artist, banner: banner || data.banner, duration: data.duration };
      state.queue = data.queue || [];
      audio.src = API + '/stream?v=' + encodeURIComponent(videoId);
      audio.play().catch(function(){});
      state.playing = true;
      app.updatePlayBtn();
      app.syncDock();
      app.openPlayer();
      showToast('Memutar: ' + state.current.title);
    }).catch(function(e){ setLoading(false); showToast('Gagal memutar'); console.error(e); });
  },
  playById: function(videoId){
    app.play(videoId, null, null, null);
  },
  nextTrack: function(){
    if (!state.queue || state.queue.length === 0) return;
    var idx = state.queue.findIndex(function(t){ return t.videoId === state.current.videoId; });
    var next = state.queue[(idx + 1) % state.queue.length];
    app.play(next.videoId, next.title, next.artist, next.banner);
  },
  prevTrack: function(){
    if (!state.queue || state.queue.length === 0) return;
    var idx = state.queue.findIndex(function(t){ return t.videoId === state.current.videoId; });
    var prev = state.queue[(idx - 1 + state.queue.length) % state.queue.length];
    app.play(prev.videoId, prev.title, prev.artist, prev.banner);
  },
  togglePlay: function(){
    if (!state.current) return;
    if (audio.paused) { audio.play(); state.playing = true; }
    else { audio.pause(); state.playing = false; }
    app.updatePlayBtn();
  },
  updatePlayBtn: function(){
    var pb = $('#pPlayBtn'), db = $('#dockPlay');
    var svg = state.playing ? '<svg width="26" height="26" viewBox="0 0 24 24" fill="#000"><path d="M6 19h4V5H6z"/><path d="M14 19h4V5h-4z"/></svg>' : '<svg width="26" height="26" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg>';
    pb.innerHTML = svg;
    var dsvg = state.playing ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="#000"><path d="M6 19h4V5H6z"/><path d="M14 19h4V5h-4z"/></svg>' : '<svg width="16" height="16" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg>';
    db.innerHTML = dsvg;
  },
  syncDock: function(){
    if (!state.current) {
      $('#dockTitle').textContent = 'Tidak diputar';
      $('#dockArtist').textContent = '—';
      $('#dockPlay').innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg>';
      return;
    }
    $('#dockTitle').textContent = state.current.title;
    $('#dockArtist').textContent = state.current.artist || '—';
    $('#dockPlay').innerHTML = state.playing ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="#000"><path d="M6 19h4V5H6z"/><path d="M14 19h4V5h-4z"/></svg>' : '<svg width="16" height="16" viewBox="0 0 24 24" fill="#000"><path d="M8 5v14l11-7z"/></svg>';
  },
  openPlayer: function(){
    if (!state.current) return;
    var ov = $('#playerOverlay');
    ov.style.display = 'flex';
    $('#pTitle').textContent = state.current.title;
    $('#pArtist').textContent = state.current.artist || '—';
    app.updatePlayBtn();
  },
  closePlayer: function(){
    $('#playerOverlay').style.display = 'none';
  },
  esc: function(s){
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  },
  escAttr: function(s){
    if (s == null) return '';
    return String(s).replace(/'/g, '\\\'').replace(/"/g, '&quot;');
  }
};

app.init();
</script>
</body>
</html>`;

/* ---------------------------- WORKER HANDLER ---------------------------- */

async function handleRequest(request) {
  cleanupMaps();
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, '') || '/';
  const ip = getIP(request);
  const ua = request.headers.get('user-agent') || '';

  // Block obvious non-browser clients on page load too
  if (isBadUA(ua) && path === '/') {
    return json(403, { status: false, error: 'client tidak diizinkan' });
  }

  // Security headers for all responses
  function withSecHeaders(resp) {
    const h = new Headers(resp.headers);
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('X-Frame-Options', 'DENY');
    h.set('Referrer-Policy', 'no-referrer');
    h.set('Content-Security-Policy', "default-src 'self'; img-src * data: blob:; media-src * blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src *;");
    return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
  }

  // --- Serve frontend ---
  if (path === '/') {
    if (request.method !== 'GET') return json(405, { status: false, error: 'method not allowed' });
    const token = genToken();
    TOKENS.set(token, now() + TOKEN_TTL);
    const htmlResp = new Response(PAGE, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'vt=' + token + '; Path=/; Max-Age=' + Math.floor(TOKEN_TTL / 1000) + '; SameSite=Lax; HttpOnly',
      },
    });
    return withSecHeaders(htmlResp);
  }

  // --- API routes ---
  if (path.startsWith('/api/')) {
    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'x-visit-token, content-type',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Max-Age': '86400',
      } });
    }

    const token = request.headers.get('x-visit-token');
    const tokenValid = token && TOKENS.has(token) && TOKENS.get(token) > now();

    if (path === '/api/token') {
      if (!rateLimit(ip, 20, 60000)) return json(429, { status: false, error: 'terlalu banyak permintaan' });
      if (isBadUA(ua)) return json(403, { status: false, error: 'user-agent tidak valid' });
      const t = genToken();
      TOKENS.set(t, now() + TOKEN_TTL);
      return json(200, { status: true, token: t });
    }

    // All other API require valid token
    if (!tokenValid) return json(403, { status: false, error: 'token kunjungan tidak valid atau kadaluarsa' });

    // Rate limits
    const isPlay = path === '/api/play' || path === '/api/stream';
    if (!rateLimit(ip, isPlay ? 15 : 60, 60000)) return json(429, { status: false, error: 'terlalu banyak permintaan, coba lagi nanti' });

    try {
      if (path === '/api/home') return json(200, await ytmusic.getHome());
      if (path === '/api/explore') return json(200, await ytmusic.getExplore());
      if (path === '/api/charts') return json(200, await ytmusic.getCharts());
      if (path === '/api/moods') return json(200, await ytmusic.getMoods());

      if (path === '/api/suggest') {
        const q = url.searchParams.get('q') || 'tulus';
        return json(200, await ytmusic.getSearchSuggestions(q));
      }

      if (path === '/api/search') {
        const q = url.searchParams.get('q') || 'tulus';
        const f = url.searchParams.get('filter') || 'all';
        return json(200, await ytmusic.searchMusic(q, f));
      }

      if (path === '/api/play') {
        const v = url.searchParams.get('v') || 'fJ9rUzIMcZQ';
        const fmt = url.searchParams.get('format') || 'mp3';
        return json(200, await ytmusic.playTrack(v, fmt));
      }

      if (path === '/api/lyrics') {
        const v = url.searchParams.get('v');
        if (!v) return json(400, { status: false, error: 'v diperlukan' });
        return json(200, await ytmusic.getLyrics(v));
      }

      if (path === '/api/list') {
        const id = url.searchParams.get('id');
        if (!id) return json(400, { status: false, error: 'id diperlukan' });
        return json(200, await ytmusic.getPlaylistOrAlbum(id));
      }

      if (path === '/api/artist') {
        const id = url.searchParams.get('id');
        if (!id) return json(400, { status: false, error: 'id diperlukan' });
        return json(200, await ytmusic.getArtist(id));
      }

      if (path === '/api/stream') {
        const v = url.searchParams.get('v');
        if (!v) return json(400, { status: false, error: 'v diperlukan' });
        const track = await ytmusic.playTrack(v, 'mp3');
        const streamUrl = track.streamUrl;
        if (!streamUrl) return json(404, { status: false, error: 'stream tidak tersedia' });
        const range = request.headers.get('range') || '';
        const upHeaders = {
          'User-Agent': UA,
          'Referer': 'https://music.youtube.com/',
          'Origin': 'https://music.youtube.com/',
        };
        if (range) upHeaders['Range'] = range;
        const res = await fetch(streamUrl, { headers: upHeaders });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const isAudio = /audio\/|octet-stream|mpeg|mp4|webm/.test(ct) || res.status === 206;
        if (!isAudio) {
          return json(502, { status: false, error: 'stream audio tidak tersedia dari sumber eksternal' });
        }
        const outHeaders = {
          'Content-Type': res.headers.get('content-type') || 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        };
        const cl = res.headers.get('content-length');
        if (cl) outHeaders['Content-Length'] = cl;
        const cr = res.headers.get('content-range');
        if (cr) outHeaders['Content-Range'] = cr;
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers: outHeaders });
      }

      return json(404, { status: false, error: 'endpoint tidak ditemukan' });
    } catch (err) {
      return json(502, { status: false, error: err.message || 'gagal memuat dari YouTube Music' });
    }
  }

  // Favicon
  if (path === '/favicon.ico') {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#6366f1" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2v20M2 12h20"/></svg>';
    return new Response(svg, { status: 200, headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' } });
  }

  return json(404, { status: false, error: 'not found' });
}

addEventListener('fetch', (event) => {
  event.respondWith(handleRequest(event.request));
});
