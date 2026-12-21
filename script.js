/**
 * Imran Khan Portfolio — Interactive Canvas & UI Engine
 * Features:
 * - Chunked / Async 240-Frame Preload Engine (instant first 5 frames, streaming batches of 15 via requestIdleCallback)
 * - High-DPI Canvas Rendering Engine with aspect-ratio cover-fit centered algorithm
 * - Passive RAF-throttled scroll driving 60fps synchronization across mobile and desktop
 * - Dead-center portal lock on mobile viewports with no transform overrides
 * - 3D card tilt & parallax micro-interactions
 * - Interactive modals (Work Showcase, Let's Connect)
 * - Dynamic scroll progress synchronization
 */

(function () {
  'use strict';

  // --- Configuration ---
  const TOTAL_FRAMES = 240;
  const FRAME_DIR = './frames';
  const COMPACT_BREAKPOINT = 1024;
  // Smooth delta-time-normalized glide factor across 60Hz / 120Hz / 144Hz screens
  const LERP_FACTOR = 0.11;

  // --- DOM Elements ---
  const canvas = document.getElementById('animation-canvas');
  const ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
  const loader = document.getElementById('loader');
  const loaderBar = document.getElementById('loader-progress-bar');
  const loaderPercent = document.getElementById('loader-percent');
  const loaderCount = document.getElementById('loader-count');
  const progressLine = document.getElementById('progress-line');
  const bottomScrubBar = document.getElementById('bottom-scrub-bar');
  const experienceOrbit = document.querySelector('.experience-orbit');

  // Navigation & Views
  const btnDownloadResume = document.getElementById('btn-download-resume');
  const menuToggle = document.getElementById('menu-toggle');
  const mobileDrawer = document.getElementById('mobile-drawer');
  const drawerClose = document.getElementById('drawer-close');
  const navLinks = document.querySelectorAll('.nav-link');
  const navPillIndicator = document.getElementById('nav-pill-indicator');
  const mobileLinks = document.querySelectorAll('.mobile-link');
  const prefersReducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const prefersReducedMotion = () => Boolean(prefersReducedMotionQuery && prefersReducedMotionQuery.matches);
  const tiltBadges = document.querySelectorAll('[data-tilt]');
  const experienceFilters = document.querySelectorAll('[data-experience-filter]');
  const experienceCards = document.querySelectorAll('[data-experience-category]');
  const archiveToggle = document.getElementById('archive-toggle');
  const archivePanel = document.getElementById('archive-panel');
  const viewTriggers = document.querySelectorAll('[data-view-target]');
  const viewPanels = document.querySelectorAll('[data-view-panel]');
  const stageOnlyElements = document.querySelectorAll('[data-stage-only]');
  const portfolioContainer = document.querySelector('.portfolio-container');
  const contactForm = document.getElementById('contact-form');

  // --- State & Pipeline Constants ---
  const STATUS = {
    UNREQUESTED: 0,
    QUEUED: 1,
    LOADING: 2,
    READY: 3,
    FAILED: -1,
  };

  // --- State Variables ---
  const images = new Array(TOTAL_FRAMES);
  const frameStatus = new Int8Array(TOTAL_FRAMES);
  const frameLastAccess = new Uint32Array(TOTAL_FRAMES);
  let globalAccessCounter = 0;

  const loadQueue = []; // Unique queued frame indices
  const isCompactInitial = typeof window !== 'undefined' && window.innerWidth <= COMPACT_BREAKPOINT;
  const MAX_CONCURRENT = isCompactInitial ? 6 : 10; // Fast parallel background streaming for zero scroll stutter
  const MAX_CACHED_FRAMES = TOTAL_FRAMES; // Keep all 240 frames permanently in memory for 0ms lag-free recall

  let activeDownloads = 0;
  let loadedCount = 0;
  let isLoaderDismissed = false;
  let currentFrame = 0;
  let targetFrame = 0;
  let scrollDirection = 1; // +1 = forward, -1 = backward
  let lastDrawnFrame = -1;
  let lastDrawnWasExact = false;
  let rafId = null;
  let activeView = null;
  let returnFocus = null;
  let scrollTicking = false;
  let cachedMaxScroll = 0;

  // Format frame URL (frame 0 uses high-priority lightweight WebP)
  function getFrameUrl(index) {
    if (index === 0) {
      return `${FRAME_DIR}/frame_0001.webp`;
    }
    const padded = String(index + 1).padStart(4, '0');
    return `${FRAME_DIR}/frame_${padded}.jpg`;
  }

  function evictFarthestFrames() {
    // Keep all 240 frames permanently in memory for instant 0ms recall without re-fetching
  }

  // --- 1. Immediate Multi-Pass Keyframe Streaming Engine ---
  function enqueueFrame(index) {
    if (index < 0 || index >= TOTAL_FRAMES) return;
    if (frameStatus[index] === STATUS.UNREQUESTED) {
      frameStatus[index] = STATUS.QUEUED;
      loadQueue.push(index);
    }
  }

  // Calculate dynamic priority score (lower score = higher urgent priority)
  // Ensures immediate vicinity of scroll target downloads first, backed by full 360-degree stride-4 keyframes
  function calculateFramePriority(idx, target, dir) {
    const diff = idx - target;
    const absDiff = Math.abs(diff);

    // Immediate proximity to current scroll target always has absolute highest priority:
    if (absDiff <= 6) {
      if ((dir >= 0 && diff >= 0) || (dir < 0 && diff <= 0)) {
        return absDiff;
      }
      return 8 + absDiff;
    }

    if (absDiff <= 16) {
      return 20 + absDiff;
    }

    // Prioritize stride-4 keyframes so user gets instant 360° coverage in <300ms:
    if (idx % 4 === 0) {
      return 45 + Math.floor(absDiff / 4);
    }
    // Then stride-2 keyframes:
    if (idx % 2 === 0) {
      return 90 + Math.floor(absDiff / 2);
    }
    // Then remaining odd frames:
    return 150 + absDiff;
  }

  function processQueue() {
    if (loadQueue.length === 0) return;

    const target = Math.round(targetFrame);
    const dir = scrollDirection;

    while (activeDownloads < MAX_CONCURRENT && loadQueue.length > 0) {
      let bestQueueIndex = 0;
      let bestScore = calculateFramePriority(loadQueue[0], target, dir);

      for (let i = 1; i < loadQueue.length; i++) {
        const score = calculateFramePriority(loadQueue[i], target, dir);
        if (score < bestScore) {
          bestScore = score;
          bestQueueIndex = i;
        }
      }

      const idx = loadQueue.splice(bestQueueIndex, 1)[0];
      frameStatus[idx] = STATUS.LOADING;
      activeDownloads++;

      startFrameDownload(idx);
    }
  }

  function startFrameDownload(idx) {
    const url = getFrameUrl(idx);

    const onComplete = (drawable, success) => {
      activeDownloads--;

      if (success && drawable) {
        images[idx] = drawable;
        frameStatus[idx] = STATUS.READY;
        frameLastAccess[idx] = ++globalAccessCounter;
        loadedCount++;

        updateLoaderProgress();

        if (idx === 0 && lastDrawnFrame === -1) {
          resizeCanvas();
          drawFrame(0);
        }

        // When a frame arrives that matches or is closer to the current scroll target, re-render immediately
        const currentRound = Math.round(currentFrame);
        const distToCurrent = Math.abs(idx - currentRound);
        const currentPaintedDist = lastDrawnFrame >= 0 ? Math.abs(lastDrawnFrame - currentRound) : 999;

        if (idx === currentRound || (!lastDrawnWasExact && distToCurrent <= currentPaintedDist)) {
          requestRender();
        }
      } else {
        frameStatus[idx] = STATUS.FAILED;
        images[idx] = null;
      }

      processQueue();
    };

    // Fast off-main-thread createImageBitmap decoding or native async image
    if (typeof window.createImageBitmap === 'function' && typeof window.fetch === 'function') {
      fetch(url)
        .then(res => {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.blob();
        })
        .then(blob => createImageBitmap(blob))
        .then(bitmap => {
          onComplete(bitmap, true);
        })
        .catch(() => {
          downloadFallbackImage(idx, url, onComplete);
        });
    } else {
      downloadFallbackImage(idx, url, onComplete);
    }
  }

  function downloadFallbackImage(idx, url, onComplete) {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode()
          .then(() => onComplete(img, true))
          .catch(() => onComplete(img, img.naturalWidth > 0));
      } else {
        onComplete(img, img.naturalWidth > 0);
      }
    };
    img.onerror = () => onComplete(null, false);
    img.src = url;
  }

  function updateLoaderProgress() {
    if (loader && !isLoaderDismissed) {
      const percent = Math.min(100, Math.floor((loadedCount / TOTAL_FRAMES) * 100));
      if (loaderBar) loaderBar.style.width = `${percent}%`;
      if (loaderPercent) loaderPercent.textContent = `${percent}%`;
      if (loaderCount) loaderCount.textContent = `${loadedCount} / ${TOTAL_FRAMES}`;
    }
  }

  function dismissLoader() {
    isLoaderDismissed = true;
    if (loader) {
      loader.classList.add('loaded');
      loader.style.display = 'none';
    }
    requestRender();
  }

  // Instant Hero Paint: Reuse the already-preloaded LCP poster image for Frame 0 (zero duplicate fetch)
  function preloadInitialFrames() {
    const posterImg = document.getElementById('hero-lcp-poster');
    if (posterImg) {
      const attachPoster = () => {
        if (posterImg.naturalWidth > 0 && !images[0]) {
          images[0] = posterImg;
          frameStatus[0] = STATUS.READY;
          frameLastAccess[0] = ++globalAccessCounter;
          loadedCount = Math.max(loadedCount, 1);
          drawFrame(0);
        }
      };
      if (posterImg.complete && posterImg.naturalWidth > 0) {
        attachPoster();
      } else {
        posterImg.addEventListener('load', attachPoster, { once: true });
      }
      return;
    }
    enqueueFrame(0);
    processQueue();
  }

  let isBackgroundLoadingStarted = false;
  function startDeferredFrameLoading() {
    if (isBackgroundLoadingStarted) return;
    isBackgroundLoadingStarted = true;

    // Pass 1: Stride 8 keyframes immediately for instant 360-degree scrub coverage
    for (let i = 8; i < TOTAL_FRAMES; i += 8) {
      enqueueFrame(i);
    }
    processQueue();

    // Pass 2: Stride 4 intermediate keyframes shortly after
    setTimeout(() => {
      for (let i = 4; i < TOTAL_FRAMES; i += 8) {
        enqueueFrame(i);
      }
      processQueue();
    }, 250);

    // Pass 3: Remaining stride 2 & odd frames for silky 60fps detail
    setTimeout(() => {
      for (let i = 2; i < TOTAL_FRAMES; i += 4) {
        enqueueFrame(i);
      }
      for (let i = 1; i < TOTAL_FRAMES; i += 2) {
        enqueueFrame(i);
      }
      processQueue();
    }, 550);
  }

  // Contiguous direction-aware lookahead buffer when user scrolls
  function ensureFramesAround(target) {
    const center = Math.round(target);
    const lookahead = 14;
    const lookbehind = 6;

    if (scrollDirection >= 0) {
      for (let r = 0; r <= lookahead; r++) enqueueFrame(center + r);
      for (let r = 1; r <= lookbehind; r++) enqueueFrame(center - r);
    } else {
      for (let r = 0; r <= lookahead; r++) enqueueFrame(center - r);
      for (let r = 1; r <= lookbehind; r++) enqueueFrame(center + r);
    }
    processQueue();
  }

  // Find exact loaded frame or closest available contiguous loaded keyframe
  function findClosestLoadedFrame(targetIdx) {
    if (images[targetIdx]) {
      frameLastAccess[targetIdx] = ++globalAccessCounter;
      return { img: images[targetIdx], isExact: true, index: targetIdx };
    }

    for (let offset = 1; offset < TOTAL_FRAMES; offset++) {
      const forward = targetIdx + offset;
      const backward = targetIdx - offset;
      const first = scrollDirection >= 0 ? forward : backward;
      const second = scrollDirection >= 0 ? backward : forward;

      if (first >= 0 && first < TOTAL_FRAMES && images[first]) {
        frameLastAccess[first] = ++globalAccessCounter;
        return { img: images[first], isExact: false, index: first };
      }
      if (second >= 0 && second < TOTAL_FRAMES && images[second]) {
        frameLastAccess[second] = ++globalAccessCounter;
        return { img: images[second], isExact: false, index: second };
      }
    }

    return images[0] ? { img: images[0], isExact: false, index: 0 } : null;
  }

  // --- 2. Responsive Hero Layout Cleanup (CSS owns responsive breakpoints cleanly) ---
  function applyMobileHeroLock() {
    const canvasEl = document.getElementById('animation-canvas');
    const posterEl = document.getElementById('hero-lcp-poster');
    const visualEl = document.querySelector('.hero-right-visual');
    const haloEl = document.querySelector('.halo-portal-container');
    const orbitEl = document.querySelector('.experience-orbit');

    if (posterEl) posterEl.removeAttribute('style');
    if (canvasEl) canvasEl.removeAttribute('style');
    if (visualEl) visualEl.removeAttribute('style');
    if (haloEl) haloEl.removeAttribute('style');
    if (orbitEl) {
      // Preserve --orbit-angle while clearing any legacy inline positioning
      const angle = orbitEl.style.getPropertyValue('--orbit-angle');
      orbitEl.removeAttribute('style');
      if (angle) orbitEl.style.setProperty('--orbit-angle', angle);
    }
  }

  // --- 2. High-Performance Canvas Rendering Engine ---
  function resizeCanvas() {
    if (!canvas || !ctx) return;
    applyMobileHeroLock();
    const isCompact = window.innerWidth <= COMPACT_BREAKPOINT;

    let targetW, targetH;
    if (isCompact) {
      const size = window.innerWidth <= 768 ? 178 : 204;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      targetW = Math.round(size * dpr);
      targetH = Math.round(size * dpr);
    } else {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const dw = window.innerWidth;
      const dh = window.innerHeight;
      targetW = Math.min(1920, Math.round(dw * dpr));
      targetH = Math.min(1080, Math.round(dh * dpr));
    }

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      lastDrawnFrame = -1;
      lastDrawnWasExact = false;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = isCompact ? 'high' : 'medium';

    updateMaxScroll();

    const frameIdx = Math.round(currentFrame);
    drawFrame(frameIdx);
  }

  function drawFrame(frameIndex) {
    if (!canvas || !ctx) return;
    const clampedIndex = Math.max(0, Math.min(TOTAL_FRAMES - 1, frameIndex));
    const result = findClosestLoadedFrame(clampedIndex);

    if (!result || !result.img) return;
    const { img, isExact } = result;

    const cw = canvas.width;
    const ch = canvas.height;
    const iw = img.naturalWidth || img.width || 1280;
    const ih = img.naturalHeight || img.height || 720;

    const isCompact = window.innerWidth <= COMPACT_BREAKPOINT;

    if (isCompact || Math.abs(cw - ch) < 15) {
      // Mobile / Tablet 1:1 circular portrait framed cleanly on the face
      if (Math.abs(iw - ih) < 5) {
        ctx.drawImage(img, 0, 0, iw, ih, 0, 0, cw, ch);
      } else {
        const focusX = iw * 0.495;
        const focusY = ih * 0.365;
        const cropSize = ih * 0.66;
        let sx = focusX - cropSize / 2;
        let sy = focusY - cropSize / 2;
        const sw = cropSize;
        const sh = cropSize;

        sx = Math.max(0, Math.min(iw - sw, sx));
        sy = Math.max(0, Math.min(ih - sh, sy));

        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
      }
    } else {
      // Desktop widescreen: clean cover-fit with face centered & elevated above stats bar
      const scale = Math.max(cw / iw, ch / ih);
      const nw = iw * scale;
      const nh = ih * scale;
      const ox = (cw - nw) / 2;
      const oy = (ch - nh) * 0.25;

      ctx.drawImage(img, ox, oy, nw, nh);
    }

    lastDrawnFrame = clampedIndex;
    lastDrawnWasExact = isExact;
    updateScrollBars(clampedIndex);
  }

  let lastPercentString = '';
  let lastOrbitAngle = -999;

  function updateOrbitAngle(frameIndex) {
    if (!experienceOrbit) return;
    const progress = frameIndex / (TOTAL_FRAMES - 1);
    const angle = progress * 360;
    if (Math.abs(angle - lastOrbitAngle) >= 0.1) {
      lastOrbitAngle = angle;
      experienceOrbit.style.setProperty('--orbit-angle', `${angle.toFixed(2)}deg`);
    }
  }

  function updateScrollBars(frameIndex) {
    const progress = frameIndex / (TOTAL_FRAMES - 1);
    const progressPercent = `${(progress * 100).toFixed(1)}%`;

    if (progressPercent !== lastPercentString) {
      lastPercentString = progressPercent;
      if (!activeView) {
        setScrollProgress(progress);
      }
      if (bottomScrubBar) bottomScrubBar.style.width = progressPercent;
    }

    updateOrbitAngle(frameIndex);
  }

  let lastProgressScale = -1;
  function setScrollProgress(fraction) {
    if (!progressLine) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
    if (Math.abs(clamped - lastProgressScale) < 0.0005) return;
    lastProgressScale = clamped;
    progressLine.style.transform = `scaleX(${clamped.toFixed(4)})`;
  }

  function positionNavPill(activeLink, options = {}) {
    if (!navPillIndicator) return;
    if (!activeLink || !activeLink.offsetWidth) {
      navPillIndicator.classList.remove('is-visible');
      return;
    }

    const x = activeLink.offsetLeft;
    const w = activeLink.offsetWidth;
    const wasVisible = navPillIndicator.classList.contains('is-visible');
    const shouldSnap = Boolean(options.immediate || !wasVisible || prefersReducedMotion());

    if (shouldSnap) {
      navPillIndicator.classList.add('no-transition');
      navPillIndicator.style.transform = `translate3d(${x}px, 0, 0)`;
      navPillIndicator.style.width = `${w}px`;
      void navPillIndicator.offsetWidth;
      navPillIndicator.classList.remove('no-transition');
      navPillIndicator.classList.add('is-visible');
    } else {
      navPillIndicator.style.transform = `translate3d(${x}px, 0, 0)`;
      navPillIndicator.style.width = `${w}px`;
      navPillIndicator.classList.add('is-visible');
    }
  }

  function updateActiveNavLink(activeSection = null, options = {}) {
    let activeDesktopLink = null;
    [...navLinks, ...mobileLinks].forEach(link => {
      const isTarget = link.getAttribute('data-section') === activeSection;
      link.classList.toggle('active', isTarget);
      if (isTarget && link.classList.contains('nav-link')) {
        activeDesktopLink = link;
      }
      const legacyDot = link.querySelector('.active-dot');
      if (legacyDot) legacyDot.remove();
    });
    positionNavPill(activeDesktopLink, options);
  }

  function triggerDirectionalSlide(targets, direction, options = {}) {
    if (!direction || prefersReducedMotion()) return;
    const list = (Array.isArray(targets) ? targets : [targets]).filter(el => el && el.isConnected);
    if (!list.length) return;
    const cls = (direction === 'left' || direction === 'prev') ? 'slide-enter-left' : 'slide-enter-right';

    list.forEach(el => {
      el.classList.remove('slide-enter-left', 'slide-enter-right', 'motion-stagger-enter');
      el.style.removeProperty('--slide-stagger');
    });
    void list[0].offsetWidth;

    list.forEach((el, idx) => {
      if (options.stagger) {
        el.style.setProperty('--slide-stagger', String(Math.min(idx, 6)));
      }
      el.classList.add(cls);
      el.addEventListener('animationend', () => {
        el.classList.remove('slide-enter-left', 'slide-enter-right');
        el.style.removeProperty('--slide-stagger');
      }, { once: true });
    });
  }

  const SECTION_STAGGER_SELECTOR = [
    '.about-summary',
    '.about-entry',
    '.cert-chip',
    '.institution-panel',
    '.flagship-card:not([hidden])',
    '.gym-demo-note',
    '.archive-item:not([hidden])',
    '.service-card',
    '.process-step',
    '.experience-card:not([hidden])',
    '.contact-form',
    '.contact-info-card',
    '.social-link'
  ].join(', ');

  function triggerSectionEntrance(panel) {
    if (!panel || prefersReducedMotion()) return;
    const items = [...panel.querySelectorAll(SECTION_STAGGER_SELECTOR)];
    if (!items.length) return;

    items.forEach(el => {
      el.classList.remove('motion-stagger-enter', 'slide-enter-left', 'slide-enter-right');
    });
    void panel.offsetWidth;

    items.forEach((el, idx) => {
      el.style.setProperty('--stagger-index', String(Math.min(idx, 10)));
      el.classList.add('motion-stagger-enter');
      el.addEventListener('animationend', () => {
        el.classList.remove('motion-stagger-enter');
      }, { once: true });
    });
  }

  function initSectionScrollAndObservers() {
    // Sync 2px GPU progress line while scrolling inside any open section view
    viewPanels.forEach(panel => {
      let panelScrollTicking = false;
      panel.addEventListener('scroll', () => {
        if (panel !== activeView || panelScrollTicking) return;
        panelScrollTicking = true;
        requestAnimationFrame(() => {
          const maxScroll = Math.max(1, panel.scrollHeight - panel.clientHeight);
          setScrollProgress(panel.scrollTop / maxScroll);
          panelScrollTicking = false;
        });
      }, { passive: true });
    });

    // IntersectionObserver sync for active section nav pill indicator
    if ('IntersectionObserver' in window && viewPanels.length) {
      const sectionObserver = new IntersectionObserver(entries => {
        let bestEntry = null;
        entries.forEach(entry => {
          if (entry.isIntersecting && !entry.target.hidden) {
            if (!bestEntry || entry.intersectionRatio > bestEntry.intersectionRatio) {
              bestEntry = entry;
            }
          }
        });
        if (bestEntry && bestEntry.target.id) {
          const currentActive = document.querySelector('#nav-menu .nav-link.active')?.getAttribute('data-section');
          if (currentActive !== bestEntry.target.id) {
            updateActiveNavLink(bestEntry.target.id);
          }
        }
      }, { threshold: [0.15, 0.4] });

      viewPanels.forEach(panel => sectionObserver.observe(panel));
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        const currentActive = document.querySelector('#nav-menu .nav-link.active');
        if (currentActive) positionNavPill(currentActive, { immediate: true });
      });
    }
  }

  // --- 3. Ultra-Smooth On-Demand RAF Animation & Scroll Scrubbing ---
  function scrubFrames(delta) {
    const newTarget = Math.max(0, Math.min(TOTAL_FRAMES - 1, targetFrame + delta));
    if (Math.abs(newTarget - targetFrame) > 0.001) {
      scrollDirection = delta >= 0 ? 1 : -1;
      targetFrame = newTarget;
      ensureFramesAround(targetFrame);
      requestRender();
    }
  }

  let lastRenderTime = 0;

  function render(now) {
    const dt = lastRenderTime ? Math.min(50, Math.max(4, now - lastRenderTime)) : 16.67;
    lastRenderTime = now;
    const delta = targetFrame - currentFrame;
    if (Math.abs(delta) > 0.015) {
      const alpha = 1 - Math.pow(1 - LERP_FACTOR, dt / 16.67);
      currentFrame += delta * alpha;
      const frameToDraw = Math.round(currentFrame);
      if (frameToDraw !== lastDrawnFrame || !lastDrawnWasExact) {
        drawFrame(frameToDraw);
      }
      updateOrbitAngle(currentFrame);
      rafId = requestAnimationFrame(render);
    } else {
      currentFrame = targetFrame;
      const frameToDraw = Math.round(currentFrame);
      if (frameToDraw !== lastDrawnFrame || !lastDrawnWasExact) {
        drawFrame(frameToDraw);
      }
      updateOrbitAngle(currentFrame);
      rafId = null;
      lastRenderTime = 0;
    }
  }

  function requestRender() {
    if (!rafId) {
      lastRenderTime = 0;
      rafId = requestAnimationFrame(render);
    }
  }

  function updateMaxScroll() {
    const docEl = document.documentElement;
    cachedMaxScroll = Math.max(1, (docEl.scrollHeight || document.body.scrollHeight || 1) - window.innerHeight);
  }

  // Zero-Reflow Throttled Scroll Listener (Synchronized for compact vertical scroll)
  function handleScroll() {
    if (scrollTicking) return;
    scrollTicking = true;

    requestAnimationFrame(() => {
      const isCompact = window.innerWidth <= COMPACT_BREAKPOINT;
      if (isCompact) {
        if (cachedMaxScroll <= 0) updateMaxScroll();
        const scrollFraction = Math.min(1, Math.max(0, window.scrollY / cachedMaxScroll));
        const newTarget = Math.min(TOTAL_FRAMES - 1, Math.floor(scrollFraction * (TOTAL_FRAMES - 1)));
        if (Math.abs(newTarget - targetFrame) > 0.01) {
          scrollDirection = newTarget >= targetFrame ? 1 : -1;
          targetFrame = newTarget;
          ensureFramesAround(targetFrame);
          requestRender();
        }
      }
      scrollTicking = false;
    });
  }

  window.addEventListener('scroll', handleScroll, { passive: true });

  // Desktop Mouse Wheel Listener: Butter-smooth kinetic frame glide
  window.addEventListener('wheel', event => {
    if (activeView) return;
    const isCompact = window.innerWidth <= COMPACT_BREAKPOINT;
    if (!isCompact) {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
      scrubFrames(event.deltaY * unit * 0.14);
    }
  }, { passive: false });

  // Touch Interactions: Direct Tactile Scrubbing on Portrait
  let lastTouchX = null;
  let lastTouchY = null;
  let isCanvasTouch = false;

  window.addEventListener('touchstart', event => {
    if (activeView || !event.touches.length) return;
    lastTouchX = event.touches[0].clientX;
    lastTouchY = event.touches[0].clientY;

    const target = event.target;
    const canvasEl = document.getElementById('animation-canvas');
    const visualEl = document.querySelector('.hero-right-visual');
    isCanvasTouch = Boolean(
      (canvasEl && canvasEl.contains(target)) ||
      (visualEl && visualEl.contains(target)) ||
      target.closest('.hero-right-visual') ||
      target.closest('.halo-portal-container') ||
      target.closest('.animation-stage') ||
      target.closest('#animation-canvas')
    );
  }, { passive: true });

  window.addEventListener('touchmove', event => {
    if (activeView || lastTouchY === null || !event.touches.length) return;
    const currentX = event.touches[0].clientX;
    const currentY = event.touches[0].clientY;
    const deltaY = lastTouchY - currentY;
    const deltaX = lastTouchX - currentX;

    if (isCanvasTouch) {
      if (event.cancelable) event.preventDefault();
      scrubFrames(deltaY * 0.36 + deltaX * 0.28);
      lastTouchX = currentX;
      lastTouchY = currentY;
      return;
    }

    const isCompact = window.innerWidth <= COMPACT_BREAKPOINT;
    if (!isCompact) {
      if (event.cancelable) event.preventDefault();
      scrubFrames(deltaY * 0.25);
    } else if (cachedMaxScroll <= 50) {
      scrubFrames(deltaY * 0.28);
    }

    lastTouchX = currentX;
    lastTouchY = currentY;
  }, { passive: false });

  window.addEventListener('touchend', () => {
    lastTouchX = null;
    lastTouchY = null;
    isCanvasTouch = false;
  }, { passive: true });

  window.addEventListener('touchcancel', () => {
    lastTouchX = null;
    lastTouchY = null;
    isCanvasTouch = false;
  }, { passive: true });

  window.addEventListener('resize', () => {
    resizeCanvas();
    const currentActive = document.querySelector('#nav-menu .nav-link.active');
    if (currentActive) positionNavPill(currentActive, { immediate: true });
  }, { passive: true });

  // --- UI Views & Interactions ---
  function setExperienceFilter(filter) {
    experienceFilters.forEach(button => {
      const selected = button.dataset.experienceFilter === filter;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });

    experienceCards.forEach(card => {
      card.hidden = filter !== 'all' && card.dataset.experienceCategory !== filter;
    });
  }

  experienceFilters.forEach(button => {
    button.addEventListener('click', () => setExperienceFilter(button.dataset.experienceFilter));
  });

  // --- Project Category Filtering & Core Skill Highlighting ---
  const projectFilters = document.querySelectorAll('[data-project-filter]');
  const projectCards = document.querySelectorAll('[data-project-category]');
  const archiveSection = document.querySelector('.archive-experiments-section');
  const workSkillBanner = document.getElementById('work-skill-banner');
  const workSkillBannerText = document.getElementById('work-skill-banner-text');
  const workSkillClearBtn = document.getElementById('work-skill-clear');

  const projectFilterOrder = [...projectFilters].map(btn => btn.dataset.projectFilter);
  let activeProjectFilterIndex = 0;

  function pulseTarget(targets, duration = 1250) {
    if (prefersReducedMotion()) return;
    const list = (Array.isArray(targets) ? targets : [targets]).filter(el => el && el.isConnected);
    if (!list.length) return;
    list.forEach(el => {
      el.classList.remove('amber-pulse-target');
    });
    void list[0].offsetWidth;
    list.forEach(el => {
      el.classList.add('amber-pulse-target');
      setTimeout(() => {
        el.classList.remove('amber-pulse-target');
      }, duration);
    });
  }

  function setProjectFilter(filter, options = {}) {
    const { skillTag = '', skillLabel = '', animate = true, includeIds = [] } = options;
    const extraIds = Array.isArray(includeIds) ? includeIds : [];
    const nextIdx = projectFilterOrder.indexOf(filter);
    const shouldSlide = Boolean(
      animate &&
      activeView &&
      activeView.id === 'work' &&
      nextIdx !== -1 &&
      nextIdx !== activeProjectFilterIndex
    );
    const slideDir = nextIdx > activeProjectFilterIndex ? 'right' : 'left';
    if (nextIdx !== -1) activeProjectFilterIndex = nextIdx;

    projectFilters.forEach(button => {
      const selected = button.dataset.projectFilter === filter;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });

    projectCards.forEach(card => {
      const categories = (card.dataset.projectCategory || '').trim().split(/\s+/);
      const pid = card.dataset.projectId || '';
      const matchesCategory = filter === 'all' || categories.includes(filter) || extraIds.includes(pid);
      card.hidden = !matchesCategory;
      card.classList.remove('archive-row-highlight');

      const cardSkillTags = (card.dataset.skillTags || card.dataset.projectCategory || '').trim().split(/\s+/);
      const isHighlighted = Boolean(skillLabel) && matchesCategory && (!skillTag || cardSkillTags.includes(skillTag) || extraIds.includes(pid));
      card.classList.toggle('skill-highlight-match', isHighlighted);
    });

    if (archiveSection) {
      const visibleArchive = archiveSection.querySelectorAll('.archive-item:not([hidden])').length;
      archiveSection.hidden = visibleArchive === 0;
    }

    if (workSkillBanner && workSkillBannerText) {
      if (skillLabel) {
        workSkillBannerText.textContent = `Filtered by skill: ${skillLabel}`;
        workSkillBanner.hidden = false;
      } else {
        workSkillBanner.hidden = true;
      }
    }

    if (shouldSlide) {
      const workSection = document.getElementById('work');
      const visibleCards = workSection
        ? [...workSection.querySelectorAll('.flagship-card:not([hidden]), .gym-demo-note:not([hidden])')]
        : [];
      if (archiveSection && !archiveSection.hidden) visibleCards.push(archiveSection);
      triggerDirectionalSlide(visibleCards, slideDir, { stagger: true });
    }
  }

  projectFilters.forEach(button => {
    button.addEventListener('click', () => setProjectFilter(button.dataset.projectFilter));
  });

  if (workSkillClearBtn) {
    workSkillClearBtn.addEventListener('click', () => setProjectFilter('systems'));
  }

  // --- Detailed Project Specifications Data Repository ---
  const PROJECTS_DATA = {
    'shakir-hotel': {
      title: 'Shakir Hotel — Smart Baithak QR Ordering & Restaurant OS',
      category: '01 / HOSPITALITY & POS · LOCAL WIFI & WEB',
      roleBadge: 'Part of 3 Restaurant Deployments · Web & APK',
      roleClass: 'role-badge-personal',
      status: 'Production Deployment',
      objective: 'Real-time 4-role restaurant operations system built for a 50-baithak dining hall running over local WiFi with zero app download required for guests.',
      challenge: 'Synchronizing live baithak occupancy, bilingual English/Urdu customer QR orders, 1-tap service calls (Pani, Safai, Cutlery, Waiter), Kitchen Display (KDS), Waiter phone alerts, and Cash/EasyPaisa/JazzCash counter billing over a local WiFi router with sub-second reliability.',
      components: ['Local WiFi LAN Server', '50-Baithak Floor Map (A/B/C)', 'Bilingual EN/Urdu QR Menu', '1-Tap Service Calls', 'Dark-Mode KDS', 'Mobile Waiter App', '50 Printable QR Cards', 'Cash / EasyPaisa / JazzCash POS'],
      roleDescription: 'Architected and deployed the 4-role web & APK platform (Hub Launcher, Admin Counter, Kitchen KDS, Waiter App, and Guest QR Menu), printable QR cards, and daily PKR billing reports as part of 3 restaurant rollouts.',
      mediaFilename: 'assets/projects/systems/shakir-floor-map.png',
      mediaInfo: 'Live 50-Baithak Floor Map, Customer QR Menu, and 4-role Hub Launcher.',
      systemArchitecture: 'Local WiFi Server + Real-Time 4-Role Web & APK OS + Printable QR Cards + PKR Billing',
      circuitDiagram: 'assets/projects/systems/shakir-floor-map.png',
      diagramCaption: 'Shakir Hotel — Live 50-Baithak Section Floor Map & Counter Dashboard',
      gallery: [
        { src: 'assets/projects/systems/shakir-floor-map.png', label: '50-Baithak Floor Map' },
        { src: 'assets/projects/systems/shakir-qr-menu.png', label: 'Customer QR Menu' },
        { src: 'assets/projects/systems/shakir-hub.png', label: '4-Role Hub Launcher' }
      ],
      inquirySystem: 'Restaurant QR Ordering & POS System (like Shakir Hotel)',
      inquiryService: 'Business App / POS',
      hideGithubLink: true
    },
    'sabzi-hisab': {
      title: 'Sabzi Hisab — Wholesale Produce Ledger, Billing & Cash App',
      category: '02 / RETAIL & WHOLESALE ERP · MOBILE WEB & BILINGUAL',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Production Business App',
      objective: 'Mobile-first accounting and daily billing app replacing fragile paper registers for wholesale vegetable merchants with fast counter entry and clear party balances.',
      challenge: 'Designing one-handed speed for busy mandi hours — parsing shorthand quick-text (e.g., "10 kg tamatar 120"), switching wholesale units (kg, crate, bori, gaddi), reconciling daily Subah Cash + Wasooli − Invest, and generating shareable PDF statements with an instant Urdu/English toggle.',
      components: ['Shorthand Quick-Text Entry', 'Wholesale Units (kg/crate/bori/gaddi)', 'Hotel/Loan vs Naqd Gahak Billing', 'Party-Wise Udhaar & Wasooli PDF', 'Kiraya / Mazdoori / Packing Expenses', 'Daily Cash Reconciliation', 'PDF & Excel Exports', 'Backup/Restore + Urdu/EN Toggle'],
      roleDescription: 'Built the mobile-first bilingual web/APK app end-to-end including shorthand parser, party-wise credit ledger, PDF/Excel statement exporter, expense tracker, and local Backup/Restore.',
      mediaFilename: 'assets/projects/systems/sabzi-dashboard.png',
      mediaInfo: 'Daily Dashboard, New Wholesale Bill, and Party-Wise Loan/Udhaar Ledger.',
      systemArchitecture: 'Mobile-First Web / APK + Bilingual Urdu/English Engine + PDF/Excel & JSON Backup',
      circuitDiagram: 'assets/projects/systems/sabzi-dashboard.png',
      diagramCaption: 'Sabzi Hisab — Daily Sales, Cash Reconciliation & Quick-Text Dashboard',
      gallery: [
        { src: 'assets/projects/systems/sabzi-dashboard.png', label: 'Daily Dashboard' },
        { src: 'assets/projects/systems/sabzi-new-bill.png', label: 'New Wholesale Bill' },
        { src: 'assets/projects/systems/sabzi-loan-ledger.png', label: 'Udhaar / Loan Ledger' }
      ],
      inquirySystem: 'Wholesale Ledger, Billing & Cash App (like Sabzi Hisab)',
      inquiryService: 'Business App / POS',
      hideGithubLink: true
    },
    'gbhs-school-system': {
      title: 'GBHS Jam Yousuf Colony — School Record & Attendance Management System',
      category: '03 / EDTECH & ADMIN SAAS · WEB & MOBILE',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Active School Platform',
      objective: 'Responsive school administration platform digitizing Classes 1–10 student directories, daily attendance registers, and guardian absentee follow-up workflows for GBHS Jam Yousuf Colony.',
      challenge: 'Keeping attendance and student updates reliable during intermittent school internet via offline persistence and a conflict-safe Sync Center, while enforcing role-based staff permissions with Supabase Auth.',
      components: ['Classes 1–10 Master Directory', '1-Tap P/A/L/T Attendance', 'Historical Backfill & Excel Import', 'Absentee Guardian Follow-up', 'Headmaster Referrals', 'Offline Persistence & Sync Center', 'Supabase Auth & Staff RBAC', 'Full Light & Dark Modes'],
      roleDescription: 'Engineered the responsive desktop & mobile console, bulk Excel importer/exporter, absentee outreach tracker, Supabase authentication, granular Staff Access Control, and adaptive Light/Dark UI.',
      mediaFilename: 'assets/projects/systems/school-dashboard.jpg',
      mediaInfo: 'Desktop + Mobile Dashboard, Daily Attendance, Absentee Follow-up (Desktop & Mobile), and Dark Mode Staff RBAC.',
      systemArchitecture: 'Responsive Web & Mobile SaaS + Offline Sync Center + Supabase Auth & RBAC + Excel I/O',
      circuitDiagram: 'assets/projects/systems/school-dashboard.jpg',
      diagramCaption: 'GBHS School System — Responsive Desktop & Mobile Dashboard Overview',
      gallery: [
        { src: 'assets/projects/systems/school-dashboard.jpg', label: 'Dashboard + Mobile' },
        { src: 'assets/projects/systems/school-attendance.jpg', label: 'Daily Attendance' },
        { src: 'assets/projects/systems/school-followup-desktop.jpg', label: 'Follow-up Desktop' },
        { src: 'assets/projects/systems/school-followup-mobile.png', label: 'Follow-up Mobile' },
        { src: 'assets/projects/systems/school-dark-mode.jpg', label: 'Dark Mode RBAC' }
      ],
      inquirySystem: 'School Record & Attendance Management System (like GBHS)',
      inquiryService: 'Business App / POS',
      hideGithubLink: true
    },
    'smart-irrigation': {
      title: 'Smart Agriculture Water Management System',
      category: '01 / IOT & EMBEDDED',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Hardware Prototype',
      darkFrame: true,
      objective: 'Manual farm irrigation across arid areas of Balochistan wastes significant water and pump energy. This closed-loop ultrasonic controller monitors reservoir levels in real time and triggers irrigation pumps automatically.',
      challenge: 'Preventing false relay chatter caused by water-surface ripples and ultrasonic echo noise while isolating 5V microcontroller logic from inductive submersible pump spikes.',
      components: ['Arduino Uno / ESP32', 'Ultrasonic HC-SR04 Sensor', '5V Optocoupled Relay Module', 'Water Submersible Pump', 'Embedded C++', 'Hysteresis Switching Logic'],
      roleDescription: 'Designed the wiring architecture, implemented hysteresis echo filtering around the 20cm threshold, and validated repeatable dry-run protection in vocational lab demos.',
      mediaFilename: 'assets/water-management-circuit.png',
      mediaInfo: 'Schematic wiring diagram and authentic hardware lab demonstration video.',
      githubUrl: 'https://github.com/Imran-khan009/arduino-ultrasonic-water-control-system',
      circuitDiagram: 'assets/water-management-circuit.png',
      diagramCaption: 'Circuit Wiring Schematic (Arduino Uno + Ultrasonic Sensor + 5V Relay + Submersible Pump)',
      systemArchitecture: 'ESP32 / Arduino + HC-SR04 Ultrasonic Sensor + 5V Optocoupled Relay + Submersible Pump',
      videoUrl: 'assets/water-management-video.mp4',
      videoCaption: 'Hardware lab demonstration: Ultrasonic Water Control & Irrigation System',
      simulationUrl: 'https://wokwi.com/'
    },
    'blind-stick': {
      title: 'Smart Blind Stick with Obstacle Detection',
      category: 'ARCHIVE / IOT & ASSISTIVE',
      roleBadge: 'Guided Student Build',
      roleClass: 'role-badge-guided',
      status: 'Curriculum Build',
      objective: 'Assistive walking aid built with vocational students at ALP Centre Hub to detect obstacles within 50cm using ultrasonic ranging and alert users via buzzer and vibration feedback.',
      challenge: 'Balancing compact 9V battery endurance and lightweight cane ergonomics with fast, low-latency distance polling in noisy outdoor environments.',
      components: ['Arduino Nano', 'HC-SR04 Ultrasonic Sensor', 'Piezo Buzzer (5V)', 'Vibration Coin Motor', '9V Power Pack', 'Compact Enclosure'],
      roleDescription: 'Guided students through breadboard assembly, echo-to-distance timing calibration, and soldering compact components onto a lightweight cane frame.',
      mediaFilename: 'assets/projects/blind-stick-photo.jpg',
      mediaInfo: 'Student prototype photo and walk-test demonstration video.',
      systemArchitecture: 'Arduino Nano + HC-SR04 Sensor + Piezo Buzzer + Vibration Motor',
      circuitDiagram: 'assets/projects/blind-stick-photo.jpg',
      diagramCaption: 'Smart Blind Stick Prototype & Hardware Build',
      videoUrl: 'assets/projects/blind-stick-video.mp4',
      videoCaption: 'Walk-test demonstration: Smart Blind Stick with Obstacle Detection',
      githubUrl: 'https://github.com/Imran-khan009/Smart-Blind-Stick-with-Obstacle-Detection'
    },
    'rc-robot-car': {
      title: 'RF Wireless Remote-Controlled Robot Car',
      category: '03 / ROBOTICS & SENSORS',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Hardware Prototype',
      darkFrame: true,
      objective: 'Built a 4WD robotic ground vehicle controlled wirelessly over 2.4GHz RF, featuring bidirectional dual H-bridge motor drivers and responsive differential steering.',
      challenge: 'Separating high-current DC motor transients from the microcontroller and RF transceiver supply rail to prevent brownouts and packet drops during sharp turns.',
      components: ['Arduino Microcontroller', 'L298N Dual H-Bridge Driver', '4x DC Geared TT Motors', '2.4GHz RF Transceiver', '4WD Chassis', 'High-Drain Battery Pack'],
      roleDescription: 'Completed mechanical chassis assembly, wired isolated motor power rails, and authored the wireless transmitter/receiver command packet firmware.',
      mediaFilename: 'assets/projects/rc-car-circuit.png',
      mediaInfo: 'Robot car circuit schematic and assembled hardware photos.',
      systemArchitecture: 'Arduino + L298N Dual H-Bridge + 2.4GHz RF Transceiver + 4WD Chassis',
      circuitDiagram: 'assets/projects/rc-car-circuit.png',
      diagramCaption: 'RF Wireless Remote-Controlled Robot Car Circuit Schematic',
      videoUrl: 'assets/projects/rc-car-hardware.jpg',
      videoCaption: 'Assembled 4WD Arduino robot chassis and wiring',
      githubUrl: 'https://github.com/Imran-khan009/rf-wireless-remote-controlled-robot-car'
    },
    'home-automation': {
      title: 'Multi-Channel Smart Home Automation',
      category: '02 / SMART AUTOMATION',
      roleBadge: 'Guided Student Build',
      roleClass: 'role-badge-guided',
      status: 'Lab Demonstration',
      darkFrame: true,
      objective: 'Wireless multi-channel appliance controller built to teach optocoupler relay isolation and reliable local Wi-Fi switching without external cloud lock-in.',
      challenge: 'Enforcing strict low-voltage/AC electrical isolation and preventing boot-time GPIO floating pins from momentarily firing connected relays.',
      components: ['ESP32 Dual-Core Wi-Fi', '4-Channel Optocoupled Relay Board', 'Simulated 220V/12V Loads', 'Local Web Dashboard', 'C++ Firmware'],
      roleDescription: 'Supervised students in electrical isolation standards, safe GPIO pull-up configuration, local Wi-Fi web server routing, and state persistence.',
      mediaFilename: 'assets/projects/home-automation-circuit.png',
      mediaInfo: 'Relay schematic and live laboratory switching demonstration video.',
      systemArchitecture: 'ESP32 Wi-Fi + Optocoupler Isolation + 4-Channel Relays + Local Web UI',
      circuitDiagram: 'assets/projects/home-automation-circuit.png',
      diagramCaption: '4-Channel Optocoupled Relay Smart Home Schematic',
      videoUrl: 'assets/projects/home-automation-video.mp4',
      videoCaption: 'Lab demonstration: Multi-Channel Smart Home Relay Switching',
      // simulationUrl: 'https://wokwi.com/projects/YOUR_PROJECT_ID',
      githubUrl: 'https://github.com/Imran-khan009/multi-channel-smart-home-automation'
    },
    'flame-gas-detector': {
      title: 'Hazard Flame & Combustible Gas Detection System',
      category: 'ARCHIVE / IOT & SAFETY',
      roleBadge: 'Guided Student Build',
      roleClass: 'role-badge-guided',
      status: 'Safety Lab Prototype',
      darkFrame: true,
      objective: 'Early-warning laboratory safety prototype built to detect LPG, butane leaks, and open infrared flames with immediate audible/visual alarms.',
      challenge: 'Accounting for MQ-2 sensor warm-up drift and ambient light interference on the IR flame sensor to keep false alarms near zero.',
      components: ['MQ-2 Gas / Smoke Sensor', 'IR Flame Sensor Module', 'Arduino Uno', 'Active Piezo Siren', 'Status LEDs', 'Analog Threshold Logic'],
      roleDescription: 'Guided students through gas sensor preheat cycles, analog PPM calibration, and non-blocking alarm trigger routines.',
      mediaFilename: 'assets/projects/gas-detector-circuit.png',
      mediaInfo: 'Safety circuit schematic and enclosed sensor test rig.',
      systemArchitecture: 'MQ-2 Gas + IR Flame Sensor + Arduino Uno + Active Siren Alarm',
      circuitDiagram: 'assets/projects/gas-detector-circuit.png',
      diagramCaption: 'MQ-2 Gas & IR Flame Detection Circuit Schematic',
      videoUrl: 'assets/projects/gas-detector-device.jpg',
      videoCaption: 'Gas & Flame Detector Hardware Enclosure & Sensor Rig',
      githubUrl: 'https://github.com/Imran-khan009/Gas-Detection'
    },
    'radar-system': {
      title: '180° Ultrasonic Servo Radar Mapping System',
      category: 'ARCHIVE / ROBOTICS & SENSORS',
      roleBadge: 'Guided Student Build',
      roleClass: 'role-badge-guided',
      status: 'Laboratory Project',
      darkFrame: true,
      objective: 'Acoustic sweep scanner rotating 15° to 165° to detect nearby objects and stream real-time polar distance telemetry to a Processing desktop radar screen.',
      challenge: 'Synchronizing servo settle intervals with HC-SR04 pulse echo reads over serial UART without stalling the live polar sweep animation.',
      components: ['Arduino Uno', 'SG90 Micro Servo Motor', 'HC-SR04 Ultrasonic Sensor', 'Processing IDE UI', 'Serial UART Link', 'Breadboard Mount'],
      roleDescription: 'Mentored students on degree-by-degree servo stepping, structured serial telemetry packets, and polar-coordinate radar visualization.',
      mediaFilename: 'assets/circuit-diagram.png',
      mediaInfo: 'Fritzing wiring diagram and recorded lab sweep demonstration video.',
      githubUrl: 'https://github.com/Imran-khan009/arduino-ultrasonic-radar-system',
      circuitDiagram: 'assets/circuit-diagram.png',
      diagramCaption: 'Fritzing Wiring Schematic (Arduino Uno + HC-SR04 + SG90 Servo)',
      systemArchitecture: 'Arduino Uno + HC-SR04 Ultrasonic Sensor + SG90 Servo + Processing UI',
      videoUrl: 'assets/radar-demo-video.mp4',
      videoCaption: 'Lab demo: 180° Ultrasonic Servo Radar System'
    },
    'obstacle-car': {
      title: 'Ultrasonic Motion Detection Alarm System',
      category: 'ARCHIVE / IOT & SENSORS',
      roleBadge: 'Guided Student Build',
      roleClass: 'role-badge-guided',
      status: 'Sensor Lab Build',
      darkFrame: true,
      objective: 'Perimeter intrusion and motion alert system using HC-SR04 ultrasonic ranging to detect movement across a monitored doorway or bench zone and sound an immediate buzzer/LED alert.',
      challenge: 'Filtering stray single-sample echo spikes with rolling distance readings so stationary objects never trigger false alarms.',
      components: ['Arduino Uno', 'HC-SR04 Ultrasonic Sensor', 'Active Piezo Buzzer', 'LED Alert Indicator', 'Breadboard Wiring', 'Embedded C++'],
      roleDescription: 'Guided students through baseline distance calibration, threshold hysteresis logic, and real-time serial monitoring.',
      mediaFilename: 'assets/projects/motion-alarm-circuit.png',
      mediaInfo: 'Ultrasonic motion detection alarm circuit schematic.',
      systemArchitecture: 'Arduino Uno + HC-SR04 Ultrasonic Sensor + Piezo Buzzer + Status LED',
      circuitDiagram: 'assets/projects/motion-alarm-circuit.png',
      diagramCaption: 'Ultrasonic Motion Detection Alarm Circuit Schematic',
      githubUrl: 'https://github.com/Imran-khan009/arduino-ultrasonic-motion-detection-alarm'
    },
    'modular-arduino-esp32': {
      title: 'Modular Arduino & ESP32 Vocational Labs',
      category: '06 / TECH EDUCATION',
      roleBadge: 'Lead Instructor',
      roleClass: 'role-badge-lab',
      status: '500+ Students Mentored',
      objective: 'Built a practical vocational electronics curriculum for 500+ students across UNICEF and EU-supported programs covering PIR triggers, DHT11 climate sensing, I2C OLED readouts, and PWM control.',
      challenge: 'Translating embedded C++ and circuit theory into structured, low-cost breadboard labs that first-time learners can debug independently.',
      components: ['ESP32 DevKit', 'Arduino Uno & Nano', 'DHT11 Sensor', '0.96" I2C OLED Display', 'PIR Motion Sensor', 'Lab Worksheets'],
      roleDescription: 'Authored progressive lab sheets, taught multimeter fault-finding and serial debugging, and mentored student teams from schematic to working prototype.',
      mediaFilename: 'assets/projects/modular-labs-diagram.png',
      mediaInfo: 'Interfacing schematic and recorded student laboratory demonstration.',
      systemArchitecture: 'ESP32 / Arduino + I2C OLED Display + DHT11 + PIR Motion Sensor',
      circuitDiagram: 'assets/projects/modular-labs-diagram.png',
      diagramCaption: 'Modular Arduino & ESP32 Embedded Labs Interfacing Schematic',
      videoUrl: 'assets/projects/modular-labs-video.mp4',
      videoCaption: 'Student laboratory hardware demonstration',
      githubUrl: 'https://github.com/Imran-khan009/modular-arduino-esp32-embedded-labs'
    },
    'custom-websites': {
      title: 'Noorbal Web Platform & Business Presence',
      category: '04 / WEB PLATFORM · LIVE',
      roleBadge: 'Live Production Site',
      roleClass: 'role-badge-personal',
      status: 'LIVE · noorbal.netlify.app',
      liveUrl: 'https://noorbal.netlify.app/',
      liveLabel: 'Live Site ↗',
      objective: 'Live Balochi heritage e-commerce storefront featuring an 8-product catalog, Ready-Stock & Bespoke filters, category tabs, price sorting, interactive cart/wishlist UI, and frictionless WhatsApp ordering for COD & Bank Transfer.',
      challenge: 'Delivering crisp heritage storytelling, instant client-side catalog filtering, and fast mobile load times on regional 3G/4G connections with zero framework bloat.',
      components: ['8-Product Balochi Catalog', 'Ready-Stock & Bespoke Filters', 'Category Tabs & Price Sort', 'Cart & Wishlist UI', 'WhatsApp COD & Bank Order', 'HTML5 / CSS3 / ES6+ JS'],
      roleDescription: 'Architected the storefront UI, catalog filter & sort state, cart/wishlist drawer, and WhatsApp order message generator, deployed live on Netlify.',
      mediaFilename: 'assets/projects/noorbal-hero.jpg',
      mediaInfo: 'Noorbal live heritage storefront hero and full-page catalog layout.',
      systemArchitecture: 'Semantic HTML5 + Modern CSS3 + Vanilla ES6+ Catalog & WhatsApp Checkout',
      circuitDiagram: 'assets/projects/noorbal-hero.jpg',
      diagramCaption: 'Noorbal Balochi Heritage Storefront — Live Production Build',
      videoUrl: 'assets/projects/noorbal-landing.png',
      videoCaption: 'Noorbal full-page responsive storefront architecture',
      githubUrl: 'https://github.com/Imran-khan009/NOORBAL-WEB'
    },
    'sengr-demo': {
      title: 'S • ENGR — Agency & Portfolio Site',
      category: 'LIVE WEBSITE DEMO · WEB PLATFORM',
      roleBadge: 'Live Website Demo',
      roleClass: 'role-badge-personal',
      status: 'LIVE DEMO · sengr.netlify.app',
      liveUrl: 'https://sengr.netlify.app/',
      liveLabel: 'View Live Demo ↗',
      hideGithubLink: true,
      objective: 'Interactive multi-section personal brand site with a filterable skills ecosystem, review tabs, methodology timeline, FAQ accordion, and WhatsApp quote form.',
      challenge: 'Designing a conversion-focused agency and personal brand showcase where clients can filter capabilities, inspect process steps, read client reviews, and send structured WhatsApp briefs in one fast static build.',
      components: ['Filterable Skills Ecosystem', 'Interactive Review Tabs', 'Methodology Timeline', 'FAQ Accordion', 'WhatsApp Quote Form', 'Responsive HTML5 / CSS3 / JS'],
      roleDescription: 'Designed and deployed the complete multi-section brand demo UI, interactive tab/accordion states, and pre-filled WhatsApp quote workflow.',
      mediaFilename: 'assets/projects/noorbal-landing.png',
      mediaInfo: 'Live interactive agency & personal brand website demo hosted on Netlify.',
      systemArchitecture: 'Multi-Section Static Web App + Filterable UI Modules + WhatsApp Quote Flow',
      circuitDiagram: 'assets/projects/noorbal-landing.png',
      diagramCaption: 'S • ENGR — Agency & Portfolio Live Website Demo',
      inquirySystem: 'Agency / Personal Brand Website (like S • ENGR)',
      inquiryService: 'Web Platform'
    },
    'portfolio-website': {
      title: 'Interactive Motion Portfolio Platform',
      category: 'ARCHIVE / WEB ENGINEERING',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Live & Deployed',
      objective: 'High-performance personal portfolio combining a 240-frame interactive canvas portrait, solid-dark view navigation, case study drawer, and print-ready resume.',
      challenge: 'Balancing a 240-frame scroll-scrubbed canvas experience with 100/100 Lighthouse performance through interaction-gated streaming and zero-CLS layout locking.',
      components: ['HTML5 Canvas 2D', 'Delta-Time Lerp Engine', 'Minified CSS / JS', 'WebP Frame Streaming', 'Netlify Forms & Headers'],
      roleDescription: 'Built the entire rendering pipeline, frame-priority queue, responsive 6-pill orbit stage, Netlify contact workflow, and A4 print stylesheet.',
      mediaFilename: 'frames/frame_0001.webp',
      mediaInfo: 'Interactive 240-frame motion canvas hero stage.',
      systemArchitecture: 'HTML5 Canvas 2D + Priority Frame Streamer + Netlify Edge Caching',
      circuitDiagram: 'frames/frame_0001.webp',
      diagramCaption: 'Interactive Motion Canvas Hero Portrait',
      githubUrl: 'https://github.com/Imran-khan009/Portfolio-S.Engr'
    },
    'verified-web-projects': {
      title: 'Tailored Landing Pages & Business Presence',
      category: 'ARCHIVE / WEB PLATFORM',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Completed',
      objective: 'Conversion-focused business landing pages structured for clear value propositions, fast mobile loading, and direct client inquiries.',
      challenge: 'Structuring concise sections and form flows that turn mobile visitors into WhatsApp and email leads without clutter.',
      components: ['Semantic HTML5', 'Responsive CSS3', 'Contact Form Flows', 'Performance Optimization'],
      roleDescription: 'Built reusable landing page patterns for commercial and educational clients with instant mobile first-paint performance.',
      mediaFilename: 'assets/projects/noorbal-landing.png',
      mediaInfo: 'Responsive landing page layout and UI composition.',
      systemArchitecture: 'Semantic HTML5 + Responsive Grid + Accessible Inquiry Flows',
      circuitDiagram: 'assets/projects/noorbal-landing.png',
      diagramCaption: 'Tailored Business Landing Page Architecture',
      githubUrl: 'https://github.com/Imran-khan009/tailored-landing-pages-business-presence'
    },
    'resume-design': {
      title: 'Professional CV & Resume Editorial Design',
      category: 'ARCHIVE / EDITORIAL DESIGN',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Professional Service',
      objective: 'Clean, ATS-scannable curriculum vitae and resume templates built for engineering, IT, and vocational job seekers.',
      challenge: 'Combining refined editorial typographic hierarchy with strict single-column machine readability for applicant tracking systems.',
      components: ['Adobe Illustrator', 'Typography Systems', 'ATS-Friendly Structure', 'Print & Digital PDF'],
      roleDescription: 'Created reusable resume layouts, typographic grids, and high-resolution print-ready PDF exports for technical candidates.',
      mediaFilename: 'assets/brand-avatar.webp',
      mediaInfo: 'Editorial CV typography and print layout architecture.',
      systemArchitecture: 'Editorial Typography Grid + ATS Structure + Print PDF Spec',
      circuitDiagram: 'assets/brand-avatar.webp',
      diagramCaption: 'Editorial CV & Resume Layout System',
      githubUrl: 'https://github.com/Imran-khan009/professional-cv-resume-editorial-design'
    },
    'graphic-design': {
      title: 'Bizora Shoes Brand Identity System',
      category: 'ARCHIVE / BRAND IDENTITY',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'NFTP / Radius Certified',
      objective: 'End-to-end visual identity for Bizora Shoes including logo marks, color palette, social creative templates, and promotional sheets.',
      challenge: 'Building a cohesive visual language that stays sharp across small mobile social ads, product packaging, and web banners.',
      components: ['Adobe Photoshop', 'Adobe Illustrator', 'Brand Guidelines', 'Vector Logo Marks', 'Social Creatives'],
      roleDescription: 'Designed the logo suite, commercial portfolio sheet, and campaign graphic kit with consistent color and type hierarchy.',
      mediaFilename: 'assets/projects/bizora-cover.png',
      mediaInfo: 'Bizora brand identity cover and commercial design sheet.',
      systemArchitecture: 'Adobe Illustrator + Photoshop + Brand Identity Kit',
      circuitDiagram: 'assets/projects/bizora-cover.png',
      diagramCaption: 'Bizora Shoes Brand Identity Cover',
      videoUrl: 'assets/projects/bizora-portfolio.png',
      videoCaption: 'Bizora Shoes Commercial Design Portfolio Sheet',
      githubUrl: 'https://github.com/Imran-khan009/bizora-shoes-brand-identity'
    },
    'video-editing': {
      title: 'Video Editing & Short-Form Social Content',
      category: 'ARCHIVE / VIDEO PRODUCTION',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Client & Education',
      objective: 'Promotional brand reels and instructional hardware walkthroughs paced cleanly for social retention and clear product storytelling.',
      challenge: 'Tightening multi-camera footage, voiceover leveling, and motion titles into crisp sub-60-second promotional cuts.',
      components: ['Video Post-Production', 'Audio Sync & Leveling', 'Motion Titles', '9:16 Social Reels'],
      roleDescription: 'Edited client promotional videos and lab demonstrations with clean pacing, balanced audio, and readable title overlays.',
      mediaFilename: 'assets/projects/client-video-thumb.jpg',
      mediaInfo: 'Promotional video artwork and recorded campaign cut.',
      systemArchitecture: 'Multi-Track Timeline + Audio Mastering + Motion Graphics',
      circuitDiagram: 'assets/projects/client-video-thumb.jpg',
      diagramCaption: 'Client Promotional Video Thumbnail',
      videoUrl: 'assets/projects/client-video.mp4',
      videoCaption: 'Client Promotional Video Showcase',
      githubUrl: 'https://github.com/Imran-khan009/client-promotional-video-editing'
    },
    'digital-marketing': {
      title: 'Digital Marketing & Meta Ads Campaigns',
      category: 'ARCHIVE / GROWTH MARKETING',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Radius Group Certified',
      objective: 'Targeted Facebook, Instagram, and search advertising campaigns focused on audience segmentation, creative split-testing, and measurable lead generation.',
      challenge: 'Lowering cost-per-lead on modest regional ad budgets through tight demographic targeting and rapid creative iteration.',
      components: ['Meta Ads Manager', 'Google Search Ads', 'Audience Segmentation', 'A/B Creative Testing', 'Conversion Tracking'],
      roleDescription: 'Planned ad funnels, produced creative variations, tracked CTR and lead cost, and iterated campaigns for commercial clients.',
      mediaFilename: 'assets/projects/bizora-portfolio.png',
      mediaInfo: 'Campaign creative sheet and growth strategy assets.',
      systemArchitecture: 'Audience Research + Creative A/B Testing + Conversion Funnel',
      circuitDiagram: 'assets/projects/bizora-portfolio.png',
      diagramCaption: 'Commercial Campaign Visuals & Funnel Assets',
      actionType: 'contact',
      linkLabel: 'Discuss a Campaign ↗'
    },
    'ecommerce-projects': {
      title: 'Bizora Storefront & WhatsApp Order Flow',
      category: '05 / BRAND & E-COMMERCE',
      roleBadge: 'Personally Developed',
      roleClass: 'role-badge-personal',
      status: 'Commercial Storefront',
      objective: 'Mobile-first footwear storefront for Bizora pairing clean product discovery with frictionless one-tap WhatsApp order checkout for regional buyers.',
      challenge: 'Eliminating multi-step checkout drop-off where customers prefer cash-on-delivery confirmation over WhatsApp.',
      components: ['Product Catalog Grid', 'Pre-Filled WhatsApp Order API', 'Mobile-First UI', 'Brand System'],
      roleDescription: 'Built the responsive catalog UI, connected dynamic pre-filled WhatsApp order links per product, and aligned visual assets with the Bizora brand kit.',
      mediaFilename: 'assets/projects/bizora-product.png',
      mediaInfo: 'Bizora storefront product catalog and brand identity showcase.',
      systemArchitecture: 'Responsive Product Grid + Direct WhatsApp Order API + Brand Identity',
      circuitDiagram: 'assets/projects/bizora-product.png',
      diagramCaption: 'Bizora Storefront Product Catalog',
      videoUrl: 'assets/projects/bizora-cover.png',
      videoCaption: 'Bizora Brand Identity & Storefront Visual System',
      githubUrl: 'https://github.com/Imran-khan009/bizora-website'
    }
  };

  // --- Project Detail Modal Logic ---
  const projectDetailModal = document.getElementById('project-detail-modal');
  const projectModalClose = document.getElementById('project-modal-close');
  const projectModalBackdrop = document.getElementById('project-modal-backdrop');
  const projectModalDismiss = document.getElementById('modal-dismiss-btn');
  let activeProjectModalTrigger = null;
  let activeSimulationUrl = '';
  let activeSimulationTitle = '';
  let simLoadFallbackTimer = null;

  function resetSimulationPane() {
    if (simLoadFallbackTimer) {
      clearTimeout(simLoadFallbackTimer);
      simLoadFallbackTimer = null;
    }
    const simSlot = document.getElementById('modal-simulation-slot');
    const simLoader = document.getElementById('modal-simulation-loader');
    const simPane = document.getElementById('modal-pane-simulation');
    if (simSlot) simSlot.innerHTML = '';
    if (simLoader) simLoader.classList.remove('is-loaded');
    if (simPane) simPane.style.display = 'none';
  }

  function mountSimulationIframe() {
    const simSlot = document.getElementById('modal-simulation-slot');
    const simLoader = document.getElementById('modal-simulation-loader');
    if (!simSlot || !activeSimulationUrl) return;
    if (simSlot.querySelector('iframe')) return;

    if (simLoader) simLoader.classList.remove('is-loaded');

    const iframe = document.createElement('iframe');
    iframe.className = 'simulation-iframe';
    iframe.src = activeSimulationUrl;
    iframe.title = `${activeSimulationTitle || 'Interactive Hardware'} — Wokwi Live Simulation`;
    iframe.loading = 'lazy';
    iframe.setAttribute('loading', 'lazy');
    iframe.setAttribute('allow', 'fullscreen');
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';

    const markReady = () => {
      if (simLoadFallbackTimer) {
        clearTimeout(simLoadFallbackTimer);
        simLoadFallbackTimer = null;
      }
      iframe.classList.add('is-ready');
      if (simLoader) simLoader.classList.add('is-loaded');
    };

    iframe.addEventListener('load', markReady, { once: true });
    simLoadFallbackTimer = window.setTimeout(markReady, 10000);
    simSlot.appendChild(iframe);
  }

  // --- Interconnected Case Study Order, Shareable Deep-Link Slugs & Related Work ---
  const FLAGSHIP_PROJECT_ORDER = [
    'shakir-hotel',
    'sabzi-hisab',
    'gbhs-school-system',
    'smart-irrigation',
    'home-automation',
    'rc-robot-car',
    'custom-websites',
    'ecommerce-projects',
    'modular-arduino-esp32'
  ];

  const PROJECT_SHORT_TITLES = {
    'shakir-hotel': 'Shakir Hotel POS',
    'sabzi-hisab': 'Sabzi Hisab ERP',
    'gbhs-school-system': 'GBHS School System',
    'smart-irrigation': 'Smart Agriculture IoT',
    'home-automation': 'Smart Home Automation',
    'rc-robot-car': 'RF Robot Car',
    'custom-websites': 'Noorbal Web Platform',
    'sengr-demo': 'S • ENGR Live Demo',
    'ecommerce-projects': 'Bizora Storefront',
    'modular-arduino-esp32': 'Modular IoT Labs'
  };

  const PROJECT_SLUGS = {
    'shakir-hotel': 'shakir-hotel',
    'sabzi-hisab': 'sabzi-hisab',
    'gbhs-school-system': 'school-system',
    'custom-websites': 'noorbal',
    'sengr-demo': 'sengr-demo',
    'ecommerce-projects': 'bizora',
    'smart-irrigation': 'smart-irrigation',
    'home-automation': 'home-automation',
    'rc-robot-car': 'rc-robot-car',
    'modular-arduino-esp32': 'modular-arduino-esp32'
  };

  const SLUG_TO_PROJECT_ID = {};
  Object.keys(PROJECTS_DATA).forEach(id => {
    SLUG_TO_PROJECT_ID[id.toLowerCase()] = id;
    if (PROJECT_SLUGS[id]) {
      SLUG_TO_PROJECT_ID[PROJECT_SLUGS[id].toLowerCase()] = id;
    }
  });

  const RELATED_PROJECTS_MAP = {
    'shakir-hotel': ['sabzi-hisab', 'gbhs-school-system'],
    'sabzi-hisab': ['shakir-hotel', 'ecommerce-projects'],
    'gbhs-school-system': ['shakir-hotel', 'modular-arduino-esp32'],
    'smart-irrigation': ['home-automation', 'modular-arduino-esp32'],
    'home-automation': ['smart-irrigation', 'rc-robot-car'],
    'rc-robot-car': ['smart-irrigation', 'home-automation'],
    'custom-websites': ['sengr-demo', 'ecommerce-projects'],
    'sengr-demo': ['custom-websites', 'ecommerce-projects'],
    'ecommerce-projects': ['custom-websites', 'sabzi-hisab'],
    'modular-arduino-esp32': ['smart-irrigation', 'gbhs-school-system']
  };

  let activeProjectId = '';

  function getProjectSlug(projectId) {
    return PROJECT_SLUGS[projectId] || projectId;
  }

  function inferProjectInquiry(projectId, data) {
    if (data.inquirySystem) {
      return {
        system: data.inquirySystem,
        service: data.inquiryService || 'Business App / POS'
      };
    }
    const cat = (data.category || '').toUpperCase();
    let service = 'Business App / POS';
    if (cat.includes('IOT') || cat.includes('ROBOTICS') || cat.includes('AUTOMATION') || cat.includes('EDUCATION')) {
      service = 'IoT Prototype';
    } else if (cat.includes('WEB') || cat.includes('E-COMMERCE')) {
      service = 'Web Platform';
    } else if (cat.includes('BRAND') || cat.includes('MARKETING') || cat.includes('DESIGN') || cat.includes('VIDEO')) {
      service = 'Branding & Growth';
    }
    return {
      system: `Similar to ${PROJECT_SHORT_TITLES[projectId] || data.title}`,
      service
    };
  }

  function getAdjacentProjects(projectId) {
    const list = FLAGSHIP_PROJECT_ORDER.includes(projectId)
      ? FLAGSHIP_PROJECT_ORDER
      : Object.keys(PROJECTS_DATA);
    const idx = list.indexOf(projectId);
    if (idx === -1) return { prevId: list[0], nextId: list[1] || list[0] };
    const prevId = list[(idx - 1 + list.length) % list.length];
    const nextId = list[(idx + 1) % list.length];
    return { prevId, nextId };
  }

  function getRelatedProjects(projectId) {
    const mapped = RELATED_PROJECTS_MAP[projectId];
    if (Array.isArray(mapped) && mapped.length >= 2) {
      return mapped.filter(id => Boolean(PROJECTS_DATA[id]) && id !== projectId).slice(0, 2);
    }
    const { prevId, nextId } = getAdjacentProjects(projectId);
    return [nextId, prevId].filter((id, idx, arr) => id !== projectId && arr.indexOf(id) === idx).slice(0, 2);
  }

  function syncModalHash(projectId) {
    const targetHash = projectId ? `#work/${getProjectSlug(projectId)}` : (activeView && activeView.id ? `#${activeView.id}` : '');
    if (window.location.hash !== targetHash) {
      try {
        window.history.replaceState(null, '', targetHash || window.location.pathname + window.location.search);
      } catch {
        if (targetHash) window.location.hash = targetHash;
      }
    }
  }

  function openProjectDetail(projectId, trigger, options = {}) {
    const data = PROJECTS_DATA[projectId];
    if (!data || !projectDetailModal) return;

    activeProjectId = projectId;
    if (!options.preserveTrigger) {
      activeProjectModalTrigger = trigger || document.activeElement;
    }

    // Populate Case Study Drawer fields
    const modalCategory = document.getElementById('modal-project-category');
    const modalTitle = document.getElementById('modal-project-title');
    const modalRole = document.getElementById('modal-role-badge');
    const modalStatus = document.getElementById('modal-status-badge');
    const modalObjective = document.getElementById('modal-project-objective');
    const modalChallenge = document.getElementById('modal-project-challenge');
    const modalComponents = document.getElementById('modal-project-components');
    const modalRoleDesc = document.getElementById('modal-project-role');
    const modalMediaFilename = document.getElementById('modal-media-filename');
    const modalMediaInfo = document.getElementById('modal-media-info');
    const modalGithubLink = document.getElementById('modal-github-link');

    if (modalCategory) modalCategory.textContent = data.category;
    if (modalTitle) modalTitle.textContent = data.title;
    if (modalRole) {
      modalRole.textContent = data.roleBadge;
      modalRole.className = `role-badge ${data.roleClass}`;
    }
    if (modalStatus) modalStatus.textContent = data.status;
    if (modalObjective) modalObjective.textContent = data.objective;
    if (modalChallenge) modalChallenge.textContent = data.challenge || data.roleDescription;
    if (modalRoleDesc) modalRoleDesc.textContent = data.roleDescription;
    if (modalMediaFilename) modalMediaFilename.textContent = data.mediaFilename;
    if (modalMediaInfo) modalMediaInfo.textContent = data.mediaInfo;

    const modalBuildSimilarBtn = document.getElementById('modal-build-similar-btn');
    if (modalBuildSimilarBtn) {
      const inquiry = inferProjectInquiry(projectId, data);
      modalBuildSimilarBtn.style.display = 'inline-flex';
      modalBuildSimilarBtn.dataset.prefillSystem = inquiry.system;
      modalBuildSimilarBtn.dataset.prefillService = inquiry.service;
    }

    const modalLiveLink = document.getElementById('modal-live-link');
    if (modalLiveLink) {
      if (data.liveUrl) {
        modalLiveLink.href = data.liveUrl;
        modalLiveLink.style.display = 'inline-flex';
        const liveLabel = modalLiveLink.querySelector('span');
        if (liveLabel) liveLabel.textContent = data.liveLabel || 'Live Site ↗';
      } else {
        modalLiveLink.style.display = 'none';
      }
    }

    if (modalGithubLink) {
      if (data.hideGithubLink) {
        modalGithubLink.style.display = 'none';
      } else {
        modalGithubLink.style.display = 'inline-flex';
        const ghLabel = modalGithubLink.querySelector('span');
        if (data.actionType === 'contact') {
          modalGithubLink.href = '#contact';
          modalGithubLink.removeAttribute('target');
          modalGithubLink.removeAttribute('rel');
          modalGithubLink.dataset.drawerContactAction = 'true';
          if (ghLabel) ghLabel.textContent = data.linkLabel || 'Discuss Project ↗';
        } else {
          modalGithubLink.href = data.githubUrl || 'https://github.com/Imran-khan009';
          modalGithubLink.setAttribute('target', '_blank');
          modalGithubLink.setAttribute('rel', 'noopener noreferrer');
          delete modalGithubLink.dataset.drawerContactAction;
          if (ghLabel) ghLabel.textContent = data.linkLabel || 'View GitHub Repository ↗';
        }
      }
    }

    if (modalComponents) {
      modalComponents.innerHTML = '';
      data.components.forEach(comp => {
        const chip = document.createElement('span');
        chip.className = 'component-chip';
        chip.textContent = comp;
        modalComponents.appendChild(chip);
      });
    }

    const modalSystemArch = document.getElementById('modal-system-architecture');
    if (modalSystemArch) {
      modalSystemArch.textContent = data.systemArchitecture || '';
    }

    const modalExpandBadge = document.getElementById('modal-expand-badge');
    const modalDiagramImg = document.getElementById('modal-diagram-showcase-img');
    const modalVideoPlayer = document.getElementById('modal-video-player');
    const modalPaneDiagram = document.getElementById('modal-pane-diagram');
    const modalPaneVideo = document.getElementById('modal-pane-video');
    const modalPaneSimulation = document.getElementById('modal-pane-simulation');
    const modalPanePlaceholder = document.getElementById('modal-pane-placeholder');
    const modalCapsuleSwitcher = document.getElementById('modal-capsule-switcher');
    const tabBtnDiagram = document.getElementById('modal-tab-diagram');
    const tabBtnVideo = document.getElementById('modal-tab-video');
    const tabBtnSimulation = document.getElementById('modal-tab-simulation');
    const modalSimExternalLink = document.getElementById('modal-sim-external-link');

    // Always tear down any previous simulation iframe and keep it unloaded until selected
    resetSimulationPane();
    activeSimulationUrl = typeof data.simulationUrl === 'string' ? data.simulationUrl.trim() : '';
    activeSimulationTitle = data.title || 'Interactive Hardware';
    const hasSimulation = Boolean(activeSimulationUrl);

    if (modalSimExternalLink && hasSimulation) {
      modalSimExternalLink.href = activeSimulationUrl;
    }

    if (modalPaneDiagram) {
      modalPaneDiagram.classList.toggle('circuit-frame-dark', Boolean(data.darkFrame));
    }

    if (data.circuitDiagram || data.videoUrl || hasSimulation) {
      if (modalPanePlaceholder) modalPanePlaceholder.style.display = 'none';
      if (modalCapsuleSwitcher) modalCapsuleSwitcher.style.display = 'inline-flex';

      if (data.circuitDiagram) {
        if (modalDiagramImg) {
          modalDiagramImg.src = data.circuitDiagram;
          modalDiagramImg.alt = data.diagramCaption || `${data.title} Visual`;
        }
        if (modalExpandBadge) {
          modalExpandBadge.href = data.circuitDiagram;
          modalExpandBadge.style.display = 'inline-flex';
        }
      } else {
        if (modalExpandBadge) modalExpandBadge.style.display = 'none';
      }

      const modalVideoWrap = document.getElementById('modal-video-wrap');
      const modalVideoImgSlot = document.getElementById('modal-video-img-slot');
      const isVideoFile = Boolean(data.videoUrl && data.videoUrl.toLowerCase().endsWith('.mp4'));

      if (modalVideoImgSlot) modalVideoImgSlot.innerHTML = '';

      if (data.videoUrl) {
        if (isVideoFile && modalVideoPlayer) {
          const srcEl = modalVideoPlayer.querySelector('source');
          if (srcEl) srcEl.src = data.videoUrl;
          modalVideoPlayer.poster = data.circuitDiagram || '';
          modalVideoPlayer.load();
          if (modalVideoWrap) modalVideoWrap.style.display = 'block';
          if (modalVideoImgSlot) modalVideoImgSlot.style.display = 'none';
        } else if (modalVideoImgSlot) {
          const previewImg = document.createElement('img');
          previewImg.src = data.videoUrl;
          previewImg.alt = data.videoCaption || `${data.title} Showcase`;
          previewImg.className = 'media-showcase-img';
          previewImg.loading = 'lazy';
          modalVideoImgSlot.appendChild(previewImg);
          if (modalVideoWrap) modalVideoWrap.style.display = 'none';
          modalVideoImgSlot.style.display = 'flex';
          if (modalVideoPlayer) modalVideoPlayer.pause();
        }
      } else {
        if (modalVideoWrap) modalVideoWrap.style.display = 'none';
        if (modalVideoImgSlot) modalVideoImgSlot.style.display = 'none';
      }

      if (tabBtnSimulation) {
        tabBtnSimulation.style.display = hasSimulation ? 'inline-flex' : 'none';
        tabBtnSimulation.classList.remove('active');
        tabBtnSimulation.setAttribute('aria-selected', 'false');
      }

      const modalGalleryStrip = document.getElementById('modal-gallery-strip');
      if (modalGalleryStrip) {
        modalGalleryStrip.innerHTML = '';
        if (Array.isArray(data.gallery) && data.gallery.length > 1) {
          data.gallery.forEach((item, idx) => {
            const thumbBtn = document.createElement('button');
            thumbBtn.type = 'button';
            thumbBtn.className = `modal-gallery-thumb${idx === 0 ? ' active' : ''}`;
            thumbBtn.setAttribute('role', 'listitem');
            thumbBtn.innerHTML = `<img src="${item.src}" alt="${item.label}" loading="lazy"><span>${item.label}</span>`;
            thumbBtn.addEventListener('click', () => {
              modalGalleryStrip.querySelectorAll('.modal-gallery-thumb').forEach(b => b.classList.remove('active'));
              thumbBtn.classList.add('active');
              if (modalDiagramImg) {
                modalDiagramImg.src = item.src;
                modalDiagramImg.alt = `${data.title} — ${item.label}`;
              }
              if (modalExpandBadge) {
                modalExpandBadge.href = item.src;
              }
            });
            modalGalleryStrip.appendChild(thumbBtn);
          });
          modalGalleryStrip.style.display = 'flex';
        } else {
          modalGalleryStrip.style.display = 'none';
        }
      }

      if (data.circuitDiagram) {
        if (tabBtnDiagram) {
          tabBtnDiagram.style.display = 'inline-flex';
          tabBtnDiagram.textContent = data.darkFrame
            ? 'Schematic'
            : (Array.isArray(data.gallery) && data.gallery.length > 1 ? `Screens (${data.gallery.length})` : 'Visual Overview');
          tabBtnDiagram.classList.add('active');
          tabBtnDiagram.setAttribute('aria-selected', 'true');
        }
        if (tabBtnVideo) {
          tabBtnVideo.style.display = data.videoUrl ? 'inline-flex' : 'none';
          tabBtnVideo.textContent = isVideoFile ? 'Live Video Demo' : 'Gallery View';
          tabBtnVideo.classList.remove('active');
          tabBtnVideo.setAttribute('aria-selected', 'false');
        }
        if (modalPaneDiagram) modalPaneDiagram.style.display = 'flex';
        if (modalPaneVideo) modalPaneVideo.style.display = 'none';
        if (modalPaneSimulation) modalPaneSimulation.style.display = 'none';
        if (modalExpandBadge) modalExpandBadge.style.display = 'inline-flex';
      } else if (data.videoUrl) {
        if (tabBtnDiagram) tabBtnDiagram.style.display = 'none';
        if (tabBtnVideo) {
          tabBtnVideo.style.display = 'inline-flex';
          tabBtnVideo.textContent = isVideoFile ? 'Live Video Demo' : 'Gallery View';
          tabBtnVideo.classList.add('active');
          tabBtnVideo.setAttribute('aria-selected', 'true');
        }
        if (modalPaneDiagram) modalPaneDiagram.style.display = 'none';
        if (modalPaneVideo) modalPaneVideo.style.display = 'flex';
        if (modalPaneSimulation) modalPaneSimulation.style.display = 'none';
        if (modalExpandBadge) modalExpandBadge.style.display = 'none';
      } else if (hasSimulation) {
        if (tabBtnDiagram) tabBtnDiagram.style.display = 'none';
        if (tabBtnVideo) tabBtnVideo.style.display = 'none';
        if (tabBtnSimulation) {
          tabBtnSimulation.style.display = 'inline-flex';
          tabBtnSimulation.classList.add('active');
          tabBtnSimulation.setAttribute('aria-selected', 'true');
        }
        if (modalPaneDiagram) modalPaneDiagram.style.display = 'none';
        if (modalPaneVideo) modalPaneVideo.style.display = 'none';
        if (modalPaneSimulation) modalPaneSimulation.style.display = 'flex';
        if (modalExpandBadge) modalExpandBadge.style.display = 'none';
        mountSimulationIframe();
      }
    } else {
      if (modalCapsuleSwitcher) modalCapsuleSwitcher.style.display = 'none';
      if (modalPaneDiagram) modalPaneDiagram.style.display = 'none';
      if (modalPaneVideo) modalPaneVideo.style.display = 'none';
      if (modalPaneSimulation) modalPaneSimulation.style.display = 'none';
      if (modalExpandBadge) modalExpandBadge.style.display = 'none';
      if (modalPanePlaceholder) modalPanePlaceholder.style.display = 'flex';
    }

    // Populate Related Work (2 relevant sibling projects)
    const modalRelatedGrid = document.getElementById('modal-related-grid');
    if (modalRelatedGrid) {
      modalRelatedGrid.innerHTML = '';
      const relatedIds = getRelatedProjects(projectId);
      relatedIds.forEach(relId => {
        const rel = PROJECTS_DATA[relId];
        if (!rel) return;
        const cardBtn = document.createElement('button');
        cardBtn.type = 'button';
        cardBtn.className = 'modal-related-card';
        cardBtn.dataset.relatedProject = relId;
        cardBtn.innerHTML = `
          <span class="modal-related-kicker">${rel.category}</span>
          <span class="modal-related-title">${PROJECT_SHORT_TITLES[relId] || rel.title}</span>
          <span class="modal-related-cta"><span>View Case Study</span><span class="cta-arrow" aria-hidden="true">→</span></span>
        `;
        cardBtn.addEventListener('click', () => {
          openProjectDetail(relId, null, { preserveTrigger: true, direction: 'next' });
        });
        modalRelatedGrid.appendChild(cardBtn);
      });
    }

    // Populate Previous / Next Case Study Footer Navigation
    const { prevId, nextId } = getAdjacentProjects(projectId);
    const navPrevBtn = document.getElementById('modal-nav-prev');
    const navNextBtn = document.getElementById('modal-nav-next');
    const navNextTitle = document.getElementById('modal-nav-next-title');
    if (navPrevBtn) {
      navPrevBtn.dataset.targetProject = prevId;
      navPrevBtn.title = `Previous: ${PROJECT_SHORT_TITLES[prevId] || PROJECTS_DATA[prevId]?.title || ''}`;
    }
    if (navNextBtn) {
      navNextBtn.dataset.targetProject = nextId;
    }
    if (navNextTitle) {
      navNextTitle.textContent = PROJECT_SHORT_TITLES[nextId] || PROJECTS_DATA[nextId]?.title || 'Next';
    }

    const wasAlreadyOpen = projectDetailModal.classList.contains('active');
    projectDetailModal.classList.add('active');
    projectDetailModal.setAttribute('aria-hidden', 'false');

    // Scroll modal back to top when cycling between case studies
    const modalPanel = projectDetailModal.querySelector('.case-study-panel');
    if (modalPanel) modalPanel.scrollTop = 0;

    if (wasAlreadyOpen && options.direction) {
      const modalHeaderBlock = projectDetailModal.querySelector('.modal-header > div');
      const modalBodyBlock = projectDetailModal.querySelector('.project-detail-content');
      triggerDirectionalSlide([modalHeaderBlock, modalBodyBlock], options.direction);
    }

    if (!options.skipHash) {
      syncModalHash(projectId);
    }

    if (projectModalClose && !options.skipFocus) projectModalClose.focus({ preventScroll: true });
  }

  function closeProjectDetail(options = {}) {
    if (!projectDetailModal || !projectDetailModal.classList.contains('active')) return;
    const vid = projectDetailModal.querySelector('video');
    if (vid) vid.pause();
    activeProjectId = '';
    activeSimulationUrl = '';
    activeSimulationTitle = '';
    resetSimulationPane();
    projectDetailModal.classList.remove('active');
    projectDetailModal.setAttribute('aria-hidden', 'true');
    if (!options.skipHash) {
      syncModalHash('');
    }
    if (!options.skipFocus && activeProjectModalTrigger && activeProjectModalTrigger.isConnected) {
      activeProjectModalTrigger.focus({ preventScroll: true });
    }
    activeProjectModalTrigger = null;
  }

  const modalNavPrevBtn = document.getElementById('modal-nav-prev');
  const modalNavNextBtn = document.getElementById('modal-nav-next');
  if (modalNavPrevBtn) {
    modalNavPrevBtn.addEventListener('click', () => {
      if (modalNavPrevBtn.dataset.targetProject) {
        openProjectDetail(modalNavPrevBtn.dataset.targetProject, null, { preserveTrigger: true, direction: 'prev' });
      }
    });
  }
  if (modalNavNextBtn) {
    modalNavNextBtn.addEventListener('click', () => {
      if (modalNavNextBtn.dataset.targetProject) {
        openProjectDetail(modalNavNextBtn.dataset.targetProject, null, { preserveTrigger: true, direction: 'next' });
      }
    });
  }

  if (projectModalClose) projectModalClose.addEventListener('click', () => closeProjectDetail());
  if (projectModalBackdrop) projectModalBackdrop.addEventListener('click', () => closeProjectDetail());
  if (projectModalDismiss) projectModalDismiss.addEventListener('click', () => closeProjectDetail());

  // Wire capsule switcher tab toggling in Modal Section 05 card
  const modalCapsuleTabs = document.querySelectorAll('#modal-capsule-switcher .capsule-tab-btn');
  modalCapsuleTabs.forEach(btn => {
    btn.addEventListener('click', () => {
      modalCapsuleTabs.forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
      const target = btn.dataset.tab;
      const diagramPane = document.getElementById('modal-pane-diagram');
      const videoPane = document.getElementById('modal-pane-video');
      const simPane = document.getElementById('modal-pane-simulation');
      const expandBadge = document.getElementById('modal-expand-badge');
      const videoPlayer = document.getElementById('modal-video-player');

      if (target === 'diagram') {
        if (diagramPane) diagramPane.style.display = 'flex';
        if (videoPane) videoPane.style.display = 'none';
        if (simPane) simPane.style.display = 'none';
        if (expandBadge) expandBadge.style.display = 'inline-flex';
        if (videoPlayer) videoPlayer.pause();
      } else if (target === 'simulation') {
        if (diagramPane) diagramPane.style.display = 'none';
        if (videoPane) videoPane.style.display = 'none';
        if (simPane) simPane.style.display = 'flex';
        if (expandBadge) expandBadge.style.display = 'none';
        if (videoPlayer) videoPlayer.pause();
        mountSimulationIframe();
      } else {
        if (diagramPane) diagramPane.style.display = 'none';
        if (videoPane) videoPane.style.display = 'flex';
        if (simPane) simPane.style.display = 'none';
        if (expandBadge) expandBadge.style.display = 'none';
        const modalVideoWrap = document.getElementById('modal-video-wrap');
        if (videoPlayer && modalVideoWrap && modalVideoWrap.style.display !== 'none') {
          videoPlayer.play().catch(() => { });
        }
      }
    });
  });

  // Wire card-level capsule switcher tab toggling in Work Section
  document.querySelectorAll('.card-tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const card = btn.closest('.project-card');
      if (!card) return;

      const cardTabs = card.querySelectorAll('.card-tab-btn');
      cardTabs.forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');

      const targetTab = btn.dataset.cardTab;
      const diagramPane = card.querySelector('.card-pane-diagram');
      const videoPane = card.querySelector('.card-pane-video');
      const vid = card.querySelector('video');

      if (targetTab === 'diagram') {
        if (diagramPane) diagramPane.style.display = 'flex';
        if (videoPane) videoPane.style.display = 'none';
        if (vid) vid.pause();
      } else {
        if (diagramPane) diagramPane.style.display = 'none';
        if (videoPane) videoPane.style.display = 'flex';
        if (vid) vid.play().catch(() => { });
      }
    });
  });

  // Bind project cards and spec buttons
  document.querySelectorAll('[data-open-project]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openProjectDetail(btn.dataset.openProject, btn);
    });
  });

  document.querySelectorAll('.project-card-interactive').forEach(card => {
    card.addEventListener('click', (e) => {
      // Don't trigger if user clicked a direct external link
      if (e.target.closest('a')) return;
      const pid = card.dataset.projectId;
      if (pid) openProjectDetail(pid, card);
    });
  });

  if (archiveToggle && archivePanel) {
    archiveToggle.addEventListener('click', () => {
      const expanded = archiveToggle.getAttribute('aria-expanded') === 'true';
      archiveToggle.setAttribute('aria-expanded', String(!expanded));
      archivePanel.hidden = expanded;
    });
  }

  // Handle Case Study Drawer contact action button (e.g., Digital Marketing inquiry)
  const modalActionBtn = document.getElementById('modal-github-link');
  if (modalActionBtn) {
    modalActionBtn.addEventListener('click', (e) => {
      if (modalActionBtn.dataset.drawerContactAction === 'true') {
        e.preventDefault();
        closeProjectDetail();
        openView('contact', modalActionBtn);
      }
    });
  }

  // Desktop Hover Preview on Archive & Experiments List
  const archivePreviewBox = document.getElementById('archive-hover-preview');
  const archiveRows = document.querySelectorAll('.archive-item[data-preview-img]');
  if (archivePreviewBox && archiveRows.length) {
    let previewImgEl = null;
    archiveRows.forEach(row => {
      row.addEventListener('mouseenter', (e) => {
        if (window.innerWidth <= 900) return;
        const src = row.dataset.previewImg;
        if (!src) return;
        if (!previewImgEl) {
          previewImgEl = document.createElement('img');
          previewImgEl.alt = '';
          archivePreviewBox.appendChild(previewImgEl);
        }
        if (previewImgEl.getAttribute('src') !== src) {
          previewImgEl.src = src;
        }
        const px = Math.min(window.innerWidth - 264, e.clientX + 26);
        const py = Math.max(88, Math.min(window.innerHeight - 172, e.clientY - 76));
        archivePreviewBox.style.setProperty('--px', `${px}px`);
        archivePreviewBox.style.setProperty('--py', `${py}px`);
        archivePreviewBox.classList.add('is-visible');
      });

      row.addEventListener('mousemove', (e) => {
        if (window.innerWidth <= 900 || !archivePreviewBox.classList.contains('is-visible')) return;
        const px = Math.min(window.innerWidth - 264, e.clientX + 26);
        const py = Math.max(88, Math.min(window.innerHeight - 172, e.clientY - 76));
        archivePreviewBox.style.setProperty('--px', `${px}px`);
        archivePreviewBox.style.setProperty('--py', `${py}px`);
      }, { passive: true });

      row.addEventListener('mouseleave', () => {
        archivePreviewBox.classList.remove('is-visible');
      });
    });
  }

  function openView(viewId, trigger) {
    const panel = [...viewPanels].find(view => view.id === viewId);
    if (!panel) return;

    if (mobileDrawer) mobileDrawer.classList.remove('open');
    if (menuToggle) menuToggle.setAttribute('aria-expanded', 'false');
    if (archivePreviewBox) archivePreviewBox.classList.remove('is-visible');

    // If same view is already open, smooth-scroll to top and replay subtle entrance
    if (activeView === panel) {
      panel.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      if (panel.scrollTop <= 8) triggerSectionEntrance(panel);
      return;
    }

    // Seamless switch directly from another open view via persistent navbar
    if (activeView && activeView !== panel) {
      const prevPanel = activeView;
      prevPanel.classList.remove('is-open');
      prevPanel.setAttribute('aria-hidden', 'true');
      prevPanel.hidden = true;
    } else {
      returnFocus = trigger || document.activeElement;
      document.documentElement.classList.add('view-open');
      document.body.classList.add('view-open');
      document.documentElement.classList.remove('stage-locked');
      document.body.classList.remove('stage-locked');
      document.body.style.position = 'fixed';
      document.body.style.top = '0';
      document.body.style.width = '100%';
      stageOnlyElements.forEach(element => { element.inert = true; });
    }

    activeView = panel;
    panel.hidden = false;
    panel.querySelectorAll('video[data-poster]').forEach(video => {
      if (!video.poster && video.dataset.poster) {
        video.poster = video.dataset.poster;
      }
    });
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-hidden', 'false');
    panel.setAttribute('tabindex', '-1');
    panel.scrollTop = 0;
    setScrollProgress(0);

    updateActiveNavLink(viewId);
    void panel.offsetWidth;
    panel.classList.add('is-open');
    triggerSectionEntrance(panel);
  }

  function closeView() {
    if (!activeView) return;

    const panel = activeView;
    let finished = false;
    activeView = null;
    panel.classList.remove('is-open');
    panel.setAttribute('aria-hidden', 'true');
    updateActiveNavLink();
    setScrollProgress(currentFrame / Math.max(1, TOTAL_FRAMES - 1));

    const finishClose = () => {
      if (finished) return;
      finished = true;
      panel.hidden = true;
      document.documentElement.classList.remove('view-open');
      document.body.classList.remove('view-open');
      document.body.style.removeProperty('position');
      document.body.style.removeProperty('top');
      document.body.style.removeProperty('width');
      stageOnlyElements.forEach(element => { element.inert = false; });
      document.documentElement.classList.add('stage-locked');
      document.body.classList.add('stage-locked');
      updateMaxScroll();

      const focusTarget = returnFocus && !returnFocus.closest('.mobile-nav-drawer') ? returnFocus : menuToggle;
      returnFocus = null;
      if (focusTarget && focusTarget.isConnected) focusTarget.focus({ preventScroll: true });
    };

    panel.addEventListener('transitionend', event => {
      if (event.target === panel && event.propertyName === 'opacity') finishClose();
    });
    setTimeout(finishClose, 360);
  }

  function showResumeToast() {
    const toast = document.createElement('div');
    toast.className = 'resume-toast';
    toast.innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#ff6a3d" stroke-width="2">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
        <span>Downloading Imran Khan's Resume...</span>
      </div>
    `;
    toast.style.cssText = `
      position: fixed;
      bottom: 30px;
      left: 50%;
      transform: translateX(-50%) translateY(20px);
      background: rgba(22, 17, 15, 0.95);
      border: 1px solid rgba(255, 106, 61, 0.4);
      box-shadow: 0 10px 30px rgba(0,0,0,0.6), 0 0 20px rgba(255,87,34,0.3);
      color: #ffffff;
      padding: 14px 24px;
      border-radius: 9999px;
      font-size: 0.85rem;
      font-weight: 600;
      z-index: 600;
      opacity: 0;
      transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
    `;
    document.body.appendChild(toast);
    requestAnimationFrame(() => {
      toast.style.opacity = '1';
      toast.style.transform = 'translateX(-50%) translateY(0)';
    });
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(-50%) translateY(10px)';
      setTimeout(() => toast.remove(), 400);
    }, 3000);
  }

  // --- 3D Floating Badge Magnetic & Tilt Effect ---
  function initTiltEffects() {
    tiltBadges.forEach(badge => {
      badge.addEventListener('mousemove', (e) => {
        if (window.innerWidth <= 768) return;
        const rect = badge.getBoundingClientRect();
        const x = e.clientX - rect.left - rect.width / 2;
        const y = e.clientY - rect.top - rect.height / 2;
        // Smooth magnetic pull on CSS translate without breaking base orbit orientation
        badge.style.translate = `${(x * 0.28).toFixed(1)}px ${(y * 0.28).toFixed(1)}px`;
      });

      badge.addEventListener('mouseleave', () => {
        if (window.innerWidth <= 768) return;
        badge.style.translate = '0px 0px';
        setTimeout(() => {
          if (!badge.matches(':hover')) {
            badge.style.translate = '';
          }
        }, 350);
      });
    });
  }

  // --- Interactive Profile Image & Hero Section Parallax Tilt ---
  function initHeroParallax() {
    const heroSection = document.querySelector('.hero-section');
    const canvasEl = document.getElementById('animation-canvas');
    const haloEl = document.querySelector('.halo-portal-container');
    const orbitEl = document.querySelector('.experience-orbit');
    if (!heroSection) return;

    let targetX = 0;
    let targetY = 0;
    let currentTiltX = 0;
    let currentTiltY = 0;
    let isHovering = false;
    let parallaxActive = false;

    function onMouseMove(e) {
      if (window.innerWidth <= COMPACT_BREAKPOINT) return;
      const rect = heroSection.getBoundingClientRect();
      if (e.clientY < rect.top - 80 || e.clientY > rect.bottom + 80) {
        isHovering = false;
        targetX = 0;
        targetY = 0;
        return;
      }
      isHovering = true;
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      targetX = Math.max(-1, Math.min(1, (e.clientX - centerX) / (rect.width / 2)));
      targetY = Math.max(-1, Math.min(1, (e.clientY - centerY) / (rect.height / 2)));

      if (!parallaxActive) {
        parallaxActive = true;
        requestAnimationFrame(renderParallax);
      }
    }

    function onMouseLeave() {
      isHovering = false;
      targetX = 0;
      targetY = 0;
      if (!parallaxActive) {
        parallaxActive = true;
        requestAnimationFrame(renderParallax);
      }
    }

    window.addEventListener('mousemove', onMouseMove, { passive: true });
    document.addEventListener('mouseleave', onMouseLeave);

    function renderParallax() {
      if (window.innerWidth <= COMPACT_BREAKPOINT) {
        if (canvasEl) canvasEl.style.transform = '';
        if (haloEl) haloEl.style.transform = '';
        if (orbitEl) orbitEl.style.translate = '';
        parallaxActive = false;
        return;
      }

      currentTiltX += (targetX - currentTiltX) * 0.08;
      currentTiltY += (targetY - currentTiltY) * 0.08;

      // Subtle, GPU-friendly parallax without exposing canvas borders
      if (canvasEl) {
        const shiftX = (currentTiltX * 4).toFixed(1);
        const shiftY = (currentTiltY * 3).toFixed(1);
        canvasEl.style.transform = `scale(1.015) translate3d(${shiftX}px, ${shiftY}px, 0)`;
      }

      if (haloEl) {
        const haloX = (currentTiltX * 7).toFixed(1);
        const haloY = (currentTiltY * 6).toFixed(1);
        haloEl.style.transform = `translate(calc(-50% + ${haloX}px), calc(-50% + ${haloY}px))`;
      }

      if (orbitEl) {
        const orbitShiftX = (currentTiltX * 5).toFixed(1);
        const orbitShiftY = (currentTiltY * 4).toFixed(1);
        orbitEl.style.translate = `${orbitShiftX}px ${orbitShiftY}px`;
      }

      const diff = Math.abs(currentTiltX - targetX) + Math.abs(currentTiltY - targetY);
      if (isHovering || diff > 0.001) {
        requestAnimationFrame(renderParallax);
      } else {
        parallaxActive = false;
        if (!isHovering) {
          if (canvasEl) canvasEl.style.transform = '';
          if (haloEl) haloEl.style.transform = '';
          if (orbitEl) orbitEl.style.translate = '';
        }
      }
    }
  }

  // --- Stats Counter: Smooth one-time load count-up (respects reduced motion) ---
  let hasAnimatedStats = false;
  function initStatsCounter() {
    const statNumbers = [...document.querySelectorAll('.stat-number[data-counter-target]')];
    if (!statNumbers.length) return;

    if (hasAnimatedStats || prefersReducedMotion()) {
      statNumbers.forEach(el => {
        const target = el.getAttribute('data-counter-target') || '';
        const suffix = el.getAttribute('data-counter-suffix') || '';
        if (target) el.textContent = `${target}${suffix}`;
      });
      hasAnimatedStats = true;
      return;
    }

    hasAnimatedStats = true;
    const duration = 850;
    const startTime = performance.now();
    const entries = statNumbers.map(el => ({
      el,
      target: parseInt(el.getAttribute('data-counter-target') || '0', 10) || 0,
      suffix: el.getAttribute('data-counter-suffix') || ''
    }));

    function tick(now) {
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      entries.forEach(({ el, target, suffix }) => {
        const current = Math.max(progress >= 1 ? target : 1, Math.round(target * eased));
        el.textContent = `${current}${suffix}`;
      });
      if (progress < 1) requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);
  }

  // --- Interactive Hero Stats Cards & "Scroll to explore" Button ---
  function initHeroInteractiveControls() {
    const scrollBehavior = () => (prefersReducedMotion() ? 'auto' : 'smooth');

    document.querySelectorAll('.stat-card[data-stat-action]').forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.statAction;
        if (action === 'experience') {
          setExperienceFilter('all');
          openView('experience', btn);
          const expPanel = document.getElementById('experience');
          const expGrid = expPanel?.querySelector('.experience-grid');
          if (expPanel && expGrid) {
            setTimeout(() => {
              const targetTop = Math.max(0, expGrid.offsetTop - 120);
              expPanel.scrollTo({ top: targetTop, behavior: scrollBehavior() });
              pulseTarget(expGrid, 1200);
            }, 140);
          }
        } else if (action === 'teaching') {
          setExperienceFilter('all');
          openView('experience', btn);
          const expPanel = document.getElementById('experience');
          const teachingCards = expPanel ? [...expPanel.querySelectorAll('.experience-card[data-experience-category="technical"]')] : [];
          if (expPanel && teachingCards.length) {
            setTimeout(() => {
              const targetTop = Math.max(0, teachingCards[0].offsetTop - 120);
              expPanel.scrollTo({ top: targetTop, behavior: scrollBehavior() });
              pulseTarget(teachingCards, 1200);
            }, 140);
          }
        } else if (action === 'work') {
          openView('work', btn);
        } else if (action === 'process') {
          openView('skills', btn);
          const skillsPanel = document.getElementById('skills');
          const howIWork = document.getElementById('how-i-work');
          if (skillsPanel && howIWork) {
            setTimeout(() => {
              const targetTop = Math.max(0, howIWork.offsetTop - 110);
              skillsPanel.scrollTo({ top: targetTop, behavior: scrollBehavior() });
              pulseTarget(howIWork, 1200);
            }, 160);
          }
        }
      });
    });

    const scrollExploreBtn = document.getElementById('scroll-explore-btn');
    if (scrollExploreBtn) {
      scrollExploreBtn.addEventListener('click', () => {
        openView('about', scrollExploreBtn);
      });
    }
  }

  viewTriggers.forEach(trigger => {
    trigger.addEventListener('click', event => {
      event.preventDefault();
      openView(trigger.dataset.viewTarget, trigger);
    });
  });

  document.querySelectorAll('[data-close-view]').forEach(trigger => {
    trigger.addEventListener('click', event => {
      event.preventDefault();
      if (mobileDrawer) mobileDrawer.classList.remove('open');
      if (menuToggle) menuToggle.setAttribute('aria-expanded', 'false');
      closeView();
    });
  });

  let contactToastTimer = null;
  function showContactToast(message) {
    const toast = document.getElementById('contact-toast');
    const toastText = document.getElementById('contact-toast-text');
    if (!toast) return;
    if (toastText && message) toastText.textContent = message;
    if (contactToastTimer) {
      clearTimeout(contactToastTimer);
      contactToastTimer = null;
    }
    toast.hidden = false;
    void toast.offsetWidth;
    toast.classList.add('is-visible');
    contactToastTimer = window.setTimeout(() => {
      toast.classList.remove('is-visible');
      contactToastTimer = window.setTimeout(() => {
        toast.hidden = true;
        contactToastTimer = null;
      }, 340);
    }, 5200);
  }

  // Netlify Form submission with clean inline status + confirmation toast
  if (contactForm) {
    const statusEl = document.getElementById('contact-form-status');
    const submitBtn = document.getElementById('contact-submit-btn');

    contactForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (statusEl) {
        statusEl.textContent = 'Sending...';
        statusEl.classList.remove('is-error');
      }
      if (submitBtn) submitBtn.disabled = true;

      const activeService = document.querySelector('[data-contact-service].active')?.dataset?.contactService || 'Business App / POS';
      const activeTimeline = document.querySelector('[data-contact-timeline].active')?.dataset?.contactTimeline || '2–4 Weeks';
      const hiddenService = document.getElementById('contact-service-hidden');
      const hiddenTimeline = document.getElementById('contact-timeline-hidden');
      if (hiddenService) hiddenService.value = activeService;
      if (hiddenTimeline) hiddenTimeline.value = activeTimeline;

      const formData = new FormData(contactForm);
      const payload = new URLSearchParams();
      payload.set('form-name', 'contact');
      payload.set('bot-field', (formData.get('bot-field') || '').toString());
      payload.set('name', (formData.get('name') || '').toString().trim());
      payload.set('email', (formData.get('email') || '').toString().trim());
      payload.set('service', activeService);
      payload.set('timeline', activeTimeline);
      payload.set('project_focus', (formData.get('project_focus') || '').toString().trim());
      payload.set('message', (formData.get('message') || '').toString().trim());

      try {
        const res = await fetch('/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: payload.toString()
        });

        if (res.ok) {
          contactForm.reset();
          if (hiddenService) hiddenService.value = activeService;
          if (hiddenTimeline) hiddenTimeline.value = activeTimeline;
          const confirmMsg = "Brief received — I'll reply within 24 hours.";
          if (statusEl) statusEl.textContent = confirmMsg;
          showContactToast(confirmMsg);
        } else {
          throw new Error(`HTTP ${res.status}`);
        }
      } catch {
        const name = payload.get('name') || '';
        const email = payload.get('email') || '';
        const focus = payload.get('project_focus') || `Portfolio inquiry (${activeService})`;
        const message = payload.get('message') || '';
        if (statusEl) {
          statusEl.textContent = 'Opening your email app as fallback...';
        }
        window.location.href = `mailto:s.engrimrantareen@gmail.com?subject=${encodeURIComponent(focus)}&body=${encodeURIComponent(`Service: ${activeService}\nTimeline: ${activeTimeline}\n\n${message}\n\nFrom: ${name}\nEmail: ${email}`)}`;
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // One-click Copy Email in Contact Direct Info Card
  const copyEmailBtn = document.getElementById('btn-copy-email');
  if (copyEmailBtn) {
    copyEmailBtn.addEventListener('click', async () => {
      const email = copyEmailBtn.dataset.copyEmail || 's.engrimrantareen@gmail.com';
      try {
        await navigator.clipboard.writeText(email);
        copyEmailBtn.textContent = 'Copied ✓';
        setTimeout(() => { copyEmailBtn.textContent = 'Copy'; }, 2000);
      } catch {
        copyEmailBtn.textContent = email;
      }
    });
  }

  // --- Frictionless Contact Pills, Dynamic WhatsApp Brief & Pre-Selected System CTAs ---
  const contactServiceHidden = document.getElementById('contact-service-hidden');
  const contactTimelineHidden = document.getElementById('contact-timeline-hidden');
  const contactServicePills = document.querySelectorAll('[data-contact-service]');
  const contactTimelinePills = document.querySelectorAll('[data-contact-timeline]');
  const whatsappBriefBtn = document.getElementById('btn-whatsapp-brief');
  const contactNameInput = document.getElementById('contact-name');
  const contactSubjectInput = document.getElementById('contact-subject');
  const contactMessageInput = document.getElementById('contact-message');

  function getSelectedContactPill(selector, attr, fallback) {
    const active = document.querySelector(`${selector}.active`);
    return active ? (active.getAttribute(attr) || fallback) : fallback;
  }

  function syncWhatsAppBriefUrl() {
    if (!whatsappBriefBtn) return;
    const service = getSelectedContactPill('[data-contact-service]', 'data-contact-service', 'Business App / POS');
    const timeline = getSelectedContactPill('[data-contact-timeline]', 'data-contact-timeline', '2–4 Weeks');
    const name = contactNameInput ? contactNameInput.value.trim() : '';
    const subject = contactSubjectInput ? contactSubjectInput.value.trim() : '';
    const message = contactMessageInput ? contactMessageInput.value.trim() : '';

    const parts = [
      `Hi Imran${name ? `, this is ${name}` : ''}.`,
      `Service: ${service}`,
      `Timeline: ${timeline}`
    ];
    if (subject) parts.push(`Project: ${subject}`);
    if (message) parts.push(`Details: ${message}`);

    whatsappBriefBtn.href = `https://wa.me/923130267697?text=${encodeURIComponent(parts.join('\n'))}`;
  }

  function selectContactServicePill(serviceLabel) {
    if (!serviceLabel) return;
    contactServicePills.forEach(btn => {
      const match = btn.dataset.contactService === serviceLabel;
      btn.classList.toggle('active', match);
      btn.setAttribute('aria-pressed', String(match));
    });
    if (contactServiceHidden) contactServiceHidden.value = serviceLabel;
    syncWhatsAppBriefUrl();
  }

  contactServicePills.forEach(btn => {
    btn.addEventListener('click', () => {
      selectContactServicePill(btn.dataset.contactService);
    });
  });

  contactTimelinePills.forEach(btn => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.contactTimeline;
      contactTimelinePills.forEach(b => {
        const match = b === btn;
        b.classList.toggle('active', match);
        b.setAttribute('aria-pressed', String(match));
      });
      if (contactTimelineHidden) contactTimelineHidden.value = val;
      syncWhatsAppBriefUrl();
    });
  });

  [contactNameInput, contactSubjectInput, contactMessageInput].forEach(el => {
    if (el) el.addEventListener('input', syncWhatsAppBriefUrl);
  });

  let contactHighlightTimer = null;

  function triggerContactHighlight() {
    if (!contactForm) return;
    if (contactHighlightTimer) {
      clearTimeout(contactHighlightTimer);
      contactHighlightTimer = null;
    }
    contactForm.classList.remove('is-highlighted');
    void contactForm.offsetWidth;
    contactForm.classList.add('is-highlighted');
    contactHighlightTimer = window.setTimeout(() => {
      contactForm.classList.remove('is-highlighted');
      contactHighlightTimer = null;
    }, 1050);
  }

  function openContactWithPrefill(systemLabel, serviceLabel = 'Business App / POS') {
    closeProjectDetail({ skipHash: true, skipFocus: true });
    selectContactServicePill(serviceLabel);
    if (contactSubjectInput && systemLabel) {
      contactSubjectInput.value = systemLabel;
    }
    if (contactMessageInput && systemLabel) {
      contactMessageInput.value = `Hi Imran, I'd like to discuss building a ${systemLabel} tailored for my business. Please share estimated scope, timeline, and next steps.`;
    }
    syncWhatsAppBriefUrl();
    openView('contact');
    triggerContactHighlight();
    if (contactNameInput) {
      setTimeout(() => contactNameInput.focus({ preventScroll: false }), 160);
    }
  }

  // Bind all "Build Similar for My Business →" / "Request Quote →" / "Request Demo →" CTAs
  document.addEventListener('click', (event) => {
    const prefillBtn = event.target.closest('[data-prefill-system]');
    if (!prefillBtn) return;
    event.preventDefault();
    event.stopPropagation();
    openContactWithPrefill(
      prefillBtn.dataset.prefillSystem || 'Custom Business System',
      prefillBtn.dataset.prefillService || 'Business App / POS'
    );
  });

  // --- Interactive Core Skill Pills (Services & Hero Core Stack -> Filter/Highlight #work) ---
  document.querySelectorAll('[data-skill-filter]').forEach(pill => {
    pill.addEventListener('click', () => {
      const stackMode = pill.dataset.stackMode || '';
      const stackTech = pill.dataset.stackTech || '';
      const filter = pill.dataset.skillFilter || 'all';
      const skillTag = pill.dataset.skillTag || '';
      const skillLabel = pill.dataset.skillLabel || pill.textContent.trim();
      const scrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';

      if (stackMode === 'systems-web') {
        setProjectFilter('systems', {
          skillLabel,
          includeIds: ['custom-websites']
        });
        openView('work', pill);
        const workPanel = document.getElementById('work');
        const highlighted = workPanel ? [...workPanel.querySelectorAll('.flagship-card:not([hidden])')] : [];
        setTimeout(() => pulseTarget(highlighted, 1200), 180);
        return;
      }

      if (stackMode === 'iot') {
        setProjectFilter('iot', { skillLabel });
        openView('work', pill);
        const workPanel = document.getElementById('work');
        const highlighted = workPanel ? [...workPanel.querySelectorAll('.flagship-card:not([hidden])')] : [];
        setTimeout(() => pulseTarget(highlighted, 1200), 180);
        return;
      }

      if (stackMode === 'archive') {
        setProjectFilter('all', { skillLabel });
        openView('work', pill);
        const workPanel = document.getElementById('work');
        const archiveEl = workPanel?.querySelector('.archive-experiments-section');
        if (workPanel && archiveEl) {
          setTimeout(() => {
            const targetTop = Math.max(0, archiveEl.offsetTop - 108);
            workPanel.scrollTo({ top: targetTop, behavior: scrollBehavior });
            const allRows = [...archiveEl.querySelectorAll('.archive-item:not([hidden])')];
            const matchingRows = stackTech === 'python'
              ? allRows.filter(row => {
                  const id = row.dataset.projectId || '';
                  return ['blind-stick', 'flame-gas-detector', 'radar-system', 'obstacle-car', 'portfolio-website'].includes(id);
                })
              : allRows.filter(row => Boolean(row.querySelector('a[href*="github.com"], a[href*="netlify.app"]')));
            const rowsToHighlight = matchingRows.length ? matchingRows : allRows;
            rowsToHighlight.forEach(row => row.classList.add('archive-row-highlight'));
            pulseTarget(rowsToHighlight, 1200);
            setTimeout(() => {
              rowsToHighlight.forEach(row => row.classList.remove('archive-row-highlight'));
            }, 2200);
          }, 180);
        }
        return;
      }

      setProjectFilter(filter, { skillTag, skillLabel });
      openView('work', pill);
    });
  });

  // --- "What Are You Building?" Interactive 5-Tab Switcher ---
  const BUILDER_SCOPES = {
    restaurant: {
      title: 'Restaurant QR Ordering, Floor Map & POS System',
      summary: 'Zero-download QR table/baithak ordering over local WiFi with real-time KDS, waiter phone alerts, printable QR cards, and Cash/EasyPaisa/JazzCash billing.',
      deliverables: [
        'Live section-wise table/baithak floor map & counter dashboard',
        'Bilingual English/Urdu customer QR menu + 1-tap service calls',
        'Dark-mode Kitchen Display (KDS) & Waiter mobile interface',
        'Printable QR table cards, daily PKR reports & receipt billing'
      ],
      platforms: ['Web', 'Local WiFi', 'Android APK'],
      timeline: '2–3 Weeks',
      prefill: 'Restaurant QR Ordering & POS System',
      service: 'Business App / POS',
      exampleProject: 'shakir-hotel',
      exampleLabel: 'See Matching Example'
    },
    wholesale: {
      title: 'Wholesale Shop Ledger, Quick Billing & Cash App',
      summary: 'Mobile-first accounting and credit ledger replacing paper registers with shorthand item entry, wholesale units, party Udhaar statements, and daily cash reconciliation.',
      deliverables: [
        'Quick-text & tap billing (kg, crate, bori, gaddi, dozen)',
        'Party-wise Udhaar / Wasooli ledger with 1-tap PDF statements',
        'Daily expense tracking (Kiraya, Mazdoori, Packing) & cash tally',
        'Instant Urdu/English toggle, Excel export & JSON backup/restore'
      ],
      platforms: ['Mobile Web', 'Offline-Ready', 'Android APK'],
      timeline: '1–2 Weeks',
      prefill: 'Wholesale Shop Ledger & Billing App',
      service: 'Business App / POS',
      exampleProject: 'sabzi-hisab',
      exampleLabel: 'See Matching Example'
    },
    school: {
      title: 'School Student Record, Attendance & Staff Admin Portal',
      summary: 'Responsive multi-class administration platform with 1-tap daily attendance, guardian absentee follow-up, offline sync, and role-based teacher/operator access.',
      deliverables: [
        'Classes 1–10 student master directory with Excel bulk import/export',
        '1-tap daily attendance (P/A/L/T) with historical backfill & reports',
        'Absentee guardian follow-up log & headmaster referral workflow',
        'Offline persistence, Sync Center, Supabase Auth RBAC & Dark Mode'
      ],
      platforms: ['Web', 'Mobile Web', 'Cloud + Offline Sync'],
      timeline: '3–4 Weeks',
      prefill: 'School Record & Attendance Management System',
      service: 'Business App / POS',
      exampleProject: 'gbhs-school-system',
      exampleLabel: 'See Matching Example'
    },
    gym: {
      title: 'Gym Membership, Monthly Fee & Attendance Manager',
      summary: 'Streamlined front-desk system tracking active members, fee due dates, payment history, attendance check-ins, and WhatsApp renewal reminders.',
      deliverables: [
        'Member directory with plan tiers, joining dates & status badges',
        'Automated monthly fee due list & 1-tap receipt generation',
        'Daily check-in log & overdue renewal reminder shortcuts',
        'Monthly revenue summary, Excel backup & multi-device access'
      ],
      platforms: ['Web', 'Local WiFi', 'Android APK'],
      timeline: '1–2 Weeks',
      prefill: 'Gym Membership & Fee Manager',
      service: 'Business App / POS',
      exampleProject: '',
      exampleLabel: 'See Matching Example'
    },
    website: {
      title: 'Business Website, Landing Page & E-Commerce Storefront',
      summary: 'Fast, mobile-first commercial websites and online storefronts built for clean brand positioning, strong SEO visibility, and direct WhatsApp or cart conversions.',
      deliverables: [
        'Custom responsive UI aligned with your brand identity & mobile buyers',
        'Product catalog, category filters & 1-tap WhatsApp or checkout order flow',
        'Technical SEO, Open Graph social preview cards & fast Core Web Vitals',
        'Cloud/Netlify deployment, contact forms & clean content handover'
      ],
      platforms: ['Responsive Web', 'SEO & OG Ready', 'WhatsApp / Store'],
      timeline: '1–2 Weeks',
      prefill: 'Business Website / Online Storefront',
      service: 'Web Platform',
      exampleProject: 'custom-websites',
      exampleLabel: 'See Matching Example',
      proofLinks: [
        { label: 'Live Example: NOORBAL Storefront ↗', href: 'https://noorbal.netlify.app/' },
        { label: 'Live Demo: Portfolio / Agency UI ↗', href: 'https://sengr.netlify.app/' }
      ]
    }
  };

  const builderTabs = document.querySelectorAll('[data-builder-tab]');
  const builderPreviewBody = document.getElementById('builder-preview-body');
  const builderTitle = document.getElementById('builder-preview-title');
  const builderSummary = document.getElementById('builder-preview-summary');
  const builderDeliverables = document.getElementById('builder-deliverables');
  const builderProofLinks = document.getElementById('builder-proof-links');
  const builderPlatforms = document.getElementById('builder-platforms');
  const builderTimeline = document.getElementById('builder-timeline');
  const builderQuoteBtn = document.getElementById('builder-quote-btn');
  const builderExampleBtn = document.getElementById('builder-example-btn');
  const builderExampleLabel = document.getElementById('builder-example-label');
  const builderTabOrder = [...builderTabs].map(tab => tab.dataset.builderTab);
  let activeBuilderTabIndex = 0;

  function setBuilderTab(key) {
    const scope = BUILDER_SCOPES[key];
    if (!scope) return;

    const nextIdx = builderTabOrder.indexOf(key);
    const shouldSlide = nextIdx !== -1 && nextIdx !== activeBuilderTabIndex;
    const slideDir = nextIdx > activeBuilderTabIndex ? 'right' : 'left';
    if (nextIdx !== -1) activeBuilderTabIndex = nextIdx;

    builderTabs.forEach(tab => {
      const active = tab.dataset.builderTab === key;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });

    if (builderTitle) builderTitle.textContent = scope.title;
    if (builderSummary) builderSummary.textContent = scope.summary;
    if (builderDeliverables) {
      builderDeliverables.innerHTML = scope.deliverables.map(item => `<li>${item}</li>`).join('');
    }
    if (builderProofLinks) {
      if (Array.isArray(scope.proofLinks) && scope.proofLinks.length) {
        builderProofLinks.innerHTML = scope.proofLinks.map(link =>
          `<a href="${link.href}" target="_blank" rel="noopener noreferrer" class="builder-proof-btn">${link.label}</a>`
        ).join('');
        builderProofLinks.hidden = false;
      } else {
        builderProofLinks.innerHTML = '';
        builderProofLinks.hidden = true;
      }
    }
    if (builderPlatforms) {
      builderPlatforms.innerHTML = scope.platforms.map(p => `<span>${p}</span>`).join('');
    }
    if (builderTimeline) builderTimeline.textContent = scope.timeline;
    if (builderQuoteBtn) {
      builderQuoteBtn.dataset.prefillSystem = scope.prefill;
      builderQuoteBtn.dataset.prefillService = scope.service || 'Business App / POS';
    }
    if (builderExampleBtn) {
      builderExampleBtn.dataset.exampleProject = scope.exampleProject || '';
      builderExampleBtn.dataset.exampleDemoPrefill = scope.exampleProject ? '' : `${scope.prefill} (Live Demo Request)`;
      if (builderExampleLabel) builderExampleLabel.textContent = scope.exampleLabel || 'See Matching Example';
    }

    if (shouldSlide && builderPreviewBody) {
      triggerDirectionalSlide(builderPreviewBody, slideDir);
    }
  }

  builderTabs.forEach(tab => {
    tab.addEventListener('click', () => setBuilderTab(tab.dataset.builderTab));
  });

  if (builderExampleBtn) {
    builderExampleBtn.addEventListener('click', () => {
      const targetProj = builderExampleBtn.dataset.exampleProject || '';
      if (targetProj && PROJECTS_DATA[targetProj]) {
        const isSystem = ['shakir-hotel', 'sabzi-hisab', 'gbhs-school-system'].includes(targetProj);
        setProjectFilter(isSystem ? 'systems' : 'all');
        openView('work', builderExampleBtn);
        openProjectDetail(targetProj, builderExampleBtn);
      } else {
        openContactWithPrefill(
          builderExampleBtn.dataset.exampleDemoPrefill || 'Gym Membership & Fee Manager (Live Demo Request)',
          'Business App / POS'
        );
      }
    });
  }

  // --- Shareable Deep-Link URL Hash Router (#work/<slug> & Section Views) ---
  function handleDeepLinkHash() {
    const rawHash = (window.location.hash || '').replace(/^#/, '').trim();
    if (!rawHash) return;

    const workMatch = rawHash.match(/^work\/([a-z0-9-]+)$/i);
    if (workMatch) {
      const slug = workMatch[1].toLowerCase();
      const projectId = SLUG_TO_PROJECT_ID[slug];
      if (projectId && PROJECTS_DATA[projectId]) {
        const isSystem = ['shakir-hotel', 'sabzi-hisab', 'gbhs-school-system'].includes(projectId);
        setProjectFilter(isSystem ? 'systems' : 'all');
        openView('work');
        openProjectDetail(projectId, null, { skipHash: true });
      }
      return;
    }

    const sectionId = rawHash.toLowerCase();
    if (['about', 'work', 'skills', 'experience', 'contact'].includes(sectionId)) {
      if (projectDetailModal && projectDetailModal.classList.contains('active')) {
        closeProjectDetail({ skipHash: true });
      }
      openView(sectionId);
    }
  }

  window.addEventListener('hashchange', handleDeepLinkHash);

  // Mobile drawer
  if (menuToggle && mobileDrawer) {
    menuToggle.addEventListener('click', () => {
      mobileDrawer.classList.toggle('open');
      menuToggle.setAttribute('aria-expanded', String(mobileDrawer.classList.contains('open')));
    });
  }
  if (drawerClose && mobileDrawer && menuToggle) {
    drawerClose.addEventListener('click', () => {
      mobileDrawer.classList.remove('open');
      menuToggle.setAttribute('aria-expanded', 'false');
    });
  }

  // Keyboard accessibility (Escape + Left/Right arrow navigation in Case Study Modal)
  window.addEventListener('keydown', (e) => {
    const modalOpen = Boolean(projectDetailModal && projectDetailModal.classList.contains('active'));
    const isTypingTarget = Boolean(e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));

    if (e.key === 'Escape') {
      if (modalOpen) {
        closeProjectDetail();
      } else {
        closeView();
      }
      if (mobileDrawer) mobileDrawer.classList.remove('open');
      if (menuToggle) menuToggle.setAttribute('aria-expanded', 'false');
    } else if (modalOpen && !isTypingTarget && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      if (activeProjectId) {
        const { prevId, nextId } = getAdjacentProjects(activeProjectId);
        const dir = e.key === 'ArrowRight' ? 'next' : 'prev';
        openProjectDetail(dir === 'next' ? nextId : prevId, null, { preserveTrigger: true, direction: dir });
      }
    } else if (e.key === 'Tab' && activeView) {
      const focusable = [...activeView.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (!focusable.length) {
        e.preventDefault();
        activeView.focus();
      } else if (e.shiftKey && document.activeElement === focusable[0]) {
        e.preventDefault();
        focusable[focusable.length - 1].focus();
      } else if (!e.shiftKey && document.activeElement === focusable[focusable.length - 1]) {
        e.preventDefault();
        focusable[0].focus();
      }
    }
  });

  // --- Initialize ---
  window.addEventListener('DOMContentLoaded', () => {
    applyMobileHeroLock();
    resizeCanvas();
    preloadInitialFrames();
    initTiltEffects();
    initHeroParallax();
    initStatsCounter();
    initHeroInteractiveControls();
    setProjectFilter('systems', { animate: false }); // Default Work tab: Business Systems & Apps
    initSectionScrollAndObservers();
    syncWhatsAppBriefUrl();
    dismissLoader(); // Instantly dismiss any blocking overlay so LCP paints under 1.5s
    handleDeepLinkHash(); // Support direct shareable links like #work/shakir-hotel
  });

  window.addEventListener('load', () => {
    applyMobileHeroLock();
    resizeCanvas();
    updateMaxScroll();
  });

  // Stream the 239 remaining animation frames immediately on first real user interaction
  // Keeps initial page load 100% network-idle (100/100 Lighthouse) while pre-warming frames on first mouse move/touch
  let hasUserInteracted = false;
  function triggerInteractiveLoading() {
    if (hasUserInteracted) return;
    hasUserInteracted = true;
    window.removeEventListener('pointermove', triggerInteractiveLoading, { passive: true });
    window.removeEventListener('scroll', triggerInteractiveLoading, { passive: true });
    window.removeEventListener('wheel', triggerInteractiveLoading, { passive: true });
    window.removeEventListener('touchstart', triggerInteractiveLoading, { passive: true });
    window.removeEventListener('pointerdown', triggerInteractiveLoading, { passive: true });
    window.removeEventListener('keydown', triggerInteractiveLoading, { passive: true });
    startDeferredFrameLoading();
  }

  window.addEventListener('pointermove', triggerInteractiveLoading, { passive: true });
  window.addEventListener('scroll', triggerInteractiveLoading, { passive: true });
  window.addEventListener('wheel', triggerInteractiveLoading, { passive: true });
  window.addEventListener('touchstart', triggerInteractiveLoading, { passive: true });
  window.addEventListener('pointerdown', triggerInteractiveLoading, { passive: true });
  window.addEventListener('keydown', triggerInteractiveLoading, { passive: true });

  window.addEventListener('orientationchange', () => {
    applyMobileHeroLock();
    resizeCanvas();
    updateMaxScroll();
  });

})();
