const DISCORD_USER_ID = '1479171808383995986';
const MARLBORO_BOT_ID = '1578797362921607211';
const DISCORD_INVITE_CODE = 'rPtZDFkxcT';
const AUTO_GENERATE_OG_CARD = false;

let lastRpcSignature = '';
let spotifyTimestamps = null;
let spotifyProgressInterval = null;
let lanyardSocket = null;
let lanyardHeartbeat = null;
let lanyardReconnectTimer = null;

// --- SPOTIFY PROGRESS BAR ---
function updateSpotifyProgress() {
  const wrap = document.getElementById('rpc-progress-wrap');
  const bar = document.getElementById('rpc-progress-bar');
  if (!wrap || !bar) return;

  if (!spotifyTimestamps || !spotifyTimestamps.start || !spotifyTimestamps.end) {
    wrap.classList.remove('visible');
    bar.style.width = '0%';
    return;
  }

  const total = spotifyTimestamps.end - spotifyTimestamps.start;
  if (total <= 0) {
    wrap.classList.remove('visible');
    return;
  }

  const elapsed = Date.now() - spotifyTimestamps.start;
  const pct = Math.max(0, Math.min(100, (elapsed / total) * 100));

  wrap.classList.add('visible');
  bar.style.width = `${pct.toFixed(1)}%`;
}

function setRpcArtwork(url) {
  const art = document.getElementById('rpc-art');
  if (!art) return;

  if (url) {
    if (art.src !== url) art.src = url;
    art.classList.add('visible');
  } else {
    art.removeAttribute('src');
    art.classList.remove('visible');
  }
}

// --- RENDER PRESENCE (usato sia da REST che da WebSocket) ---
function applyLanyardPresence(data) {
  if (!data) return;

  const user = data.discord_user;
  const signature = JSON.stringify({
    username: user?.username,
    avatar: user?.avatar,
    tag: user?.primary_guild?.tag,
    status: data.discord_status,
    spotify: data.listening_to_spotify
      ? `${data.spotify?.song}|${data.spotify?.timestamps?.start}|${data.spotify?.timestamps?.end}`
      : null,
    activities: data.activities?.map((a) => ({
      type: a.type,
      name: a.name,
      details: a.details,
      state: a.state,
      appId: a.application_id,
      largeImage: a.assets?.large_image,
    })),
  });

  if (signature === lastRpcSignature) return;
  lastRpcSignature = signature;

  if (user) {
    const rpcUsername = document.getElementById('rpc-username');
    if (rpcUsername && user.username) {
      rpcUsername.textContent = user.username;
    }

    if (user.avatar) {
      const ext = user.avatar.startsWith('a_') ? 'gif' : 'png';
      const avatarUrl = `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=128`;
      const rpcAvatar = document.getElementById('rpc-avatar');
      if (rpcAvatar && rpcAvatar.src !== avatarUrl) {
        rpcAvatar.src = avatarUrl;
      }
    }

    if (user.primary_guild && user.primary_guild.tag) {
      const rpcTag = document.getElementById('rpc-tag');
      if (rpcTag) {
        rpcTag.innerHTML = `<i class="bi bi-heart-fill jade-heart"></i> ${user.primary_guild.tag}`;
      }
    }
  }

  const statusBadge = document.getElementById('rpc-status-badge');
  if (statusBadge) {
    statusBadge.className = `status-badge ${data.discord_status || 'offline'}`;
  }

  const activityEl = document.getElementById('rpc-activity');
  spotifyTimestamps = null;
  setRpcArtwork(null);

  if (activityEl) {
    if (data.listening_to_spotify && data.spotify) {
      activityEl.textContent = `Listening to ${data.spotify.song}`;
      if (data.spotify.album_art_url) {
        setRpcArtwork(data.spotify.album_art_url);
      }
      if (data.spotify.timestamps) {
        spotifyTimestamps = data.spotify.timestamps;
      }
    } else if (data.activities && data.activities.length > 0) {
      const customStatus = data.activities.find((a) => a.type === 4);
      const otherActivity = data.activities.find((a) => a.type !== 4);

      if (otherActivity) {
        activityEl.textContent = `${otherActivity.name}${otherActivity.details ? ' - ' + otherActivity.details : ''}`;
        if (otherActivity.assets?.large_image && otherActivity.application_id) {
          const img = otherActivity.assets.large_image;
          if (img.startsWith('mp:')) {
            setRpcArtwork(`https://media.discordapp.net/${img.slice(3)}`);
          } else {
            setRpcArtwork(`https://cdn.discordapp.com/app-assets/${otherActivity.application_id}/${img}.png?size=128`);
          }
        }
      } else if (customStatus && customStatus.state) {
        activityEl.textContent = customStatus.state;
      } else {
        activityEl.textContent = 'currently doing nothing';
      }
    } else {
      activityEl.textContent = 'currently doing nothing';
    }
  }

  updateSpotifyProgress();
}

// --- FALLBACK REST API ---
async function updateDiscordRPC() {
  if (!DISCORD_USER_ID) return;
  try {
    const res = await fetch(`https://api.lanyard.rest/v1/users/${DISCORD_USER_ID}`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      console.warn('Lanyard REST HTTP', res.status);
      return;
    }
    const json = await res.json();
    if (!json.success || !json.data) return;
    applyLanyardPresence(json.data);
  } catch (err) {
    console.warn('Lanyard RPC unreachable:', err);
  }
}

// --- WEBSOCKET LANYARD (real-time, niente rate limit 429) ---
function connectLanyardWebSocket() {
  if (!DISCORD_USER_ID) return;

  if (lanyardSocket) {
    try { lanyardSocket.close(); } catch {}
    lanyardSocket = null;
  }
  clearInterval(lanyardHeartbeat);
  clearTimeout(lanyardReconnectTimer);

  try {
    lanyardSocket = new WebSocket('wss://api.lanyard.rest/socket');

    lanyardSocket.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);

        // Hello -> avvia heartbeat e sottoscrizione
        if (msg.op === 1 && msg.d?.heartbeat_interval) {
          lanyardSocket.send(JSON.stringify({
            op: 2,
            d: { subscribe_to_id: DISCORD_USER_ID },
          }));

          clearInterval(lanyardHeartbeat);
          lanyardHeartbeat = setInterval(() => {
            if (lanyardSocket && lanyardSocket.readyState === WebSocket.OPEN) {
              lanyardSocket.send(JSON.stringify({ op: 3 }));
            }
          }, msg.d.heartbeat_interval);
        }

        // Eventi presenza in tempo reale
        if (msg.op === 0 && (msg.t === 'INIT_STATE' || msg.t === 'PRESENCE_UPDATE')) {
          applyLanyardPresence(msg.d);
        }
      } catch (e) {
        console.warn('Lanyard WS parse error:', e);
      }
    });

    lanyardSocket.addEventListener('close', () => {
      clearInterval(lanyardHeartbeat);
      lanyardReconnectTimer = setTimeout(connectLanyardWebSocket, 5000);
    });

    lanyardSocket.addEventListener('error', () => {
      try { lanyardSocket.close(); } catch {}
    });
  } catch (err) {
    console.warn('Lanyard WS error, fallback REST:', err);
    updateDiscordRPC();
  }
}

// --- DISCORD SUPPORT SERVER ---
async function loadMarlboroSupportServer() {
  try {
    const res = await fetch(`https://discord.com/api/v9/invites/${DISCORD_INVITE_CODE}?with_counts=true`);
    const data = await res.json();

    if (data.guild) {
      document.getElementById('guild-name').textContent = data.guild.name || 'Marlboro Bot Support';
      if (data.guild.icon) {
        const ext = data.guild.icon.startsWith('a_') ? 'gif' : 'webp';
        document.getElementById('guild-icon').src =
          `https://cdn.discordapp.com/icons/${data.guild.id}/${data.guild.icon}.${ext}?size=128`;
      }
    }

    if (typeof data.approximate_presence_count === 'number') {
      document.getElementById('guild-online').textContent =
        data.approximate_presence_count.toLocaleString();
    }
    if (typeof data.approximate_member_count === 'number') {
      document.getElementById('guild-members').textContent =
        data.approximate_member_count.toLocaleString();
    }
  } catch {
    document.getElementById('guild-name').textContent = 'Marlboro Bot Support';
    document.getElementById('guild-online').textContent = 'Online';
    document.getElementById('guild-members').textContent = 'Support';
  }
}

// --- SUPABASE UNIQUE VIEW COUNTER ---
const VIEW_COUNTER_URL = 'https://smflvvarnajeylezajcz.supabase.co/functions/v1/view-counter';
const VIEW_COUNTER_TIMEOUT_MS = 8000;

async function updateUniqueViews() {
  const el = document.getElementById('view-count');
  if (!el) return;

  const trimmed = el.textContent?.trim();
  const fallback = trimmed && trimmed !== '...' ? trimmed : '1';

  el.dataset.loading = 'true';
  el.dataset.error = 'false';
  el.setAttribute('aria-busy', 'true');

  if (!VIEW_COUNTER_URL) {
    el.textContent = fallback;
    el.dataset.loading = 'false';
    el.setAttribute('aria-busy', 'false');
    return;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), VIEW_COUNTER_TIMEOUT_MS);

  try {
    const res = await fetch(VIEW_COUNTER_URL, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        path: window.location.pathname || '/',
        referrer: document.referrer || '',
      }),
      signal: controller.signal,
    });

    if (!res.ok) throw new Error(`Supabase Edge HTTP ${res.status}`);
    const data = await res.json();

    if (typeof data.views === 'number' || typeof data.views === 'string') {
      const count = Math.max(1, Math.floor(Number(data.views) || 1));
      el.textContent = count.toLocaleString('it-IT');
      el.dataset.counted = data.counted ? 'true' : 'false';
      el.dataset.rawViews = String(count);
      el.dataset.error = 'false';
    } else {
      el.textContent = fallback;
    }
  } catch (err) {
    console.warn('View counter unreachable:', err);
    el.textContent = fallback;
    el.dataset.error = 'true';
  } finally {
    window.clearTimeout(timer);
    el.dataset.loading = 'false';
    el.setAttribute('aria-busy', 'false');
  }
}

// --- DOM REFS & UI STATE ---
const loaderScreen = document.getElementById('loader-screen');
const loadingFill = document.getElementById('loading-fill');
const enterPrompt = document.getElementById('enter-prompt');
const joinedGlitch = document.getElementById('joined-glitch');
const bgVideo = document.getElementById('bg-video');
const audioIcon = document.getElementById('audio-icon');
const audioBtn = document.getElementById('audio-control');
const audioEq = document.getElementById('audio-eq');
const audioDock = document.querySelector('.audio-dock');
const volumePopover = document.querySelector('.volume-popover');
const volumeSlider = document.getElementById('volume-slider');
const volumePercent = document.getElementById('volume-percent');
const creditToggle = document.getElementById('credit-toggle');
const creditPanel = document.getElementById('credit-panel');
const creditClose = document.getElementById('credit-close');

const SPECIAL_CHARS = '#@!%&*?/~^+=<>[]{}|$';
const CREDIT_IDLE_MS = 15000;
const VOLUME_IDLE_MS = 15000;
const AUDIO_TOOLTIP_HIDE_MS = 2500;
const CREDIT_TOOLTIP_HIDE_MS = 2500;
const IDLE_EASTER_EGG_MS = 60000;

let currentVolume = 0.6;
let isAudioMuted = false;
let isBarComplete = false;
let hasEntered = false;
let glitchInterval = null;
let joinedGlitchInterval = null;
let progressInterval = null;
let creditIdleTimer = null;
let volumeIdleTimer = null;
let audioTooltipTimer = null;
let creditTooltipTimer = null;
let idleEasterEggTimer = null;
let queuedOneShotPhrase = null;
let typedKeyBuffer = '';
let discordSpamClicks = 0;
let discordSpamResetTimer = null;
let viewEggClicks = 0;

function randomSpecialString(len = 9) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += SPECIAL_CHARS[Math.floor(Math.random() * SPECIAL_CHARS.length)];
  }
  return out;
}

function pulseElement(el) {
  if (!el) return;
  el.classList.remove('element-pulse');
  void el.offsetWidth;
  el.classList.add('element-pulse');
  setTimeout(() => el.classList.remove('element-pulse'), 260);
}

function triggerSecretFlash() {
  document.body.classList.remove('secret-pulse');
  void document.body.offsetWidth;
  document.body.classList.add('secret-pulse');
  setTimeout(() => document.body.classList.remove('secret-pulse'), 360);
}

function startJoinedGlitch() {
  if (!joinedGlitch) return;
  joinedGlitch.textContent = randomSpecialString(7);
  clearInterval(joinedGlitchInterval);
  joinedGlitchInterval = setInterval(() => {
    joinedGlitch.textContent = randomSpecialString(7);
  }, 85);
}

function syncEqualizerState() {
  if (!audioEq) return;
  const active = hasEntered && !isAudioMuted && bgVideo && !bgVideo.paused && currentVolume > 0;
  audioEq.classList.toggle('active', Boolean(active));
}

function syncAudioUI() {
  if (!audioIcon || !audioBtn) return;
  if (isAudioMuted || currentVolume === 0) {
    audioIcon.className = 'bi bi-volume-mute-fill';
    audioBtn.setAttribute('data-tooltip', 'Unmute');
    audioBtn.setAttribute('aria-label', 'Unmute');
  } else {
    audioIcon.className = 'bi bi-volume-up-fill';
    audioBtn.setAttribute('data-tooltip', 'Mute');
    audioBtn.setAttribute('aria-label', 'Mute');
  }
  syncEqualizerState();
}

function applyVideoState() {
  if (!bgVideo) return;
  bgVideo.volume = currentVolume;
  bgVideo.muted = isAudioMuted || currentVolume === 0;
  const p = bgVideo.play();
  if (p && typeof p.catch === 'function') p.catch(() => {});
  syncAudioUI();
}

function clearAudioTooltipTimer() {
  clearTimeout(audioTooltipTimer);
  audioTooltipTimer = null;
}

function scheduleAudioTooltipFadeOut(peek = false) {
  if (!audioBtn) return;
  clearAudioTooltipTimer();
  audioBtn.classList.remove('tooltip-dismissed');
  if (peek) audioBtn.classList.add('tooltip-peek');
  audioTooltipTimer = setTimeout(() => {
    audioBtn.classList.remove('tooltip-peek');
    audioBtn.classList.add('tooltip-dismissed');
  }, AUDIO_TOOLTIP_HIDE_MS);
}

function resetAudioTooltipState() {
  if (!audioBtn) return;
  clearAudioTooltipTimer();
  audioBtn.classList.remove('tooltip-dismissed', 'tooltip-peek');
}

function clearVolumeIdleTimer() {
  clearTimeout(volumeIdleTimer);
  volumeIdleTimer = null;
}

function resetVolumeIdleTimer() {
  clearVolumeIdleTimer();
  if (!volumePopover || !volumePopover.classList.contains('open')) return;
  volumeIdleTimer = setTimeout(() => closeVolumePopover(), VOLUME_IDLE_MS);
}

function openVolumePopover() {
  if (!volumePopover) return;
  volumePopover.classList.add('open');
  resetVolumeIdleTimer();
}

function closeVolumePopover() {
  clearVolumeIdleTimer();
  if (!volumePopover) return;
  volumePopover.classList.remove('open');
}

function clearCreditTooltipTimer() {
  clearTimeout(creditTooltipTimer);
  creditTooltipTimer = null;
}

function scheduleCreditTooltipFadeOut() {
  if (!creditToggle) return;
  clearCreditTooltipTimer();
  if (creditToggle.getAttribute('aria-expanded') === 'true') {
    creditToggle.classList.add('tooltip-dismissed');
    return;
  }
  creditToggle.classList.remove('tooltip-dismissed');
  creditTooltipTimer = setTimeout(() => {
    creditToggle.classList.add('tooltip-dismissed');
  }, CREDIT_TOOLTIP_HIDE_MS);
}

function resetCreditTooltipState() {
  if (!creditToggle) return;
  clearCreditTooltipTimer();
  creditToggle.classList.remove('tooltip-dismissed');
}

function startGlitchPrompt() {
  if (!enterPrompt) return;
  enterPrompt.textContent = randomSpecialString(9);
  clearInterval(glitchInterval);
  glitchInterval = setInterval(() => {
    if (hasEntered) {
      clearInterval(glitchInterval);
      return;
    }
    enterPrompt.textContent = randomSpecialString(9);
  }, 85);
}

function runLoadingBar() {
  isBarComplete = false;
  hasEntered = false;
  if (loadingFill) loadingFill.style.width = '0%';
  if (loaderScreen) loaderScreen.classList.remove('ready-to-enter', 'fade-out');
  startGlitchPrompt();

  let progress = 0;
  clearInterval(progressInterval);
  progressInterval = setInterval(() => {
    progress += Math.floor(Math.random() * 14) + 8;
    if (progress >= 100) {
      progress = 100;
      clearInterval(progressInterval);
      if (loadingFill) loadingFill.style.width = '100%';
      isBarComplete = true;
      if (loaderScreen) loaderScreen.classList.add('ready-to-enter');
    } else if (loadingFill) {
      loadingFill.style.width = `${progress}%`;
    }
  }, 110);
}

function enterSite() {
  if (!isBarComplete || hasEntered) return;
  hasEntered = true;
  clearInterval(glitchInterval);
  isAudioMuted = false;
  if (currentVolume === 0) {
    currentVolume = 0.6;
    if (volumeSlider) volumeSlider.value = '60';
    if (volumePercent) volumePercent.textContent = '60%';
  }
  applyVideoState();
  if (loaderScreen) loaderScreen.classList.add('fade-out');
  startTypewriter();
  resetPageIdleEasterEgg();
}

function toggleAudio(e, showPopover = true) {
  if (e) {
    e.preventDefault();
    e.stopPropagation();
  }
  if (currentVolume === 0) {
    currentVolume = 0.6;
    isAudioMuted = false;
    if (volumeSlider) volumeSlider.value = '60';
    if (volumePercent) volumePercent.textContent = '60%';
  } else {
    isAudioMuted = !isAudioMuted;
  }
  pulseElement(audioBtn);
  applyVideoState();
  scheduleAudioTooltipFadeOut(true);
  if (showPopover) openVolumePopover();
}

function clearCreditIdleTimer() {
  clearTimeout(creditIdleTimer);
  creditIdleTimer = null;
}

function resetCreditIdleTimer() {
  clearCreditIdleTimer();
  if (!creditPanel || !creditPanel.classList.contains('open')) return;
  creditIdleTimer = setTimeout(() => closeCreditPanel(), CREDIT_IDLE_MS);
}

function toggleCreditPanel(e) {
  if (e) {
    e.preventDefault();
    e.stopPropagation();
  }
  if (!creditPanel || !creditToggle) return;
  const isOpen = creditPanel.classList.toggle('open');
  creditPanel.setAttribute('aria-hidden', String(!isOpen));
  creditToggle.setAttribute('aria-expanded', String(isOpen));
  pulseElement(creditToggle);
  if (isOpen) {
    clearCreditTooltipTimer();
    creditToggle.classList.add('tooltip-dismissed');
    resetCreditIdleTimer();
  } else {
    clearCreditIdleTimer();
  }
}

function closeCreditPanel() {
  clearCreditIdleTimer();
  if (!creditPanel || !creditToggle) return;
  creditPanel.classList.remove('open');
  creditPanel.setAttribute('aria-hidden', 'true');
  creditToggle.setAttribute('aria-expanded', 'false');
}

// --- OG CARD GENERATOR ---
function drawCircularAvatarOnCanvas(ctx, img, cx, cy, r) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.filter = 'grayscale(100%) contrast(1.06)';
  const w = img.naturalWidth || img.width || 1;
  const h = img.naturalHeight || img.height || 1;
  const ratio = w / h;
  let dw = r * 2, dh = r * 2, dx = cx - r, dy = cy - r;
  if (ratio > 1) {
    dw = dh * ratio;
    dx = cx - dw / 2;
  } else if (ratio < 1) {
    dh = dw / ratio;
    dy = cy - dh / 2;
  }
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

function drawFallbackAvatar(ctx, cx, cy, r) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = '#18181b';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.stroke();
  ctx.fillStyle = '#e4e4e7';
  ctx.font = "600 54px 'Plus Jakarta Sans', sans-serif";
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('6M', cx, cy + 2);
  ctx.restore();
}

async function resolveAvatarSource(src) {
  const mainPfp = document.getElementById('main-pfp');
  try {
    const res = await fetch(src, { cache: 'no-store' });
    if (res.ok) {
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = objUrl;
      });
      URL.revokeObjectURL(objUrl);
      return img;
    }
  } catch {}
  if (mainPfp && mainPfp.complete && mainPfp.naturalWidth > 0) return mainPfp;
  return null;
}

async function generateOgCardImage(opts = {}) {
  const {
    title = '6marlboro6',
    subtitle = 'marl.lol/6marlboro6',
    avatarSrc = 'images/pfp.png',
    fileName = 'og-card.png',
    autoDownload = true,
  } = opts;

  if (document.fonts && document.fonts.ready) {
    try { await document.fonts.ready; } catch {}
  }

  const W = 1200, H = 630;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#08080a';
  ctx.fillRect(0, 0, W, H);

  const cx = W / 2, cy = 205, r = 112;
  const img = await resolveAvatarSource(avatarSrc);
  if (img) {
    try {
      drawCircularAvatarOnCanvas(ctx, img, cx, cy, r);
      canvas.toDataURL('image/png');
    } catch {
      ctx.fillStyle = '#08080a';
      ctx.fillRect(0, 0, W, H);
      drawFallbackAvatar(ctx, cx, cy, r);
    }
  } else {
    drawFallbackAvatar(ctx, cx, cy, r);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#f4f4f6';
  ctx.font = "500 72px 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(title, cx, 428);

  ctx.fillStyle = '#a1a1aa';
  ctx.font = "400 36px 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(subtitle, cx, 492);

  const dataUrl = canvas.toDataURL('image/png');
  if (autoDownload) {
    const a = document.createElement('a');
    a.download = fileName;
    a.href = dataUrl;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`Generated & downloaded ${fileName}`);
  }
  return dataUrl;
}
window.generateOgCardImage = generateOgCardImage;

// --- INTERACTIONS & EASTER EGGS ---
function initCardTiltSpotlight() {
  document.querySelectorAll('.tilt-card').forEach((card) => {
    card.addEventListener('mousemove', (e) => {
      const rect = card.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const px = x / rect.width - 0.5;
      const py = y / rect.height - 0.5;
      const rotY = (px * 7).toFixed(2);
      const rotX = (-py * 7).toFixed(2);
      card.style.setProperty('--spot-x', `${x}px`);
      card.style.setProperty('--spot-y', `${y}px`);
      card.style.transform = `perspective(700px) rotateX(${rotX}deg) rotateY(${rotY}deg) translateY(-2px)`;
    });
    card.addEventListener('mouseleave', () => {
      card.style.transform = '';
      card.style.setProperty('--spot-x', '50%');
      card.style.setProperty('--spot-y', '50%');
    });
  });
}

function startTabTitleLoop() {
  const titles = [
    '@6Marlboro6',
    '6̷̟̋͜M̴͉̾̓̌̃A̵͓̤̭̥̲̽͒̒Ř̶͉̝͔̃L̸̟͇͌̈́̓͘B̴̹̗̙̲̯̆O̷̘̪̻̟͆͊̓̕̚R̷̖͖̬̈͠O̸͔͔̭̞̕6̵̡̬̝̱̙̃',
    'Marlboro Bot protocol active.',
    'Fck All.',
  ];
  let idx = 0, pos = 0, deleting = false;
  function tick() {
    const str = titles[idx];
    if (!deleting) {
      pos++;
      document.title = str.slice(0, pos) || '@';
      if (pos >= str.length) {
        deleting = true;
        setTimeout(tick, 1800);
        return;
      }
      setTimeout(tick, 110);
    } else {
      pos--;
      document.title = str.slice(0, pos) || '@';
      if (pos <= 0) {
        deleting = false;
        idx = (idx + 1) % titles.length;
        setTimeout(tick, 350);
        return;
      }
      setTimeout(tick, 65);
    }
  }
  setTimeout(tick, 1200);
}

function scrambleTextElement(el, target, duration = 240) {
  if (!el || el.dataset.scrambling === 'true') return;
  el.dataset.scrambling = 'true';
  const start = performance.now();
  function frame(now) {
    const pct = Math.min(1, (now - start) / duration);
    const revealed = Math.floor(pct * target.length);
    let out = '';
    for (let i = 0; i < target.length; i++) {
      if (target[i] === ' ') out += ' ';
      else out += i < revealed ? target[i] : SPECIAL_CHARS[Math.floor(Math.random() * SPECIAL_CHARS.length)];
    }
    el.textContent = out;
    if (pct < 1) requestAnimationFrame(frame);
    else {
      el.textContent = target;
      el.dataset.scrambling = 'false';
    }
  }
  requestAnimationFrame(frame);
}

function initScrambleInteractions() {
  const userEl = document.getElementById('main-username');
  if (userEl) {
    const orig = userEl.textContent.trim();
    userEl.addEventListener('mouseenter', () => scrambleTextElement(userEl, orig, 240));
  }
  document.querySelectorAll('.badge-item').forEach((item) => {
    const orig = item.getAttribute('data-tooltip') || '';
    let timer = null;
    item.addEventListener('mouseenter', () => {
      const start = performance.now();
      clearInterval(timer);
      timer = setInterval(() => {
        if (performance.now() - start >= 220) {
          clearInterval(timer);
          item.setAttribute('data-tooltip', orig);
          return;
        }
        item.setAttribute('data-tooltip', randomSpecialString(Math.max(6, orig.length)));
      }, 45);
    });
    item.addEventListener('mouseleave', () => {
      clearInterval(timer);
      item.setAttribute('data-tooltip', orig);
    });
  });
}

function initAvatarEasterEgg() {
  const pfp = document.getElementById('main-pfp');
  if (!pfp) return;
  let clicks = 0, timer = null;
  pfp.addEventListener('click', (e) => {
    e.stopPropagation();
    clicks++;
    clearTimeout(timer);
    timer = setTimeout(() => { clicks = 0; }, 1200);
    if (clicks === 5) {
      pfp.classList.add('pfp-glitch');
      triggerSecretFlash();
      showToast('6Marlboro6 • Override unlocked');
      setTimeout(() => pfp.classList.remove('pfp-glitch'), 450);
    } else if (clicks >= 10) {
      clicks = 0;
      clearTimeout(timer);
      pfp.classList.add('pfp-glitch');
      showToast('Chill, the pixels aren't going anywhere.');
      setTimeout(() => pfp.classList.remove('pfp-glitch'), 450);
    }
  });
}

function initMetaAndJoinedEasterEggs() {
  const joined = document.querySelector('.joined-text');
  if (joined) {
    let locked = false;
    joined.addEventListener('click', () => {
      if (locked) return;
      locked = true;
      pulseElement(joined);
      showToast('Since the static started making sense.');
      setTimeout(() => { locked = false; }, 2200);
    });
  }
  const views = document.querySelector(".meta-item[title='Unique Views']");
  if (views) {
    views.addEventListener('click', (e) => {
      e.stopPropagation();
      viewEggClicks++;
      pulseElement(views);
      if (viewEggClicks === 1) showToast('One unique visitor logged.');
      else if (viewEggClicks === 3) showToast('Refreshing won't farm extra views.');
      else if (viewEggClicks >= 6) {
        viewEggClicks = 0;
        showToast('Counter inspected. Still watching.');
      }
    });
  }
}

function resetPageIdleEasterEgg() {
  clearTimeout(idleEasterEggTimer);
  if (!hasEntered) return;
  idleEasterEggTimer = setTimeout(() => {
    queuedOneShotPhrase = 'Still here?';
  }, IDLE_EASTER_EGG_MS);
}

function handleSecretKeywords(key) {
  if (!key || key.length !== 1 || !/[a-zA-Z]/.test(key)) return;
  typedKeyBuffer = (typedKeyBuffer + key.toLowerCase()).slice(-12);
  if (typedKeyBuffer.includes('marlboro')) {
    typedKeyBuffer = '';
    triggerSecretFlash();
    pulseElement(document.getElementById('main-username'));
    showToast('Marlboro frequency locked.');
  } else if (typedKeyBuffer.includes('senora')) {
    typedKeyBuffer = '';
    triggerSecretFlash();
    pulseElement(document.getElementById('main-username'));
    showToast('Bro, ');
  }
}

// --- EVENT LISTENERS ---
if (loaderScreen) {
  loaderScreen.addEventListener('click', enterSite);
  loaderScreen.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      enterSite();
    }
  });
}

if (audioDock) {
  audioDock.addEventListener('mouseenter', openVolumePopover);
  audioDock.addEventListener('mouseleave', (e) => {
    if (volumeSlider && document.activeElement === volumeSlider) return;
    if (!e.relatedTarget || !audioDock.contains(e.relatedTarget)) {
      closeVolumePopover();
    }
  });
}

if (audioBtn) {
  audioBtn.addEventListener('click', (e) => toggleAudio(e, true));
  audioBtn.addEventListener('mouseenter', () => {
    scheduleAudioTooltipFadeOut(false);
    openVolumePopover();
  });
  audioBtn.addEventListener('mouseleave', resetAudioTooltipState);
}

if (volumeSlider) {
  volumeSlider.addEventListener('pointerenter', () => {
    if (audioBtn) audioBtn.classList.remove('tooltip-peek');
    openVolumePopover();
  });
  volumeSlider.addEventListener('input', (e) => {
    const val = Number(e.target.value);
    currentVolume = Math.max(0, Math.min(1, val / 100));
    isAudioMuted = currentVolume === 0;
    if (volumePercent) volumePercent.textContent = `${val}%`;
    applyVideoState();
    openVolumePopover();
  });
  volumeSlider.addEventListener('change', () => {
    volumeSlider.blur();
    resetVolumeIdleTimer();
  });
}

if (bgVideo) {
  bgVideo.addEventListener('play', syncEqualizerState);
  bgVideo.addEventListener('pause', syncEqualizerState);
}

if (creditToggle) {
  creditToggle.addEventListener('click', toggleCreditPanel);
  creditToggle.addEventListener('mouseenter', scheduleCreditTooltipFadeOut);
  creditToggle.addEventListener('mouseleave', resetCreditTooltipState);
}

if (creditClose) {
  creditClose.addEventListener('click', (e) => {
    e.stopPropagation();
    closeCreditPanel();
  });
}

document.addEventListener('click', (e) => {
  if (creditPanel && creditToggle && creditPanel.classList.contains('open') && !e.target.closest('.credit-corner')) {
    closeCreditPanel();
  }
  if (volumePopover && audioDock && volumePopover.classList.contains('open') && !e.target.closest('.audio-dock')) {
    closeVolumePopover();
  }
});

document.addEventListener('keydown', (e) => {
  if (!hasEntered) return;
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  handleSecretKeywords(e.key);
  const k = e.key.toLowerCase();
  if (k === 'm') toggleAudio(null, false);
  else if (k === 'c') toggleCreditPanel();
  else if (e.key === 'Escape') {
    if (creditPanel && creditPanel.classList.contains('open')) closeCreditPanel();
    if (volumePopover && volumePopover.classList.contains('open')) closeVolumePopover();
  }
});

['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach((evt) => {
  document.addEventListener(evt, () => {
    if (creditPanel && creditPanel.classList.contains('open')) resetCreditIdleTimer();
    if (volumePopover && volumePopover.classList.contains('open')) resetVolumeIdleTimer();
    resetPageIdleEasterEgg();
  }, { passive: true });
});

// --- INIT ---
window.addEventListener('DOMContentLoaded', () => {
  isAudioMuted = false;
  currentVolume = 0.6;
  syncAudioUI();
  runLoadingBar();
  startJoinedGlitch();
  startTabTitleLoop();
  initCardTiltSpotlight();
  initScrambleInteractions();
  initAvatarEasterEgg();
  initMetaAndJoinedEasterEggs();

  // Lanyard: prima carica immediata via REST + connessione WebSocket real-time
  updateDiscordRPC();
  connectLanyardWebSocket();
  spotifyProgressInterval = setInterval(updateSpotifyProgress, 500);

  loadMarlboroSupportServer();
  updateUniqueViews();
  if (AUTO_GENERATE_OG_CARD) generateOgCardImage({ autoDownload: true });
});

// --- TYPEWRITER ---
const phrases = ['Cheater.', 'Developer.', 'Fck All.'];
let phraseIndex = 0;
let charIndex = 0;
let isDeleting = false;
let typewriterStarted = false;
let activePhraseText = phrases[0];

function startTypewriter() {
  if (typewriterStarted) return;
  typewriterStarted = true;
  const el = document.getElementById('typewriter');
  if (!el) return;

  function tick() {
    if (!isDeleting && charIndex === 0) {
      if (queuedOneShotPhrase) {
        activePhraseText = queuedOneShotPhrase;
        queuedOneShotPhrase = null;
      } else {
        activePhraseText = phrases[phraseIndex];
      }
    }

    if (isDeleting) {
      el.textContent = activePhraseText.substring(0, charIndex - 1);
      charIndex--;
    } else {
      el.textContent = activePhraseText.substring(0, charIndex + 1);
      charIndex++;
    }

    let delay = isDeleting ? 45 : 80;
    if (!isDeleting && charIndex === activePhraseText.length) {
      delay = 2000;
      isDeleting = true;
    } else if (isDeleting && charIndex === 0) {
      isDeleting = false;
      if (activePhraseText === phrases[phraseIndex]) {
        phraseIndex = (phraseIndex + 1) % phrases.length;
      }
      delay = 400;
    }
    setTimeout(tick, delay);
  }
  tick();
}

// --- COPY USERNAME & TOAST ---
function copyUsername() {
  const username = document.getElementById('rpc-username').textContent || '6marlboro6';
  const card = document.getElementById('discord-card');
  pulseElement(card);
  discordSpamClicks++;
  clearTimeout(discordSpamResetTimer);
  discordSpamResetTimer = setTimeout(() => { discordSpamClicks = 0; }, 2500);

  navigator.clipboard.writeText(username).then(() => {
    if (discordSpamClicks === 1) showToast(`Copied Discord username: ${username}`);
    else if (discordSpamClicks <= 4) showToast(`${username} is already in your clipboard.`);
    else {
      discordSpamClicks = 0;
      showToast('Clipboard speedrun complete.');
    }
  });
}

function showToast(msg) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2400);
}
