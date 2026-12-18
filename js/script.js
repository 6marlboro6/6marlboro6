const DISCORD_USER_ID = "1479171808383995986";
const MARLBORO_BOT_ID = "1578797362921607211";
const DISCORD_INVITE_CODE = "rPtZDFkxcT";
const AUTO_GENERATE_OG_CARD = false;

let lastRpcSignature = "";
let spotifyTimestamps = null;
let spotifyProgressInterval = null;
let lanyardSocket = null;
let lanyardHeartbeat = null;
let lanyardReconnectTimer = null;

function updateSpotifyProgress() {
    const wrapEl = document.getElementById("rpc-progress-wrap");
    const barEl = document.getElementById("rpc-progress-bar");
    if (!wrapEl || !barEl) return;

    if (!spotifyTimestamps || !spotifyTimestamps.start || !spotifyTimestamps.end) {
        wrapEl.classList.remove("visible");
        barEl.style.width = "0%";
        return;
    }

    const total = spotifyTimestamps.end - spotifyTimestamps.start;
    if (total <= 0) {
        wrapEl.classList.remove("visible");
        return;
    }

    const elapsed = Date.now() - spotifyTimestamps.start;
    const pct = Math.max(0, Math.min(100, (elapsed / total) * 100));
    wrapEl.classList.add("visible");
    barEl.style.width = `${pct.toFixed(1)}%`;
}

function setRpcArtwork(url) {
    const artEl = document.getElementById("rpc-art");
    if (!artEl) return;
    if (url) {
        if (artEl.src !== url) {
            artEl.src = url;
        }
        artEl.classList.add("visible");
    } else {
        artEl.removeAttribute("src");
        artEl.classList.remove("visible");
    }
}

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
        activities: data.activities?.map(a => ({
            type: a.type,
            name: a.name,
            details: a.details,
            state: a.state,
            appId: a.application_id,
            largeImage: a.assets?.large_image
        }))
    });

    if (signature === lastRpcSignature) return;
    lastRpcSignature = signature;

    if (user) {
        const rpcUsernameEl = document.getElementById("rpc-username");
        if (rpcUsernameEl && user.username) {
            rpcUsernameEl.textContent = user.username;
        }
        if (user.avatar) {
            const ext = user.avatar.startsWith("a_") ? "gif" : "png";
            const avatarUrl = `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=256`;
            const rpcAvatarEl = document.getElementById("rpc-avatar");
            if (rpcAvatarEl && rpcAvatarEl.src !== avatarUrl) {
                rpcAvatarEl.src = avatarUrl;
            }
        }
        if (user.primary_guild && user.primary_guild.tag) {
            const tagEl = document.getElementById("rpc-tag");
            if (tagEl) {
                tagEl.innerHTML = `<i class="bi bi-heart-fill jade-heart"></i> ${user.primary_guild.tag}`;
            }
        }
    }

    const statusBadge = document.getElementById("rpc-status-badge");
    if (statusBadge) {
        statusBadge.className = `status-badge ${data.discord_status || "offline"}`;
    }

    const activityEl = document.getElementById("rpc-activity");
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
            const custom = data.activities.find(a => a.type === 4);
            const game = data.activities.find(a => a.type !== 4);

            if (game) {
                activityEl.textContent = `${game.name}${game.details ? " - " + game.details : ""}`;
                if (game.assets?.large_image && game.application_id) {
                    const rawImg = game.assets.large_image;
                    if (rawImg.startsWith("mp:")) {
                        setRpcArtwork(`https://media.discordapp.net/${rawImg.slice(3)}`);
                    } else {
                        setRpcArtwork(`https://cdn.discordapp.com/app-assets/${game.application_id}/${rawImg}.png?size=128`);
                    }
                }
            } else if (custom && custom.state) {
                activityEl.textContent = custom.state;
            } else {
                activityEl.textContent = "currently doing nothing";
            }
        } else {
            activityEl.textContent = "currently doing nothing";
        }
    }

    updateSpotifyProgress();
}

async function updateDiscordRPC() {
    if (!DISCORD_USER_ID) return;

    try {
        const res = await fetch(`https://api.lanyard.rest/v1/users/${DISCORD_USER_ID}`, {
            cache: "no-store"
        });
        if (!res.ok) {
            console.warn("Lanyard REST HTTP", res.status);
            return;
        }
        const json = await res.json();
        if (!json.success || !json.data) return;
        applyLanyardPresence(json.data);
    } catch (e) {
        console.warn("Lanyard RPC unreachable:", e);
    }
}

function connectLanyardWebSocket() {
    if (!DISCORD_USER_ID) return;

    if (lanyardSocket) {
        try { lanyardSocket.close(); } catch {}
        lanyardSocket = null;
    }
    clearInterval(lanyardHeartbeat);
    clearTimeout(lanyardReconnectTimer);

    try {
        lanyardSocket = new WebSocket("wss://api.lanyard.rest/socket");

        lanyardSocket.addEventListener("message", (event) => {
            try {
                const msg = JSON.parse(event.data);

                if (msg.op === 1 && msg.d?.heartbeat_interval) {
                    lanyardSocket.send(JSON.stringify({
                        op: 2,
                        d: { subscribe_to_id: DISCORD_USER_ID }
                    }));

                    clearInterval(lanyardHeartbeat);
                    lanyardHeartbeat = setInterval(() => {
                        if (lanyardSocket && lanyardSocket.readyState === WebSocket.OPEN) {
                            lanyardSocket.send(JSON.stringify({ op: 3 }));
                        }
                    }, msg.d.heartbeat_interval);
                }

                if (msg.op === 0 && (msg.t === "INIT_STATE" || msg.t === "PRESENCE_UPDATE")) {
                    applyLanyardPresence(msg.d);
                }
            } catch (e) {
                console.warn("Lanyard WS parse error:", e);
            }
        });

        lanyardSocket.addEventListener("close", () => {
            clearInterval(lanyardHeartbeat);
            lanyardReconnectTimer = setTimeout(connectLanyardWebSocket, 5000);
        });

        lanyardSocket.addEventListener("error", () => {
            try { lanyardSocket.close(); } catch {}
        });
    } catch (e) {
        console.warn("Lanyard WS error, fallback REST:", e);
        updateDiscordRPC();
    }
}

// ==========================================
// 2. WIDGET LIVE SERVER MARLBORO BOT SUPPORT
// ==========================================
async function loadMarlboroSupportServer() {
    try {
        const res = await fetch(`https://discord.com/api/v9/invites/${DISCORD_INVITE_CODE}?with_counts=true`);
        const data = await res.json();

        const nameEl = document.getElementById("guild-name");
        const iconEl = document.getElementById("guild-icon");
        const onlineEl = document.getElementById("guild-online");
        const membersEl = document.getElementById("guild-members");

        if (data.guild && nameEl) {
            nameEl.textContent = data.guild.name || "Marlboro Bot Support";
            if (data.guild.icon && iconEl) {
                const ext = data.guild.icon.startsWith("a_") ? "gif" : "webp";
                iconEl.src = `https://cdn.discordapp.com/icons/${data.guild.id}/${data.guild.icon}.${ext}?size=128`;
            }
        }
        if (typeof data.approximate_presence_count === "number" && onlineEl) {
            onlineEl.textContent = data.approximate_presence_count.toLocaleString();
        }
        if (typeof data.approximate_member_count === "number" && membersEl) {
            membersEl.textContent = data.approximate_member_count.toLocaleString();
        }
    } catch (e) {
        const nameEl = document.getElementById("guild-name");
        const onlineEl = document.getElementById("guild-online");
        const membersEl = document.getElementById("guild-members");
        if (nameEl) nameEl.textContent = "Marlboro Bot Support";
        if (onlineEl) onlineEl.textContent = "Online";
        if (membersEl) membersEl.textContent = "Support";
    }
}

// ==========================================
// 3. CONTATORE VISUALIZZAZIONI UNICHE (SUPABASE EDGE FUNCTION)
// ==========================================
const VIEW_COUNTER_URL = "https://smflvvarnajeylezajcz.supabase.co/functions/v1/view-counter";
const VIEW_COUNTER_TIMEOUT_MS = 8000;

async function updateUniqueViews() {
    const viewEl = document.getElementById("view-count");
    if (!viewEl) return;

    const currentText = viewEl.textContent?.trim();
    const fallbackCount = currentText && currentText !== "..." ? currentText : "1";

    viewEl.dataset.loading = "true";
    viewEl.dataset.error = "false";
    viewEl.setAttribute("aria-busy", "true");

    if (!VIEW_COUNTER_URL) {
        viewEl.textContent = fallbackCount;
        viewEl.dataset.loading = "false";
        viewEl.setAttribute("aria-busy", "false");
        return;
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), VIEW_COUNTER_TIMEOUT_MS);

    try {
        const res = await fetch(VIEW_COUNTER_URL, {
            method: "POST",
            cache: "no-store",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json"
            },
            body: JSON.stringify({
                path: window.location.pathname || "/",
                referrer: document.referrer || ""
            }),
            signal: controller.signal
        });

        if (!res.ok) {
            throw new Error(`Supabase Edge HTTP ${res.status}`);
        }

        const data = await res.json();

        if (typeof data.views === "number" || typeof data.views === "string") {
            const safeCount = Math.max(1, Math.floor(Number(data.views) || 1));
            viewEl.textContent = safeCount.toLocaleString("it-IT");
            viewEl.dataset.counted = data.counted ? "true" : "false";
            viewEl.dataset.rawViews = String(safeCount);
            viewEl.dataset.error = "false";
        } else {
            viewEl.textContent = fallbackCount;
        }
    } catch (e) {
        console.warn("View counter unreachable:", e);
        viewEl.textContent = fallbackCount;
        viewEl.dataset.error = "true";
    } finally {
        window.clearTimeout(timeoutId);
        viewEl.dataset.loading = "false";
        viewEl.setAttribute("aria-busy", "false");
    }
}

// ==========================================
// 4. CARICAMENTO + CARATTERI SPECIALI + CLICK DOPO BARRA + AUDIO + CREDITS
// ==========================================
const loaderScreen = document.getElementById("loader-screen");
const loadingFill = document.getElementById("loading-fill");
const enterPrompt = document.getElementById("enter-prompt");
const joinedGlitch = document.getElementById("joined-glitch");
const bgVideo = document.getElementById("bg-video");
const audioIcon = document.getElementById("audio-icon");
const audioBtn = document.getElementById("audio-control");
const audioEq = document.getElementById("audio-eq");
const audioDock = document.querySelector(".audio-dock");
const volumePopover = document.querySelector(".volume-popover");
const volumeSlider = document.getElementById("volume-slider");
const volumePercent = document.getElementById("volume-percent");
const creditToggle = document.getElementById("credit-toggle");
const creditPanel = document.getElementById("credit-panel");
const creditClose = document.getElementById("credit-close");

const SPECIAL_CHARS = "#@!%&*?/~^+=<>[]{}|$";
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
let typedKeyBuffer = "";
let discordSpamClicks = 0;
let discordSpamResetTimer = null;
let viewEggClicks = 0;
let appInitialized = false;

function randomSpecialString(length = 9) {
    let out = "";
    for (let i = 0; i < length; i++) {
        out += SPECIAL_CHARS[Math.floor(Math.random() * SPECIAL_CHARS.length)];
    }
    return out;
}

function pulseElement(el) {
    if (!el) return;
    el.classList.remove("element-pulse");
    void el.offsetWidth;
    el.classList.add("element-pulse");
    setTimeout(() => {
        el.classList.remove("element-pulse");
    }, 260);
}

function triggerSecretFlash() {
    document.body.classList.remove("secret-pulse");
    void document.body.offsetWidth;
    document.body.classList.add("secret-pulse");
    setTimeout(() => {
        document.body.classList.remove("secret-pulse");
    }, 360);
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
    const isPlayingSound = hasEntered && !isAudioMuted && bgVideo && !bgVideo.paused && currentVolume > 0;
    audioEq.classList.toggle("active", Boolean(isPlayingSound));
}

function syncAudioUI() {
    if (!audioIcon || !audioBtn) return;
    if (isAudioMuted || currentVolume === 0) {
        audioIcon.className = "bi bi-volume-mute-fill";
        audioBtn.setAttribute("data-tooltip", "Unmute");
        audioBtn.setAttribute("aria-label", "Unmute");
    } else {
        audioIcon.className = "bi bi-volume-up-fill";
        audioBtn.setAttribute("data-tooltip", "Mute");
        audioBtn.setAttribute("aria-label", "Mute");
    }
    syncEqualizerState();
}

function applyVideoState() {
    if (!bgVideo) return;
    bgVideo.volume = currentVolume;
    bgVideo.muted = isAudioMuted || currentVolume === 0;
    const promise = bgVideo.play();
    if (promise && typeof promise.catch === "function") {
        promise.catch(() => {});
    }
    syncAudioUI();
}

function clearAudioTooltipTimer() {
    clearTimeout(audioTooltipTimer);
    audioTooltipTimer = null;
}

function scheduleAudioTooltipFadeOut(showNow = false) {
    if (!audioBtn) return;
    clearAudioTooltipTimer();
    audioBtn.classList.remove("tooltip-dismissed");
    if (showNow) {
        audioBtn.classList.add("tooltip-peek");
    }
    audioTooltipTimer = setTimeout(() => {
        audioBtn.classList.remove("tooltip-peek");
        audioBtn.classList.add("tooltip-dismissed");
    }, AUDIO_TOOLTIP_HIDE_MS);
}

function resetAudioTooltipState() {
    if (!audioBtn) return;
    clearAudioTooltipTimer();
    audioBtn.classList.remove("tooltip-dismissed", "tooltip-peek");
}

function clearVolumeIdleTimer() {
    clearTimeout(volumeIdleTimer);
    volumeIdleTimer = null;
}

function resetVolumeIdleTimer() {
    clearVolumeIdleTimer();
    if (!volumePopover || !volumePopover.classList.contains("open")) return;
    volumeIdleTimer = setTimeout(() => {
        closeVolumePopover();
    }, VOLUME_IDLE_MS);
}

function openVolumePopover() {
    if (!volumePopover) return;
    volumePopover.classList.add("open");
    resetVolumeIdleTimer();
}

function closeVolumePopover() {
    clearVolumeIdleTimer();
    if (!volumePopover) return;
    volumePopover.classList.remove("open");
}

function clearCreditTooltipTimer() {
    clearTimeout(creditTooltipTimer);
    creditTooltipTimer = null;
}

function scheduleCreditTooltipFadeOut() {
    if (!creditToggle) return;
    clearCreditTooltipTimer();
    if (creditToggle.getAttribute("aria-expanded") === "true") {
        creditToggle.classList.add("tooltip-dismissed");
        return;
    }
    creditToggle.classList.remove("tooltip-dismissed");
    creditTooltipTimer = setTimeout(() => {
        creditToggle.classList.add("tooltip-dismissed");
    }, CREDIT_TOOLTIP_HIDE_MS);
}

function resetCreditTooltipState() {
    if (!creditToggle) return;
    clearCreditTooltipTimer();
    creditToggle.classList.remove("tooltip-dismissed");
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

    if (loadingFill) {
        loadingFill.style.width = "0%";
    }
    if (loaderScreen) {
        loaderScreen.style.display = "";
        loaderScreen.style.opacity = "";
        loaderScreen.style.pointerEvents = "";
        loaderScreen.classList.remove("ready-to-enter", "fade-out");
    }

    startGlitchPrompt();

    let progress = 0;
    clearInterval(progressInterval);
    progressInterval = setInterval(() => {
        progress += Math.floor(Math.random() * 14) + 8;
        if (progress >= 100) {
            progress = 100;
            clearInterval(progressInterval);
            if (loadingFill) {
                loadingFill.style.width = "100%";
            }
            isBarComplete = true;
            if (loaderScreen) {
                loaderScreen.classList.add("ready-to-enter");
            }
        } else if (loadingFill) {
            loadingFill.style.width = progress + "%";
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
        if (volumeSlider) volumeSlider.value = "60";
        if (volumePercent) volumePercent.textContent = "60%";
    }
    applyVideoState();

    if (loaderScreen) {
        loaderScreen.classList.add("fade-out");
        loaderScreen.style.pointerEvents = "none";
        setTimeout(() => {
            if (hasEntered && loaderScreen) {
                loaderScreen.style.opacity = "0";
            }
        }, 120);
    }

    startTypewriter();
    resetPageIdleEasterEgg();
}

function toggleAudio(e, showVolume = true) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
    if (currentVolume === 0) {
        currentVolume = 0.6;
        isAudioMuted = false;
        if (volumeSlider) volumeSlider.value = "60";
        if (volumePercent) volumePercent.textContent = "60%";
    } else {
        isAudioMuted = !isAudioMuted;
    }
    pulseElement(audioBtn);
    applyVideoState();
    scheduleAudioTooltipFadeOut(true);
    if (showVolume) {
        openVolumePopover();
    }
}

function clearCreditIdleTimer() {
    clearTimeout(creditIdleTimer);
    creditIdleTimer = null;
}

function resetCreditIdleTimer() {
    clearCreditIdleTimer();
    if (!creditPanel || !creditPanel.classList.contains("open")) return;
    creditIdleTimer = setTimeout(() => {
        closeCreditPanel();
    }, CREDIT_IDLE_MS);
}

function toggleCreditPanel(e) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
    if (!creditPanel || !creditToggle) return;
    const isOpen = creditPanel.classList.toggle("open");
    creditPanel.setAttribute("aria-hidden", String(!isOpen));
    creditToggle.setAttribute("aria-expanded", String(isOpen));
    pulseElement(creditToggle);
    if (isOpen) {
        clearCreditTooltipTimer();
        creditToggle.classList.add("tooltip-dismissed");
        resetCreditIdleTimer();
    } else {
        clearCreditIdleTimer();
    }
}

function closeCreditPanel() {
    clearCreditIdleTimer();
    if (!creditPanel || !creditToggle) return;
    creditPanel.classList.remove("open");
    creditPanel.setAttribute("aria-hidden", "true");
    creditToggle.setAttribute("aria-expanded", "false");
}

// ==========================================
// 5. UTILITY GENERAZIONE OG-CARD.PNG (1200x630) DA CONSOLE
// ==========================================
function drawCircularAvatarOnCanvas(ctx, img, cx, cy, radius) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();

    ctx.filter = "grayscale(100%) contrast(1.06)";

    const natW = img.naturalWidth || img.width || 1;
    const natH = img.naturalHeight || img.height || 1;
    const imgAspect = natW / natH;
    let drawW = radius * 2;
    let drawH = radius * 2;
    let offsetX = cx - radius;
    let offsetY = cy - radius;

    if (imgAspect > 1) {
        drawW = drawH * imgAspect;
        offsetX = cx - drawW / 2;
    } else if (imgAspect < 1) {
        drawH = drawW / imgAspect;
        offsetY = cy - drawH / 2;
    }

    ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
    ctx.restore();
}

function drawFallbackAvatar(ctx, cx, cy, radius) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fillStyle = "#18181b";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.stroke();

    ctx.fillStyle = "#e4e4e7";
    ctx.font = "600 54px 'Plus Jakarta Sans', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("6M", cx, cy + 2);
    ctx.restore();
}

async function resolveAvatarSource(avatarSrc) {
    const pfpDom = document.getElementById("main-pfp");

    try {
        const resp = await fetch(avatarSrc, { cache: "no-store" });
        if (resp.ok) {
            const blob = await resp.blob();
            const blobUrl = URL.createObjectURL(blob);
            const img = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = reject;
                el.src = blobUrl;
            });
            URL.revokeObjectURL(blobUrl);
            return img;
        }
    } catch {}

    if (pfpDom && pfpDom.complete && pfpDom.naturalWidth > 0) {
        return pfpDom;
    }

    return null;
}

async function generateOgCardImage(options = {}) {
    const {
        title = "6marlboro6",
        subtitle = "marl.lol/6marlboro6",
        avatarSrc = "images/pfp.png",
        fileName = "og-card.png",
        autoDownload = true
    } = options;

    if (document.fonts && document.fonts.ready) {
        try {
            await document.fonts.ready;
        } catch {}
    }

    const width = 1200;
    const height = 630;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#08080a";
    ctx.fillRect(0, 0, width, height);

    const centerX = width / 2;
    const avatarY = 205;
    const avatarRadius = 112;

    const loadedImg = await resolveAvatarSource(avatarSrc);

    if (loadedImg) {
        try {
            drawCircularAvatarOnCanvas(ctx, loadedImg, centerX, avatarY, avatarRadius);
            canvas.toDataURL("image/png");
        } catch {
            ctx.fillStyle = "#08080a";
            ctx.fillRect(0, 0, width, height);
            drawFallbackAvatar(ctx, centerX, avatarY, avatarRadius);
        }
    } else {
        drawFallbackAvatar(ctx, centerX, avatarY, avatarRadius);
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#f4f4f6";
    ctx.font = "500 72px 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(title, centerX, 428);

    ctx.fillStyle = "#a1a1aa";
    ctx.font = "400 36px 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(subtitle, centerX, 492);

    const dataUrl = canvas.toDataURL("image/png");

    if (autoDownload) {
        const link = document.createElement("a");
        link.download = fileName;
        link.href = dataUrl;
        document.body.appendChild(link);
        link.click();
        link.remove();
        showToast(`Generated & downloaded ${fileName}`);
    }

    return dataUrl;
}

window.generateOgCardImage = generateOgCardImage;

// ==========================================
// 6. TILT 3D, TAB TITLE, SCRAMBLE, SHORTCUTS & EASTER EGG
// ==========================================
function initCardTiltSpotlight() {
    const cards = document.querySelectorAll(".tilt-card");
    cards.forEach((card) => {
        card.addEventListener("mousemove", (e) => {
            const rect = card.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;
            const px = (x / rect.width) - 0.5;
            const py = (y / rect.height) - 0.5;

            const rotateY = (px * 7).toFixed(2);
            const rotateX = (-py * 7).toFixed(2);

            card.style.setProperty("--spot-x", `${x}px`);
            card.style.setProperty("--spot-y", `${y}px`);
            card.style.transform = `perspective(700px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateY(-2px)`;
        });

        card.addEventListener("mouseleave", () => {
            card.style.transform = "";
            card.style.setProperty("--spot-x", "50%");
            card.style.setProperty("--spot-y", "50%");
        });
    });
}

function startTabTitleLoop() {
    const titles = ["@6Marlboro6", "6\u0337\u030b\u031f\u035cM\u0334\u033e\u0313\u030c\u0303\u0349A\u0335\u033d\u0352\u0353\u0312\u0324\u032d\u0325\u0332R\u0336\u030c\u0303\u0349\u031d\u0354L\u0338\u034c\u0344\u0343\u0358\u031f\u0347B\u0334\u0306\u0339\u0317\u0319\u0332\u032fO\u0337\u0346\u034a\u0315\u031a\u0313\u0318\u032a\u033b\u031fR\u0337\u0360\u0308\u0316\u0356\u032cO\u0338\u0315\u0354\u0354\u032d\u031e6\u0335\u0303\u032c\u0321\u031d\u0331\u0319", "@6Marlboro6", "6\u0337\u030b\u031f\u035cM\u0334\u033e\u0313\u030c\u0303\u0349A\u0335\u033d\u0352\u0353\u0312\u0324\u032d\u0325\u0332R\u0336\u030c\u0303\u0349\u031d\u0354L\u0338\u034c\u0344\u0343\u0358\u031f\u0347B\u0334\u0306\u0339\u0317\u0319\u0332\u032fO\u0337\u0346\u034a\u0315\u031a\u0313\u0318\u032a\u033b\u031fR\u0337\u0360\u0308\u0316\u0356\u032cO\u0338\u0315\u0354\u0354\u032d\u031e6\u0335\u0303\u032c\u0321\u031d\u0331\u0319"];
    let idx = 0;
    let charIdx = 0;
    let deleting = false;

    function step() {
        const current = titles[idx];
        if (!deleting) {
            charIdx++;
            document.title = current.slice(0, charIdx) || "@";
            if (charIdx >= current.length) {
                deleting = true;
                setTimeout(step, 1800);
                return;
            }
            setTimeout(step, 110);
        } else {
            charIdx--;
            document.title = current.slice(0, charIdx) || "@";
            if (charIdx <= 0) {
                deleting = false;
                idx = (idx + 1) % titles.length;
                setTimeout(step, 350);
                return;
            }
            setTimeout(step, 65);
        }
    }

    setTimeout(step, 1200);
}

function scrambleTextElement(el, finalText, durationMs = 240) {
    if (!el || el.dataset.scrambling === "true") return;
    el.dataset.scrambling = "true";
    const start = performance.now();

    function frame(now) {
        const elapsed = now - start;
        const progress = Math.min(1, elapsed / durationMs);
        const revealCount = Math.floor(progress * finalText.length);

        let out = "";
        for (let i = 0; i < finalText.length; i++) {
            if (finalText[i] === " ") {
                out += " ";
            } else if (i < revealCount) {
                out += finalText[i];
            } else {
                out += SPECIAL_CHARS[Math.floor(Math.random() * SPECIAL_CHARS.length)];
            }
        }
        el.textContent = out;

        if (progress < 1) {
            requestAnimationFrame(frame);
        } else {
            el.textContent = finalText;
            el.dataset.scrambling = "false";
        }
    }

    requestAnimationFrame(frame);
}

function initScrambleInteractions() {
    const mainUsername = document.getElementById("main-username");
    if (mainUsername) {
        const originalName = mainUsername.textContent.trim();
        mainUsername.addEventListener("mouseenter", () => {
            scrambleTextElement(mainUsername, originalName, 240);
        });
    }

    const badgeItems = document.querySelectorAll(".badge-item");
    badgeItems.forEach((badge) => {
        const originalTip = badge.getAttribute("data-tooltip") || "";
        let scrambleTimer = null;
        badge.addEventListener("mouseenter", () => {
            const start = performance.now();
            clearInterval(scrambleTimer);
            scrambleTimer = setInterval(() => {
                const elapsed = performance.now() - start;
                if (elapsed >= 220) {
                    clearInterval(scrambleTimer);
                    badge.setAttribute("data-tooltip", originalTip);
                    return;
                }
                badge.setAttribute("data-tooltip", randomSpecialString(Math.max(6, originalTip.length)));
            }, 45);
        });
        badge.addEventListener("mouseleave", () => {
            clearInterval(scrambleTimer);
            badge.setAttribute("data-tooltip", originalTip);
        });
    });
}

function initAvatarEasterEgg() {
    const pfp = document.getElementById("main-pfp");
    if (!pfp) return;

    let tapCount = 0;
    let tapResetTimer = null;

    pfp.addEventListener("click", (e) => {
        e.stopPropagation();
        tapCount++;
        clearTimeout(tapResetTimer);
        tapResetTimer = setTimeout(() => {
            tapCount = 0;
        }, 1200);

        if (tapCount === 5) {
            pfp.classList.add("pfp-glitch");
            triggerSecretFlash();
            showToast("6Marlboro6 \u2022 Override unlocked");
            setTimeout(() => {
                pfp.classList.remove("pfp-glitch");
            }, 450);
        } else if (tapCount >= 10) {
            tapCount = 0;
            clearTimeout(tapResetTimer);
            pfp.classList.add("pfp-glitch");
            showToast("Chill, the pixels aren't going anywhere.");
            setTimeout(() => {
                pfp.classList.remove("pfp-glitch");
            }, 450);
        }
    });
}

function initMetaAndJoinedEasterEggs() {
    const joinedWrap = document.querySelector(".joined-text");
    if (joinedWrap) {
        let joinedCooldown = false;
        const triggerJoinedEgg = () => {
            if (joinedCooldown) return;
            joinedCooldown = true;
            pulseElement(joinedWrap);
            showToast("Since the static started making sense.");
            setTimeout(() => {
                joinedCooldown = false;
            }, 2200);
        };
        joinedWrap.addEventListener("click", triggerJoinedEgg);
    }

    const viewItem = document.querySelector(".meta-item[title='Unique Views']");
    if (viewItem) {
        viewItem.addEventListener("click", (e) => {
            e.stopPropagation();
            viewEggClicks++;
            pulseElement(viewItem);
            if (viewEggClicks === 1) {
                showToast("One unique visitor logged.");
            } else if (viewEggClicks === 3) {
                showToast("Refreshing won't farm extra views.");
            } else if (viewEggClicks >= 6) {
                viewEggClicks = 0;
                showToast("Counter inspected. Still watching.");
            }
        });
    }
}

function resetPageIdleEasterEgg() {
    clearTimeout(idleEasterEggTimer);
    if (!hasEntered) return;
    idleEasterEggTimer = setTimeout(() => {
        queuedOneShotPhrase = "Still here?";
    }, IDLE_EASTER_EGG_MS);
}

function handleSecretKeywords(key) {
    if (!key || key.length !== 1 || !/[a-zA-Z]/.test(key)) return;
    typedKeyBuffer = (typedKeyBuffer + key.toLowerCase()).slice(-12);

    if (typedKeyBuffer.endsWith("marlboro")) {
        typedKeyBuffer = "";
        triggerSecretFlash();
        pulseElement(document.getElementById("main-username"));
        showToast("Marlboro frequency locked.");
    } else if (typedKeyBuffer.endsWith("senora")) {
        typedKeyBuffer = "";
        triggerSecretFlash();
        pulseElement(document.getElementById("main-username"));
        showToast("Marlboro Bot protocol active.");
    }
}

if (loaderScreen) {
    loaderScreen.addEventListener("click", enterSite);
    loaderScreen.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            enterSite();
        }
    });
}

if (audioDock) {
    audioDock.addEventListener("mouseenter", openVolumePopover);
    audioDock.addEventListener("mouseleave", (e) => {
        if (volumeSlider && document.activeElement === volumeSlider) return;
        if (!e.relatedTarget || !audioDock.contains(e.relatedTarget)) {
            closeVolumePopover();
        }
    });
}

if (audioBtn) {
    audioBtn.addEventListener("click", (e) => toggleAudio(e, true));
    audioBtn.addEventListener("mouseenter", () => {
        scheduleAudioTooltipFadeOut(false);
        openVolumePopover();
    });
    audioBtn.addEventListener("mouseleave", resetAudioTooltipState);
}

if (volumeSlider) {
    volumeSlider.addEventListener("pointerenter", () => {
        if (audioBtn) {
            audioBtn.classList.remove("tooltip-peek");
        }
        openVolumePopover();
    });

    volumeSlider.addEventListener("input", (e) => {
        const val = Number(e.target.value);
        currentVolume = Math.max(0, Math.min(1, val / 100));
        isAudioMuted = currentVolume === 0;
        if (volumePercent) {
            volumePercent.textContent = `${val}%`;
        }
        applyVideoState();
        openVolumePopover();
    });

    volumeSlider.addEventListener("change", () => {
        volumeSlider.blur();
        resetVolumeIdleTimer();
    });
}

if (bgVideo) {
    bgVideo.addEventListener("play", syncEqualizerState);
    bgVideo.addEventListener("pause", syncEqualizerState);
}

if (creditToggle) {
    creditToggle.addEventListener("click", toggleCreditPanel);
    creditToggle.addEventListener("mouseenter", scheduleCreditTooltipFadeOut);
    creditToggle.addEventListener("mouseleave", resetCreditTooltipState);
}

if (creditClose) {
    creditClose.addEventListener("click", (e) => {
        e.stopPropagation();
        closeCreditPanel();
    });
}

document.addEventListener("click", (e) => {
    if (creditPanel && creditToggle && creditPanel.classList.contains("open") && !e.target.closest(".credit-corner")) {
        closeCreditPanel();
    }
    if (volumePopover && audioDock && volumePopover.classList.contains("open") && !e.target.closest(".audio-dock")) {
        closeVolumePopover();
    }
});

document.addEventListener("keydown", (e) => {
    if (!hasEntered) return;
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;

    handleSecretKeywords(e.key);

    const key = e.key.toLowerCase();
    if (key === "m") {
        toggleAudio(null, false);
    } else if (key === "c") {
        toggleCreditPanel();
    } else if (e.key === "Escape") {
        if (creditPanel && creditPanel.classList.contains("open")) {
            closeCreditPanel();
        }
        if (volumePopover && volumePopover.classList.contains("open")) {
            closeVolumePopover();
        }
    }
});

["pointerdown", "pointermove", "keydown", "wheel", "touchstart"].forEach((evt) => {
    document.addEventListener(evt, () => {
        if (creditPanel && creditPanel.classList.contains("open")) {
            resetCreditIdleTimer();
        }
        if (volumePopover && volumePopover.classList.contains("open")) {
            resetVolumeIdleTimer();
        }
        resetPageIdleEasterEgg();
    }, { passive: true });
});

function initAppOnce() {
    if (appInitialized) return;
    appInitialized = true;

    isAudioMuted = false;
    currentVolume = 0.6;
    syncAudioUI();
    runLoadingBar();

    const safeInit = (fn) => {
        try { fn(); } catch (err) { console.warn("Init skipped:", err); }
    };

    safeInit(startJoinedGlitch);
    safeInit(startTabTitleLoop);
    safeInit(initCardTiltSpotlight);
    safeInit(initScrambleInteractions);
    safeInit(initAvatarEasterEgg);
    safeInit(initMetaAndJoinedEasterEggs);
    safeInit(updateDiscordRPC);
    safeInit(connectLanyardWebSocket);
    safeInit(() => {
        clearInterval(spotifyProgressInterval);
        spotifyProgressInterval = setInterval(updateSpotifyProgress, 500);
    });
    safeInit(loadMarlboroSupportServer);
    safeInit(updateUniqueViews);

    if (AUTO_GENERATE_OG_CARD) {
        safeInit(() => generateOgCardImage({ autoDownload: true }));
    }
}

if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", initAppOnce, { once: true });
} else {
    initAppOnce();
}

const phrases = [
    "Cheater.",
    "Developer.",
    "Fck All."
];
let phraseIndex = 0;
let charIndex = 0;
let isDeleting = false;
let typewriterStarted = false;
let activePhraseText = phrases[0];

function startTypewriter() {
    if (typewriterStarted) return;
    typewriterStarted = true;

    const target = document.getElementById("typewriter");
    if (!target) return;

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
            target.textContent = activePhraseText.substring(0, charIndex - 1);
            charIndex--;
        } else {
            target.textContent = activePhraseText.substring(0, charIndex + 1);
            charIndex++;
        }

        let speed = isDeleting ? 45 : 80;

        if (!isDeleting && charIndex === activePhraseText.length) {
            speed = 2000;
            isDeleting = true;
        } else if (isDeleting && charIndex === 0) {
            isDeleting = false;
            if (activePhraseText === phrases[phraseIndex]) {
                phraseIndex = (phraseIndex + 1) % phrases.length;
            }
            speed = 400;
        }

        setTimeout(tick, speed);
    }

    tick();
}

function copyUsername() {
    const username = document.getElementById("rpc-username")?.textContent || "6marlboro6";
    const discordCard = document.getElementById("discord-card");
    pulseElement(discordCard);

    discordSpamClicks++;
    clearTimeout(discordSpamResetTimer);
    discordSpamResetTimer = setTimeout(() => {
        discordSpamClicks = 0;
    }, 2500);

    navigator.clipboard.writeText(username).then(() => {
        if (discordSpamClicks === 1) {
            showToast(`Copied Discord username: ${username}`);
        } else if (discordSpamClicks <= 4) {
            showToast(`Bro, ${username} is already in your clipboard.`);
        } else {
            discordSpamClicks = 0;
            showToast("Clipboard speedrun complete.");
        }
    });
}

function showToast(message) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    setTimeout(() => {
        toast.classList.remove("show");
    }, 2400);
}

Se dovesse ancora restare fermo su `#loader-screen`, incolla la prima riga rossa della Console (`F12`) o la regola CSS del loader.
