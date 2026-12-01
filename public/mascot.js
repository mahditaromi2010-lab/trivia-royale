/**
 * mascot.js — the host's on-screen presenter character ("بیپ").
 * A self-contained SVG + state machine. The idle breathing/blink loop runs
 * unconditionally from the moment it's mounted — this is the "attractive,
 * relevant default animation" the host needs with zero configuration.
 */

const MASCOT_SVG = `
<svg class="mascot-svg" viewBox="0 0 200 220" xmlns="http://www.w3.org/2000/svg">
  <ellipse class="m-aura" cx="100" cy="205" rx="54" ry="10"/>
  <g class="m-body-grp">
    <!-- antenna -->
    <line x1="100" y1="18" x2="100" y2="2" stroke="#FFC93C" stroke-width="4" stroke-linecap="round"/>
    <circle class="m-antenna-tip" cx="100" cy="0" r="7" fill="#FFC93C"/>

    <!-- back arm (static, far side) -->
    <path d="M62,110 C48,116 40,128 40,144 L52,148 C54,134 60,124 70,118 Z" fill="#4a2a9e"/>

    <!-- main head/body capsule -->
    <path d="M100,20
             C140,20 158,52 158,96
             C158,150 134,196 100,196
             C66,196 42,150 42,96
             C42,52 60,20 100,20 Z"
          fill="#6c3ce9"/>
    <path d="M100,20 C140,20 158,52 158,96 C158,118 152,138 142,154
             C150,122 146,70 118,40 C110,30 100,24 100,20 Z" fill="#7c4ef5" opacity=".55"/>

    <!-- face plate -->
    <ellipse cx="100" cy="100" rx="52" ry="46" fill="#1c0f44"/>

    <!-- eyes -->
    <g class="m-eyes">
      <ellipse cx="80" cy="96" rx="13" ry="16" fill="#F5F1FF"/>
      <ellipse cx="120" cy="96" rx="13" ry="16" fill="#F5F1FF"/>
      <circle cx="83" cy="99" r="6" fill="#140B2E"/>
      <circle cx="123" cy="99" r="6" fill="#140B2E"/>
      <circle cx="85.5" cy="96.5" r="2" fill="#fff"/>
      <circle cx="125.5" cy="96.5" r="2" fill="#fff"/>
    </g>
    <g class="m-eyelids">
      <rect x="66" y="80" width="28" height="0" fill="#1c0f44"/>
      <rect x="106" y="80" width="28" height="0" fill="#1c0f44"/>
    </g>

    <!-- mouth -->
    <path class="m-mouth" d="M82,130 Q100,142 118,130" stroke="#FFC93C" stroke-width="5" fill="none" stroke-linecap="round"/>

    <!-- cheeks -->
    <ellipse cx="68" cy="118" rx="8" ry="5" fill="#FF3D9A" opacity=".55"/>
    <ellipse cx="132" cy="118" rx="8" ry="5" fill="#FF3D9A" opacity=".55"/>

    <!-- front arm + mic -->
    <g class="m-arm-grp">
      <path d="M134,112 C150,116 160,128 160,146 L148,152 C146,136 138,126 128,120 Z" fill="#6c3ce9"/>
      <g class="m-mic-grp">
        <rect x="152" y="138" width="6" height="26" rx="3" fill="#B6A9E0"/>
        <circle class="m-mic-head" cx="155" cy="134" r="10" fill="#FFC93C"/>
      </g>
    </g>

    <!-- legs -->
    <ellipse cx="82" cy="192" rx="14" ry="9" fill="#4a2a9e"/>
    <ellipse cx="118" cy="192" rx="14" ry="9" fill="#4a2a9e"/>
  </g>
</svg>`;

function mountMascot(container) {
  container.innerHTML = MASCOT_SVG;
  return container.querySelector(".mascot-svg");
}

/** Briefly flash a transient state class, then return to idle. */
function pulseMascotState(root, state, duration = 1100) {
  if (!root) return;
  root.classList.remove("state-correct", "state-wrong", "state-intro");
  // force reflow so the same class can be re-triggered back-to-back
  void root.offsetWidth;
  root.classList.add(state);
  setTimeout(() => root.classList.remove(state), duration);
}

function setMascotDancing(root, on) {
  if (!root) return;
  root.classList.toggle("state-win", !!on);
}

window.Mascot = { mountMascot, pulseMascotState, setMascotDancing };
