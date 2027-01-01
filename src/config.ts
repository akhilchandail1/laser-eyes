/** Everything worth tuning. Distances are in frame heights, times in seconds. */
export const CONFIG = {
  // Eyelids: blink score plus how far the lid gap has shrunk from your own normal
  lidGapWeight: 0.6,
  lidOpen: 0.45, // combined score up to here is fully open...
  lidShut: 0.75, // ...and from here fully shut
  closedBelow: 0.3, // openness under this counts as closed
  openAbove: 0.5,

  // Focus: a glare, measured against your relaxed face
  browWeight: 3, // lowered brows
  narrowWeight: 1.8, // narrowed eyes
  turnAllowance: 0.35, // turning the head looks slightly like a glare
  restTurn: 0.35, // only learn the relaxed face within this angle
  focusOn: 0.42, // lower = easier to start
  focusOff: 0.22, // focus ends below this
  chargeTime: 2.5, // seconds of unbroken focus before firing; any blink starts it over
  blinkRise: 0.28, // a jump this big in the lid score is a blink, however hard you squint
  glareSettles: 0.25, // share of the build-up during which the glare itself is still forming
  releaseTime: 0.25, // a relaxed face for this long ends it
  lostWhileCharging: 0.35,
  lostWhileFiring: 1, // ride out the face vanishing mid-turn

  // Turned head, in radians: [starts, complete]
  farEyeHides: [0.35, 0.65],
  eyesFade: [0.45, 0.85], // aim shifts from the eyes to the head
  profile: [0.8, 0.86], // eyelids are barely readable here, so lean towards open

  // Gaze
  eyeYaw: 0.7, // radians at full eye deflection
  eyePitch: 0.7,
  levelPitch: -0.3, // the model scores a level gaze as slightly downward
  maxAngle: 1.15,
  reach: 1.3, // how far the beam lands per radian; linear so wide sweeps stay controllable

  // Objects
  objectScore: 0.3, // lower = finds more, with more mistakes
  objectScan: 0.2, // seconds between scans
  objectMemory: 1.2, // keep an object this long after it was last seen
  objectMaxArea: 0.35, // leave furniture that fills the view alone
  objectMinAim: 0.2, // looking at the camera targets nothing
  burnTime: 1.1, // seconds of laser before an object gives way
  coolTime: 1.5,
  shards: 110,
  spare: ['person', 'tie', 'bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe'],
};
