name: trivia-royale-design
description: >
  A live game-show trivia party game (Persian/RTL). The brand canvas is a deep
  violet-to-indigo night sky — confident, premium, "big stage" — punched through
  with hot-magenta and gold for excitement/celebration moments (correct answers,
  podium, confetti). Answer buttons use four bold, color-and-shape-coded tiles
  (a Kahoot-style convention) so players can tap fast without reading under time
  pressure. Feels like a TV game show, not a kids' app and not a spreadsheet quiz.

colors:
  canvas-deep: "#140B2E"      # page background (near-black violet)
  canvas-mid:  "#241552"      # panel/card background
  canvas-high: "#32206E"      # raised surface / hover
  stage-glow:  "#5B2BD6"      # primary brand accent (buttons, links, focus)
  magenta:     "#FF3D9A"      # energy accent — timers, host speech bubble, CTA
  gold:        "#FFC93C"      # celebration — correct flashes, podium, confetti
  success:     "#2BD576"      # correct-state green
  danger:      "#FF5A5F"      # wrong-state red / time's-up
  ink:         "#F5F1FF"      # primary text on dark
  ink-dim:     "#B6A9E0"      # secondary text on dark
  outline:     "rgba(255,255,255,.12)"

  # Answer-tile palette (shape + color both encode the choice — never color alone)
  tile-red:    { bg: "#FF5A5F", shape: "triangle" }
  tile-blue:   { bg: "#2E86FF", shape: "diamond"  }
  tile-gold:   { bg: "#FFC93C", shape: "circle"   }
  tile-green:  { bg: "#2BD576", shape: "square"   }

typography:
  display: { fontFamily: "Vazirmatn", fontSize: "48px", fontWeight: 800, lineHeight: 1.1 }
  heading: { fontFamily: "Vazirmatn", fontSize: "28px", fontWeight: 700, lineHeight: 1.25 }
  body:    { fontFamily: "Vazirmatn", fontSize: "17px", fontWeight: 400, lineHeight: 1.6 }
  caption: { fontFamily: "Vazirmatn", fontSize: "13px", fontWeight: 500, lineHeight: 1.4 }

spacing-unit: 8px
radius: 18px
radius-tile: 22px
shadow-stage: "0 24px 70px rgba(91,43,214,.35)"
shadow-tile: "0 10px 0 rgba(0,0,0,.25)"   # tiles get a "pressable" 3D bottom edge, not a blurry shadow

motion:
  idle: "mascot breathes/bobs and blinks continuously — the one animation that must never stop, it is the 'default attractive relevant animation' the product requires"
  intro: "mascot waves + speech bubble typewriter when a round's question appears"
  correct: "mascot double-bounce + thumbs-up + gold confetti burst + tile flashes gold-outline"
  wrong: "mascot slumps one shoulder + tilts, speech bubble shows a short consoling line"
  win: "mascot dances (alternating arm-raise loop) on the final podium screen"

brand-identity-note: >
  Deliberately NOT Typing Duel's red/blue fight-game palette and NOT Chess Duel's
  gold/walnut board palette — this is its own violet/magenta/gold "game show stage"
  identity so the three products read as a family of quality, not reskins of one theme.
