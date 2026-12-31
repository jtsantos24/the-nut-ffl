/* Single site-wide coordinator for all Nutcast and other media playback. */
(function () {
  "use strict";
  if (window.NutMedia) return;

  const known = new Set();
  const constructed = new WeakSet();
  const pairs = new WeakMap();
  const pendingSeeks = new WeakMap();

  function isMedia(el) {
    return !!el && (el.tagName === "VIDEO" || el.tagName === "AUDIO") && typeof el.pause === "function";
  }
  function pause(el) {
    if (!el) return;
    try { if (!el.paused) el.pause(); } catch (_) {}
  }
  function allMedia() {
    const all = new Set(document.querySelectorAll("video, audio"));
    known.forEach(el => {
      if (!el.isConnected && el.paused && !constructed.has(el)) known.delete(el);
      else all.add(el);
    });
    return all;
  }
  function pauseExcept(current) {
    allMedia().forEach(el => { if (el !== current) pause(el); });
  }
  function pauseAll() {
    pauseExcept(null);
  }
  function register(el) {
    if (isMedia(el)) known.add(el);
    return el;
  }

  function position(el) {
    if (!el) return 0;
    const pending = pendingSeeks.get(el);
    if (pending && el.readyState === 0) return pending.time;
    return Number.isFinite(el.currentTime) ? el.currentTime : 0;
  }
  function seek(el, time) {
    if (!el || el.error || !Number.isFinite(time)) return;
    if (Number.isFinite(el.duration) && el.duration > 0) time = Math.min(time, el.duration);
    time = Math.max(0, time);
    const previous = pendingSeeks.get(el);
    if (previous) el.removeEventListener("loadedmetadata", previous.handler);
    pendingSeeks.delete(el);
    try { el.currentTime = time; } catch (_) {}
    if (el.readyState === 0) {
      const pending = {
        time: time,
        handler: function () {
          if (pendingSeeks.get(el) !== pending) return;
          pendingSeeks.delete(el);
          // Reapply only if the browser discarded the seek made before metadata loaded.
          if (Math.abs(el.currentTime - pending.time) > 1.5) {
            try {
              el.currentTime = Number.isFinite(el.duration) ? Math.min(pending.time, el.duration) : pending.time;
            } catch (_) {}
          }
        }
      };
      pendingSeeks.set(el, pending);
      el.addEventListener("loadedmetadata", pending.handler, { once: true });
    }
  }
  function transfer(pair, to) {
    if (!pair || !to || !pair.audio) return;
    const from = pair.owner;
    if (from && from !== to) {
      // A failed video may reset its clock; keep the last known position in that case.
      const time = from === pair.video && pair.failed && !position(from) ? pair.failureTime : position(from);
      if (!(to === pair.video && pair.failed)) seek(to, time);
    }
    pair.owner = to;
  }
  function safePlay(el) {
    if (!el) return;
    try {
      const p = el.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch (_) {}
  }

  function findPairRoot(el) {
    if (el.id === "dsHomeVideo" || el.closest("#dsHomeAudioOnly")) {
      return {
        video: document.getElementById("dsHomeVideo"),
        panel: document.getElementById("dsHomeAudioOnly"),
        button: document.getElementById("dsHomeAudioOnlyBtn")
      };
    }
    if (el.id === "dsNutcastVideo" || el.closest("#dsNutcastAudioOnly")) {
      return {
        video: document.getElementById("dsNutcastVideo"),
        panel: document.getElementById("dsNutcastAudioOnly"),
        button: document.getElementById("dsNutcastAudioOnlyBtn")
      };
    }
    const legacy = el.closest(".nutcast-player");
    if (legacy) {
      const video = legacy.querySelector("video");
      const panel = legacy.querySelector("details.nutcast-audio-only");
      if (video) return { video: video, panel: panel, button: null };
    }
    return null;
  }
  function getPair(el) {
    if (!el || !(el instanceof Element)) return null;
    if (pairs.has(el)) return pairs.get(el);
    const root = findPairRoot(el);
    if (!root || !root.video) return null;
    if (pairs.has(root.video)) return pairs.get(root.video);
    const audio = root.panel ? root.panel.querySelector("audio") : null;
    const videoSource = root.video.querySelector("source");
    const videoSrc = root.video.getAttribute("src") || (videoSource && videoSource.getAttribute("src")) || "";
    const audioSrc = audio ? (audio.getAttribute("src") || "") : "";
    const pair = {
      video: root.video,
      audio: audio,
      panel: root.panel,
      button: root.button,
      owner: root.video,
      failed: false,
      failureTime: 0,
      message: null,
      separateAudio: !!audio && !!audioSrc && new URL(audioSrc, document.baseURI).href !== new URL(videoSrc, document.baseURI).href,
      // All audio panels are rendered closed; the first toggle may occur before this pair is created.
      panelOpen: false
    };
    pairs.set(pair.video, pair);
    if (audio) pairs.set(audio, pair);
    return pair;
  }
  function setPanel(pair, open) {
    if (!pair.panel) return;
    pair.panelOpen = open;
    if (pair.panel.tagName === "DETAILS") pair.panel.open = open;
    else pair.panel.hidden = !open;
    if (pair.button) {
      pair.button.setAttribute("aria-expanded", open ? "true" : "false");
      pair.button.innerHTML = open ? "&#127911; Hide audio player" : "&#127911; Listen to audio only";
    }
  }

  function claim(el) {
    if (!isMedia(el)) return;
    register(el);
    const pair = getPair(el);
    if (pair && pair.audio) transfer(pair, el);
    pauseExcept(el);
  }

  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    claim(this);
    return nativePlay.apply(this, arguments);
  };

  // Native media controls do not necessarily call the JavaScript play() method.
  document.addEventListener("play", function (e) {
    const el = e.target;
    if (isMedia(el) && !el.paused) claim(el);
  }, true);

  function wrapAudio(el) {
    constructed.add(el);
    register(el);
    el.addEventListener("play", function () {
      if (!el.paused) claim(el);
    });
    return el;
  }
  if (typeof window.Audio === "function") {
    const NativeAudio = window.Audio;
    const CoordinatedAudio = new Proxy(NativeAudio, {
      construct(target, args, newTarget) {
        const el = Reflect.construct(target, args, newTarget === CoordinatedAudio ? target : newTarget);
        return wrapAudio(el);
      }
    });
    window.Audio = CoordinatedAudio;
  }

  function switchPanel(pair, open, startPlayback) {
    if (!pair || !pair.audio || !pair.panel) return;
    if (open) {
      pause(pair.video);
      transfer(pair, pair.audio);
      setPanel(pair, true);
      if (startPlayback) safePlay(pair.audio);
      return;
    }
    const audioWasPlaying = !pair.audio.paused;
    pause(pair.audio);
    if (!pair.failed) transfer(pair, pair.video);
    setPanel(pair, false);
    if (startPlayback && audioWasPlaying && !pair.failed) safePlay(pair.video);
  }

  document.addEventListener("click", function (e) {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const btn = target.closest("#dsHomeAudioOnlyBtn, #dsNutcastAudioOnlyBtn");
    if (!btn) return;
    const id = btn.getAttribute("aria-controls");
    const panel = id && document.getElementById(id);
    const audio = panel && panel.querySelector("audio");
    const pair = audio && getPair(audio);
    if (pair) switchPanel(pair, panel.hidden, true);
  });

  document.addEventListener("toggle", function (e) {
    const details = e.target;
    if (!(details instanceof HTMLDetailsElement) || !details.classList.contains("nutcast-audio-only")) return;
    const video = details.closest(".nutcast-player")?.querySelector("video");
    const pair = video && getPair(video);
    if (!pair || pair.panelOpen === details.open) return;
    // The legacy archive player keeps its existing manual-start audio controls.
    switchPanel(pair, details.open, false);
  }, true);

  function showVideoError(video) {
    const pair = getPair(video);
    if (!pair || !video.isConnected) return;
    if (pair.failed) return;
    pair.failureTime = position(video) || pair.failureTime || 0;
    if (pair.owner === video && pair.audio && pair.separateAudio && pair.failureTime > 0) {
      seek(pair.audio, pair.failureTime);
      pair.owner = pair.audio;
    }
    pair.failed = true;
    pause(video);

    const frame = video.parentElement;
    const message = document.createElement("div");
    message.className = "nut-video-error";
    message.setAttribute("role", "status");
    message.textContent = pair.separateAudio
      ? "Video unavailable — listen to the audio instead"
      : "Video unavailable. Please try again later.";
    pair.message = message;
    video.classList.add("nut-video-failed");
    if (frame) {
      frame.classList.add("nut-video-frame-failed");
      frame.appendChild(message);
    }
    if (pair.separateAudio) {
      setPanel(pair, true);
      if (pair.audio.error) showAudioError(pair);
    } else if (pair.audio) {
      pause(pair.audio);
      setPanel(pair, false);
      if (pair.button) pair.button.style.display = "none";
      if (pair.panel && pair.panel.tagName === "DETAILS") pair.panel.style.display = "none";
    }
  }
  function showAudioError(pair) {
    if (pair && pair.failed && pair.message) {
      pair.message.textContent = "Video and audio are unavailable. Please try again later.";
    }
  }

  // Source errors do not bubble, so listen during capture.
  document.addEventListener("error", function (e) {
    const target = e.target;
    if (!target || !(target instanceof Element)) return;
    if (target.tagName === "VIDEO") {
      showVideoError(target);
    } else if (target.tagName === "SOURCE" && target.parentElement && target.parentElement.tagName === "VIDEO") {
      const video = target.parentElement;
      const sources = Array.from(video.querySelectorAll(":scope > source"));
      if (sources[sources.length - 1] === target) showVideoError(video);
    } else if (target.tagName === "AUDIO") {
      showAudioError(getPair(target));
    }
  }, true);

  window.addEventListener("popstate", pauseAll, true);
  window.addEventListener("hashchange", pauseAll, true);
  ["pushState"].forEach(function (method) {
    const original = history[method];
    history[method] = function () {
      const result = original.apply(this, arguments);
      pauseAll();
      return result;
    };
  });

  window.NutMedia = { pauseAll: pauseAll };
})();
