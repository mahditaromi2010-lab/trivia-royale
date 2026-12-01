/**
 * app.js — client logic for both roles (host + player), one shared bundle.
 */
const socket = io();

const TILE_STYLES = [
  { cls: "tile-red", shape: "▲" },
  { cls: "tile-blue", shape: "◆" },
  { cls: "tile-gold", shape: "●" },
  { cls: "tile-green", shape: "■" },
];

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------
const screenIds = [
  "role", "player-join", "player-lobby", "player-question", "player-result", "player-podium",
  "host-lobby", "host-game", "host-podium",
];
function showScreen(name) {
  for (const id of screenIds) {
    const el = document.getElementById("screen-" + id);
    if (el) el.classList.toggle("active", id === name);
  }
}

// Mount the mascot in every container that wants one; keep refs by id.
const mascots = {};
document.querySelectorAll('[id^="mascot-"]').forEach((el) => {
  const root = window.Mascot.mountMascot(el);
  if (el.id.includes("player")) root.classList.add("sm");
  mascots[el.id] = root;
});

function speak(text) {
  try {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "fa-IR";
    u.rate = 1;
    window.speechSynthesis.speak(u);
  } catch (e) { /* speech synthesis is a nice-to-have, never block the game on it */ }
}

function spawnConfetti(count = 60) {
  const colors = ["#FF3D9A", "#FFC93C", "#2BD576", "#2E86FF", "#7c4ef5"];
  for (let i = 0; i < count; i++) {
    const el = document.createElement("div");
    el.className = "confetti-piece";
    el.style.left = Math.random() * 100 + "vw";
    el.style.background = colors[Math.floor(Math.random() * colors.length)];
    el.style.animationDuration = 2.2 + Math.random() * 1.6 + "s";
    el.style.opacity = String(0.7 + Math.random() * 0.3);
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }
}

// ---------------------------------------------------------------------------
// Live host presenter (optional camera + mic) — stands in for the animated
// mascot wherever a mascot is shown, the moment the host turns it on; the
// mascot is the default and comes right back the moment it's off.
//
// This does NOT use peer-to-peer WebRTC. A direct peer connection (even with
// a TURN relay fallback) can still be blocked outright on some networks/VPNs
// with zero visible error — exactly the failure this game's players kept
// hitting. Since the rest of the game already works reliably for everyone
// over this same Socket.io connection, the presenter feed rides that same
// proven path instead: the host grabs periodic JPEG frames from its own
// camera and small raw-audio chunks from its own mic, and the server just
// forwards both to the room. Lower quality than true WebRTC, but it works
// wherever the game itself works.
// ---------------------------------------------------------------------------
const PRESENTER_FRAME_MS = 180;     // ~5.5 fps — plenty for a talking-head feed
const PRESENTER_FRAME_SIZE = 240;   // square capture, CSS crops it into the circle
const PRESENTER_AUDIO_RATE = 12000; // downsampled target rate — fine for voice, low bandwidth

let hostStream = null;        // host-only: local camera+mic MediaStream
let hostCameraOn = false;     // host-only: toggle state
let hostPreviewVideo = null;  // host-only: hidden <video> playing hostStream, used as the canvas source
let hostCanvas = null;        // host-only: offscreen canvas frames are grabbed from
let frameTimer = null;        // host-only: setInterval handle for frame capture
let audioCtx = null;          // host-only (capture) AND player-only (playback) — never both at once in one tab
let audioProcessor = null;    // host-only: ScriptProcessorNode capturing mic samples
let audioMuteGain = null;     // host-only: silent sink so the processor actually fires

let playerNextAudioTime = 0;  // player-only: scheduling cursor for seamless chunk playback

/** Swap every mascot slot currently on the page between the animated SVG and
 *  the live presenter image. Cheap to apply to slots not on the active
 *  screen too — only the one on the visible screen is ever actually seen. */
function setPresenterVisual(showLive) {
  Object.keys(mascots).forEach((id) => {
    const svgRoot = mascots[id];
    const wrap = svgRoot.parentElement;
    let img = wrap.querySelector("img.presenter-video");
    if (showLive) {
      if (!img) {
        img = document.createElement("img");
        img.className = "presenter-video" + (svgRoot.classList.contains("sm") ? " sm" : "");
        wrap.appendChild(img);
      }
      img.classList.remove("hidden");
      svgRoot.classList.add("hidden-by-video");
    } else {
      if (img) img.classList.add("hidden");
      svgRoot.classList.remove("hidden-by-video");
    }
  });
}

function setPresenterFrame(dataUrl) {
  document.querySelectorAll("img.presenter-video").forEach((img) => { img.src = dataUrl; });
}

function setCameraStatus(text, isErr) {
  const el = document.getElementById("camera-status-text");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("hidden", !text);
  el.classList.toggle("err", !!isErr);
}

function setCameraButtonsOn(on) {
  const b1 = document.getElementById("btn-camera-toggle");
  const b2 = document.getElementById("btn-camera-toggle-2");
  if (b1) { b1.classList.toggle("on", on); b1.textContent = on ? "🎥 خاموش کردن دوربین و میکروفون" : "🎥 روشن کردن دوربین و میکروفون"; }
  if (b2) { b2.classList.toggle("on", on); b2.textContent = on ? "🎥 خاموش کردن دوربین" : "🎥 دوربین و میکروفون"; }
}

async function turnHostCameraOn() {
  try {
    hostStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  } catch (e) {
    setCameraStatus("اجازه‌ی دسترسی به دوربین/میکروفون داده نشد — مجری انیمیشنی باقی می‌مونه.", true);
    return;
  }
  hostCameraOn = true;
  setCameraButtonsOn(true);
  setCameraStatus("");
  setPresenterVisual(true); // the host sees its own local preview too, for confidence it's live
  socket.emit("host_camera_state", { on: true });

  // Video: play the stream into a hidden <video>, then repeatedly grab a
  // JPEG frame from it onto a canvas and broadcast that.
  hostPreviewVideo = document.createElement("video");
  hostPreviewVideo.srcObject = hostStream;
  hostPreviewVideo.muted = true;
  hostPreviewVideo.playsInline = true;
  hostPreviewVideo.play().catch(() => {});
  hostCanvas = document.createElement("canvas");
  hostCanvas.width = PRESENTER_FRAME_SIZE;
  hostCanvas.height = PRESENTER_FRAME_SIZE;
  const ctx2d = hostCanvas.getContext("2d");
  frameTimer = setInterval(() => {
    if (hostPreviewVideo.readyState < 2) return; // no frame data yet
    const vw = hostPreviewVideo.videoWidth, vh = hostPreviewVideo.videoHeight;
    if (!vw || !vh) return;
    // center-crop to a square so it fills the circular slot without distortion
    const side = Math.min(vw, vh);
    ctx2d.drawImage(hostPreviewVideo, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, PRESENTER_FRAME_SIZE, PRESENTER_FRAME_SIZE);
    const dataUrl = hostCanvas.toDataURL("image/jpeg", 0.5);
    setPresenterFrame(dataUrl); // update our own local preview too
    socket.emit("presenter_frame", dataUrl);
  }, PRESENTER_FRAME_MS);

  // Audio: tap the mic track with a ScriptProcessorNode, downsample by
  // simple decimation, and broadcast small Int16 PCM chunks. (ScriptProcessor
  // is deprecated but universally supported; it must be connected to a
  // destination to actually fire, hence the zero-gain sink below so the host
  // never hears their own mic looped back.)
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(hostStream);
    audioProcessor = audioCtx.createScriptProcessor(2048, 1, 1);
    const decimation = Math.max(1, Math.round(audioCtx.sampleRate / PRESENTER_AUDIO_RATE));
    audioProcessor.onaudioprocess = (e) => {
      if (!hostCameraOn) return;
      const input = e.inputBuffer.getChannelData(0);
      const outLen = Math.floor(input.length / decimation);
      const out = new Int16Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const s = Math.max(-1, Math.min(1, input[i * decimation]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      socket.emit("presenter_audio", { rate: Math.round(audioCtx.sampleRate / decimation), pcm: out.buffer });
    };
    audioMuteGain = audioCtx.createGain();
    audioMuteGain.gain.value = 0;
    source.connect(audioProcessor);
    audioProcessor.connect(audioMuteGain);
    audioMuteGain.connect(audioCtx.destination);
  } catch (e) { /* audio capture is a bonus; video alone still gets the presenter across */ }
}

function turnHostCameraOff() {
  hostCameraOn = false;
  setCameraButtonsOn(false);
  setCameraStatus("");
  if (hostStream) { hostStream.getTracks().forEach((t) => t.stop()); hostStream = null; }
  if (frameTimer) { clearInterval(frameTimer); frameTimer = null; }
  if (hostPreviewVideo) { hostPreviewVideo.pause(); hostPreviewVideo.srcObject = null; hostPreviewVideo = null; }
  hostCanvas = null;
  if (audioProcessor) { audioProcessor.disconnect(); audioProcessor = null; }
  if (audioMuteGain) { audioMuteGain.disconnect(); audioMuteGain = null; }
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  setPresenterVisual(false);
  socket.emit("host_camera_state", { on: false });
}

document.getElementById("btn-camera-toggle").addEventListener("click", () => {
  if (hostCameraOn) turnHostCameraOff(); else turnHostCameraOn();
});
document.getElementById("btn-camera-toggle-2").addEventListener("click", () => {
  if (hostCameraOn) turnHostCameraOff(); else turnHostCameraOn();
});

// Player side: a fresh frame from the host — just paint it in.
socket.on("presenter_frame", (dataUrl) => {
  if (myRole !== "player") return;
  setPresenterVisual(true);
  setPresenterFrame(dataUrl);
});

// Player side: a chunk of the host's mic audio — schedule it to play right
// after whatever's already queued, so chunks don't overlap or gap audibly.
socket.on("presenter_audio", ({ rate, pcm }) => {
  if (myRole !== "player") return;
  try {
    if (!audioCtx) { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); playerNextAudioTime = 0; }
    const int16 = new Int16Array(pcm);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 0x8000;
    const buffer = audioCtx.createBuffer(1, float32.length, rate);
    buffer.copyToChannel(float32, 0);
    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(audioCtx.destination);
    const now = audioCtx.currentTime;
    if (playerNextAudioTime < now + 0.05) playerNextAudioTime = now + 0.12; // small jitter buffer
    src.start(playerNextAudioTime);
    playerNextAudioTime += buffer.duration;
  } catch (e) { /* a dropped audio chunk just means a brief gap, not a crash */ }
});

// Player side: the host flipped its camera off — drop back to the mascot.
socket.on("host_camera_state", ({ on }) => {
  if (myRole !== "player" || on) return;
  setPresenterVisual(false);
  playerNextAudioTime = 0;
});

// ---------------------------------------------------------------------------
// Role select
// ---------------------------------------------------------------------------
let myRole = null; // "host" | "player"
let roomCode = null;
let myNickname = null;
let latestCategories = [];
let selectedCategoryIds = new Set();
let currentQuestionData = null; // last question_start payload (host + player)

document.getElementById("card-host").addEventListener("click", () => {
  socket.emit("host_create_room", {}, (res) => {
    if (!res || !res.ok) return;
    myRole = "host";
    roomCode = res.code;
    latestCategories = res.categories;
    document.getElementById("host-room-code").textContent = res.code;
    renderCategoryGrid();
    document.getElementById("host-player-list").innerHTML = "";
    showScreen("host-lobby");
  });
});
document.getElementById("card-player").addEventListener("click", () => showScreen("player-join"));
document.getElementById("btn-back-1").addEventListener("click", () => showScreen("role"));

function renderCategoryGrid() {
  const grid = document.getElementById("host-cat-grid");
  grid.innerHTML = "";
  for (const cat of latestCategories) {
    const chip = document.createElement("div");
    chip.className = "cat-chip active";
    chip.dataset.id = cat.id;
    selectedCategoryIds.add(cat.id);
    chip.innerHTML = `<span class="emo">${cat.emoji}</span>${cat.label}`;
    chip.addEventListener("click", () => {
      chip.classList.toggle("active");
      if (chip.classList.contains("active")) selectedCategoryIds.add(cat.id);
      else selectedCategoryIds.delete(cat.id);
    });
    grid.appendChild(chip);
  }
}

// ---------------------------------------------------------------------------
// Host: lobby -> start
// ---------------------------------------------------------------------------
socket.on("player_joined", ({ players }) => {
  const row = document.getElementById("host-player-list");
  row.innerHTML = "";
  for (const p of players) {
    const chip = document.createElement("span");
    chip.className = "player-chip";
    chip.textContent = p.nickname;
    row.appendChild(chip);
  }
  // If the camera/mic is already on, any brand-new player needs its own
  // WebRTC offer; see the "Live host presenter" section below.
  const nowIds = new Set(players.map((p) => p.socketId).filter(Boolean));
  for (const sid of nowIds) {
    if (!knownPlayerSocketIds.has(sid) && hostCameraOn) createHostPeerConnection(sid);
  }
  knownPlayerSocketIds = nowIds;
});

document.getElementById("btn-start-game").addEventListener("click", () => {
  document.getElementById("host-error").textContent = "";
  socket.emit("host_start_game", {
    categoryIds: [...selectedCategoryIds],
    questionsPerCategory: document.getElementById("host-qpc").value,
    timeLimit: document.getElementById("host-time").value,
  });
});
socket.on("host_error", ({ error }) => {
  document.getElementById("host-error").textContent = error;
});

socket.on("game_starting", () => {
  showScreen("host-game");
  document.getElementById("host-question-view").classList.add("hidden");
  document.getElementById("host-result-view").classList.add("hidden");
  const bubble = document.getElementById("host-speech");
  bubble.textContent = "آماده‌اید؟ بازی شروع می‌شه! 🎉";
  bubble.classList.remove("hidden");
  window.Mascot.pulseMascotState(mascots["mascot-host-game"], "state-intro", 1400);
  speak("آماده باشید، بازی شروع می‌شود!");
});

// ---------------------------------------------------------------------------
// Question lifecycle (shared rendering helpers)
// ---------------------------------------------------------------------------
let timerInterval = null;
function startTimerBar(fillEl, textEl, timeLimitMs) {
  clearInterval(timerInterval);
  const startedAt = Date.now();
  function tick() {
    const elapsed = Date.now() - startedAt;
    const frac = Math.max(0, 1 - elapsed / timeLimitMs);
    fillEl.style.width = frac * 100 + "%";
    textEl.textContent = Math.ceil((timeLimitMs - elapsed) / 1000);
    if (frac <= 0) clearInterval(timerInterval);
  }
  tick();
  timerInterval = setInterval(tick, 100);
}

socket.on("question_start", (data) => {
  currentQuestionData = data;
  if (myRole === "host") renderHostQuestion(data);
  else renderPlayerQuestion(data);
});

function catLabel(catId) {
  const c = latestCategories.find((x) => x.id === catId);
  return c ? `${c.emoji} ${c.label}` : catId;
}

function renderHostQuestion(data) {
  document.getElementById("host-speech").classList.add("hidden");
  document.getElementById("host-result-view").classList.add("hidden");
  const view = document.getElementById("host-question-view");
  view.classList.remove("hidden");
  document.getElementById("hq-progress").textContent = `سؤال ${data.index + 1} از ${data.total}`;
  document.getElementById("hq-cat").textContent = catLabel(data.category);
  document.getElementById("hq-text").textContent = data.q;
  document.getElementById("hq-answer-progress").textContent = "0 نفر پاسخ دادند";

  const tiles = document.getElementById("hq-tiles");
  tiles.innerHTML = "";
  data.options.forEach((opt, i) => {
    const t = document.createElement("div");
    t.className = "tile " + TILE_STYLES[i].cls;
    t.innerHTML = `<span class="shape">${TILE_STYLES[i].shape}</span><span>${opt}</span>`;
    tiles.appendChild(t);
  });

  window.Mascot.pulseMascotState(mascots["mascot-host-game"], "state-intro", 900);
  speak(data.q);
  startTimerBar(document.getElementById("hq-timer-fill"), document.getElementById("hq-timer"), data.timeLimit);
}

socket.on("answer_received", ({ answeredCount, totalPlayers }) => {
  const el = document.getElementById("hq-answer-progress");
  if (el) el.textContent = `${answeredCount} از ${totalPlayers} نفر پاسخ دادند`;
});

function renderPlayerQuestion(data) {
  showScreen("player-question");
  document.getElementById("pq-cat").textContent = catLabel(data.category);
  document.getElementById("pq-text").textContent = data.q;
  document.getElementById("pq-waiting").classList.add("hidden");
  const tiles = document.getElementById("pq-tiles");
  tiles.innerHTML = "";
  data.options.forEach((opt, i) => {
    const t = document.createElement("button");
    t.className = "tile player-tile " + TILE_STYLES[i].cls;
    t.innerHTML = `<span class="shape">${TILE_STYLES[i].shape}</span><span>${opt}</span>`;
    t.addEventListener("click", () => {
      [...tiles.children].forEach((c) => (c.disabled = true));
      t.style.outline = "4px solid #fff";
      socket.emit("player_answer", { optionIndex: i });
      document.getElementById("pq-waiting").classList.remove("hidden");
    });
    tiles.appendChild(t);
  });
  startTimerBar(document.getElementById("pq-timer-fill"), document.getElementById("pq-timer"), data.timeLimit);
}

// ---------------------------------------------------------------------------
// Question result
// ---------------------------------------------------------------------------
socket.on("question_result", (data) => {
  clearInterval(timerInterval);
  if (myRole === "host") renderHostResult(data);
  else renderPlayerResult(data);
});

function renderHostResult(data) {
  document.getElementById("host-question-view").classList.add("hidden");
  const view = document.getElementById("host-result-view");
  view.classList.remove("hidden");
  const correctOpt = currentQuestionData.options[data.correctIndex];
  document.getElementById("hr-correct-text").textContent = `${TILE_STYLES[data.correctIndex].shape} ${correctOpt}`;

  const lb = document.getElementById("hr-leaderboard");
  lb.innerHTML = "";
  data.leaderboard.forEach((p, i) => {
    const li = document.createElement("li");
    if (i === 0) li.className = "rank-1";
    li.innerHTML = `<span><span class="rank">${i + 1}</span>${p.nickname}</span><span class="pts">${p.score}</span>`;
    lb.appendChild(li);
  });

  const correctCount = data.perPlayer.filter((p) => p.correct).length;
  const mostCorrect = data.perPlayer.length > 0 && correctCount >= data.perPlayer.length / 2;
  window.Mascot.pulseMascotState(mascots["mascot-host-game"], mostCorrect ? "state-correct" : "state-wrong", 1200);
  if (mostCorrect) spawnConfetti(36);

  document.getElementById("btn-next-question").textContent = data.isLastQuestion ? "دیدن نتیجه‌ی نهایی 🏆" : "سؤال بعدی ⏭️";
}

function renderPlayerResult(data) {
  const mine = data.perPlayer.find((p) => p.nickname === myNickname);
  showScreen("player-result");
  const card = document.getElementById("pr-card");
  const correct = mine ? mine.correct : false;
  card.className = "panel glass player-result-card " + (correct ? "correct" : "wrong");
  document.getElementById("pr-title").textContent = correct ? "آفرین! درست بود ✅" : "اشتباه بود ❌";
  document.getElementById("pr-gained").textContent = mine ? `+${mine.gained}` : "+0";
  const correctTextEl = document.getElementById("pr-correct-text");
  if (!correct && currentQuestionData) {
    const correctOpt = currentQuestionData.options[data.correctIndex];
    correctTextEl.innerHTML = `پاسخ درست: ${TILE_STYLES[data.correctIndex].shape} <b>${correctOpt}</b>`;
    correctTextEl.classList.remove("hidden");
  } else {
    correctTextEl.textContent = "";
    correctTextEl.classList.add("hidden");
  }
  const rank = data.leaderboard.findIndex((p) => p.nickname === myNickname) + 1;
  document.getElementById("pr-rank").textContent = rank ? `رتبه‌ی فعلی تو: ${rank} از ${data.leaderboard.length}` : "";
  window.Mascot.pulseMascotState(mascots["mascot-player-result"], correct ? "state-correct" : "state-wrong", 1200);
  if (correct) spawnConfetti(24);
}

document.getElementById("btn-next-question").addEventListener("click", () => {
  socket.emit("host_next_question");
});

// ---------------------------------------------------------------------------
// Game over / podium
// ---------------------------------------------------------------------------
socket.on("game_over", ({ leaderboard }) => {
  if (myRole === "host") {
    showScreen("host-podium");
    renderPodiumBars(leaderboard, "host-podium-wrap");
    renderLeaderboardList(leaderboard, "host-final-leaderboard");
    window.Mascot.setMascotDancing(mascots["mascot-host-podium"], true);
  } else {
    showScreen("player-podium");
    const rank = leaderboard.findIndex((p) => p.nickname === myNickname) + 1;
    document.getElementById("pp-myrank").textContent = rank ? `رتبه‌ی تو: ${rank} از ${leaderboard.length}` : "";
    renderLeaderboardList(leaderboard, "pp-leaderboard");
    window.Mascot.setMascotDancing(mascots["mascot-player-podium"], true);
    if (rank <= 3) spawnConfetti(80);
  }
});

function renderLeaderboardList(leaderboard, elId) {
  const lb = document.getElementById(elId);
  lb.innerHTML = "";
  leaderboard.forEach((p, i) => {
    const li = document.createElement("li");
    if (i === 0) li.className = "rank-1";
    li.innerHTML = `<span><span class="rank">${i + 1}</span>${p.nickname}</span><span class="pts">${p.score}</span>`;
    lb.appendChild(li);
  });
}

function renderPodiumBars(leaderboard, elId) {
  const wrap = document.getElementById(elId);
  wrap.innerHTML = "";
  const order = [1, 0, 2]; // 2nd, 1st, 3rd — classic podium layout
  order.forEach((idx) => {
    const p = leaderboard[idx];
    const slot = document.createElement("div");
    slot.className = "podium-slot p" + (idx + 1);
    slot.innerHTML = `
      <div class="podium-name">${p ? p.nickname : "—"}</div>
      <div class="podium-bar">${idx === 0 ? "🥇" : idx === 1 ? "🥈" : "🥉"}</div>
      <div class="podium-score">${p ? p.score : ""}</div>`;
    wrap.appendChild(slot);
  });
}

document.getElementById("btn-host-restart").addEventListener("click", () => location.reload());
document.getElementById("btn-player-restart").addEventListener("click", () => location.reload());

// ---------------------------------------------------------------------------
// Player: join flow
// ---------------------------------------------------------------------------
document.getElementById("btn-join").addEventListener("click", () => {
  const code = document.getElementById("join-code").value.trim().toUpperCase();
  const nickname = document.getElementById("join-nick").value.trim();
  socket.emit("player_join", { code, nickname }, (res) => {
    if (!res || !res.ok) {
      document.getElementById("join-error").textContent = (res && res.error) || "خطا در ورود.";
      return;
    }
    myRole = "player";
    roomCode = res.code;
    myNickname = nickname;
    document.getElementById("pl-nick").textContent = nickname;
    document.getElementById("pl-code-echo").textContent = res.code;
    showScreen("player-lobby");
  });
});

socket.on("room_closed", () => {
  if (hostStream) hostStream.getTracks().forEach((t) => t.stop());
  Object.values(hostPeerConns).forEach((pc) => pc.close());
  if (playerPeerConn) playerPeerConn.close();
  alert("اتاق بازی بسته شد (مجری خارج شد).");
  location.reload();
});
