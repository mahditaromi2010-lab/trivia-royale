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
// mascot is the default and comes right back the moment it's off. Signaling
// rides the existing socket.io connection; this is a simple mesh (host opens
// one RTCPeerConnection per connected player), which fits a party-sized room
// and doesn't need a separate media server.
// ---------------------------------------------------------------------------
// A STUN-only config fails silently behind a lot of real-world networks
// (strict NATs, corporate/ISP firewalls, some VPN setups) — the two sides
// simply never find a direct path and no video/audio ever shows up, with no
// error anywhere. The free relay below is the fallback for exactly that case:
// if a direct (STUN) path can't be found, traffic is relayed through it
// instead over a port that looks like ordinary HTTPS, which gets through
// far more restrictive networks.
const RTC_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    {
      urls: [
        "turn:openrelay.metered.ca:80",
        "turn:openrelay.metered.ca:443",
        "turn:openrelay.metered.ca:443?transport=tcp",
      ],
      username: "openrelayproject",
      credential: "openrelayproject",
    },
  ],
};

let hostStream = null;                  // host-only: local camera+mic MediaStream
let hostCameraOn = false;               // host-only: toggle state
const hostPeerConns = {};               // host-only: playerSocketId -> RTCPeerConnection
let knownPlayerSocketIds = new Set();   // host-only: who we've already wired up

let playerPeerConn = null;              // player-only: single connection back to the host
let hostRemoteStream = null;            // player-only: stream received from the host

/** Swap every mascot slot currently on the page between the animated SVG and
 *  a live video feed. Cheap to apply to slots not on the active screen too —
 *  only the one on the visible screen is ever actually seen. */
function setPresenterVisual(stream, muted) {
  Object.keys(mascots).forEach((id) => {
    const svgRoot = mascots[id];
    const wrap = svgRoot.parentElement;
    let vid = wrap.querySelector("video.presenter-video");
    if (stream) {
      if (!vid) {
        vid = document.createElement("video");
        vid.className = "presenter-video" + (svgRoot.classList.contains("sm") ? " sm" : "");
        vid.autoplay = true;
        vid.playsInline = true;
        wrap.appendChild(vid);
      }
      vid.muted = muted;
      if (vid.srcObject !== stream) vid.srcObject = stream;
      vid.classList.remove("hidden");
      svgRoot.classList.add("hidden-by-video");
    } else {
      if (vid) vid.classList.add("hidden");
      svgRoot.classList.remove("hidden-by-video");
    }
  });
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

async function createHostPeerConnection(playerSocketId) {
  if (hostPeerConns[playerSocketId]) return; // already connected/connecting
  const pc = new RTCPeerConnection(RTC_CONFIG);
  hostPeerConns[playerSocketId] = pc;
  if (hostStream) hostStream.getTracks().forEach((track) => pc.addTrack(track, hostStream));
  pc.onicecandidate = (e) => {
    if (e.candidate) socket.emit("rtc_ice", { toSocketId: playerSocketId, candidate: e.candidate });
  };
  // A direct connection can fail quietly on a restrictive network (strict
  // NAT/firewall, some VPNs) even with the TURN relay configured above — the
  // host should find out instead of just wondering why nothing shows up.
  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "disconnected") {
      setCameraStatus("اتصال تصویر/صدا با یکی از بازیکن‌ها برقرار نشد (احتمالاً فیلترینگ یا VPN مانع شده) — اون بازیکن همون مجری انیمیشنی رو می‌بینه.", true);
    }
  };
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit("rtc_offer", { toSocketId: playerSocketId, sdp: offer });
  } catch (e) {
    closeHostPeerConnection(playerSocketId);
  }
}

function closeHostPeerConnection(playerSocketId) {
  const pc = hostPeerConns[playerSocketId];
  if (pc) {
    pc.close();
    delete hostPeerConns[playerSocketId];
  }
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
  setPresenterVisual(hostStream, true); // muted locally — it's the host's own mic
  socket.emit("host_camera_state", { on: true });
  for (const sid of knownPlayerSocketIds) createHostPeerConnection(sid);
}

function turnHostCameraOff() {
  hostCameraOn = false;
  setCameraButtonsOn(false);
  setCameraStatus("");
  if (hostStream) {
    hostStream.getTracks().forEach((t) => t.stop());
    hostStream = null;
  }
  Object.keys(hostPeerConns).forEach(closeHostPeerConnection);
  setPresenterVisual(null, false);
  socket.emit("host_camera_state", { on: false });
}

document.getElementById("btn-camera-toggle").addEventListener("click", () => {
  if (hostCameraOn) turnHostCameraOff(); else turnHostCameraOn();
});
document.getElementById("btn-camera-toggle-2").addEventListener("click", () => {
  if (hostCameraOn) turnHostCameraOff(); else turnHostCameraOn();
});

socket.on("rtc_peer_left", ({ socketId }) => {
  closeHostPeerConnection(socketId);
  knownPlayerSocketIds.delete(socketId);
});

// Host side: a player answered our offer.
socket.on("rtc_answer", ({ fromSocketId, sdp }) => {
  const pc = hostPeerConns[fromSocketId];
  if (pc) pc.setRemoteDescription(new RTCSessionDescription(sdp)).catch(() => {});
});

// Both sides: ICE candidates, routed by role (host keeps one connection per
// player keyed by socketId; a player keeps exactly one connection, to the host).
socket.on("rtc_ice", ({ fromSocketId, candidate }) => {
  if (!candidate) return;
  const pc = myRole === "host" ? hostPeerConns[fromSocketId] : playerPeerConn;
  if (pc) pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
});

// Player side: the host is calling — build our end of the connection.
socket.on("rtc_offer", async ({ fromSocketId, sdp }) => {
  if (myRole !== "player") return;
  if (playerPeerConn) { playerPeerConn.close(); playerPeerConn = null; }
  const pc = new RTCPeerConnection(RTC_CONFIG);
  playerPeerConn = pc;
  pc.onicecandidate = (e) => {
    if (e.candidate) socket.emit("rtc_ice", { toSocketId: fromSocketId, candidate: e.candidate });
  };
  pc.ontrack = (e) => {
    hostRemoteStream = e.streams[0];
    setPresenterVisual(hostRemoteStream, false);
  };
  // If this connection never actually comes up (same restrictive-network
  // case as the host side), fall back to the mascot instead of sitting on a
  // video element that will never receive anything.
  pc.oniceconnectionstatechange = () => {
    if ((pc.iceConnectionState === "failed" || pc.iceConnectionState === "disconnected") && hostRemoteStream === null) {
      setPresenterVisual(null, false);
    }
  };
  try {
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit("rtc_answer", { toSocketId: fromSocketId, sdp: answer });
  } catch (e) { /* on failure the player just keeps the animated mascot */ }
});

// Player side: the host flipped its camera off — drop back to the mascot
// right away. When it flips on, we just wait for rtc_offer -> ontrack so the
// video never shows a blank frame.
socket.on("host_camera_state", ({ on }) => {
  if (myRole !== "player" || on) return;
  if (playerPeerConn) { playerPeerConn.close(); playerPeerConn = null; }
  hostRemoteStream = null;
  setPresenterVisual(null, false);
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
