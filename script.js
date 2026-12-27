/**
 * Imran Khan Portfolio — Interactive Canvas & UI Engine
 * Features:
 * - Instant Frame-1 Hero Render (zero blocking preloader) + 60-Frame Progressive WebP Streaming Engine
 * - Automatic Static Hero Fallback on Mobile (< 768px), Slow Networks, and Reduced Motion
 * - High-DPI Canvas Rendering Engine with aspect-ratio cover-fit centered algorithm
 * - Passive RAF-throttled scroll driving 60fps synchronization
 * - 3D card tilt & parallax micro-interactions
 * - Interactive modals (Work Showcase, Let's Connect)
 * - Dynamic scroll progress synchronization
 */

(function () {
  'use strict';

  // --- Configuration ---
  const TOTAL_FRAMES = 60;
  const FRAME_SCALE = TOTAL_FRAMES / 240; // Preserve original scroll scrub feel across 60 WebP frames
  const FRAME_DIR = './frames';
  const COMPACT_BREAKPOINT = 1024;
  const MOBILE_STATIC_BREAKPOINT = 768;
  // Smooth delta-time-normalized glide factor across 60Hz / 120Hz / 144Hz screens
  const LERP_FACTOR = 0.11;

  // --- DOM Elements ---
  const canvas = document.getElementById('animation-canvas');
  const ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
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
  const MAX_CONCURRENT = 6; // Gentle background concurrency that keeps UI interaction instantaneous

  let activeDownloads = 0;
  let loadedCount = 0;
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

  function isSlowNetwork() {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!conn) return false;
    if (conn.saveData) return true;
    return conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g';
  }

  // Use crisp static Frame 1 hero on mobile (< 768px), reduced motion, or slow connections
  function shouldUseStaticHero() {
    return window.innerWidth < MOBILE_STATIC_BREAKPOINT || prefersReducedMotion() || isSlowNetwork();
  }

  function syncHeroMotionMode() {
    const isStatic = shouldUseStaticHero();
    document.documentElement.classList.toggle('hero-static-mode', isStatic);
    return isStatic;
  }

  // Format lightweight WebP frame URL (frame_0001.webp .. frame_0060.webp)
  function getFrameUrl(index) {
    const padded = String(index + 1).padStart(4, '0');
    return `${FRAME_DIR}/frame_${padded}.webp`;
  }

  // --- 1. Progressive 2-Pass Keyframe Streaming Engine ---
  function enqueueFrame(index) {
    if (shouldUseStaticHero()) return;
    if (index < 0 || index >= TOTAL_FRAMES) return;
    if (frameStatus[index] === STATUS.UNREQUESTED) {
      frameStatus[index] = STATUS.QUEUED;
      loadQueue.push(index);
    }
  }

  // Calculate dynamic priority score (lower score = higher urgent priority)
  // Ensures immediate vicinity of scroll target downloads first, backed by evenly spaced keyframes
  function calculateFramePriority(idx, target, dir) {
    const diff = idx - target;
    const absDiff = Math.abs(diff);

    if (absDiff <= 3) {
      if ((dir >= 0 && diff >= 0) || (dir < 0 && diff <= 0)) {
        return absDiff;
      }
      return 5 + absDiff;
    }

    if (absDiff <= 8) {
      return 15 + absDiff;
    }

    // Prioritize stride-4 keyframes (~15 key frames) for instant full-range scrub coverage:
    if (idx % 4 === 0 || idx === TOTAL_FRAMES - 1) {
      return 35 + Math.floor(absDiff / 4);
    }
    if (idx % 2 === 0) {
      return 70 + Math.floor(absDiff / 2);
    }
    return 110 + absDiff;
  }

  function processQueue() {
    if (shouldUseStaticHero() || loadQueue.length === 0) return;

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

  // Instant Hero Paint: Reuse the already-preloaded LCP poster image for Frame 0 (zero duplicate fetch)
  function preloadInitialFrames() {
    if (syncHeroMotionMode()) return;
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
    if (isBackgroundLoadingStarted || shouldUseStaticHero()) return;
    isBackgroundLoadingStarted = true;

    // Pass 1: 15 evenly spaced key frames (~310 KB total) for immediate full-range scrub coverage
    for (let i = 4; i < TOTAL_FRAMES; i += 4) {
      enqueueFrame(i);
    }
    enqueueFrame(TOTAL_FRAMES - 1);
    processQueue();

    // Pass 2: Silently fill remaining 44 frames in the background during idle time
    const queueRemaining = () => {
      if (shouldUseStaticHero()) return;
      for (let i = 2; i < TOTAL_FRAMES; i += 4) {
        enqueueFrame(i);
      }
      for (let i = 1; i < TOTAL_FRAMES; i += 2) {
        enqueueFrame(i);
      }
      processQueue();
    };

    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(queueRemaining, { timeout: 600 });
    } else {
      setTimeout(queueRemaining, 300);
    }
  }

  // Contiguous direction-aware lookahead buffer when user scrolls
  function ensureFramesAround(target) {
    if (shouldUseStaticHero()) return;
    const center = Math.round(target);
    const lookahead = 6;
    const lookbehind = 3;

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
    if (syncHeroMotionMode()) {
      updateMaxScroll();
      return;
    }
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
    if (!canvas || !ctx || shouldUseStaticHero()) return;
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
    '.cert-card',
    '.cert-chip',
    '.institution-panel',
    '.flagship-card:not([hidden])',
    '.gym-demo-note',
    '.archive-item:not([hidden])',
    '.walkthrough-card',
    '.service-card',
    '.additional-support-strip',
    '.process-step',
    '.experience-card:not([hidden])',
    '.package-card',
    '.contact-form',
    '.contact-info-card',
    '.social-link'
  ].join(', ');

  function triggerSectionEntrance(panel) {
    if (!panel || prefersReducedMotion()) return;
    const isMobileViewport = window.innerWidth <= 768;
    const items = [...panel.querySelectorAll(SECTION_STAGGER_SELECTOR)].filter(el => {
      if (isMobileViewport && el.classList.contains('mobile-reveal-ready')) return false;
      return true;
    });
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
          if (typeof revealVisibleMobileCards === 'function') revealVisibleMobileCards(panel);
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
    if (shouldUseStaticHero()) return;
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
        if (shouldUseStaticHero()) {
          if (!activeView) setScrollProgress(scrollFraction);
          scrollTicking = false;
          return;
        }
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
    if (activeView || shouldUseStaticHero()) return;
    const isCompact = window.innerWidth <= COMPACT_BREAKPOINT;
    if (!isCompact) {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
      scrubFrames(event.deltaY * unit * 0.14 * FRAME_SCALE);
    }
  }, { passive: false });

  // Touch Interactions: Direct Tactile Scrubbing on Portrait (tablet/desktop touch only)
  let lastTouchX = null;
  let lastTouchY = null;
  let isCanvasTouch = false;

  window.addEventListener('touchstart', event => {
    if (activeView || shouldUseStaticHero() || !event.touches.length) return;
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
    if (activeView || shouldUseStaticHero() || lastTouchY === null || !event.touches.length) return;
    const currentX = event.touches[0].clientX;
    const currentY = event.touches[0].clientY;
    const deltaY = lastTouchY - currentY;
    const deltaX = lastTouchX - currentX;

    if (isCanvasTouch) {
      if (event.cancelable) event.preventDefault();
      scrubFrames((deltaY * 0.36 + deltaX * 0.28) * FRAME_SCALE);
      lastTouchX = currentX;
      lastTouchY = currentY;
      return;
    }

    const isCompact = window.innerWidth <= COMPACT_BREAKPOINT;
    if (!isCompact) {
      if (event.cancelable) event.preventDefault();
      scrubFrames(deltaY * 0.25 * FRAME_SCALE);
    } else if (cachedMaxScroll <= 50) {
      scrubFrames(deltaY * 0.28 * FRAME_SCALE);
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

  // Keep "All Work (N)" tab count strictly synced with actual live project items in DOM
  const allWorkFilterBtn = document.querySelector('[data-project-filter="all"]');
  if (allWorkFilterBtn) {
    const liveWorkCount = document.querySelectorAll('#work [data-project-id]').length;
    if (liveWorkCount > 0) {
      allWorkFilterBtn.textContent = `All Work (${liveWorkCount})`;
    }
  }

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
      title: 'Shakir Hotel — Smart Baithak OS',
      subtitle: 'QR menu ordering and POS workflow for local restaurant tables and staff.',
      category: 'Hospitality & POS · Local WiFi',
      status: 'DEPLOYED',
      statusKind: 'deployed',
      metaRole: 'Solo Developer',
      metaType: 'Local WiFi POS & Web App',
      metaStack: 'Local WiFi · Web · Android APK',
      whatWasBuilt: [
        '50-baithak floor map grouped by sections (A, B, C) so counter staff see live table status at a glance.',
        'English and Urdu QR menu that opens in any guest phone browser with zero app install.',
        'One-tap table service calls (Pani, Safai, Cutlery, Waiter) plus dedicated Kitchen Display (KDS) and Waiter phone screens.',
        'Printable QR table cards and fast counter billing for Cash, EasyPaisa, and JazzCash.'
      ],
      components: ['Local WiFi LAN Server', '50-Baithak Floor Map', 'EN / Urdu QR Menu', '1-Tap Service Calls', 'Dark-Mode KDS', 'Mobile Waiter App', 'Printable QR Cards', 'Cash / EasyPaisa / JazzCash'],
      stackNote: 'Built to run directly over the restaurant’s local WiFi router so orders keep flowing even when mobile internet drops, and staff can learn the counter screen in minutes.',
      mediaFilename: 'assets/projects/systems/shakir-floor-map.png',
      mediaInfo: '50-Baithak Floor Map, Customer QR Menu, and 4-role Hub Launcher.',
      circuitDiagram: 'assets/projects/systems/shakir-floor-map.png',
      diagramCaption: 'Shakir Hotel — 50-Baithak Floor Map & Counter Screen',
      gallery: [
        { src: 'assets/projects/systems/shakir-floor-map.png', label: '50-Baithak Floor Map' },
        { src: 'assets/projects/systems/shakir-qr-menu.png', label: 'Customer QR Menu' },
        { src: 'assets/projects/systems/shakir-hub.png', label: '4-Role Hub Launcher' }
      ],
      inquirySystem: 'Restaurant QR Ordering & POS System (like Shakir Hotel)',
      inquiryService: 'Business App / POS',
      pageUrl: '/projects/restaurant-pos/',
      hideGithubLink: true
    },
    'sabzi-hisab': {
      title: 'Sabzi Hisab — Wholesale Produce Ledger',
      subtitle: 'Daily ledger and credit tracking app for wholesale vegetable merchants.',
      category: 'Wholesale Ledger · Mobile Web & APK',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Solo Developer',
      metaType: 'Mobile Billing & Ledger App',
      metaStack: 'Mobile Web · Android APK · Urdu/EN',
      whatWasBuilt: [
        'Quick shorthand bill entry (e.g. "10 kg tamatar 120") with wholesale units like kg, crate, bori, and gaddi.',
        'Separate Hotel/Loan and Naqd Gahak billing plus party-wise Udhaar and Wasooli balances.',
        'Daily expense log (Kiraya, Mazdoori, Packing) and automatic end-of-day cash tally.',
        'Shareable PDF party statements, Excel export, local backup/restore, and one-tap Urdu/English switch.'
      ],
      components: ['Quick-Text Entry', 'kg / Crate / Bori / Gaddi', 'Hotel/Loan vs Naqd Billing', 'Udhaar & Wasooli Ledger', 'Expense Tracking', 'Daily Cash Tally', 'PDF & Excel Export', 'Urdu / English Toggle'],
      stackNote: 'Designed for one-handed phone use during busy early-morning mandi hours—replacing paper notebooks without slowing the counter down.',
      mediaFilename: 'assets/projects/systems/sabzi-dashboard.png',
      mediaInfo: 'Daily Dashboard, New Wholesale Bill, and Party-Wise Loan/Udhaar Ledger.',
      circuitDiagram: 'assets/projects/systems/sabzi-dashboard.png',
      diagramCaption: 'Sabzi Hisab — Daily Cash, Sales & Quick-Text Dashboard',
      gallery: [
        { src: 'assets/projects/systems/sabzi-dashboard.png', label: 'Daily Dashboard' },
        { src: 'assets/projects/systems/sabzi-new-bill.png', label: 'New Wholesale Bill' },
        { src: 'assets/projects/systems/sabzi-loan-ledger.png', label: 'Udhaar / Loan Ledger' }
      ],
      inquirySystem: 'Wholesale Ledger, Billing & Cash App (like Sabzi Hisab)',
      inquiryService: 'Business App / POS',
      pageUrl: '/projects/wholesale-ledger/',
      hideGithubLink: true
    },
    'gbhs-school-system': {
      title: 'GBHS Jam Yousuf Colony — School System',
      subtitle: 'School management system for student records, fees, and daily admin.',
      category: 'School Admin · Web & Mobile',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Solo Developer',
      metaType: 'School Admin Web App',
      metaStack: 'Web · Mobile · Supabase · Offline Sync',
      whatWasBuilt: [
        'Central student directory for Classes 1–10 with Excel bulk import and export to cut down manual paperwork.',
        'One-tap daily attendance (P/A/L/T) with backfill for missed days and quick class summaries.',
        'Absentee guardian follow-up log and headmaster referral tracking on both desktop and mobile.',
        'Role-based staff login (Supabase Auth), offline storage with Sync Center, and Light/Dark modes.'
      ],
      components: ['Classes 1–10 Directory', '1-Tap P/A/L/T Attendance', 'Excel Import & Export', 'Guardian Follow-Up Log', 'Offline Sync Center', 'Supabase Auth & RBAC', 'Light & Dark Mode'],
      stackNote: 'Saves data locally when school WiFi cuts out and syncs cleanly once back online, so office staff never lose a day’s attendance or student edits.',
      mediaFilename: 'assets/projects/systems/school-dashboard.jpg',
      mediaInfo: 'Desktop & Mobile Dashboard, Daily Attendance, Follow-up Workflows, and Dark Mode.',
      circuitDiagram: 'assets/projects/systems/school-dashboard.jpg',
      diagramCaption: 'GBHS School System — Desktop & Mobile Admin Dashboard',
      gallery: [
        { src: 'assets/projects/systems/school-dashboard.jpg', label: 'Dashboard + Mobile' },
        { src: 'assets/projects/systems/school-attendance.jpg', label: 'Daily Attendance' },
        { src: 'assets/projects/systems/school-followup-desktop.jpg', label: 'Follow-up Desktop' },
        { src: 'assets/projects/systems/school-followup-mobile.png', label: 'Follow-up Mobile' },
        { src: 'assets/projects/systems/school-dark-mode.jpg', label: 'Dark Mode RBAC' }
      ],
      inquirySystem: 'School Record & Attendance Management System (like GBHS)',
      inquiryService: 'Business App / POS',
      pageUrl: '/projects/school-system/',
      hideGithubLink: true
    },
    'yahya-fitness': {
      title: 'Yahya Fitness — Gym, Boxing & Karate Management System',
      subtitle: 'Multi-section club management software running Web/PWA, Windows desktop installer (.exe), and Android app (.apk) for 2,377+ real members across Gym, Boxing, and Karate sections.',
      category: 'Gym & Club Management · Web · .exe · .apk',
      status: 'DEPLOYED',
      statusKind: 'deployed',
      metaRole: 'Solo Developer',
      metaType: 'Cross-Platform Club ERP',
      metaStack: 'Web/PWA · Windows .exe · Android APK',
      whatWasBuilt: [
        'Dual-axis Revenue & Check-In trend analytics with Gym, Boxing, and Karate section isolation for owner and front-desk staff.',
        'Fast Check-In Desk with 5:00 AM daily rollover, instant active/expired/due status badges, and offline-ready sync.',
        'Pending Dues tracking, POS Supplement Shop with automatic stock deduction, Lockers management, and monthly Expenses & P&L reporting.',
        'Safe member removal/archive workflows, thermal receipt printing, and one-tap WhatsApp renewal reminders.'
      ],
      components: ['2,377+ Real Members', 'Gym · Boxing · Karate', 'Dual-Axis Analytics', '5:00 AM Rollover Desk', 'Pending Dues & Archive', 'POS Supplement Shop', 'Lockers Management', 'Expenses & P&L', 'Offline-Ready Sync', '1-Tap WhatsApp Reminders'],
      stackNote: 'Shipped as a unified Web/PWA, Windows desktop installer (.exe), and Android app (.apk) so reception counters and owners stay synced even during brief internet outages.',
      mediaFilename: 'assets/projects/systems/yahya-fitness-dashboard.png',
      mediaInfo: 'Owner Analytics Dashboard, Club Banner, and Mobile Companion App.',
      circuitDiagram: 'assets/projects/systems/yahya-fitness-dashboard.png',
      diagramCaption: 'Yahya Fitness — Dual-Axis Revenue & Check-In Analytics Dashboard',
      gallery: [
        { src: 'assets/projects/systems/yahya-fitness-dashboard.png', label: 'Owner Dashboard' },
        { src: 'assets/projects/systems/yahya-fitness-banner.webp', label: 'Club Desk Preview' },
        { src: 'assets/projects/systems/yahya-fitness-mobile.webp', label: 'Android APK View' }
      ],
      liveUrl: 'https://wa.me/923130267697?text=Assalam%20o%20Alaikum%20Engr.%20Imran%20Khan%2C%20I%20saw%20the%20Yahya%20Fitness%20case%20study%20and%20want%20custom%20gym%2Fclub%20management%20software.',
      liveLabel: 'Inquire on WhatsApp ↗',
      pageUrl: '/projects/yahya-fitness/',
      inquirySystem: 'Gym, Boxing & Karate Management System (like Yahya Fitness)',
      inquiryService: 'Business App / POS',
      hideGithubLink: true
    },
    'smart-irrigation': {
      title: 'Smart Agriculture Water Management System',
      subtitle: 'Automated ultrasonic tank-level controller that switches irrigation pumps on and off.',
      category: 'IoT & Embedded Hardware',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Hardware & Firmware',
      metaType: 'IoT Prototype',
      metaStack: 'Arduino / ESP32 · HC-SR04 · 5V Relay',
      whatWasBuilt: [
        'Reads water depth continuously with an HC-SR04 ultrasonic sensor to stop tanks overflowing or pumps running dry.',
        'Uses hysteresis thresholds around 20 cm so water ripples do not make the relay click repeatedly.',
        'Separates 5V logic from the submersible pump load through an optocoupled relay board.',
        'Tested in vocational lab sessions with a wiring diagram, C++ firmware, and live demo video.'
      ],
      components: ['Arduino Uno / ESP32', 'HC-SR04 Ultrasonic Sensor', '5V Optocoupled Relay', 'Submersible Pump', 'Embedded C++'],
      stackNote: 'Uses low-cost, locally available parts in Balochistan so farmers and students can repair or replace any component easily.',
      darkFrame: true,
      mediaFilename: 'assets/water-management-circuit.png',
      mediaInfo: 'Wiring schematic and hardware lab demonstration video.',
      githubUrl: 'https://github.com/Imran-khan009/arduino-ultrasonic-water-control-system',
      circuitDiagram: 'assets/water-management-circuit.png',
      diagramCaption: 'Circuit Wiring Schematic (Arduino Uno + Ultrasonic Sensor + 5V Relay + Pump)',
      videoUrl: 'assets/water-management-video.mp4',
      videoCaption: 'Hardware lab demo: Ultrasonic Water Control System',
      simulationUrl: 'https://wokwi.com/'
    },
    'blind-stick': {
      title: 'Smart Blind Stick with Obstacle Detection',
      subtitle: 'Ultrasonic walking aid that alerts users to nearby obstacles with sound and vibration.',
      category: 'Assistive Hardware · Student Lab',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Lead Instructor',
      metaType: 'Guided Student Build',
      metaStack: 'Arduino Nano · HC-SR04 · Buzzer · Motor',
      whatWasBuilt: [
        'Scans ahead for obstacles within 50 cm using a front-mounted ultrasonic sensor.',
        'Triggers both a piezo buzzer and a vibration motor so alerts work in noisy streets.',
        'Runs from a compact 9V battery pack mounted onto a lightweight walking cane.',
        'Built and walk-tested with vocational students at ALP Centre Hub.'
      ],
      components: ['Arduino Nano', 'HC-SR04 Sensor', '5V Piezo Buzzer', 'Vibration Motor', '9V Power Pack'],
      stackNote: 'Kept the circuit light, low-power, and simple to solder so first-time electronics students could assemble and test a working aid.',
      mediaFilename: 'assets/projects/blind-stick-photo.jpg',
      mediaInfo: 'Student prototype photo and walk-test video.',
      circuitDiagram: 'assets/projects/blind-stick-photo.jpg',
      diagramCaption: 'Smart Blind Stick Prototype Build',
      videoUrl: 'assets/projects/blind-stick-video.mp4',
      videoCaption: 'Walk-test demo: Smart Blind Stick',
      githubUrl: 'https://github.com/Imran-khan009/Smart-Blind-Stick-with-Obstacle-Detection'
    },
    'rc-robot-car': {
      title: 'RF Wireless Remote-Controlled Robot Car',
      subtitle: '4WD Arduino rover steered wirelessly over 2.4GHz RF.',
      category: 'Robotics & Hardware',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Hardware & Firmware',
      metaType: 'Robotics Prototype',
      metaStack: 'Arduino · L298N · 2.4GHz RF',
      whatWasBuilt: [
        '4WD geared chassis driven by an L298N dual H-bridge for forward, reverse, and tight turns.',
        'Wireless 2.4GHz RF transmitter and receiver link for direct remote control.',
        'Split power rails between the motors and microcontroller to stop resets during hard turns.',
        'Includes full circuit wiring diagram and assembled chassis photos.'
      ],
      components: ['Arduino', 'L298N H-Bridge', '4x Geared TT Motors', '2.4GHz RF Module', '4WD Chassis'],
      stackNote: 'Isolated motor power from the control board so battery dips under load never drop the RF signal.',
      darkFrame: true,
      mediaFilename: 'assets/projects/rc-car-circuit.png',
      mediaInfo: 'Robot car schematic and assembled hardware photos.',
      circuitDiagram: 'assets/projects/rc-car-circuit.png',
      diagramCaption: 'RF Wireless Robot Car Schematic',
      videoUrl: 'assets/projects/rc-car-hardware.jpg',
      videoCaption: 'Assembled 4WD Arduino robot chassis',
      githubUrl: 'https://github.com/Imran-khan009/rf-wireless-remote-controlled-robot-car'
    },
    'home-automation': {
      title: 'Multi-Channel Smart Home Automation',
      subtitle: 'Local WiFi controller switching 4 appliances safely with an ESP32.',
      category: 'Smart Automation · Student Lab',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Lead Instructor',
      metaType: 'Guided Student Build',
      metaStack: 'ESP32 WiFi · 4-Ch Relay · C++',
      whatWasBuilt: [
        'Hosts a small local web dashboard right on the ESP32—no paid cloud app required.',
        'Controls 4 separate appliance channels through optocoupled relays for safe electrical isolation.',
        'Configures safe boot-time GPIO states so relays never flicker on power-up.',
        'Built and demonstrated in vocational lab sessions with schematic and switching video.'
      ],
      components: ['ESP32 WiFi', '4-Channel Optocoupled Relay', 'Local Web Dashboard', 'Embedded C++'],
      stackNote: 'Running the control page directly on the ESP32 keeps switching fast on home WiFi with zero monthly fees or external servers.',
      darkFrame: true,
      mediaFilename: 'assets/projects/home-automation-circuit.png',
      mediaInfo: 'Relay schematic and lab switching video.',
      circuitDiagram: 'assets/projects/home-automation-circuit.png',
      diagramCaption: '4-Channel Optocoupled Relay Smart Home Schematic',
      videoUrl: 'assets/projects/home-automation-video.mp4',
      videoCaption: 'Lab demo: Multi-Channel Smart Home Switching',
      githubUrl: 'https://github.com/Imran-khan009/multi-channel-smart-home-automation'
    },
    'flame-gas-detector': {
      title: 'Hazard Flame & Combustible Gas Detection System',
      subtitle: 'Lab safety alarm that detects LPG/smoke leaks and open flames.',
      category: 'Safety Hardware · Student Lab',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Lead Instructor',
      metaType: 'Guided Student Build',
      metaStack: 'Arduino Uno · MQ-2 · IR Flame Sensor',
      whatWasBuilt: [
        'Monitors combustible gas/smoke levels with an MQ-2 sensor and open flames with an IR detector.',
        'Sounds an active piezo siren and lights warning LEDs immediately when thresholds trip.',
        'Calibrates warm-up drift and ambient light so normal room conditions do not trigger false alarms.',
        'Mounted inside an enclosed test rig for live classroom demonstrations.'
      ],
      components: ['MQ-2 Gas Sensor', 'IR Flame Sensor', 'Arduino Uno', 'Piezo Siren', 'Status LEDs'],
      stackNote: 'Simple threshold tuning in C++ lets students test gas and flame responses safely on a benchtop power supply.',
      darkFrame: true,
      mediaFilename: 'assets/projects/gas-detector-circuit.png',
      mediaInfo: 'Safety schematic and enclosed sensor rig.',
      circuitDiagram: 'assets/projects/gas-detector-circuit.png',
      diagramCaption: 'MQ-2 Gas & IR Flame Detection Schematic',
      videoUrl: 'assets/projects/gas-detector-device.jpg',
      videoCaption: 'Gas & Flame Detector Enclosure Rig',
      githubUrl: 'https://github.com/Imran-khan009/Gas-Detection'
    },
    'radar-system': {
      title: '180° Ultrasonic Servo Radar Mapping System',
      subtitle: 'Sweeping ultrasonic scanner that draws nearby objects live on a desktop radar screen.',
      category: 'Sensors · Student Lab',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Lead Instructor',
      metaType: 'Guided Student Build',
      metaStack: 'Arduino Uno · SG90 Servo · Processing',
      whatWasBuilt: [
        'Rotates an HC-SR04 sensor from 15° to 165° on a micro servo to measure distance at each angle.',
        'Sends angle and distance readings over USB serial to a live Processing radar display.',
        'Times servo movement with ultrasonic pulses so the radar sweep stays smooth and readable.',
        'Includes Fritzing wiring diagram and recorded lab sweep video.'
      ],
      components: ['Arduino Uno', 'SG90 Servo', 'HC-SR04 Ultrasonic', 'Processing IDE', 'Serial UART'],
      stackNote: 'Visualizing raw sensor numbers as a live radar sweep helps new students understand serial data and timing quickly.',
      darkFrame: true,
      mediaFilename: 'assets/circuit-diagram.png',
      mediaInfo: 'Wiring schematic and lab sweep demonstration video.',
      githubUrl: 'https://github.com/Imran-khan009/arduino-ultrasonic-radar-system',
      circuitDiagram: 'assets/circuit-diagram.png',
      diagramCaption: 'Wiring Schematic (Arduino Uno + HC-SR04 + SG90 Servo)',
      videoUrl: 'assets/radar-demo-video.mp4',
      videoCaption: 'Lab demo: 180° Ultrasonic Servo Radar'
    },
    'obstacle-car': {
      title: 'Ultrasonic Motion Detection Alarm System',
      subtitle: 'Doorway and bench motion alarm built with ultrasonic distance sensing.',
      category: 'Sensors · Student Lab',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Lead Instructor',
      metaType: 'Guided Student Build',
      metaStack: 'Arduino Uno · HC-SR04 · Buzzer',
      whatWasBuilt: [
        'Measures baseline doorway or bench distance and sounds a buzzer when someone crosses the zone.',
        'Averages short distance readings to ignore random single-pulse echo glitches.',
        'Flashes a status LED alongside the buzzer and prints readings to the serial monitor for testing.'
      ],
      components: ['Arduino Uno', 'HC-SR04 Sensor', 'Piezo Buzzer', 'LED Indicator', 'Embedded C++'],
      stackNote: 'A clean starter lab that teaches students sensor calibration, noise filtering, and threshold logic in one session.',
      darkFrame: true,
      mediaFilename: 'assets/projects/motion-alarm-circuit.png',
      mediaInfo: 'Ultrasonic motion alarm schematic.',
      circuitDiagram: 'assets/projects/motion-alarm-circuit.png',
      diagramCaption: 'Ultrasonic Motion Detection Alarm Schematic',
      githubUrl: 'https://github.com/Imran-khan009/arduino-ultrasonic-motion-detection-alarm'
    },
    'modular-arduino-esp32': {
      title: 'Modular Arduino & ESP32 Vocational Labs',
      subtitle: 'Hands-on electronics curriculum taught to 500+ students in UNICEF and EU-supported programs.',
      category: 'Tech Education · 500+ Students',
      status: 'DEPLOYED',
      statusKind: 'deployed',
      metaRole: 'Lead Instructor',
      metaType: 'Vocational Lab Curriculum',
      metaStack: 'ESP32 · Arduino · Sensors · OLED',
      whatWasBuilt: [
        'Step-by-step breadboard labs covering PIR motion triggers, DHT11 temperature/humidity, OLED displays, and PWM.',
        'Plain lab worksheets written so first-time learners can wire circuits and debug serial output on their own.',
        'Practical multimeter fault-finding and soldering exercises leading to student-built working prototypes.',
        'Delivered across vocational cohorts in Hub Chowki under UNICEF and EU-supported initiatives.'
      ],
      components: ['ESP32 DevKit', 'Arduino Uno & Nano', 'DHT11 Sensor', '0.96" OLED Display', 'PIR Motion Sensor', 'Lab Worksheets'],
      stackNote: 'Structured around affordable, reusable modules so every student bench gets real hardware time instead of watching slides.',
      mediaFilename: 'assets/projects/modular-labs-diagram.png',
      mediaInfo: 'Workbench setup and recorded student lab video.',
      circuitDiagram: 'assets/projects/modular-labs-diagram.png',
      diagramCaption: 'Modular Arduino & ESP32 Workbench Setup',
      videoUrl: 'assets/projects/modular-labs-video.mp4',
      videoCaption: 'Student lab hardware demonstration',
      githubUrl: 'https://github.com/Imran-khan009/modular-arduino-esp32-embedded-labs'
    },
    'custom-websites': {
      title: 'NOORBAL — Balochi Heritage Storefront',
      subtitle: 'E-commerce website for hand-embroidered Balochi wear, fragrances, and accessories.',
      category: 'E-Commerce Storefront · Live',
      status: 'LIVE',
      statusKind: 'live',
      metaRole: 'Developer & Designer',
      metaType: 'E-Commerce Website',
      metaStack: 'HTML · CSS · JavaScript · Netlify',
      liveUrl: 'https://noorbal.netlify.app/',
      liveLabel: 'Visit Live Site ↗',
      whatWasBuilt: [
        '8-product catalog with category tabs (Balochi Heritage, Men’s Wear, Fragrances, Accessories).',
        'Ready-Stock vs. Made-to-Order (Bespoke) filters and PKR price sorting.',
        'Cart, wishlist, and quick-view drawers with sizing details.',
        'Direct WhatsApp ordering supporting Cash on Delivery (COD) and bank transfer.'
      ],
      components: ['8-Product Catalog', 'Ready-Stock & Bespoke Filters', 'PKR Price Sort', 'Cart & Wishlist Drawers', 'WhatsApp COD & Bank Transfer', 'HTML · CSS · JS'],
      stackNote: 'Plain HTML, CSS, and JavaScript (no heavy frameworks) so product photos load quickly on mobile 3G/4G connections.',
      mediaFilename: 'assets/projects/noorbal-hero.jpg',
      mediaInfo: 'NOORBAL live storefront hero and full-page layout.',
      circuitDiagram: 'assets/projects/noorbal-hero.jpg',
      diagramCaption: 'NOORBAL — Balochi Heritage Storefront',
      videoUrl: 'assets/projects/noorbal-landing.png',
      videoCaption: 'NOORBAL full storefront layout',
      githubUrl: 'https://github.com/Imran-khan009/NOORBAL-WEB'
    },
    'sengr-demo': {
      title: 'S-ENGR — Portfolio & Services Website Demo',
      subtitle: 'Alternate multi-section personal brand and services site built as a live UI demo.',
      category: 'Web UI Demo · Live',
      status: 'LIVE DEMO',
      statusKind: 'demo',
      metaRole: 'Developer & Designer',
      metaType: 'Personal Brand UI Demo',
      metaStack: 'React · TypeScript · Tailwind · Netlify',
      liveUrl: 'https://sengr.netlify.app/',
      liveLabel: 'View Live Demo ↗',
      hideGithubLink: true,
      whatWasBuilt: [
        'Filterable skills ecosystem across tech, IoT, design, marketing, and CAD.',
        'Filterable client review tabs and step-by-step workflow timeline.',
        'FAQ accordion and instant WhatsApp project quote form.'
      ],
      components: ['Filterable Skills Ecosystem', 'Client Review Tabs', 'Workflow Timeline', 'FAQ Accordion', 'WhatsApp Quote Form', 'Responsive UI'],
      stackNote: 'Built as a live reference demo so clients looking for an agency or personal-brand website can click through a working multi-section layout.',
      mediaFilename: 'assets/projects/noorbal-landing.png',
      mediaInfo: 'Live interactive portfolio & services UI demo on Netlify.',
      circuitDiagram: 'assets/projects/noorbal-landing.png',
      diagramCaption: 'S-ENGR — Live Website UI Demo',
      inquirySystem: 'Portfolio / Services Website (like S-ENGR Demo)',
      inquiryService: 'Web Platform'
    },
    'portfolio-website': {
      title: 'Interactive Motion Portfolio Platform',
      subtitle: 'Personal freelance site pairing a scroll-driven portrait with fast case study modals.',
      category: 'Web Engineering · Live',
      status: 'LIVE',
      statusKind: 'live',
      metaRole: 'Solo Developer',
      metaType: 'Portfolio Web App',
      metaStack: 'HTML5 Canvas · Vanilla JS · Netlify',
      liveUrl: 'https://s-engrik.netlify.app/',
      liveLabel: 'Visit Live Site ↗',
      whatWasBuilt: [
        'Scroll-driven 240-frame WebP portrait that streams frames only after first user interaction.',
        'Sliding pill navigation, filterable project gallery, and shareable #work/... case study URLs.',
        'Netlify Forms contact flow with pre-filled WhatsApp brief and Cal.com booking link.',
        'Dedicated print-ready A4 resume route (/resume).'
      ],
      components: ['HTML5 Canvas 2D', 'WebP Frame Streaming', 'Vanilla CSS & JS', 'Netlify Forms', 'Print A4 Resume'],
      stackNote: 'Built with plain HTML, CSS, and minified JavaScript so initial paint stays fast without shipping a heavy bundle.',
      mediaFilename: 'frames/frame_0001.webp',
      mediaInfo: 'Interactive motion portrait hero stage.',
      circuitDiagram: 'frames/frame_0001.webp',
      diagramCaption: 'Interactive Motion Canvas Hero Portrait',
      githubUrl: 'https://github.com/Imran-khan009/Portfolio-S.Engr'
    },
    'verified-web-projects': {
      title: 'Tailored Landing Pages & Business Presence',
      subtitle: 'Clean, mobile-friendly business pages built to turn visitors into WhatsApp and email leads.',
      category: 'Web Pages · Archive',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Web Developer',
      metaType: 'Business Landing Pages',
      metaStack: 'HTML5 · CSS3 · JavaScript',
      whatWasBuilt: [
        'Clear service sections and pricing/scope blocks structured for quick reading on phones.',
        'Direct WhatsApp inquiry buttons and lightweight contact forms with no clutter.',
        'Compressed images and clean meta tags so pages open quickly on local mobile data.'
      ],
      components: ['HTML5', 'Responsive CSS3', 'WhatsApp Lead Flows', 'Fast Mobile Loading'],
      stackNote: 'Kept markup simple and dependency-free so small business owners can host on free tiers and update copy easily.',
      mediaFilename: 'assets/projects/noorbal-landing.png',
      mediaInfo: 'Responsive landing page layout.',
      circuitDiagram: 'assets/projects/noorbal-landing.png',
      diagramCaption: 'Tailored Business Landing Page Layout',
      githubUrl: 'https://github.com/Imran-khan009/tailored-landing-pages-business-presence'
    },
    'resume-design': {
      title: 'Professional CV & Resume Editorial Design',
      subtitle: 'Single-column ATS-friendly CV templates designed for tech and engineering applicants.',
      category: 'Editorial Design · Archive',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Designer',
      metaType: 'Print & PDF Templates',
      metaStack: 'Illustrator · Print PDF · ATS Layout',
      whatWasBuilt: [
        'Clean single-column resume layouts that applicant tracking systems read without scrambling text.',
        'Consistent spacing, readable type sizes, and clear section breaks for quick recruiter scanning.',
        'Exported in both sharp digital PDF and clean A4 print formats.'
      ],
      components: ['Adobe Illustrator', 'ATS-Friendly Layout', 'A4 Print PDF', 'Typography Grid'],
      stackNote: 'Prioritized clean text flow and plain hierarchy over heavy graphics so CVs pass online job portals cleanly.',
      mediaFilename: 'assets/brand-avatar.webp',
      mediaInfo: 'CV typography and print layout.',
      circuitDiagram: 'assets/brand-avatar.webp',
      diagramCaption: 'CV & Resume Print Layout',
      githubUrl: 'https://github.com/Imran-khan009/professional-cv-resume-editorial-design'
    },
    'graphic-design': {
      title: 'Bizora Shoes Brand Identity System',
      subtitle: 'Logo suite, colors, and social ad graphics created for the Bizora footwear brand.',
      category: 'Brand Identity · Archive',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Brand Designer',
      metaType: 'Visual Identity Kit',
      metaStack: 'Illustrator · Photoshop',
      whatWasBuilt: [
        'Primary logo mark and clean wordmark built for packaging, store headers, and watermarks.',
        'Dark gold-and-black color palette with reusable product post and banner templates.',
        'Commercial brand presentation sheet matching the Bizora online catalog.'
      ],
      components: ['Adobe Illustrator', 'Adobe Photoshop', 'Vector Logos', 'Social Post Templates'],
      stackNote: 'Kept letterforms bold and high-contrast so logos stay sharp on small mobile ad thumbnails and shoe boxes.',
      mediaFilename: 'assets/projects/bizora-cover.png',
      mediaInfo: 'Bizora brand cover and design sheet.',
      circuitDiagram: 'assets/projects/bizora-cover.png',
      diagramCaption: 'Bizora Shoes Brand Identity Cover',
      videoUrl: 'assets/projects/bizora-portfolio.png',
      videoCaption: 'Bizora Commercial Brand Sheet',
      githubUrl: 'https://github.com/Imran-khan009/bizora-shoes-brand-identity'
    },
    'video-editing': {
      title: 'Video Editing & Short-Form Social Content',
      subtitle: 'Short promotional reels and product demo cuts edited for mobile feeds.',
      category: 'Video Production · Archive',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Video Editor',
      metaType: 'Social & Promo Videos',
      metaStack: '9:16 Reels · Audio Sync · Titles',
      whatWasBuilt: [
        'Tight sub-60-second promotional reels cut for Facebook, Instagram, and WhatsApp sharing.',
        'Clean voiceover leveling, synced music beats, and readable on-screen captions.',
        'Clear lab walkthrough clips showing working hardware projects step by step.'
      ],
      components: ['Short-Form Reels', 'Audio Leveling', 'On-Screen Captions', 'Hardware Walkthroughs'],
      stackNote: 'Kept cuts fast and captions clear so viewers understand the product even when watching muted on mobile.',
      mediaFilename: 'assets/projects/client-video-thumb.jpg',
      mediaInfo: 'Promotional video thumbnail and recorded cut.',
      circuitDiagram: 'assets/projects/client-video-thumb.jpg',
      diagramCaption: 'Client Promotional Video Thumbnail',
      videoUrl: 'assets/projects/client-video.mp4',
      videoCaption: 'Client Promotional Video',
      githubUrl: 'https://github.com/Imran-khan009/client-promotional-video-editing'
    },
    'digital-marketing': {
      title: 'Digital Marketing & Meta Ads Campaigns',
      subtitle: 'Targeted Facebook, Instagram, and search ads set up to bring local buyer inquiries.',
      category: 'Digital Marketing · Archive',
      status: 'BUILT',
      statusKind: 'built',
      metaRole: 'Campaign Manager',
      metaType: 'Paid Ads & Creative Testing',
      metaStack: 'Meta Ads · Google Search · Creative Tests',
      whatWasBuilt: [
        'Local audience setup and ad-set structure tailored for modest small-business budgets.',
        'Multiple ad creative variations tested side by side to keep click and message costs down.',
        'Direct click-to-WhatsApp ad flows so buyers can message and order right away.'
      ],
      components: ['Meta Ads Manager', 'Google Search Ads', 'Click-to-WhatsApp Ads', 'Creative A/B Tests'],
      stackNote: 'Focused on direct WhatsApp message campaigns rather than vanity likes so small shops see real inquiries.',
      mediaFilename: 'assets/projects/bizora-portfolio.png',
      mediaInfo: 'Campaign creative sheet and visual assets.',
      circuitDiagram: 'assets/projects/bizora-portfolio.png',
      diagramCaption: 'Commercial Campaign Creatives',
      actionType: 'contact',
      linkLabel: 'Discuss a Campaign →'
    },
    'ecommerce-projects': {
      title: 'Bizora Storefront & WhatsApp Order Flow',
      subtitle: 'Mobile footwear catalog with product photos and direct one-tap WhatsApp ordering.',
      category: 'Brand & E-Commerce',
      status: 'DEMO',
      statusKind: 'demo',
      metaRole: 'Developer & Designer',
      metaType: 'Storefront UI',
      metaStack: 'HTML · CSS · JavaScript · WhatsApp',
      whatWasBuilt: [
        'Clean product grid showing footwear, watches, perfumes, and accessories on mobile screens.',
        'Pre-filled WhatsApp order buttons on each item so buyers skip long checkout forms.',
        'Visual styling matched directly to the Bizora dark-and-gold brand kit.'
      ],
      components: ['Product Catalog Grid', 'One-Tap WhatsApp Orders', 'Mobile-First Layout', 'Brand Visual Kit'],
      stackNote: 'Built around WhatsApp checkout because most local shoppers prefer confirming sizes and cash-on-delivery in chat.',
      mediaFilename: 'assets/projects/bizora-product.png',
      mediaInfo: 'Bizora storefront product catalog and brand cover.',
      circuitDiagram: 'assets/projects/bizora-product.png',
      diagramCaption: 'Bizora Storefront Product Catalog',
      videoUrl: 'assets/projects/bizora-cover.png',
      videoCaption: 'Bizora Brand Identity Cover',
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
    'yahya-fitness',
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
    'yahya-fitness': 'Yahya Fitness',
    'smart-irrigation': 'Smart Agriculture IoT',
    'home-automation': 'Smart Home Automation',
    'rc-robot-car': 'RF Robot Car',
    'custom-websites': 'Noorbal Web Platform',
    'sengr-demo': 'S-ENGR Live Demo',
    'ecommerce-projects': 'Bizora Storefront',
    'modular-arduino-esp32': 'Modular IoT Labs'
  };

  const PROJECT_SLUGS = {
    'shakir-hotel': 'shakir-hotel',
    'sabzi-hisab': 'sabzi-hisab',
    'gbhs-school-system': 'school-system',
    'yahya-fitness': 'yahya-fitness',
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
    'shakir-hotel': ['yahya-fitness', 'sabzi-hisab'],
    'sabzi-hisab': ['shakir-hotel', 'yahya-fitness'],
    'gbhs-school-system': ['yahya-fitness', 'shakir-hotel'],
    'yahya-fitness': ['shakir-hotel', 'gbhs-school-system'],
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

  let savedWorkScrollTop = 0;
  let savedWindowScrollY = 0;
  let modalHistoryPushed = false;
  let ignoreNextPopstate = false;

  function syncModalHash(projectId, mode = 'replace') {
    const targetHash = projectId ? `#work/${getProjectSlug(projectId)}` : (activeView && activeView.id ? `#${activeView.id}` : '');
    if (window.location.hash !== targetHash) {
      try {
        const nextUrl = targetHash || window.location.pathname + window.location.search;
        if (mode === 'push' && projectId) {
          window.history.pushState({ caseStudyModal: true, projectId }, '', nextUrl);
          modalHistoryPushed = true;
        } else {
          window.history.replaceState(projectId ? { caseStudyModal: true, projectId } : null, '', nextUrl);
        }
      } catch {
        if (targetHash) window.location.hash = targetHash;
      }
    }
  }

  function openProjectDetail(projectId, trigger, options = {}) {
    const data = PROJECTS_DATA[projectId];
    if (!data || !projectDetailModal) return;

    const alreadyOpenBefore = projectDetailModal.classList.contains('active');
    if (!alreadyOpenBefore) {
      const workPanel = document.getElementById('work');
      savedWorkScrollTop = workPanel ? workPanel.scrollTop : 0;
      savedWindowScrollY = window.scrollY || 0;
    }

    activeProjectId = projectId;
    if (!options.preserveTrigger) {
      activeProjectModalTrigger = trigger || document.activeElement;
    }

    // Populate Dribbble-Grade Case Study Modal fields
    const modalCategory = document.getElementById('modal-project-category');
    const modalTopbarTitle = document.getElementById('modal-topbar-title');
    if (modalTopbarTitle) {
      const shortName = (data.title || 'Project').split('—')[0].trim();
      modalTopbarTitle.textContent = `${shortName} — Case Study`;
    }
    const modalTitle = document.getElementById('modal-project-title');
    const modalSubtitle = document.getElementById('modal-project-subtitle');
    const modalStatus = document.getElementById('modal-status-badge');
    const modalMetaRole = document.getElementById('modal-meta-role');
    const modalMetaType = document.getElementById('modal-meta-type');
    const modalMetaStatus = document.getElementById('modal-meta-status');
    const modalMetaStack = document.getElementById('modal-meta-stack');
    const modalBuiltList = document.getElementById('modal-built-list');
    const modalComponents = document.getElementById('modal-project-components');
    const modalStackNote = document.getElementById('modal-stack-note');
    const modalMediaFilename = document.getElementById('modal-media-filename');
    const modalMediaInfo = document.getElementById('modal-media-info');
    const modalGithubLink = document.getElementById('modal-github-link');

    if (modalCategory) modalCategory.textContent = data.category;
    if (modalTitle) modalTitle.textContent = data.title;
    if (modalSubtitle) modalSubtitle.textContent = data.subtitle || '';
    if (modalStatus) {
      modalStatus.textContent = data.status || 'BUILT';
      modalStatus.className = 'cs-status-pill';
      if (data.statusKind === 'live') modalStatus.classList.add('status-live');
      else if (data.statusKind === 'demo') modalStatus.classList.add('status-demo');
    }

    if (modalMetaRole) modalMetaRole.textContent = data.metaRole || 'Developer';
    if (modalMetaType) modalMetaType.textContent = data.metaType || 'Web App';
    if (modalMetaStatus) modalMetaStatus.textContent = data.status || 'Built';
    if (modalMetaStack) modalMetaStack.textContent = data.metaStack || '';

    if (modalBuiltList) {
      modalBuiltList.innerHTML = '';
      (data.whatWasBuilt || []).forEach(line => {
        const li = document.createElement('li');
        li.textContent = line;
        modalBuiltList.appendChild(li);
      });
    }

    if (modalStackNote) modalStackNote.textContent = data.stackNote || '';
    if (modalMediaFilename) modalMediaFilename.textContent = data.mediaFilename || '';
    if (modalMediaInfo) modalMediaInfo.textContent = data.mediaInfo || '';

    const modalLiveLink = document.getElementById('modal-live-link');
    const hasLiveUrl = Boolean(data.liveUrl);
    if (modalLiveLink) {
      if (hasLiveUrl) {
        modalLiveLink.href = data.liveUrl;
        modalLiveLink.style.display = 'inline-flex';
        const liveLabel = modalLiveLink.querySelector('span');
        if (liveLabel) liveLabel.textContent = data.liveLabel || 'Visit Live Site ↗';
      } else {
        modalLiveLink.style.display = 'none';
      }
    }

    const modalBuildSimilarBtn = document.getElementById('modal-build-similar-btn');
    if (modalBuildSimilarBtn) {
      const inquiry = inferProjectInquiry(projectId, data);
      modalBuildSimilarBtn.style.display = 'inline-flex';
      modalBuildSimilarBtn.dataset.prefillSystem = inquiry.system;
      modalBuildSimilarBtn.dataset.prefillService = inquiry.service;
      modalBuildSimilarBtn.textContent = 'Build Something Similar →';
      modalBuildSimilarBtn.classList.toggle('cs-cta-secondary', hasLiveUrl);
    }

    if (modalGithubLink) {
      if (data.pageUrl && data.hideGithubLink) {
        modalGithubLink.style.display = 'inline-flex';
        const ghLabel = modalGithubLink.querySelector('span');
        modalGithubLink.href = data.pageUrl;
        modalGithubLink.removeAttribute('target');
        modalGithubLink.removeAttribute('rel');
        delete modalGithubLink.dataset.drawerContactAction;
        if (ghLabel) ghLabel.textContent = 'Full Case Study Page ↗';
      } else if (data.hideGithubLink) {
        modalGithubLink.style.display = 'none';
      } else {
        modalGithubLink.style.display = 'inline-flex';
        const ghLabel = modalGithubLink.querySelector('span');
        if (data.actionType === 'contact') {
          modalGithubLink.href = '#contact';
          modalGithubLink.removeAttribute('target');
          modalGithubLink.removeAttribute('rel');
          modalGithubLink.dataset.drawerContactAction = 'true';
          if (ghLabel) ghLabel.textContent = data.linkLabel || 'Discuss Project →';
        } else {
          modalGithubLink.href = data.githubUrl || 'https://github.com/Imran-khan009';
          modalGithubLink.setAttribute('target', '_blank');
          modalGithubLink.setAttribute('rel', 'noopener noreferrer');
          delete modalGithubLink.dataset.drawerContactAction;
          if (ghLabel) ghLabel.textContent = data.linkLabel || 'GitHub ↗';
        }
      }
    }

    if (modalComponents) {
      modalComponents.innerHTML = '';
      (data.components || []).forEach(comp => {
        const chip = document.createElement('span');
        chip.className = 'component-chip';
        chip.textContent = comp;
        modalComponents.appendChild(chip);
      });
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
      const hasMultipleTabs = Boolean((data.circuitDiagram ? 1 : 0) + (data.videoUrl ? 1 : 0) + (hasSimulation ? 1 : 0) > 1);
      if (modalCapsuleSwitcher) modalCapsuleSwitcher.style.display = hasMultipleTabs ? 'inline-flex' : 'none';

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
      syncModalHash(projectId, wasAlreadyOpen ? 'replace' : 'push');
    }

    if (projectModalClose && !options.skipFocus) projectModalClose.focus({ preventScroll: true });
    if (typeof syncMobileQuickBar === 'function') syncMobileQuickBar();
  }

  function restoreWorkScrollPosition() {
    const workPanel = document.getElementById('work');
    requestAnimationFrame(() => {
      if (workPanel && !workPanel.hidden) {
        workPanel.scrollTop = savedWorkScrollTop;
      }
      if (window.innerWidth <= COMPACT_BREAKPOINT && savedWindowScrollY > 0) {
        window.scrollTo(0, savedWindowScrollY);
      }
    });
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

    const shouldPopHistory = Boolean(modalHistoryPushed && !options.fromPopstate && !options.skipHash);
    modalHistoryPushed = false;

    if (shouldPopHistory) {
      ignoreNextPopstate = true;
      window.history.back();
      setTimeout(() => { ignoreNextPopstate = false; }, 120);
    } else if (!options.skipHash) {
      syncModalHash('');
    }

    restoreWorkScrollPosition();

    if (!options.skipFocus && activeProjectModalTrigger && activeProjectModalTrigger.isConnected) {
      activeProjectModalTrigger.focus({ preventScroll: true });
    }
    activeProjectModalTrigger = null;
    if (typeof syncMobileQuickBar === 'function') syncMobileQuickBar();
  }

  const projectModalBack = document.getElementById('project-modal-back');
  if (projectModalBack) projectModalBack.addEventListener('click', () => closeProjectDetail());

  window.addEventListener('popstate', () => {
    if (ignoreNextPopstate) {
      ignoreNextPopstate = false;
      return;
    }
    const modalOpen = Boolean(projectDetailModal && projectDetailModal.classList.contains('active'));
    const rawHash = (window.location.hash || '').replace(/^#/, '').trim();
    const isCaseStudyHash = /^work\/[a-z0-9-]+$/i.test(rawHash);
    if (modalOpen && !isCaseStudyHash) {
      closeProjectDetail({ fromPopstate: true, skipHash: true });
    }
  });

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
    if (typeof revealVisibleMobileCards === 'function') revealVisibleMobileCards(panel);
    if (typeof syncMobileQuickBar === 'function') syncMobileQuickBar();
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
    if (typeof syncMobileQuickBar === 'function') syncMobileQuickBar();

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
      title: 'Restaurant QR Ordering & Table POS',
      summary: 'Guests scan a QR code at their table to order over local WiFi—cutting wait times, missed orders, and billing mistakes.',
      deliverables: [
        'Live table/baithak floor map and counter billing dashboard',
        'English/Urdu QR menu with 1-tap waiter, water, and cleaning calls',
        'Kitchen display screen (KDS) and mobile waiter order view',
        'Printable QR cards plus Cash, EasyPaisa, and JazzCash totals'
      ],
      platforms: ['Web', 'Local WiFi', 'Android APK'],
      timeline: '2–3 Weeks',
      prefill: 'Restaurant QR Ordering & POS System',
      service: 'Business App / POS',
      exampleProject: 'shakir-hotel',
      exampleLabel: 'See Matching Example'
    },
    wholesale: {
      title: 'Wholesale Shop Ledger & Cash App',
      summary: 'Replace paper registers with fast phone billing, party Udhaar balances, and automatic daily cash totals.',
      deliverables: [
        'Quick shorthand bill entry using kg, crate, bori, gaddi, or dozen',
        'Party-wise Udhaar / Wasooli accounts with 1-tap PDF statements',
        'Daily expense log (Kiraya, Mazdoori, Packing) and cash tally',
        'Urdu/English switch, Excel export, and local backup/restore'
      ],
      platforms: ['Mobile Web', 'Offline-Ready', 'Android APK'],
      timeline: '1–2 Weeks',
      prefill: 'Wholesale Shop Ledger & Billing App',
      service: 'Business App / POS',
      exampleProject: 'sabzi-hisab',
      exampleLabel: 'See Matching Example'
    },
    school: {
      title: 'School Records & Attendance System',
      summary: 'Keep student directories, daily attendance, and parent follow-ups organized—even when school internet drops.',
      deliverables: [
        'Classes 1–10 student master list with Excel bulk import and export',
        '1-tap daily attendance (P/A/L/T) with backfill for missed days',
        'Absentee guardian follow-up log and headmaster referral notes',
        'Offline storage with Sync Center, staff login roles, and Dark Mode'
      ],
      platforms: ['Web', 'Mobile Web', 'Cloud + Offline Sync'],
      timeline: '3–4 Weeks',
      prefill: 'School Record & Attendance Management System',
      service: 'Business App / POS',
      exampleProject: 'gbhs-school-system',
      exampleLabel: 'See Matching Example'
    },
    gym: {
      title: 'Gym, Boxing & Karate Management System',
      summary: 'Multi-section club management software running Web/PWA, Windows desktop (.exe), and Android (.apk) for thousands of members—built and proven on Yahya Fitness (2,377+ real members).',
      deliverables: [
        'Fast Check-In Desk with 5:00 AM daily rollover and offline-ready sync',
        'Dual-axis Revenue & Check-In trend analytics plus section-locked staff access',
        'Pending dues tracking, POS Supplement Shop, Lockers, and Expenses & P&L',
        'Safe member removal/archive and one-tap WhatsApp renewal reminders'
      ],
      platforms: ['Web / PWA', 'Windows .exe', 'Android APK'],
      timeline: '2–3 Weeks',
      prefill: 'Gym, Boxing & Karate Management System (like Yahya Fitness)',
      service: 'Business App / POS',
      exampleProject: 'yahya-fitness',
      exampleLabel: 'See Yahya Fitness Case Study'
    },
    website: {
      title: 'Business Website or Online Storefront',
      summary: 'Fast mobile websites and product catalogs that load quickly on 3G/4G and send buyers straight to WhatsApp or your inbox.',
      deliverables: [
        'Clean mobile-first design matched to your products and brand',
        'Category tabs, filters, price sorting, and WhatsApp COD ordering',
        'Search indexing setup (title, meta tags, sitemap, social previews)',
        'Hosted live on Netlify with working contact forms and handover'
      ],
      platforms: ['Responsive Web', 'SEO Ready', 'WhatsApp / Store'],
      timeline: '1–2 Weeks',
      prefill: 'Business Website / Online Storefront',
      service: 'Web Platform',
      exampleProject: 'custom-websites',
      exampleLabel: 'See Matching Example',
      proofLinks: [
        { label: 'Live Example: NOORBAL Storefront ↗', href: 'https://noorbal.netlify.app/' },
        { label: 'Live Demo: S-ENGR UI Demo ↗', href: 'https://sengr.netlify.app/' }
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
        const isSystem = ['shakir-hotel', 'sabzi-hisab', 'gbhs-school-system', 'yahya-fitness'].includes(targetProj);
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
        const isSystem = ['shakir-hotel', 'sabzi-hisab', 'gbhs-school-system', 'yahya-fitness'].includes(projectId);
        setProjectFilter(isSystem ? 'systems' : 'all');
        openView('work');
        openProjectDetail(projectId, null, { skipHash: true });
      }
      return;
    }

    const sectionId = rawHash.toLowerCase();
    if (sectionId === 'client-walkthroughs' || sectionId === 'google-reviews-widget') {
      if (projectDetailModal && projectDetailModal.classList.contains('active')) {
        closeProjectDetail({ skipHash: true });
      }
      openView('work');
      requestAnimationFrame(() => {
        const workPanel = document.getElementById('work');
        const targetEl = document.getElementById(sectionId);
        if (workPanel && targetEl) {
          workPanel.scrollTop = Math.max(0, targetEl.offsetTop - 96);
          if (typeof revealVisibleMobileCards === 'function') revealVisibleMobileCards(workPanel);
        }
      });
      return;
    }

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
      if (typeof syncMobileQuickBar === 'function') syncMobileQuickBar();
    });
  }
  if (drawerClose && mobileDrawer && menuToggle) {
    drawerClose.addEventListener('click', () => {
      mobileDrawer.classList.remove('open');
      menuToggle.setAttribute('aria-expanded', 'false');
      if (typeof syncMobileQuickBar === 'function') syncMobileQuickBar();
    });
  }

  // --- Mobile Luxury Enhancements (<= 768px ONLY): One-Time Glass Reveal & Sticky Bottom Quick Bar ---
  const mobileQuickBar = document.getElementById('mobile-quick-bar');
  const mobileQuickPackagesBtn = document.getElementById('mobile-quick-packages');
  const MOBILE_GLASS_SELECTOR = '.service-card.service-card-primary, .walkthrough-card, .package-card';
  let mobileRevealObserver = null;

  function revealMobileCard(card) {
    if (!card || card.dataset.mobileRevealed === 'true') return;
    card.dataset.mobileRevealed = 'true';
    card.classList.add('is-revealed');
    if (mobileRevealObserver) mobileRevealObserver.unobserve(card);
  }

  function revealVisibleMobileCards(panel) {
    if (!panel || window.innerWidth > 768) return;
    const unrevealed = [...panel.querySelectorAll(`${MOBILE_GLASS_SELECTOR}.mobile-reveal-ready:not(.is-revealed)`)];
    if (!unrevealed.length) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const vh = window.innerHeight || 800;
        let visibleIdx = 0;
        unrevealed.forEach(card => {
          const rect = card.getBoundingClientRect();
          if (rect.height > 0 && rect.top < vh * 0.98 && rect.bottom > 0) {
            const delay = visibleIdx * 70;
            visibleIdx += 1;
            setTimeout(() => revealMobileCard(card), delay);
          }
        });
      });
    });
  }

  function initMobileGlassReveals() {
    if (window.innerWidth > 768 || prefersReducedMotion() || !('IntersectionObserver' in window)) return;
    const cards = [...document.querySelectorAll(MOBILE_GLASS_SELECTOR)];
    if (!cards.length) return;

    mobileRevealObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          revealMobileCard(entry.target);
        }
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -24px 0px' });

    cards.forEach(card => {
      if (card.dataset.mobileRevealed === 'true') return;
      card.classList.add('mobile-reveal-ready');
      mobileRevealObserver.observe(card);
    });
  }

  function syncMobileQuickBar() {
    if (!mobileQuickBar) return;
    const isMobile = window.innerWidth <= 768;
    const connectModalEl = document.getElementById('connect-modal');
    const modalOpen = Boolean(
      (projectDetailModal && projectDetailModal.classList.contains('active')) ||
      (connectModalEl && connectModalEl.classList.contains('active'))
    );
    const drawerOpen = Boolean(mobileDrawer && mobileDrawer.classList.contains('open'));

    let shouldShow = false;
    if (isMobile && !modalOpen && !drawerOpen) {
      if (activeView) {
        shouldShow = activeView.id !== 'contact';
      } else {
        const heroEl = document.getElementById('stage');
        const heroThreshold = heroEl ? Math.min(360, Math.max(220, Math.round(heroEl.offsetHeight * 0.28))) : 280;
        shouldShow = (window.scrollY || 0) >= heroThreshold;
      }
    }

    mobileQuickBar.classList.toggle('is-visible', shouldShow);
    mobileQuickBar.setAttribute('aria-hidden', String(!shouldShow));
  }

  if (mobileQuickPackagesBtn) {
    mobileQuickPackagesBtn.addEventListener('click', (e) => {
      e.preventDefault();
      openView('contact', mobileQuickPackagesBtn);
      const contactPanel = document.getElementById('contact');
      if (contactPanel) {
        requestAnimationFrame(() => {
          contactPanel.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        });
      }
    });
  }

  let quickBarScrollTicking = false;
  window.addEventListener('scroll', () => {
    if (quickBarScrollTicking) return;
    quickBarScrollTicking = true;
    requestAnimationFrame(() => {
      syncMobileQuickBar();
      quickBarScrollTicking = false;
    });
  }, { passive: true });

  window.addEventListener('resize', () => {
    syncMobileQuickBar();
    if (window.innerWidth > 768) {
      document.querySelectorAll(`${MOBILE_GLASS_SELECTOR}.mobile-reveal-ready`).forEach(card => {
        card.classList.remove('mobile-reveal-ready', 'is-revealed');
      });
    }
  }, { passive: true });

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

  // --- Data-Driven Verified Google Business Profile Reviews (S-ENGRIK) ---
  // Add future verified reviews as 1-line objects below.
  const GOOGLE_REVIEWS = [
    { name: 'Hameed Ullah', rating: 5, text: 'Very Nice Mr Imran khan.' },
    { name: 'Faisal Mengal', rating: 5, text: '' },
    { name: 'Zunash Mubashir', rating: 5, text: '' },
    { name: 'Khalique Ibrahim', rating: 5, text: '' },
    { name: 'Rahat Ali', rating: 5, text: '' },
    { name: 'Rizwan', rating: 5, text: '' }
  ];

  function renderGoogleReviews() {
    const grid = document.getElementById('google-reviews-grid');
    if (!grid) return;
    grid.innerHTML = '';

    GOOGLE_REVIEWS.forEach(review => {
      const card = document.createElement('article');
      card.className = 'google-review-card';
      card.setAttribute('role', 'listitem');

      const initials = (review.name || 'G')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(part => part[0] ? part[0].toUpperCase() : '')
        .join('') || 'G';

      const starCount = Math.max(1, Math.min(5, Math.round(review.rating || 5)));
      const starsStr = '★'.repeat(starCount);
      const hasText = Boolean(review.text && review.text.trim());

      const head = document.createElement('div');
      head.className = 'google-review-head';

      const avatar = document.createElement('span');
      avatar.className = 'google-review-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = initials;

      const meta = document.createElement('div');
      meta.className = 'google-review-meta';

      const nameEl = document.createElement('span');
      nameEl.className = 'google-review-name';
      nameEl.textContent = review.name;

      const starsEl = document.createElement('span');
      starsEl.className = 'google-review-stars';
      starsEl.setAttribute('aria-label', `${starCount} out of 5 stars`);
      starsEl.textContent = starsStr;

      meta.appendChild(nameEl);
      meta.appendChild(starsEl);

      const sourceEl = document.createElement('span');
      sourceEl.className = 'google-review-source';
      sourceEl.textContent = 'Google';

      head.appendChild(avatar);
      head.appendChild(meta);
      head.appendChild(sourceEl);

      const body = document.createElement('p');
      body.className = hasText ? 'google-review-body' : 'google-review-body is-muted';
      body.textContent = hasText ? `"${review.text.trim()}"` : 'Rated 5.0 stars on Google';

      card.appendChild(head);
      card.appendChild(body);
      grid.appendChild(card);
    });
  }

  // --- Initialize ---
  window.addEventListener('DOMContentLoaded', () => {
    syncHeroMotionMode();
    applyMobileHeroLock();
    resizeCanvas();
    preloadInitialFrames();
    initTiltEffects();
    initHeroParallax();
    initStatsCounter();
    initHeroInteractiveControls();
    setProjectFilter('systems', { animate: false }); // Default Work tab: Business Systems & Apps
    renderGoogleReviews();
    initSectionScrollAndObservers();
    initMobileGlassReveals();
    syncWhatsAppBriefUrl();
    handleDeepLinkHash(); // Support direct shareable links like #work/shakir-hotel
    syncMobileQuickBar();
  });

  window.addEventListener('load', () => {
    syncHeroMotionMode();
    applyMobileHeroLock();
    resizeCanvas();
    updateMaxScroll();
  });

  // Stream the 59 lightweight WebP motion frames progressively on desktop after first interaction
  // Mobile (< 768px), reduced motion, and slow connections stay on the static Frame 1 hero poster
  let hasUserInteracted = false;
  function triggerInteractiveLoading() {
    if (hasUserInteracted || shouldUseStaticHero()) return;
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
