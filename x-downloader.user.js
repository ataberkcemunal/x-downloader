// ==UserScript==
// @name         X Downloader
// @version      0.2.4
// @description  Adds a download button to posts on X that saves every photo (original size) and video (highest quality), and remembers what was downloaded.
// @icon         data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2048%2048'%3E%3Crect%20width='48'%20height='48'%20rx='13'%20fill='%231d9bf0'/%3E%3Cg%20fill='none'%20stroke='%23fff'%20stroke-width='3.4'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Cpath%20d='M24%2010v18M16.5%2021l7.5%207.5%207.5-7.5'/%3E%3Cpath%20stroke='%230f1419'%20d='M11.5%2030v2.5a5.5%205.5%200%200%200%205.5%205.5h14a5.5%205.5%200%200%200%205.5-5.5V30'/%3E%3C/g%3E%3C/svg%3E
// @match        https://x.com/*
// @match        https://twitter.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        unsafeWindow
// @connect      twimg.com
// @sandbox      raw
// @inject-into  page
// @run-at       document-start
// @noframes
// @updateURL    https://raw.githubusercontent.com/ataberkcemunal/x-downloader/main/x-downloader.user.js
// @downloadURL  https://raw.githubusercontent.com/ataberkcemunal/x-downloader/main/x-downloader.user.js
// ==/UserScript==
/*
 * X Downloader
 *
 * Adds a download button to the action bar of every post on x.com that has photos, videos or
 * GIFs (right after Share). One click saves every photo and video of
 * the post: photos at their original size, videos and GIFs as the MP4 with the highest bitrate.
 * A post without media of its own saves the media of the post it quotes.
 *
 * On a profile's media tab, "Download all", "Download all videos" and "Download all photos" in
 * the tab's menu save every photo and/or video of the account, each file an ordinary download,
 * into a folder named after the account in Downloads (with Tampermonkey's GM_download): the
 * following pages of the tab are asked for as X's own page asks for them, posts already
 * downloaded are skipped, and a box in the corner shows the progress, with a Stop button.
 *
 * Downloads are remembered: a button whose post has been downloaded turns blue, and "Downloads"
 * in Tampermonkey's menu lists everything that was downloaded, newest first, with a search box.
 *
 * Data: X sends post details and video variants in API responses and in its initial page data.
 * Those details are kept by post id. A post that was missed is looked up with X's embed API
 * (cdn.syndication.twimg.com) or on its own page.
 *
 * Every comment is a block comment and every statement ends with a semicolon, so the code still
 * runs when collapsed onto a single line (as a bookmarklet).
 */
(() => {
  "use strict";

  /* True in Tampermonkey, whether the loader reads this file or the built userscript runs. */
  const AUTO_START = typeof GM_registerMenuCommand === "function";
  /* Set by build.js to the userscript's version. */
  const VERSION = "0.2.4";
  const HOST_TAG = "x-downloader";
  const LOG = "[X Downloader]";
  /* X's blue, for buttons whose post has been downloaded. */
  const DONE_COLOUR = "rgb(29, 155, 240)";

  /* ---------- General helpers ---------- */

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  /* Text made safe for a file name: no links, no characters file systems refuse, no invisible ones
     (Chrome refuses a download into a folder when its name holds one, such as the joiner inside
     many emoji), at most `max` characters, not cut in the middle of an emoji. */
  const cleanName = (text, max = 60) =>
    (text || "").replace(/https?:\/\/\S+/g, " ").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/#\S+/g, "")
      .replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim().slice(0, max).replace(/[\ud800-\udbff]$/, "").trim();

  const extensionOf = type =>
    ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4" })[type] || "";

  /* The page's own window: with Tampermonkey's GM_* functions granted, "window" can be
     Tampermonkey's wrapper, and the page's fetch and XMLHttpRequest are the ones to wrap. */
  const page = typeof unsafeWindow === "object" && unsafeWindow ? unsafeWindow : window;
  const shared = page.__xDownloaderShared || (page.__xDownloaderShared = {
    posts: new Map(),
    /* Account ids and display names by lower-case username, and X's last request for each
       media timeline. */
    userIds: new Map(),
    userNames: new Map(),
    timelines: {},
    nativeFetch: page.fetch.bind(page),
    listening: false,
  });
  const posts = shared.posts;

  /* ---------- Catching X's data ---------- */

  /* One photo or video, as kept: its kind, the address to save it from (the original photo, or
     the MP4 versions of a video best first) and a small picture of it. */
  function normalizeMedia(media) {
    const preview = media.media_url_https || media.media_url || "";
    if (media.type === "photo") {
      const match = preview.match(/^(.*)\.(jpe?g|png|webp|gif)(?:\?.*)?$/i);
      const url = match ? match[1] + "?format=" + match[2].toLowerCase().replace("jpeg", "jpg") + "&name=orig" : preview;
      const ext = match ? match[2].toLowerCase().replace("jpeg", "jpg") : "jpg";
      return preview ? { kind: "photo", urls: [url, preview], preview, ext } : null;
    }
    if (media.type === "video" || media.type === "animated_gif") {
      const variants = (media.video_info?.variants || [])
        .filter(variant => variant.content_type === "video/mp4" && variant.url)
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      return variants.length ? { kind: media.type === "video" ? "video" : "gif", urls: variants.map(variant => variant.url), preview, ext: "mp4" } : null;
    }
    return null;
  }

  /* A post's text as typed: X gives its &, < and > as &amp;, &lt; and &gt;. */
  const plainText = text => (text || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

  /* A post from X's API (GraphQL "Tweet", sometimes wrapped as "TweetWithVisibilityResults"),
     made into { id, user, name, text, posted, media, quoted }. */
  function fromApi(result) {
    if (result?.__typename === "TweetWithVisibilityResults" && result.tweet) result = result.tweet;
    if (!/^\d+$/.test(result?.rest_id || "")) return null;
    const legacy = result.legacy;
    const details = result.details;
    if (!legacy && !details && !result.media_entities2) return null;
    const user = result.core?.user_results?.result || {};
    const screenName = user.core?.screen_name || user.legacy?.screen_name;
    if (screenName && /^\d+$/.test(user.rest_id || "")) shared.userIds.set(screenName.toLowerCase(), user.rest_id);
    const displayName = user.core?.name || user.legacy?.name;
    if (screenName && displayName) shared.userNames.set(screenName.toLowerCase(), displayName);
    const entities = result.media_entities2?.length
      ? result.media_entities2 : legacy?.extended_entities?.media || legacy?.entities?.media || [];
    const media = entities.map(normalizeMedia).filter(Boolean);
    return {
      id: result.rest_id,
      user: user.core?.screen_name || user.legacy?.screen_name || "",
      name: user.core?.name || user.legacy?.name || "",
      text: plainText(result.note_tweet?.note_tweet_results?.result?.text || details?.full_text || legacy?.full_text),
      posted: details?.created_at_ms || Date.parse(legacy?.created_at) || null,
      media,
      quoted: result.quoted_status_result?.result ? fromApi(result.quoted_status_result.result) : null,
    };
  }

  /* A post from X's embed API (cdn.syndication.twimg.com), made into the same. */
  function fromEmbed(data) {
    if (!data || !/^\d+$/.test(data.id_str || "")) return null;
    return {
      id: data.id_str,
      user: data.user?.screen_name || "",
      name: data.user?.name || "",
      text: plainText(data.text),
      posted: Date.parse(data.created_at) || null,
      media: (data.mediaDetails || []).map(normalizeMedia).filter(Boolean),
      quoted: data.quoted_tweet ? fromEmbed(data.quoted_tweet) : null,
    };
  }

  /* A copy with media replaces one without: a post shown in a list can come with fewer details. */
  function keep(post) {
    if (!post) return;
    const kept = posts.get(post.id);
    if (!kept || post.media.length >= kept.media.length) {
      if (!post.quoted && kept?.quoted) post.quoted = kept.quoted;
      posts.set(post.id, post);
    }
    if (post.quoted) keep(post.quoted);
  }

  /* Keeps every post found in a response, however deep it is. `found` (when given) gets the
     posts of the response itself, in order, without the posts they quote or repost. */
  function collectPosts(value, depth = 0, found = null) {
    if (!value || typeof value !== "object" || depth > 40) return;
    if (value.__typename === "Tweet" || value.__typename === "TweetWithVisibilityResults" ||
        value.rest_id && (value.legacy || value.media_entities2)) {
      const post = fromApi(value);
      if (post) {
        keep(post);
        found?.push(post);
        found = null;
      }
    }
    for (const key in value) collectPosts(value[key], depth + 1, found);
  }

  function collectText(text) {
    if (!text || text[0] !== "{" && text[0] !== "[") return;
    try {
      collectPosts(JSON.parse(text));
    } catch (ignored) {}
  }

  /* X streams Relay results as JSON inside quoted strings in inline scripts. Decode those
     strings as data, including when looking up a post on its own page. */
  function collectPageData(text) {
    for (const match of text.matchAll(/kind:\s*"Result\.Ok"\s*,\s*value:\s*("(?:[^"\\]|\\.)*")/g)) {
      try {
        collectText(JSON.parse(match[1]));
      } catch (ignored) {}
    }
  }

  /* X removes its inline scripts as soon as they run. The insertion records retain those
     nodes until the observer can read them. */
  function listenForPageData() {
    for (const script of document.querySelectorAll("script")) collectPageData(script.textContent);
    if (document.readyState !== "loading") return;
    const readScripts = records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeName === "SCRIPT") collectPageData(node.textContent);
        }
      }
    };
    const observer = new MutationObserver(readScripts);
    observer.observe(document, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", () => {
      readScripts(observer.takeRecords());
      observer.disconnect();
    }, { once: true });
  }

  const isApiUrl = url => /\/i\/api\/|\/graphql\/|api\.(x|twitter)\.com/.test(String(url || ""));

  /* The media tab of a profile loads its posts with one of these requests ("Photos" and "Videos"
     are its two choices; UserMedia was the single tab before them). */
  const TIMELINES = ["UserPhotoTimeline", "UserVideoTimeline", "UserMedia"];
  const timelineOf = url => String(url || "").match(/\/graphql\/[^/]+\/(UserPhotoTimeline|UserVideoTimeline|UserMedia)\b/)?.[1];

  /* Keeps X's own request for a media timeline (its address and headers: the session's token
     and CSRF token), so the following pages can be asked for the same way. */
  function rememberTimeline(url, headers) {
    const name = timelineOf(url);
    if (!name) return;
    const plain = {};
    if (headers instanceof page.Headers || headers instanceof Headers) headers.forEach((value, key) => { plain[key] = value; });
    else if (Array.isArray(headers)) for (const [key, value] of headers) plain[key] = value;
    else Object.assign(plain, headers || {});
    shared.timelines[name] = { url: new URL(url, location.href).href, headers: plain, at: Date.now() };
  }
  /* Wraps fetch and XMLHttpRequest once to read X's API responses, which are left untouched. */
  function startListening() {
    if (shared.listening) return;
    shared.listening = true;
    listenForPageData();

    const pageFetch = page.fetch;
    page.fetch = function (input, init) {
      const result = pageFetch.apply(this, arguments);
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
      if (isApiUrl(url)) {
        try {
          if (timelineOf(url)) rememberTimeline(url, init?.headers || input?.headers);
        } catch (ignored) {}
        result.then(response => response.clone().text()).then(collectText).catch(() => {});
      }
      return result;
    };

    const open = page.XMLHttpRequest.prototype.open;
    const setRequestHeader = page.XMLHttpRequest.prototype.setRequestHeader;
    page.XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      if (this.__xDownloaderHeaders) this.__xDownloaderHeaders[name] = value;
      return setRequestHeader.apply(this, arguments);
    };
    page.XMLHttpRequest.prototype.open = function (method, url) {
      if (timelineOf(url)) {
        const headers = this.__xDownloaderHeaders = {};
        this.addEventListener("load", () => {
          if (this.status === 200) rememberTimeline(url, headers);
        });
      }
      if (isApiUrl(url)) {
        this.addEventListener("load", () => {
          try {
            if (this.responseType === "" || this.responseType === "text") collectText(this.responseText);
            else if (this.responseType === "json") collectPosts(this.response);
          } catch (ignored) {}
        });
      }
      return open.apply(this, arguments);
    };
  }

  /* The token X's embeds send with a post's id. */
  const embedToken = id => (Number(id) / 1e15 * Math.PI).toString(36).replace(/(0+|\.)/g, "");

  const QUOTE_CARD = 'div[role="link"][data-href*="/status/"]';

  /* X's player keeps a progressive MP4 alongside the streaming source. Read only
     the mounted player's React ancestors, never another post or a partial gallery. */
  function fromPlayer(article, id) {
    if (!article) return null;
    const belongs = element => element.closest(QUOTE_CARD) === article.closest(QUOTE_CARD) &&
      element.closest("article") === article.closest("article");
    if ([...article.querySelectorAll('img[src*="pbs.twimg.com/media/"]')].some(belongs)) return null;
    const videos = [...article.querySelectorAll("video")].filter(belongs);
    if (videos.length !== 1) return null;
    const video = videos[0];
    /* The video can be mounted in a separate React tree from the player controls. */
    const seen = new Set();
    for (let node = video; node && node !== article; node = node.parentElement) {
      const key = Object.keys(node).find(name => name.startsWith("__reactFiber$"));
      if (!key) continue;
      for (let fiber = node[key]; fiber && fiber.stateNode !== article && !seen.has(fiber); fiber = fiber.return) {
        seen.add(fiber);
        const props = fiber.memoizedProps;
        const player = props?.playerProps || props;
        const content = player?.content;
        if (content?.tweetId !== id || !["video", "gif"].includes(content.contentType)) continue;
        const urls = [...new Set([player.progressiveSrc, player.src].filter(url =>
          typeof url === "string" && /^https:\/\/video\.twimg\.com\/[^?#]+\.mp4(?:\?|$)/i.test(url)))];
        if (!urls.length) continue;
        const preview = /^https:\/\/pbs\.twimg\.com\//.test(player.poster) ? player.poster : "";
        const known = posts.get(id);
        const link = article.querySelector('a[href*="/status/' + id + '"]');
        const user = link?.getAttribute("href")?.match(/^\/(\w+)\/status\//)?.[1];
        return { id, user: known?.user || user || "", name: known?.name || content.displayMetadata?.artist || "",
          text: known?.text || article.querySelector('[data-testid="tweetText"]')?.textContent || "",
          posted: known?.posted || null, quoted: null, media: [{ kind: content.contentType, urls, preview, ext: "mp4" }] };
      }
    }
    return null;
  }

  /* A post's details: the kept ones, the player, X's embed API, or the post's own page. */
  async function postFor(id, article) {
    if (!posts.get(id)?.media.length) keep(fromPlayer(article, id));
    if (posts.get(id)?.media.length) return posts.get(id);
    const url = "https://cdn.syndication.twimg.com/tweet-result?id=" + id + "&lang=en&token=" + embedToken(id);
    try {
      const blob = await fetchFile(url, { kind: "json" });
      keep(fromEmbed(JSON.parse(await blob.text())));
    } catch (error) {
      console.warn(LOG, "embed API failed", error);
    }
    if (!posts.get(id)?.media.length) {
      try {
        const detail = new URL("/i/status/" + id, location.href);
        const response = await shared.nativeFetch(detail.href, { credentials: "same-origin" });
        if (!response.ok) throw new Error("HTTP " + response.status);
        collectPageData(await response.text());
      } catch (error) {
        console.warn(LOG, "post page lookup failed", error);
      }
    }
    return posts.get(id);
  }

  /* The photos and videos to save for a post: its own, or the quoted post's. */
  function mediaOf(post) {
    if (!post?.media.length && post?.quoted) {
      const quote = posts.get(post.quoted.id) || post.quoted;
      if (quote.media.length) return { post: quote, media: quote.media };
    }
    return { post, media: post?.media || [] };
  }

  /* ---------- What was downloaded ---------- */

  /* "t:<post id>": every photo and video of the post was downloaded (its button); "p:<post id>"
     its photos, "v:<post id>" its videos and GIFs (downloading all of a profile's photos or
     videos). Each key maps to null
     (kept for good); its details for the list of downloads are kept beside it as "i:<key>".
     Tampermonkey's storage is used when it is granted (it survives clearing x.com's site data),
     localStorage otherwise. */
  const gm = typeof GM_getValue === "function" && typeof GM_setValue === "function" &&
    typeof GM_listValues === "function" && typeof GM_deleteValue === "function";
  const LOCAL = "xDownloader.";
  const store = gm ? {
    get: name => GM_getValue(name, null),
    set: (name, value) => GM_setValue(name, value),
    remove: name => GM_deleteValue(name),
    names: () => GM_listValues(),
  } : {
    get: name => {
      try {
        return JSON.parse(localStorage.getItem(LOCAL + name));
      } catch (ignored) {
        return null;
      }
    },
    set: (name, value) => {
      try {
        localStorage.setItem(LOCAL + name, JSON.stringify(value));
      } catch (error) {
        console.warn(LOG, "couldn't remember the download", error);
      }
    },
    remove: name => localStorage.removeItem(LOCAL + name),
    names: () => Object.keys(localStorage).filter(name => name.startsWith(LOCAL)).map(name => name.slice(LOCAL.length)),
  };

  const downloaded = new Set();
  try {
    for (const name of store.names()) if (name.startsWith("d:")) downloaded.add(name.slice(2));
    for (const name of store.names()) if (name.startsWith("i:") && !downloaded.has(name.slice(2))) store.remove(name);
  } catch (error) {
    console.warn(LOG, "couldn't read the list of downloads", error);
  }
  const isDownloaded = key => !!key && downloaded.has(key);

  /* Whether all of a post's media was downloaded: with its button, or its photos and its videos
     each with "download all". */
  function postDone(id) {
    if (isDownloaded("t:" + id)) return true;
    const media = posts.get(id)?.media || [];
    if (!media.length) return false;
    const photos = media.some(item => item.kind === "photo");
    const videos = media.some(item => item.kind !== "photo");
    return (!photos || isDownloaded("p:" + id)) && (!videos || isDownloaded("v:" + id));
  }

  /* Buttons that show whether their post was downloaded, painted again when that changes. */
  const paintable = new Set();
  /* Forgets the buttons no longer in the page, which would otherwise be kept in memory. */
  const dropGone = () => {
    for (const button of paintable) if (!button.isConnected && button.painted) paintable.delete(button);
  };
  const repaintAll = () => {
    dropGone();
    for (const button of paintable) button.repaint?.();
  };

  function markDownloaded(key, details) {
    downloaded.add(key);
    store.set("d:" + key, null);
    const { picture, ...kept } = details;
    const record = { ...kept, at: Date.now() };
    store.set("i:" + key, record);
    repaintAll();
    if (!picture) return;
    fetchFile(picture.replace(/(\?.*)?$/, "?format=jpg&name=small"), { kind: "image" })
      .catch(() => fetchFile(picture, { kind: "image" }))
      .then(smallPicture)
      .then(thumb => {
        if (downloaded.has(key)) store.set("i:" + key, { ...record, thumb });
      })
      .catch(error => console.warn(LOG, "couldn't keep a small picture", error));
  }

  /* Forgets a download: its button is no longer blue, and it leaves the list of downloads. */
  function forgetDownload(key) {
    downloaded.delete(key);
    store.remove("d:" + key);
    store.remove("i:" + key);
    repaintAll();
  }

  /* A picture at most 128 px on its longer side, as a JPEG data address (a few kB). */
  async function smallPicture(blob) {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, 128 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL("image/jpeg", 0.7);
  }

  /* ---------- Downloading ---------- */

  /* Downloads a file with the browser's fetch (X's media servers allow it), or with
     Tampermonkey's GM_xmlhttpRequest when the browser refuses. Reports progress (0–1) when the
     size is known and checks what came back: an image for a photo, an MP4 file for a video. */
  async function fetchFile(url, { kind, onProgress } = {}) {
    let blob;
    try {
      const response = await shared.nativeFetch(url, { credentials: "omit", cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const total = Number(response.headers.get("content-length")) || 0;
      const type = (response.headers.get("content-type") || "").split(";")[0].trim();
      const chunks = [];
      let received = 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        if (total && onProgress) onProgress(Math.min(received / total, 1));
      }
      if (total && received < total) throw new Error("Incomplete file (" + received + " of " + total + " bytes)");
      blob = new Blob(chunks, { type });
    } catch (error) {
      if (typeof GM_xmlhttpRequest !== "function") throw error;
      console.warn(LOG, "fetch failed, trying GM_xmlhttpRequest", error);
      blob = await new Promise((resolve, reject) => GM_xmlhttpRequest({
        method: "GET",
        url,
        responseType: "blob",
        anonymous: true,
        onprogress: event => {
          if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
        },
        onload: response => response.status >= 200 && response.status < 300
          ? resolve(response.response) : reject(new Error("HTTP " + response.status)),
        onerror: () => reject(new Error("Network error")),
        ontimeout: () => reject(new Error("Timed out")),
      }));
    }
    if (kind === "image" && !blob.type.startsWith("image/")) throw new Error("Unexpected file type " + blob.type);
    if (kind === "video") {
      const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
      if (String.fromCharCode(...head.slice(4, 8)) !== "ftyp") throw new Error("Not an MP4 file");
      if (blob.type !== "video/mp4") blob = new Blob([blob], { type: "video/mp4" });
    }
    return blob;
  }

  /* "username (Display Name)"; just the username when the display name is missing or the same. */
  function ownerName(user, name) {
    const clean = cleanName(name, 60);
    return clean && clean.toLowerCase() !== (user || "").toLowerCase() ? user + " (" + clean + ")" : user;
  }

  /* A file's name: "username (Display Name) - text - id". */
  function fileBase(post) {
    const parts = [ownerName(post.user || "x", post.name)];
    const text = cleanName(post.text, 60);
    if (text) parts.push(text);
    parts.push(post.id);
    return parts.join(" - ");
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /* One photo or video: the first of its addresses that downloads. */
  async function downloadMedia(media, onProgress) {
    const failures = [];
    for (const url of media.urls) {
      try {
        return await fetchFile(url, { kind: media.kind === "photo" ? "image" : "video", onProgress });
      } catch (error) {
        failures.push(new URL(url).pathname + ": " + error.message);
      }
    }
    console.warn(LOG, "every address failed", failures);
    throw new Error("Couldn't download this " + (media.kind === "photo" ? "photo" : "video") + ".");
  }

  /* Every photo and video of a post, each its own file ("… - 2.jpg" when there are several),
     with the progress of the whole. Returns what to remember about the post. */
  async function downloadPost(id, onProgress, article) {
    /* A mounted target already identifies the owner. A missing MP4 on that
       post must not silently switch a mixed post to its quote. */
    const resolved = await postFor(id, article);
    const { post, media } = article ? { post: resolved, media: resolved?.media || [] } : mediaOf(resolved);
    if (!media.length) throw new Error("X didn't provide a downloadable photo or MP4 for this post.");
    return saveMedia(post, media, onProgress);
  }

  /* Downloads some of a post's photos and videos, as { name, blob } files. A file is numbered
     by its place in the post ("… - 3.jpg" is the post's third), so its name is the same
     whichever button saved it. */
  async function fetchFiles(post, media, onProgress) {
    const files = [];
    for (let index = 0; index < media.length; index++) {
      const blob = await downloadMedia(media[index], fraction => onProgress?.((index + fraction) / media.length));
      const place = post.media.indexOf(media[index]);
      const number = post.media.length > 1 ? " - " + (place + 1) : "";
      const extension = extensionOf(blob.type) || (media[index].kind === "photo" ? "jpg" : "mp4");
      files.push({ name: fileBase(post) + number + "." + extension, blob });
      onProgress?.((index + 1) / media.length);
    }
    return files;
  }

  /* What to remember about a download, for the list of downloads. */
  function describePost(post, media) {
    const counts = ["photo", "video", "gif"].map(kind => [kind, media.filter(item => item.kind === kind).length]).filter(([, n]) => n);
    const label = { photo: ["Photo", "photos"], video: ["Video", "videos"], gif: ["GIF", "GIFs"] };
    return {
      owner: post.user,
      name: post.name,
      text: (post.text || "").replace(/\s*https:\/\/t\.co\/\w+\s*$/, ""),
      link: "https://x.com/" + (post.user || "i") + "/status/" + post.id,
      posted: post.posted,
      kind: counts.map(([kind, n]) => n === 1 ? label[kind][0] : n + " " + label[kind][1]).join(", "),
      picture: media[0].preview,
    };
  }

  /* Saves some of a post's photos and videos, each its own file. Returns what to remember. */
  async function saveMedia(post, media, onProgress) {
    const files = await fetchFiles(post, media, onProgress);
    for (let index = 0; index < files.length; index++) {
      saveBlob(files[index].blob, files[index].name);
      /* Browsers drop downloads started too close together. */
      if (index < files.length - 1) await wait(300);
    }
    return describePost(post, media);
  }

  /* ---------- Into a folder ---------- */

  /* A page can't choose a folder for what it downloads, but Tampermonkey's GM_download can: in
     its "Browser API" download mode, a name like "NASA/photo.jpg" goes into a folder "NASA" in
     Downloads (in its other modes the folder becomes part of the file's name). Each file is
     downloaded by Tampermonkey itself, straight from X's servers, as ordinary downloads. */
  const canUseFolders = () => typeof GM_download === "function";

  /* Errors that mean Tampermonkey isn't set up to save files this way: no file would be saved,
     so the run stops and says how to set it up. */
  const SETUP_ERRORS = ["not_enabled", "not_whitelisted", "not_permitted", "not_supported"];

  function gmDownload(url, name, onProgress) {
    return new Promise((resolve, reject) => GM_download({
      url,
      name,
      saveAs: false,
      onload: () => resolve(),
      onprogress: event => {
        if (event?.lengthComputable && event.total) onProgress?.(event.loaded / event.total);
      },
      onerror: event => reject(Object.assign(new Error(event?.error || "download failed"), { code: event?.error, details: event?.details })),
      ontimeout: () => reject(new Error("timed out")),
    }));
  }

  /* Saves some of a post's photos and videos into a folder in Downloads, each its own file, named
     as the post's button names them; the best address first, the next one if it fails. */
  async function saveToFolder(folder, post, media, onProgress) {
    for (let index = 0; index < media.length; index++) {
      const item = media[index];
      const place = post.media.indexOf(item);
      const number = post.media.length > 1 ? " - " + (place + 1) : "";
      const name = folder + "/" + fileBase(post) + number + "." + item.ext;
      const failures = [];
      let saved = false;
      for (const url of item.urls) {
        try {
          await gmDownload(url, name, fraction => onProgress?.((index + fraction) / media.length));
          saved = true;
          break;
        } catch (error) {
          if (SETUP_ERRORS.includes(error.code)) {
            throw Object.assign(new Error("Tampermonkey didn't save the file (" + error.code + "). In Tampermonkey's settings, " +
              "set \"Config mode\" to Advanced, then under Downloads set \"Download Mode\" to \"Browser API\", allow it to " +
              "manage downloads, and make sure .jpg, .png and .mp4 are in its whitelist. Then try again."), { setup: true });
          }
          failures.push(new URL(url).pathname + ": " + error.message);
        }
      }
      if (!saved) {
        console.warn(LOG, "every address failed", failures);
        /* The files before this one are saved: only the rest is left to try again. */
        throw Object.assign(new Error("Couldn't download " + name + "."), { left: media.slice(index) });
      }
      onProgress?.((index + 1) / media.length);
      if (index < media.length - 1) await wait(150);
    }
  }

  /* ---------- Buttons ---------- */

  const ICONS = {
    /* X's own Share icon (a filled arrow out of a tray) with its arrow turned upside down: the
       tray is the same path, the arrow is mirrored about its middle (y 2.59–16). */
    download: { solid: [
      "M12 16l5.7-5.7-1.41-1.42L13 12.18V2.59h-2v9.59l-3.3-3.3-1.41 1.42L12 16z" +
      "M21 15l-.02 3.51c0 1.38-1.12 2.49-2.5 2.49H5.5C4.11 21 3 19.88 3 18.5V15h2v3.5c0 .28.22.5.5.5h12.98c.28 0 .5-.22.5-.5L19 15h2z",
    ] },
    busy: ["M12 3a9 9 0 1 0 9 9"],
    done: ["m5 12.5 4.5 4.5L19 7"],
  };

  /* An icon is a list of outline paths, or { solid: [...] } for a filled one. */
  function icon(name) {
    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const shape = ICONS[name];
    const solid = !Array.isArray(shape);
    if (solid) svg.classList.add("solid");
    for (const data of solid ? shape.solid : shape) {
      const path = document.createElementNS(namespace, "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    return svg;
  }

  /* Looks like X's own Bookmark and Share buttons: a bare icon in their grey, with a round
     background that spills around it on hover. The icon's size and colour, and the space before
     it, are copied from the Share button it follows. */
  const BUTTON_CSS = [
    ":host{all:initial;display:flex;align-items:center;justify-content:center;flex:0 0 auto;width:var(--box,auto);height:var(--box,auto);margin-left:var(--gap,12px)}",
    ":host([data-viewer=video]){position:fixed;top:12px;right:56px;z-index:2147483646;margin:0;background:rgba(0,0,0,.75);border-radius:50%}",
    ":host([data-viewer=video]) button{width:36px;height:36px;padding:8px}",
    ":host([data-viewer=video]) button::before{inset:0}",
    "button{all:unset;box-sizing:border-box;position:relative;width:var(--icon,19px);height:var(--icon,19px);",
    "display:grid;place-items:center;cursor:pointer;color:var(--fg,rgb(113,118,123));transition:color .15s}",
    "button::before{content:'';position:absolute;inset:var(--halo,-8px);border-radius:999px;transition:background .15s}",
    "button:hover{color:" + DONE_COLOUR + "}",
    "button:hover::before{background:rgba(29,155,240,.1)}",
    "button:focus-visible::before{outline:2px solid " + DONE_COLOUR + "}",
    "svg{position:relative;width:100%;height:100%;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}",
    "button.downloaded{color:" + DONE_COLOUR + "}",
    "svg.solid{fill:currentColor;stroke:none}",
    "button.busy svg{animation:spin .8s linear infinite}",
    "@keyframes spin{to{transform:rotate(360deg)}}",
    ".percent{position:relative;font:700 9px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;white-space:nowrap}",
  ].join("");

  /* Where the button sits in the action bar: right after Share (in X's newer layout Bookmark and
     Share share a flex container at the end of the bar; in the older layout Share is a direct
     child). */
  function barTarget(bar) {
    const share = bar.querySelector('[data-engagement-action="share"]');
    if (share?.parentElement) return { container: share.parentElement, share };
    return { container: bar, share: null };
  }

  /* The icon size and colour of X's Share button, the space before it, and how far its hover
     circle spills around the icon. */
  function barStyle(bar, shareEl) {
    const px = value => Math.round(value * 100) / 100 + "px";
    const style = {};
    if (shareEl) {
      const svg = shareEl.querySelector("svg");
      const shareBox = shareEl.getBoundingClientRect();
      if (shareBox.width >= 24 && shareBox.width <= 56) {
        style.box = px(shareBox.width);
        style.gap = "0px";
      }
      if (svg) {
        style.fg = getComputedStyle(svg).color;
        const box = svg.getBoundingClientRect();
        if (box.width >= 12 && box.width <= 32) {
          style.icon = px(box.width);
          if (shareBox.width > box.width) {
            const spill = (shareBox.width - box.width) / 2;
            if (spill > 0 && spill < 20) style.halo = px(-spill);
          }
        }
      }
      return style;
    }
    const items = [...bar.children].filter(child => child.tagName !== HOST_TAG.toUpperCase());
    const share = items[items.length - 1];
    const before = items[items.length - 2];
    const svg = share?.querySelector("svg");
    if (svg) {
      style.fg = getComputedStyle(svg).color;
      const box = svg.getBoundingClientRect();
      if (box.width >= 12 && box.width <= 32) style.icon = px(box.width);
      const halo = [...share.querySelectorAll("div")].find(element => getComputedStyle(element).position === "absolute");
      if (halo && box.width) {
        const spill = (halo.getBoundingClientRect().width - box.width) / 2;
        if (spill > 0 && spill < 16) style.halo = px(-spill);
      }
    }
    if (share && before) {
      const gap = share.getBoundingClientRect().left - before.getBoundingClientRect().right;
      if (gap > 0 && gap < 40) style.gap = px(gap);
    }
    return style;
  }

  /* The button for one post: downloads every photo and video, and is blue once that's done. */
  function makeHost(id, bar, share, viewerKind) {
    const host = document.createElement(HOST_TAG);
    host.dataset.id = id;
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = BUTTON_CSS;
    if (viewerKind) host.dataset.viewer = viewerKind;
    const look = bar ? barStyle(bar, share) : { fg: "#fff", icon: "20px" };
    for (const [name, value] of Object.entries(look)) if (value) host.style.setProperty("--" + name, value);
    const button = document.createElement("button");
    button.type = "button";
    button.title = "Download every photo and video";
    root.append(style, button);
    wireButton(button, id);
    isolateEvents(host);
    return host;
  }

  /* Clicking downloads the post: a spinner, then the percentage, then a check mark; an error is
     shown. A downloaded post's button stays blue, and downloads again when clicked. */
  function wireButton(button, id) {
    const key = "t:" + id;
    const setIcon = name => button.replaceChildren(icon(name));
    let doneTimer = 0;
    paintable.add(button);
    button.repaint = () => {
      button.painted = true;
      if (button.classList.contains("busy") || button.querySelector(".percent")) return;
      const done = postDone(id);
      setIcon("download");
      button.classList.toggle("downloaded", done);
      button.title = done ? "Downloaded · click to download every photo and video again" : "Download every photo and video";
      button.setAttribute("aria-label", button.title);
    };
    button.addEventListener("click", () => {
      if (button.classList.contains("busy") || button.querySelector(".percent")) return;
      clearTimeout(doneTimer);
      button.classList.add("busy");
      setIcon("busy");
      const onProgress = fraction => {
        const text = document.createElement("span");
        text.className = "percent";
        text.textContent = Math.round(fraction * 100) + "%";
        button.classList.remove("busy");
        button.replaceChildren(text);
      };
      const host = button.getRootNode().host;
      const article = host.closest("article");
      const target = "viewer" in host.dataset ? viewerTarget() : article && mediaTarget(article, idOfArticle(article));
      if (target?.id !== id) {
        button.classList.remove("busy");
        button.repaint();
        return;
      }
      downloadPost(id, onProgress, target.article).then(
        details => {
          button.classList.remove("busy");
          button.replaceChildren();
          markDownloaded(key, details);
          button.replaceChildren(icon("done"));
          button.classList.add("downloaded");
          doneTimer = setTimeout(() => {
            button.replaceChildren();
            button.repaint();
          }, 1500);
        },
        error => {
          button.classList.remove("busy");
          button.replaceChildren();
          button.repaint();
          console.error(LOG, error);
          alert(error?.message || "Download failed.");
        });
    });
    button.repaint();
  }

  /* Clicks on the button don't reach X, which would open the post. Of the keys only those that
     press the button stop here: a clicked button keeps the focus, and Esc or the arrow keys must
     still reach X's photo viewer. */
  function isolateEvents(host) {
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click", "dblclick", "contextmenu", "keydown"]) {
      host.addEventListener(type, event => {
        if (type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
        event.stopPropagation();
        if (type === "click" || type === "dblclick") event.preventDefault();
      });
    }
  }

  const MEDIA_IN_PAGE = [
    '[data-testid="tweetPhoto"]',
    '[data-testid="videoPlayer"]',
    '[data-testid="videoComponent"]',
    '[data-testid="previewInterstitial"]',
    '[data-testid="tweetGif"]',
    "video",
    'img[src*="pbs.twimg.com/media/"]',
    'img[src*="pbs.twimg.com/ext_tw_video_thumb/"]',
    'img[src*="pbs.twimg.com/amplify_video_thumb/"]',
    'img[src*="pbs.twimg.com/tweet_video_thumb/"]',
    'a[href^="/"][href*="/status/"][href*="/photo/"]',
    'a[href^="/"][href*="/status/"][href*="/video/"]',
  ].join(", ");

  /* The id of the post an article shows: its wrapper's data-href (X's newer layout), the link
     around its time (older layout), or a direct status link outside any quoted post. On a post's
     own page the main post may have none of those, so the address names it. */
  function idOfArticle(article) {
    const outer = article.closest('[role="article"][data-href*="/status/"]');
    const outerId = outer?.getAttribute("data-href")?.match(/\/status\/(\d+)/)?.[1];
    if (outerId) return outerId;
    for (const time of article.querySelectorAll("time")) {
      if (time.closest("article") !== article || time.closest('div[role="link"]')) continue;
      const id = time.closest('a[href*="/status/"]')?.getAttribute("href")?.match(/\/status\/(\d+)/)?.[1];
      if (id) return id;
    }
    /* On the detail page the video credit can precede the post's timestamp. */
    const detailId = location.pathname.match(/^\/\w+\/status\/(\d+)\/?$/)?.[1];
    if (detailId && !article.closest('[role="article"]') &&
        article.querySelector('a[href$="/status/' + detailId + '"]')) return detailId;
    const outerHref = article.closest('[data-href*="/status/"]');
    for (const link of article.querySelectorAll('a[href*="/status/"]')) {
      if (link.closest("article") !== article || link.closest('div[role="link"], [role="group"]')) continue;
      if (link.closest('[data-href*="/status/"]') !== outerHref) continue;
      const id = link.getAttribute("href")?.match(/\/status\/(\d+)\/?$/)?.[1];
      if (id) return id;
    }
    if (article.getAttribute("tabindex") === "-1" || !article.closest('[role="article"]')) {
      return location.pathname.match(/\/status\/(\d+)/)?.[1] || null;
    }
    return null;
  }

  /* A quote can be a separate article inside a link. Keep the button on the
     outer bar, but read the player and record downloads under the media owner. */
  function mediaTarget(article, id) {
    const post = posts.get(id);
    if (post?.media.length) return { id, article };
    let quote = null;
    for (const element of article.querySelectorAll(MEDIA_IN_PAGE)) {
      const card = element.closest(QUOTE_CARD);
      if (!card || !article.contains(card)) {
        if (element.closest("article") === article) return { id, article };
        continue;
      }
      const quoteId = card.getAttribute("data-href").match(/^\/\w+\/status\/(\d+)\/?$/)?.[1];
      if (quoteId && quoteId !== id) quote = { id: quoteId, article: card.querySelector("article") || card };
    }
    if (quote) return quote;
    const target = mediaOf(post);
    return target.media.length ? { id: target.post.id, article: null } : null;
  }

  /* The action bar of a post: the group that holds its Reply and Like buttons. */
  function barOf(article) {
    const reply = [...article.querySelectorAll('[data-testid="reply"], [data-engagement-action="reply"]')]
      .find(element => element.closest("article") === article);
    return reply?.closest('[role="group"]') || null;
  }

  /* ---------- Every photo or video of a profile ---------- */

  /* Which choice of a profile's media tab is showing: "photo" (?filter=photo), "video" (no
     filter), or null for another one (live broadcasts); and whose profile it is. */
  const mediaTabKind = () => {
    const filter = new URLSearchParams(location.search).get("filter");
    return filter === "photo" ? "photo" : !filter || filter === "video" ? "video" : null;
  };
  const mediaTabUser = () => location.pathname.match(/^\/(\w{1,15})\/media\/?$/)?.[1] || null;

  /* Where the next page of a timeline starts. */
  function bottomCursor(value, depth = 0) {
    if (!value || typeof value !== "object" || depth > 40) return null;
    if (value.cursorType === "Bottom" && typeof value.value === "string") return value.value;
    for (const key in value) {
      const found = bottomCursor(value[key], depth + 1);
      if (found) return found;
    }
    return null;
  }

  /* Waits, a second at a time, so a stopped run doesn't keep waiting. */
  async function waitUnlessStopped(ms, run) {
    for (const end = Date.now() + ms; Date.now() < end && !run.stopped;) await wait(Math.min(1000, end - Date.now()));
  }

  /* How long to wait before asking again for a page that didn't come. */
  const PAGE_RETRY_SECONDS = [5, 15, 30, 60];

  /* One page of a profile's photos or videos, asked for as X's own page asks for it (the same
     address and headers, with the next cursor). When X says to slow down (429), waits until it
     allows more; when X or the connection fails for a moment, asks again up to four times, a
     little later each time. Null once the run is stopped. */
  async function timelinePage(run, cursor, update) {
    const template = shared.timelines[TIMELINE_OF[run.pass]] || shared.timelines.UserMedia;
    if (!template) throw new Error("Couldn't find X's list of posts. Reload the page and try again.");
    const url = new URL(template.url);
    const variables = JSON.parse(url.searchParams.get("variables") || "{}");
    const userId = shared.userIds.get(run.user.toLowerCase());
    if (userId) variables.userId = userId;
    if (!variables.userId) throw new Error("Couldn't find this account. Reload the page and try again.");
    if (cursor) variables.cursor = cursor;
    else delete variables.cursor;
    url.searchParams.set("variables", JSON.stringify(variables));
    /* A transaction id is made for each request: an old one is left out rather than sent again. */
    const headers = {};
    for (const [name, value] of Object.entries(template.headers)) if (!/^x-client-transaction-id$/i.test(name)) headers[name] = value;
    const pause = async (delay, note) => {
      run.note = note;
      update();
      await waitUnlessStopped(delay, run);
      run.note = "";
      update();
    };
    let limits = 0;
    let failures = 0;
    for (;;) {
      if (run.stopped) return null;
      let response = null;
      let problem = null;
      try {
        response = await shared.nativeFetch(url.href, { headers, credentials: "include" });
        if (response.ok) return run.stopped ? null : await response.json();
        problem = new Error("X answered " + response.status + " when asked for the posts.");
      } catch (error) {
        console.warn(LOG, "couldn't read a page of posts", error);
        problem = new Error("Couldn't reach X to ask for the posts. Check the connection and try again.");
      }
      if (run.stopped) return null;
      if (response?.status === 429 && limits < 6) {
        limits++;
        const reset = Number(response.headers.get("x-rate-limit-reset")) * 1000;
        const delay = reset > Date.now() ? Math.min(reset - Date.now() + 2000, 16 * 60 * 1000) : 60 * 1000;
        await pause(delay, "X asks to slow down: carrying on in " + Math.ceil(delay / 60000) + " min.");
        continue;
      }
      /* Another refusal (signed out, a changed address) would only be repeated. */
      const passing = !response || response.ok || response.status === 408 || response.status >= 500;
      if (!passing || failures >= PAGE_RETRY_SECONDS.length) throw problem;
      const seconds = PAGE_RETRY_SECONDS[failures++];
      await pause(seconds * 1000, "X didn't answer properly: trying again in " + seconds + " s.");
    }
  }

  /* The run in progress: { user, kind ("all", "photo" or "video"), pass (the kind being
     downloaded now), folder, saved, skipped, failed, failures (the posts that weren't saved: {
     post, media, left, key }), stopped, error (it ended with one), done, note }. One at a time. */
  let bulk = null;

  const TIMELINE_OF = { photo: "UserPhotoTimeline", video: "UserVideoTimeline" };

  /* Shows that half of a profile's media tab, as X's own menu item does: X's router follows the
     address. X then asks for that list, so its request is known. Waits for that (10 s at most). */
  async function showMediaTab(user, kind) {
    const since = Date.now();
    page.history.pushState(page.history.state, "", "/" + user + "/media" + (kind === "photo" ? "?filter=photo" : ""));
    page.dispatchEvent(new PopStateEvent("popstate", { state: page.history.state }));
    for (let waited = 0; waited < 10000 && !(shared.timelines[TIMELINE_OF[kind]]?.at >= since); waited += 200) await wait(200);
  }

  /* The folder of an account's downloads: "username (Display Name)", as files are named; just
     the username when the display name is missing or the same. */
  const folderName = user => ownerName(user, shared.userNames.get(user.toLowerCase()));

  /* Saves what is left of a post's photos or videos and remembers it. */
  async function savePost(run, { post, media, left, key }) {
    if (run.folder) await saveToFolder(run.folder, post, left);
    else await saveMedia(post, left);
    markDownloaded(key + post.id, describePost(post, media));
  }

  /* Tries the posts that failed once more, only the files that are missing. */
  async function retryFailures(run, update) {
    if (!run.failures.length || run.stopped) return;
    run.note = "Trying the failed posts again.";
    update(run);
    await waitUnlessStopped(5000, run);
    for (const failure of [...run.failures]) {
      if (run.stopped) break;
      try {
        await savePost(run, failure);
        run.failures.splice(run.failures.indexOf(failure), 1);
        run.failed--;
        run.saved++;
      } catch (error) {
        if (error.setup) throw error;
        console.warn(LOG, "couldn't download post " + failure.post.id + " again", error);
      }
      update(run);
      await wait(200);
    }
    run.note = "";
  }

  /* Saves the photos ("photo"), the videos and GIFs ("video"), or both ("all": the photos, then
     the videos) of every post in a profile's media tab, newest first, page by page, each file as
     an ordinary download: into a folder named after the account in Downloads ("NASA/…",
     "username (Display Name)/…") when
     Tampermonkey can, otherwise straight into Downloads. A post whose photos or videos were
     already downloaded (or the whole post, with its button) is skipped. The posts that failed are
     tried once more at the end. */
  async function downloadAll(user, kind, update) {
    const folder = canUseFolders() ? folderName(user) : "";
    const run = bulk = { user, kind, pass: null, folder, saved: 0, skipped: 0, failed: 0, failures: [], stopped: false, error: false, done: false, note: "" };
    update(run);
    try {
      for (const pass of kind === "all" ? ["photo", "video"] : [kind]) {
        if (run.stopped) break;
        run.pass = pass;
        update(run);
        /* The page shows what is being downloaded, while it still shows this profile; it must
           when X's request for that list isn't known yet. */
        if (!shared.timelines[TIMELINE_OF[pass]] || mediaTabUser() === user && mediaTabKind() !== pass) await showMediaTab(user, pass);
        const key = pass === "photo" ? "p:" : "v:";
        const seen = new Set();
        let cursor = null;
        let empty = 0;
        while (!run.stopped) {
          const found = [];
          const json = await timelinePage(run, cursor, update);
          if (!json) break;
          collectPosts(json, 0, found);
          const fresh = found.filter(post => !seen.has(post.id));
          for (const post of fresh) seen.add(post.id);
          for (const post of fresh) {
            if (run.stopped) break;
            const media = post.media.filter(item => pass === "photo" ? item.kind === "photo" : item.kind !== "photo");
            if (!media.length) continue;
            if (isDownloaded("t:" + post.id) || isDownloaded(key + post.id)) {
              run.skipped++;
              update(run);
              continue;
            }
            try {
              await savePost(run, { post, media, left: media, key });
              run.saved++;
            } catch (error) {
              if (error.setup) throw error;
              run.failures.push({ post, media, left: error.left || media, key });
              run.failed++;
              console.warn(LOG, "couldn't download post " + post.id, error);
            }
            update(run);
            await wait(200);
          }
          /* The end: no next page, or pages with nothing new. */
          const next = bottomCursor(json);
          empty = fresh.length ? 0 : empty + 1;
          if (!next || next === cursor || empty >= 2) break;
          cursor = next;
        }
      }
      await retryFailures(run, update);
    } catch (error) {
      run.error = true;
      throw error;
    } finally {
      run.done = true;
      run.note = "";
      bulk = null;
      update(run);
    }
    return run;
  }

  /* Shows the state of the run in the media tab's menu and in the progress box. */
  function updateBulk(run = bulk) {
    for (const element of document.querySelectorAll("[data-x-downloader-item]")) element.render?.();
    if (run) showProgress(run);
  }

  const NOUNS = { all: "photo and video", photo: "photo", video: "video and GIF" };

  /* Starts downloading every photo and/or video of an account, or stops it when it is running.
     `before` runs once that is decided (with true when a run starts): the menu closes itself. */
  async function toggleBulk(user, kind, before = null) {
    if (bulk) {
      if (bulk.user === user && bulk.kind === kind) {
        bulk.stopped = true;
        updateBulk();
      } else {
        alert("Already downloading every " + NOUNS[bulk.kind] + " of @" + bulk.user + ". Stop that first.");
      }
      before?.(false);
      return;
    }
    const where = canUseFolders() ? "into the folder Downloads/" + folderName(user) : "into Downloads";
    if (!confirm("Download every " + NOUNS[kind] + " of @" + user + " " + where + "?\n\nPosts you already downloaded are skipped.")) {
      before?.(false);
      return;
    }
    before?.(true);
    let run = null;
    try {
      run = await downloadAll(user, kind, current => updateBulk(current || bulk));
    } catch (error) {
      console.error(LOG, error);
      alert(error?.message || "Download failed.");
    } finally {
      updateBulk(run);
    }
  }

  /* ---------- The progress box ---------- */

  const PROGRESS_CSS = [
    ":host{all:initial;position:fixed;right:20px;bottom:84px;z-index:2147483646;",
    "font:14px/1.35 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#fff}",
    ".box{display:flex;align-items:center;gap:14px;min-width:260px;max-width:360px;padding:12px 12px 12px 16px;border-radius:16px;",
    "background:rgba(22,24,28,.92);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);",
    "box-shadow:0 8px 28px rgba(0,0,0,.35),inset 0 0 0 1px rgba(255,255,255,.1)}",
    ".icon{flex:none;width:22px;height:22px;color:" + DONE_COLOUR + "}",
    ".icon svg{width:100%;height:100%;fill:currentColor}",
    ".running .icon{animation:pulse 1.2s ease-in-out infinite}",
    "@keyframes pulse{50%{opacity:.3}}",
    ".main{flex:1;min-width:0}",
    ".title{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".line{color:#a3aab2;font-size:13px}",
    ".note{color:#ffd400;font-size:13px}",
    ".failures{display:flex;flex-direction:column;gap:2px;max-height:132px;overflow:auto;margin-top:6px;font-size:13px}",
    ".failures a{color:" + DONE_COLOUR + ";text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}",
    ".failures a:hover{text-decoration:underline}",
    "button{all:unset;box-sizing:border-box;flex:none;cursor:pointer;border-radius:999px;font-weight:700;font-size:14px}",
    "button:focus-visible{outline:2px solid " + DONE_COLOUR + ";outline-offset:2px}",
    ".stop{padding:7px 14px;background:#fff;color:#0f1419}",
    ".stop:hover{background:#e7e9ea}",
    ".close{width:30px;height:30px;display:grid;place-items:center;color:#a3aab2;font-size:18px}",
    ".close:hover{background:rgba(255,255,255,.1);color:#fff}",
  ].join("");

  /* A box in the corner while a run goes on (it stays when leaving the profile), with a Stop
     button; once the run ends it says what was saved, and goes away after a while. */
  function showProgress(run) {
    let host = document.querySelector(HOST_TAG + "[data-progress]");
    if (!host) {
      host = document.createElement(HOST_TAG);
      host.dataset.progress = "";
      const root = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = PROGRESS_CSS;
      root.append(style, document.createElement("div"));
      isolateEvents(host);
      document.documentElement.append(host);
    }
    clearTimeout(host.hideTimer);
    const box = host.shadowRoot.lastElementChild;
    box.className = "box" + (run.done ? "" : " running");
    const noun = { all: "photos and videos", photo: "photos", video: "videos" }[run.kind];
    const element = (tag, className, text) => {
      const node = document.createElement(tag);
      node.className = className;
      if (text) node.textContent = text;
      return node;
    };
    const iconBox = element("div", "icon");
    iconBox.append(icon("download"));
    const main = element("div", "main");
    main.append(element("div", "title", run.done
      ? (run.error ? "Stopped by an error" : run.stopped ? "Stopped" : "Done") + ": " + noun + " of @" + run.user
      : (run.stopped ? "Stopping…" : "Downloading all " + noun + " of @" + run.user)));
    const counts = [run.saved + " posts saved"];
    if (run.skipped) counts.push(run.skipped + " already downloaded");
    if (run.failed) counts.push(run.failed + " failed");
    main.append(element("div", "line", counts.join(" · ")));
    if (run.kind === "all" && !run.done && run.pass) main.append(element("div", "line", "Now: " + run.pass + "s"));
    main.append(element("div", "line", run.folder ? "Into Downloads/" + run.folder : "Into Downloads"));
    if (run.note) main.append(element("div", "note", run.note));
    /* Once it is over: the posts that weren't saved, to open and save with their own button. */
    if (run.done && run.failures.length) {
      main.append(element("div", "note", "Not saved:"));
      const list = element("div", "failures");
      for (const { post } of run.failures) {
        const link = element("a", "", cleanName(post.text, 60) || "Post " + post.id);
        link.href = "https://x.com/" + (post.user || "i") + "/status/" + post.id;
        link.target = "_blank";
        link.rel = "noopener";
        /* The box holds back what a click does; this one opens the post. */
        link.addEventListener("click", event => event.stopPropagation());
        list.append(link);
      }
      main.append(list);
    }
    const button = run.done ? element("button", "close", "×") : element("button", "stop", "Stop");
    button.type = "button";
    button.title = run.done ? "Close" : "Stop (what was downloaded stays)";
    button.setAttribute("aria-label", button.title);
    button.addEventListener("click", () => {
      if (run.done) host.remove();
      else {
        run.stopped = true;
        showProgress(run);
        updateBulk();
      }
    });
    if (run.stopped && !run.done) button.disabled = true;
    box.replaceChildren(iconBox, main, button);
    /* The list of what wasn't saved stays until it is closed. */
    if (run.done && !run.failures.length) host.hideTimer = setTimeout(() => host.remove(), 15000);
  }

  /* The media tab's menu (Videos, Photos, Live broadcasts …) gets three more items: download
     everything (photos and videos), every video, every photo. They are copies of X's own items,
     so they look the same; X doesn't handle them (its handlers aren't copied). X's items are told
     apart by nothing but their (translated) text, so they are never relied on. */
  function addMenuItems() {
    const user = mediaTabUser();
    const tab = user && document.querySelector('[role="tablist"] [role="tab"][aria-expanded="true"]');
    if (!tab) return;
    const href = tab.getAttribute("href");
    if (href ? !/\/media\/?(\?|$)/i.test(href) : tab.getAttribute("aria-selected") !== "true") return;
    const menu = document.querySelector('[role="menu"]');
    const own = menu && [...menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')]
      .filter(item => !item.hasAttribute("data-x-downloader-item"));
    if (!own || own.length < 2) return;
    const added = [...menu.querySelectorAll("[data-x-downloader-item]")];
    if (added.length) {
      /* X redraws its menu (as a run starts) and can move its own items after ours. */
      if (own[own.length - 1].nextElementSibling !== added[0]) own[own.length - 1].after(...added);
      return;
    }
    /* X marks the choice showing with a check mark; choosing it again only closes the menu. */
    const shown = own.find(item => item.querySelector("svg"));
    const checkSvg = shown?.querySelector("svg");
    const textColour = getComputedStyle(own[0].querySelector("[dir]") || own[0]).color;
    const closeMenu = () => {
      if (shown?.isConnected) shown.click();
      else menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    };
    const line = document.createElement("div");
    line.setAttribute("data-x-downloader-item", "");
    line.style.cssText = "height:1px;margin:4px 0;background:" + textColour + ";opacity:.15";
    const LABELS = { all: "Download all", video: "Download all videos", photo: "Download all photos" };
    const items = ["all", "video", "photo"].map(kind => {
      const item = own[own.length - 1].cloneNode(true);
      item.setAttribute("data-x-downloader-item", "");
      item.removeAttribute("aria-checked");
      const label = item.querySelector("span") || item;
      const side = item.querySelector("svg")?.parentElement || item.lastElementChild;
      side?.replaceChildren();
      const mark = icon("download");
      if (checkSvg) mark.setAttribute("class", checkSvg.getAttribute("class") || "");
      mark.style.cssText = "fill:currentColor;color:" + textColour;
      side?.append(mark);
      item.render = () => {
        const run = bulk && bulk.user === user && bulk.kind === kind ? bulk : null;
        label.textContent = run ? (run.stopped ? "Stopping…" : "Stop downloading") : LABELS[kind];
        mark.style.color = run ? DONE_COLOUR : textColour;
      };
      item.render();
      item.addEventListener("click", event => {
        event.stopPropagation();
        event.preventDefault();
        toggleBulk(user, kind, closeMenu);
      });
      return item;
    });
    own[own.length - 1].after(line, ...items);
  }

  /* The expanded media viewer and its controls can live outside the sidebar article.
     The URL identifies the open post even when the sidebar is collapsed. */
  function viewerTarget() {
    const match = location.pathname.match(/^\/\w+\/status\/(\d+)\/(photo|video)\/[1-9]\d*\/?$/);
    if (!match) return null;
    const [, id, kind] = match;
    const selector = kind === "photo" ? 'img[src*="pbs.twimg.com/media/"]' : "video";
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find(node =>
      [...node.querySelectorAll(selector)].some(media => !media.closest("article")));
    return { id, kind, article: dialog || null };
  }

  /* Leave room for the sidebar toggle, including while the player resizes. */
  function viewerRight(player, width, dialog) {
    /* Align with the actual toggle when available. */
    const toggle = dialog?.querySelector('button[aria-expanded]:not([aria-haspopup]):not(article button)');
    const box = toggle?.getBoundingClientRect();
    if (box?.left > 44 && box.top >= 0 && box.top < 60) return width - box.left + 8;
    const edge = player?.getBoundingClientRect().right;
    return 56 + (edge > 0 ? Math.max(0, width - edge) : 0);
  }

  function startButtons() {
    let viewerHost = null;
    let player = null;
    const positionViewer = () => {
      if (viewerHost?.dataset.viewer === "video") viewerHost.style.right = viewerRight(player, document.documentElement.clientWidth, viewerHost.closest('[role="dialog"]')) + "px";
    };
    const resize = new ResizeObserver(positionViewer);
    const scan = () => {
      const viewer = viewerTarget();
      const parent = viewer?.article || document.body;
      const video = viewer?.kind === "video" ? [...parent.querySelectorAll("video")].find(node => !node.closest("article")) : null;
      const nextPlayer = video?.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"]') || video || null;
      if (player !== nextPlayer) {
        resize.disconnect();
        player = nextPlayer;
        if (player) resize.observe(player);
      }
      /* The photo toolbar is separate from the sidebar post and its replies. */
      const photo = viewer?.kind === "photo";
      const share = photo && viewer.article
        ? [...viewer.article.querySelectorAll('[data-engagement-action="share"]')].find(node => !node.closest("article"))
        : null;
      const bar = share?.closest('[role="group"]') || share?.parentElement;
      const container = photo ? share?.parentElement : parent;
      if (viewerHost && (viewerHost.dataset.id !== viewer?.id || viewerHost.dataset.viewer !== viewer?.kind ||
          viewerHost.parentElement !== container)) {
        viewerHost.remove();
        viewerHost = null;
      }
      if (viewer && container && !viewerHost) {
        viewerHost = makeHost(viewer.id, bar, share, viewer.kind);
        container.append(viewerHost);
      }
      positionViewer();
      for (const article of document.querySelectorAll("article")) {
        const bar = barOf(article);
        if (!bar) continue;
        const outerId = idOfArticle(article);
        const id = outerId && mediaTarget(article, outerId)?.id;
        const { container, share } = barTarget(bar);
        const existing = bar.querySelector(HOST_TAG);
        if (existing && existing.dataset.id === id && existing.parentElement === container) continue;
        existing?.remove();
        if (!id) continue;
        /* Right after Share, the last item of the bar. */
        const host = makeHost(id, bar, share);
        container.append(host);
      }
      dropGone();
      addMenuItems();
    };
    let queued = false;
    const queue = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        scan();
      });
    };
    const observer = new MutationObserver(queue);
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ["aria-expanded"] });
    window.addEventListener("resize", positionViewer);
    window.addEventListener("popstate", queue);
    scan();
    return {
      stop() {
        observer.disconnect();
        resize.disconnect();
        window.removeEventListener("resize", positionViewer);
        window.removeEventListener("popstate", queue);
        for (const host of document.querySelectorAll(HOST_TAG)) if (!("panel" in host.dataset)) host.remove();
      },
    };
  }

  function toast(message, duration = 2500) {
    const note = document.createElement("div");
    note.textContent = message;
    note.style.cssText = "position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:2147483647;padding:10px 16px;" +
      "border-radius:999px;background:rgba(22,22,22,.85);color:#fff;font:14px -apple-system,sans-serif;pointer-events:none";
    document.documentElement.append(note);
    setTimeout(() => note.remove(), duration);
  }

  /* ---------- The list of downloads ---------- */

  /* A panel over the page (opened from Tampermonkey's menu) listing what was downloaded, newest
     first: a small picture, whose it is, what was saved, the text, when, a link to it and a
     button that forgets it (its button is no longer blue). A search box filters the list. */
  const PANEL_CSS = [
    ":host{all:initial;position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgba(0,0,0,.6);",
    "font:14px -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e7e9ea}",
    ".panel{width:min(880px,calc(100vw - 32px));height:min(82vh,920px);display:flex;flex-direction:column;background:#000;",
    "border-radius:16px;box-shadow:0 24px 70px rgba(0,0,0,.55),inset 0 0 0 1px #2f3336;overflow:hidden}",
    "header{display:flex;align-items:center;gap:12px;padding:16px 18px;border-bottom:1px solid #2f3336}",
    "h2{margin:0;font-size:17px;font-weight:700;color:#fff;white-space:nowrap}",
    ".count{color:#71767b;font-size:13px;white-space:nowrap}",
    "input{flex:1;min-width:0;box-sizing:border-box;background:#202327;border:1px solid transparent;border-radius:999px;padding:8px 14px;",
    "color:#e7e9ea;font:inherit;outline:none}",
    "input:focus{border-color:" + DONE_COLOUR + ";background:#000}",
    "button{all:unset;box-sizing:border-box;cursor:pointer;display:grid;place-items:center;border-radius:50%;flex:none}",
    "button:focus-visible{outline:2px solid currentColor;outline-offset:1px}",
    ".close{width:32px;height:32px;color:#aaa}",
    ".close:hover{background:#181818;color:#fff}",
    "svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}",
    ".list{flex:1;overflow:auto;padding:4px 8px 14px}",
    ".section{padding:16px 10px 6px;color:#71767b;font-size:12px;font-weight:700;letter-spacing:.03em}",
    ".row{display:flex;align-items:center;gap:12px;padding:8px 10px;border-radius:10px}",
    ".row:hover{background:#16181c}",
    ".thumb{width:56px;height:56px;flex:none;border-radius:8px;background:#202327 center/cover no-repeat;display:grid;place-items:center;color:#555}",
    ".main{flex:1;min-width:0}",
    ".top{display:flex;align-items:center;gap:8px;min-width:0}",
    ".owner{font-weight:700;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".kind{flex:none;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;color:" + DONE_COLOUR + ";background:rgba(29,155,240,.16)}",
    ".text{color:#71767b;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:3px}",
    ".when{flex:none;color:#71767b;font-size:12px;text-align:right;white-space:nowrap}",
    "a{flex:none;color:" + DONE_COLOUR + ";text-decoration:none;font-size:13px;white-space:nowrap}",
    "a:hover{text-decoration:underline}",
    ".remove{width:30px;height:30px;color:#71767b}",
    ".remove:hover{background:rgba(244,33,46,.1);color:#f4212e}",
    ".remove svg{width:16px;height:16px}",
    ".more{margin:12px auto 0;padding:8px 16px;border-radius:999px;background:#202327;color:#e7e9ea;display:block;width:max-content}",
    ".more:hover{background:#2f3336}",
    ".empty{padding:48px 16px;text-align:center;color:#71767b}",
  ].join("");

  const PANEL_ICONS = {
    close: ["M6 6l12 12", "M18 6 6 18"],
    remove: ["M4.5 7h15", "M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2", "M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-12"],
    picture: ["M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z", "m20 15-5-5L5 20"],
  };
  function panelIcon(name) {
    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    for (const data of PANEL_ICONS[name]) {
      const path = document.createElementNS(namespace, "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    return svg;
  }

  const PAGE_SIZE = 150;

  /* Every remembered download, newest first, as the panel shows it: one line per post, whether
     it was saved whole, or its photos and its videos each with "download all". */
  function downloadLines() {
    const groups = new Map();
    for (const key of downloaded) {
      const id = key.split(":")[1];
      const group = groups.get(id) || [];
      group.push({ key, info: store.get("i:" + key) || {} });
      groups.set(id, group);
    }
    return [...groups].map(([id, group]) => {
      group.sort((a, b) => (b.info.at || 0) - (a.info.at || 0));
      const info = group[0].info;
      return {
        keys: group.map(record => record.key),
        id,
        at: info.at || 0,
        owner: info.owner ? ownerName(info.owner, info.name) : "",
        text: info.text || "",
        kind: [...new Set(group.map(record => record.info.kind || "Post"))].join(", "),
        link: info.link || "https://x.com/i/status/" + id,
        thumb: group.map(record => record.info.thumb).find(Boolean) || "",
      };
    }).sort((a, b) => b.at - a.at);
  }

  function openDownloads() {
    if (document.querySelector(HOST_TAG + "[data-panel]")) return;
    const lines = downloadLines();
    const host = document.createElement(HOST_TAG);
    host.dataset.panel = "";
    /* What had the focus gets it back when the panel closes. */
    const opener = document.activeElement;
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;
    const panel = document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "X downloads");
    const header = document.createElement("header");
    const title = document.createElement("h2");
    title.textContent = "X downloads";
    const count = document.createElement("span");
    count.className = "count";
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Search by account, text or kind";
    search.setAttribute("aria-label", search.placeholder);
    const close = document.createElement("button");
    close.className = "close";
    close.title = "Close (Esc)";
    close.setAttribute("aria-label", "Close");
    close.append(panelIcon("close"));
    header.append(title, count, search, close);
    const list = document.createElement("div");
    list.className = "list";
    panel.append(header, list);
    root.append(style, panel);

    let shown = PAGE_SIZE;
    const matching = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      return lines.filter(line => {
        const text = (line.owner + " " + line.text + " " + line.kind + " " + line.id).toLowerCase();
        return words.every(word => text.includes(word));
      });
    };
    const showCount = found => {
      count.textContent = found === lines.length ? lines.length + "" : found + " of " + lines.length;
    };
    const render = () => {
      const found = matching();
      showCount(found.length);
      list.textContent = "";
      if (!found.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = lines.length ? "Nothing matches the search." : "Nothing has been downloaded yet.";
        list.append(empty);
        return;
      }
      let section = null;
      for (const line of found.slice(0, shown)) {
        const name = line.at ? new Date(line.at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : "Earlier";
        if (name !== section) {
          section = name;
          const heading = document.createElement("div");
          heading.className = "section";
          heading.textContent = name;
          list.append(heading);
        }
        list.append(renderLine(line));
      }
      if (found.length > shown) {
        const more = document.createElement("button");
        more.className = "more";
        more.textContent = "Show " + Math.min(PAGE_SIZE, found.length - shown) + " more";
        more.addEventListener("click", () => {
          shown += PAGE_SIZE;
          render();
        });
        list.append(more);
      }
    };
    const renderLine = line => {
      const row = document.createElement("div");
      row.className = "row";
      const thumb = document.createElement("div");
      thumb.className = "thumb";
      if (line.thumb) thumb.style.backgroundImage = "url(\"" + line.thumb + "\")";
      else thumb.append(panelIcon("picture"));
      const main = document.createElement("div");
      main.className = "main";
      const top = document.createElement("div");
      top.className = "top";
      const owner = document.createElement("span");
      owner.className = "owner";
      owner.textContent = line.owner || line.id;
      const kind = document.createElement("span");
      kind.className = "kind";
      kind.textContent = line.kind;
      top.append(owner, kind);
      main.append(top);
      if (line.text) {
        const text = document.createElement("div");
        text.className = "text";
        text.textContent = line.text;
        text.title = line.text;
        main.append(text);
      }
      const when = document.createElement("span");
      when.className = "when";
      if (line.at) {
        when.textContent = new Date(line.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
        when.title = new Date(line.at).toLocaleString();
      }
      const link = document.createElement("a");
      link.href = line.link;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Open ↗";
      const remove = document.createElement("button");
      remove.className = "remove";
      remove.title = "Forget this download (its button is no longer blue; the files stay)";
      remove.setAttribute("aria-label", remove.title);
      remove.append(panelIcon("remove"));
      remove.addEventListener("click", () => {
        for (const key of line.keys) forgetDownload(key);
        lines.splice(lines.indexOf(line), 1);
        const index = [...list.querySelectorAll(".remove")].indexOf(remove);
        row.remove();
        showCount(matching().length);
        const left = list.querySelectorAll(".remove");
        (left[Math.min(index, left.length - 1)] || search).focus({ preventScroll: true });
      });
      row.append(thumb, main, when, link, remove);
      return row;
    };

    const shut = () => {
      host.remove();
      document.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    const onKey = event => {
      /* Tab stays within the panel. */
      if (event.key === "Tab") {
        const stops = [...root.querySelectorAll("input, button, a[href]")];
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (!root.activeElement || root.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        shut();
      }
    };
    document.addEventListener("keydown", onKey, true);
    close.addEventListener("click", shut);
    host.addEventListener("click", event => {
      if (event.composedPath()[0] === host) shut();
    });
    /* Keys typed in the search box don't reach X (its keyboard shortcuts). */
    for (const type of ["keydown", "keyup", "keypress"]) host.addEventListener(type, event => event.stopPropagation());
    search.addEventListener("input", () => {
      shown = PAGE_SIZE;
      render();
    });
    render();
    document.documentElement.append(host);
    search.focus();
  }

  /* ---------- Start ---------- */

  /* The listener starts at once (as a userscript, before X's own code); the buttons once the
     page has a body. Each bookmarklet click turns the buttons on or off. */
  function start() {
    if (!/(^|\.)(x|twitter)\.com$/.test(location.hostname)) {
      alert("X Downloader only works on x.com.");
      return;
    }
    startListening();
    console.info(LOG, "version " + VERSION);
    if (page.__xDownloader) {
      page.__xDownloader.stop();
      page.__xDownloader = null;
      toast("X Downloader is off.");
      return;
    }
    if (typeof GM_registerMenuCommand === "function") GM_registerMenuCommand("Downloads", openDownloads);
    const begin = () => {
      page.__xDownloader = startButtons();
      if (!AUTO_START) toast("X Downloader is on. Click the bookmarklet again to turn it off.");
    };
    if (document.body) begin();
    else document.addEventListener("DOMContentLoaded", begin, { once: true });
  }

  /* Exposed for smoke-test.js only. */
  if (page.__xDownloaderTest) page.__xDownloaderTest({ fromApi, fromEmbed, fromPlayer, downloadPost, collectText, posts, mediaOf, fileBase, embedToken, idOfArticle, mediaTarget, viewerTarget, viewerRight, startButtons,
    shared, downloadAll, postDone, bottomCursor, isDownloaded, markDownloaded, downloadLines, forgetDownload });

  try {
    start();
  } catch (error) {
    console.error(LOG, error);
    alert("Something went wrong: " + error.message);
  }
})();
