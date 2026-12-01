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
  alert("اتاق بازی بسته شد (مجری خارج شد).");
  location.reload();
});
