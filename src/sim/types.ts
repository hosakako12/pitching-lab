export type V3 = [number, number, number];

export type PitchGripId =
  | 'fourSeam'
  | 'sinker'
  | 'slider'
  | 'sweeper'
  | 'curveball'
  | 'changeup'
  | 'splitter';

export interface PitchGripSpec {
  id: PitchGripId;
  nameJa: string;
  shortName: string;
  kPitchSpin: number;       // Spin multiplier relative to 4-seam
  veloRatio: number;        // Velocity multiplier relative to 4-seam
  defaultTiltDeg: number;   // Pitcher-view clock angle (0=12:00, 30=1:00, 90=3:00, 270=9:00)
  defaultGyroDeg: number;   // Gyro angle in degrees (0=100% eff, 90=pure gyro)
  seamAsym: number;         // Simplified SSW seam asymmetry (0..1)
  sswDirDeg: number;        // Pitcher-view clock direction of seam-shifted wake push
  forearmLoadMult: number;  // Game assumption: relative forearm fatigue load
  color: string;
  descriptionJa: string;
}

export interface PitcherPhysique {
  name: string;
  heightM: number;          // e.g. 1.84 m
  weightKg: number;         // Computed/tracked ~72-115 kg
  bodyFat: number;          // 0.08 - 0.30
  legStrength: number;      // 0..1 (下半身筋力)
  trunkPower: number;       // 0..1 (体幹回旋力)
  armCapacity: number;      // 0..1 (肩・腕の基礎出力)
  armForceBias: number;     // 0..1 (0=速度寄り, 0.5=最適バランス, 1=筋力偏重)
  muscleMass: number;       // 0..1 (全身筋肥大度; >0.65で可動域トレードオフ)
  flexibility: number;      // 0..1 (柔軟性・可動域ポテンシャル)
  fingerStrength: number;   // 0..1 (前腕・指の握力/弾き)
  spinTalent: number;       // 0..1 (生まれ持ったBauer Units素質)
  commandSkill: number;     // 0..1 (リリース再現性)
  armSlotDeg: number;       // 5 (submarine) .. 85 (overhand), 0=side, 90=straight over
  tissueAdaptation: number; // 0..1 (組織の適応・耐久性)
}

export type InjuryStage = 'healthy' | 'tightness' | 'velo_drop' | 'warning' | 'injured';

export interface FatigueState {
  shortFatigue: number;     // 0..1 (試合/セッション内の短期疲労)
  forearmFatigue: number;   // 0..1 (前腕疲労 → 回転数低下 & 肘耐性低下)
  dailyFatigue: number;     // 0..1 (日単位の中期疲労)
  tissueDamage: number;     // 0..1+ (週単位の組織ダメージ累積)
  pitchCountSession: number;
  injuryStage: InjuryStage;
}

export interface PitchDesign {
  gripId: PitchGripId;
  tiltDeg: number;          // 0..360 (pitcher view clock, 0 = 12:00)
  gyroDeg: number;          // -90..90 (positive = RHP bullet/slider gyro)
  targetX: number;          // Catcher view meters (+x = catcher right, zone: -0.216..+0.216)
  targetZ: number;          // Height meters (zone: 0.48..1.08)
  effort: number;           // 0.75..1.00
  gripQuality: number;      // 0..1 (seam/finger traction condition)
}

export interface TimingInput {
  /** Plant timing error in ms (0 = ideal, negative = early, positive = late) */
  dtPlantMs: number;
  /** Trunk rotation timing error in ms (negative = early opening -> arm drag & high miss) */
  dtTrunkMs: number;
  /** Release timing error in ms (negative = early -> high, positive = late -> low) */
  dtReleaseMs: number;
  /** Whether auto/instant throw was used */
  autoMode: boolean;
}

export interface KineticChainPoint {
  pct: number;              // 0..100% of delivery (~150ms)
  ms: number;               // 0..150ms
  pelvis: number;           // deg/s
  trunk: number;            // deg/s
  elbow: number;            // deg/s
  shoulder: number;         // deg/s
}

export interface CommandEllipse {
  /** Horizontal standard deviation at plate (meters) */
  sigmaX: number;
  /** Vertical standard deviation at plate (meters) */
  sigmaZ: number;
  /** Rotation angle of ellipse (radians, aligned to arm slot plane) */
  angleRad: number;
  /** Base angular sigma in degrees */
  sigmaAngleDeg: number;
}

export interface BiomechSummary {
  maxVeloKmh: number;
  expectedVeloKmh: number;
  expectedRpm: number;
  bauerUnits: number;
  effectiveRom: number;
  etaRom: number;
  armEffective: number;
  cesComposite: number;
  bottleneckPart: 'leg' | 'trunk' | 'arm' | 'mass';
  bottleneckLabelJa: string;
  extensionM: number;
  releasePos: V3;
  naturalTiltDeg: number;
  expectedElbowTorqueNm: number;
  elbowCapacityNm: number;
  commandEllipse: CommandEllipse;
  romPenalty: number;
  forceVelocityPenalty: number;
}

export interface ReleaseConditions {
  p0: V3;
  v0: V3;
  omega: V3;
  speedMs: number;
  speedKmh: number;
  rpm: number;
  bauerUnits: number;
  tiltDeg: number;
  gyroDeg: number;
  spinEfficiency: number;
  extensionM: number;
  etaSeq: number;
  elbowTorqueNm: number;
  seamAsym: number;
  sswDir: V3;
  Cs: number;
}

export interface TrajectoryPoint {
  t: number;
  p: V3;
  v: V3;
}

export interface PitchMetrics {
  speedKmh: number;
  speedMph: number;
  perceivedKmh: number;
  rpm: number;
  bauerUnits: number;
  tiltDeg: number;
  tiltClock: string;
  gyroDeg: number;
  spinEfficiencyPct: number;
  ivbCm: number;            // Induced Vertical Break (+ = rise/hop)
  hbCm: number;             // Horizontal Break (+ = arm-side run for RHP, pitcher view right)
  vaaDeg: number;           // Vertical Approach Angle at plate
  haaDeg: number;           // Horizontal Approach Angle at plate
  plateX: number;           // Catcher view X at y=Y_PLATE
  plateZ: number;           // Height Z at y=Y_PLATE
  flightTimeMs: number;
  extensionM: number;
  isStrike: boolean;
  missDistCm: number;
  missDxCm: number;         // Catcher view dx from target
  missDzCm: number;         // dz from target (+ = high)
}

export interface TunnelMetrics {
  dTunnelCm: number;        // Distance at decision point (y = 7.2m)
  dPlateCm: number;         // Distance at home plate (y = 0.4318m)
  dSameTimeCm: number;      // Distance at same elapsed time (time of decision point of ref pitch)
  timeDiffMs: number;       // Flight time difference at plate
  score: number;            // 0..100
  decisionPointA: V3;
  decisionPointB: V3;
}

export interface CauseDiagnosis {
  headlineJa: string;
  detailJa: string;
  severity: 'great' | 'info' | 'warn' | 'danger';
  factorTag: string;
}

export interface SimulatedPitch {
  id: string;
  seed: number;
  timestamp: number;
  gripId: PitchGripId;
  design: PitchDesign;
  timing: TimingInput;
  release: ReleaseConditions;
  trajectory: TrajectoryPoint[];
  noSpinTrajectory: TrajectoryPoint[];
  metrics: PitchMetrics;
  tunnel?: TunnelMetrics;
  kineticChain: KineticChainPoint[];
  diagnosis: CauseDiagnosis;
  fatigueDelta: {
    shortDelta: number;
    forearmDelta: number;
    damageDelta: number;
  };
}

export type BatterArchetypeId = 'power' | 'contact' | 'aggressive';

export interface BatterArchetype {
  id: BatterArchetypeId;
  nameJa: string;
  subtitleJa: string;
  skill: number;            // Affects whiff threshold & zone discipline
  power: number;            // Affects exit velocity / HR probability
  aggression: number;       // Base swing rate
  eyeDiscipline: number;    // Chase resistance outside zone
  hotZone: { x: number; z: number }; // Catcher view meters
}

export type AtBatOutcomeType =
  | 'called_strike'
  | 'ball'
  | 'swinging_strike'
  | 'foul'
  | 'groundout'
  | 'flyout'
  | 'single'
  | 'double'
  | 'homerun';

export interface BatterResult {
  swung: boolean;
  predictedX: number;
  predictedZ: number;
  predictedTimeMs: number;
  spatialErrorCm: number;
  timingErrorMs: number;
  whiffProbPct: number;
  outcome: AtBatOutcomeType;
  outcomeLabelJa: string;
  explanationJa: string;
  exitVeloKmh?: number;
  launchAngleDeg?: number;
}
