(() => {
  "use strict";

  // =========================================================================
  // ANIMATION & PARALLAX CONFIGURATION
  // Tune star/sparkle densities, shooting-star cadence, and parallax feel here.
  // Glow positions/sizes are configured in style.css :root CSS variables.
  // =========================================================================
  const FX_CONFIG = {
    starCount: 140,
    sparkleCount: 55,
    burstCount: 28,
    maxDpr: 2,
    shootingStarMinMs: 3600,
    shootingStarMaxMs: 8200,
    parallaxFgPx: 6.5,   // Foreground artwork moves opposite cursor/tilt
    parallaxBgPx: 14.0,  // Blurred backdrop moves along cursor/tilt
    tiltMaxDeg: 22
  };

  const rootStyle = document.documentElement.style;
  const stage = document.getElementById("stage");
  const canvas = document.getElementById("fxCanvas");
  if (!stage || !canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reducedMotion = motionQuery.matches;

  let stageW = 1;
  let stageH = 1;
  let dpr = 1;

  // Particle pools
  const stars = [];
  const sparkles = [];
  const bursts = [];
  let shootingStar = null;
  let nextShootingAt = performance.now() + rand(1400, 3200);

  // Parallax state (mouse & phone tilt)
  let targetPx = 0;
  let targetPy = 0;
  let curPx = 0;
  let curPy = 0;
  let baseBeta = null;
  let baseGamma = null;
  let tiltPermissionAsked = false;

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function createStars() {
    stars.length = 0;
    const starColors = [
      [255, 255, 255],
      [182, 222, 255],
      [136, 194, 255],
      [255, 232, 176]
    ];
    for (let i = 0; i < FX_CONFIG.starCount; i++) {
      const col = starColors[Math.floor(Math.random() * starColors.length)];
      stars.push({
        nx: Math.random(),
        ny: Math.random(),
        r: rand(0.65, 2.05),
        baseA: rand(0.25, 0.88),
        speed: rand(0.7, 2.4),
        phase: rand(0, Math.PI * 2),
        glint: Math.random() < 0.14,
        col
      });
    }
  }

  function spawnSparkle(randomY) {
    const isGold = Math.random() < 0.46;
    return {
      x: Math.random() * stageW,
      y: randomY ? Math.random() * stageH : stageH + rand(6, 36),
      r: rand(1.1, 3.1),
      vy: rand(11, 28),
      vxAmp: rand(5, 16),
      freq: rand(0.6, 1.5),
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.38, 0.92),
      rgb: isGold ? [255, 214, 108] : [116, 198, 255]
    };
  }

  function createSparkles() {
    sparkles.length = 0;
    for (let i = 0; i < FX_CONFIG.sparkleCount; i++) {
      sparkles.push(spawnSparkle(true));
    }
  }

  function spawnShootingStar(now) {
    const fromLeft = Math.random() < 0.65;
    const x0 = fromLeft ? rand(0.05, 0.45) * stageW : rand(0.55, 0.95) * stageW;
    const y0 = rand(0.04, 0.34) * stageH;
    const angle = fromLeft ? rand(0.32, 0.72) : Math.PI - rand(0.32, 0.72);
    const speed = rand(480, 760);
    shootingStar = {
      x: x0,
      y: y0,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      tailLen: rand(70, 125),
      age: 0,
      life: rand(0.65, 1.05),
      isGold: Math.random() < 0.32
    };
    nextShootingAt = now + rand(FX_CONFIG.shootingStarMinMs, FX_CONFIG.shootingStarMaxMs);
  }

  function spawnClickBurst(clientX, clientY) {
    if (reducedMotion) return;
    const rect = stage.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    for (let i = 0; i < FX_CONFIG.burstCount; i++) {
      const a = (i / FX_CONFIG.burstCount) * Math.PI * 2 + rand(-0.22, 0.22);
      const speed = rand(42, 165);
      const isGold = i % 2 === 0;
      bursts.push({
        x: cx,
        y: cy,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed - rand(8, 30),
        r: rand(1.4, 3.8),
        age: 0,
        life: rand(0.55, 1.1),
        rgb: isGold ? [255, 218, 114] : [114, 198, 255]
      });
    }
  }

  function resizeCanvas() {
    const rect = stage.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, FX_CONFIG.maxDpr);
    stageW = Math.max(1, rect.width);
    stageH = Math.max(1, rect.height);
    canvas.width = Math.max(1, Math.round(stageW * dpr));
    canvas.height = Math.max(1, Math.round(stageH * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    for (let i = 0; i < sparkles.length; i++) {
      if (sparkles[i].x > stageW) sparkles[i].x = Math.random() * stageW;
      if (sparkles[i].y > stageH) sparkles[i].y = Math.random() * stageH;
    }
  }

  function drawStar(s, timeSec) {
    const tw = reducedMotion
      ? 0.85
      : 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(timeSec * s.speed + s.phase));
    const a = s.baseA * tw;
    const x = s.nx * stageW;
    const y = s.ny * stageH;
    const [r, g, b] = s.col;

    const grad = ctx.createRadialGradient(x, y, 0, x, y, s.r * 2.8);
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`);
    grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, ${(a * 0.38).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, s.r * 2.8, 0, Math.PI * 2);
    ctx.fill();

    if (s.glint && tw > 0.72) {
      const len = s.r * (2.8 + tw * 2.6);
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(a * 0.55).toFixed(3)})`;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(x - len, y);
      ctx.lineTo(x + len, y);
      ctx.moveTo(x, y - len);
      ctx.lineTo(x, y + len);
      ctx.stroke();
    }
  }

  function drawSoftParticle(x, y, r, rgb, alpha) {
    const [cr, cg, cb] = rgb;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r * 2.6);
    grad.addColorStop(0, `rgba(255, 255, 255, ${alpha.toFixed(3)})`);
    grad.addColorStop(0.32, `rgba(${cr}, ${cg}, ${cb}, ${(alpha * 0.85).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r * 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  function applyParallax(dt) {
    if (reducedMotion) {
      curPx = 0;
      curPy = 0;
    } else {
      const k = 1 - Math.exp(-dt * 6.0);
      curPx += (targetPx - curPx) * k;
      curPy += (targetPy - curPy) * k;
    }
    rootStyle.setProperty("--fg-px", `${(-curPx * FX_CONFIG.parallaxFgPx).toFixed(2)}px`);
    rootStyle.setProperty("--fg-py", `${(-curPy * FX_CONFIG.parallaxFgPx).toFixed(2)}px`);
    rootStyle.setProperty("--bg-px", `${(curPx * FX_CONFIG.parallaxBgPx).toFixed(2)}px`);
    rootStyle.setProperty("--bg-py", `${(curPy * FX_CONFIG.parallaxBgPx).toFixed(2)}px`);
  }

  function renderFrame(dt, now) {
    const timeSec = now * 0.001;
    ctx.clearRect(0, 0, stageW, stageH);

    // 1. Twinkling stars
    for (let i = 0; i < stars.length; i++) {
      drawStar(stars[i], timeSec);
    }

    if (reducedMotion) {
      applyParallax(dt);
      return;
    }

    // 2. Rising golden & blue sparkles
    for (let i = 0; i < sparkles.length; i++) {
      const p = sparkles[i];
      p.y -= p.vy * dt;
      const sx = p.x + Math.sin(timeSec * p.freq + p.phase) * p.vxAmp;
      const fadeY = clamp(Math.min(p.y / (stageH * 0.14), (stageH - p.y) / (stageH * 0.08)), 0, 1);
      const pulse = 0.6 + 0.4 * Math.sin(timeSec * 2.4 + p.phase);
      drawSoftParticle(sx, p.y, p.r, p.rgb, p.alpha * fadeY * pulse);
      if (p.y < -18) {
        sparkles[i] = spawnSparkle(false);
      }
    }

    // 3. Occasional shooting star
    if (!shootingStar && now >= nextShootingAt) {
      spawnShootingStar(now);
    }
    if (shootingStar) {
      const st = shootingStar;
      st.age += dt;
      if (st.age >= st.life) {
        shootingStar = null;
      } else {
        st.x += st.vx * dt;
        st.y += st.vy * dt;
        const lifeT = st.age / st.life;
        const fade = Math.sin(lifeT * Math.PI);
        const speedMag = Math.hypot(st.vx, st.vy) || 1;
        const dx = (st.vx / speedMag) * st.tailLen;
        const dy = (st.vy / speedMag) * st.tailLen;
        const tailCol = st.isGold ? "255, 212, 118" : "128, 206, 255";

        const trail = ctx.createLinearGradient(st.x, st.y, st.x - dx, st.y - dy);
        trail.addColorStop(0, `rgba(255, 255, 255, ${(0.92 * fade).toFixed(3)})`);
        trail.addColorStop(0.28, `rgba(${tailCol}, ${(0.62 * fade).toFixed(3)})`);
        trail.addColorStop(1, `rgba(${tailCol}, 0)`);

        ctx.strokeStyle = trail;
        ctx.lineWidth = 2.0;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(st.x, st.y);
        ctx.lineTo(st.x - dx, st.y - dy);
        ctx.stroke();

        drawSoftParticle(st.x, st.y, 1.8, st.isGold ? [255, 224, 140] : [168, 222, 255], fade);
      }
    }

    // 4. Click / tap particle bursts
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.age += dt;
      if (b.age >= b.life) {
        bursts.splice(i, 1);
        continue;
      }
      const drag = Math.exp(-dt * 2.8);
      b.vx *= drag;
      b.vy = b.vy * drag - 18 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      const alpha = (1 - b.age / b.life);
      drawSoftParticle(b.x, b.y, b.r * (0.45 + 0.55 * alpha), b.rgb, alpha * alpha);
    }

    applyParallax(dt);
  }

  let rafId = 0;
  let lastTime = performance.now();

  function tick(now) {
    const dt = clamp((now - lastTime) / 1000, 0, 0.05);
    lastTime = now;
    renderFrame(dt, now);
    if (!reducedMotion) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = 0;
    }
  }

  function startOrSyncMotion() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (reducedMotion) {
      bursts.length = 0;
      shootingStar = null;
      applyParallax(0);
      renderFrame(0, performance.now());
    } else {
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  // Event listeners: mouse parallax, phone tilt parallax, click/tap bursts, resize, reduced-motion
  window.addEventListener("pointermove", e => {
    if (e.pointerType === "touch" || reducedMotion) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    targetPx = clamp((e.clientX / w) * 2 - 1, -1, 1);
    targetPy = clamp((e.clientY / h) * 2 - 1, -1, 1);
  }, { passive: true });

  window.addEventListener("pointerleave", () => {
    targetPx = 0;
    targetPy = 0;
  });

  function onDeviceOrientation(e) {
    if (reducedMotion || e.beta === null || e.gamma === null) return;
    if (baseBeta === null) {
      baseBeta = e.beta;
      baseGamma = e.gamma;
    }
    targetPx = clamp((e.gamma - baseGamma) / FX_CONFIG.tiltMaxDeg, -1, 1);
    targetPy = clamp((e.beta - baseBeta) / FX_CONFIG.tiltMaxDeg, -1, 1);
  }

  if ("DeviceOrientationEvent" in window) {
    window.addEventListener("deviceorientation", onDeviceOrientation, true);
  }

  stage.addEventListener("pointerdown", e => {
    if (!tiltPermissionAsked &&
        typeof DeviceOrientationEvent !== "undefined" &&
        typeof DeviceOrientationEvent.requestPermission === "function") {
      tiltPermissionAsked = true;
      DeviceOrientationEvent.requestPermission()
        .then(state => {
          if (state === "granted") {
            window.addEventListener("deviceorientation", onDeviceOrientation, true);
          }
        })
        .catch(() => {});
    }
    spawnClickBurst(e.clientX, e.clientY);
  });

  window.addEventListener("resize", () => {
    resizeCanvas();
    if (reducedMotion) renderFrame(0, performance.now());
  });

  if (typeof motionQuery.addEventListener === "function") {
    motionQuery.addEventListener("change", e => {
      reducedMotion = e.matches;
      startOrSyncMotion();
    });
  } else if (typeof motionQuery.addListener === "function") {
    motionQuery.addListener(e => {
      reducedMotion = e.matches;
      startOrSyncMotion();
    });
  }

  resizeCanvas();
  createStars();
  createSparkles();
  startOrSyncMotion();
})();
