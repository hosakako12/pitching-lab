import type {
  BatterArchetype,
  BatterArchetypeId,
  FatigueState,
  PitchGripId,
  PitchGripSpec,
  PitcherPhysique,
} from './types';

export const PITCH_GRIPS: Record<PitchGripId, PitchGripSpec> = {
  fourSeam: {
    id: 'fourSeam',
    nameJa: '4シーム',
    shortName: '4SFB',
    kPitchSpin: 1.0,
    veloRatio: 1.0,
    defaultTiltDeg: 28, // ~12:56 (natural RHP 3/4)
    defaultGyroDeg: 18, // ~95% spin efficiency
    seamAsym: 0.05,
    sswDirDeg: 30,
    forearmLoadMult: 1.0,
    color: '#ef4444',
    descriptionJa: '高効率バックスピンで重力に抗う直球。高IVB＋フラットVAAで空振りを奪う。',
  },
  sinker: {
    id: 'sinker',
    nameJa: 'シンカー / 2シーム',
    shortName: 'SI',
    kPitchSpin: 0.94,
    veloRatio: 0.985,
    defaultTiltDeg: 67.5, // 2:15
    defaultGyroDeg: 28,   // ~88% efficiency
    seamAsym: 0.50,
    sswDirDeg: 112,       // Late arm-side + slight sink SSW push
    forearmLoadMult: 1.05,
    color: '#f97316',
    descriptionJa: '強いシームシフトウェイク(SSW)で腕側に沈みながら食い込む。ゴロ量産型。',
  },
  slider: {
    id: 'slider',
    nameJa: 'ジャイロスライダー',
    shortName: 'SL',
    kPitchSpin: 1.12,
    veloRatio: 0.915,
    defaultTiltDeg: 285, // 9:30
    defaultGyroDeg: 75,  // ~25% spin efficiency (bullet spin)
    seamAsym: 0.0,
    sswDirDeg: 270,
    forearmLoadMult: 1.35,
    color: '#eab308',
    descriptionJa: '高ジャイロ角でマグヌス変化を抑え、直球と同じトンネルから鋭く小さく落ちる。',
  },
  sweeper: {
    id: 'sweeper',
    nameJa: 'スイーパー',
    shortName: 'SW',
    kPitchSpin: 1.18,
    veloRatio: 0.875,
    defaultTiltDeg: 272, // 9:04
    defaultGyroDeg: 52,  // ~62% efficiency
    seamAsym: 0.60,
    sswDirDeg: 270,      // Glove-side SSW push
    forearmLoadMult: 1.48,
    color: '#06b6d4',
    descriptionJa: '純横回転＋SSWで打者から逃げる大きな横変化（-40cm超）を生む現代型スライダー。',
  },
  curveball: {
    id: 'curveball',
    nameJa: 'カーブ',
    shortName: 'CB',
    kPitchSpin: 1.25,
    veloRatio: 0.84,
    defaultTiltDeg: 210, // 7:00
    defaultGyroDeg: 45,  // ~70% efficiency
    seamAsym: 0.04,
    sswDirDeg: 205,
    forearmLoadMult: 1.25,
    color: '#3b82f6',
    descriptionJa: 'トップスピン成分で急降下。直球との球速差・縦落差で打者のタイミングを破壊。',
  },
  changeup: {
    id: 'changeup',
    nameJa: 'チェンジアップ',
    shortName: 'CH',
    kPitchSpin: 0.77,
    veloRatio: 0.88,
    defaultTiltDeg: 78,  // 2:36
    defaultGyroDeg: 32,  // ~85% efficiency
    seamAsym: 0.50,
    sswDirDeg: 120,      // Arm-side fade + drop
    forearmLoadMult: 0.85,
    color: '#22c55e',
    descriptionJa: '低回転＋SSWで直球と同じ腕の振りから大きく減速し、腕側へ沈む。',
  },
  splitter: {
    id: 'splitter',
    nameJa: 'スプリット',
    shortName: 'FS',
    kPitchSpin: 0.58,
    veloRatio: 0.905,
    defaultTiltDeg: 55,  // 1:50
    defaultGyroDeg: 40,
    seamAsym: 0.35,
    sswDirDeg: 170,      // Downward wake drop
    forearmLoadMult: 1.30,
    color: '#a855f7',
    descriptionJa: '極端な低回転で揚力を殺し、重力＋下向きSSWでホーム手前からストンと落ちる。',
  },
};

export const PITCH_GRIP_LIST: PitchGripSpec[] = [
  PITCH_GRIPS.fourSeam,
  PITCH_GRIPS.sinker,
  PITCH_GRIPS.slider,
  PITCH_GRIPS.sweeper,
  PITCH_GRIPS.curveball,
  PITCH_GRIPS.changeup,
  PITCH_GRIPS.splitter,
];

export interface PitcherPreset {
  id: string;
  labelJa: string;
  tagJa: string;
  descriptionJa: string;
  physique: PitcherPhysique;
}

export const PITCHER_PRESETS: PitcherPreset[] = [
  {
    id: 'balanced_pro',
    labelJa: 'バランス型プロ先発',
    tagJa: '標準ベース',
    descriptionJa: '下半身・体幹・可動域の均衡が取れた現代型オーソドックス右腕（最速153km/h前後）。',
    physique: {
      name: '翔太（バランス型）',
      heightM: 1.85,
      weightKg: 89,
      bodyFat: 0.14,
      legStrength: 0.76,
      trunkPower: 0.75,
      armCapacity: 0.76,
      armForceBias: 0.50,
      muscleMass: 0.64,
      flexibility: 0.78,
      fingerStrength: 0.72,
      spinTalent: 0.55,
      commandSkill: 0.72,
      armSlotDeg: 52,
      tissueAdaptation: 0.70,
    },
  },
  {
    id: 'power_flamethrower',
    labelJa: '剛速球パワー右腕',
    tagJa: '160km/h級・高負荷',
    descriptionJa: '強靭な下半身と高筋量で圧倒的球速を生むが、肘トルクが大きく制球と可動域管理が鍵。',
    physique: {
      name: '剛（剛速球パワー型）',
      heightM: 1.92,
      weightKg: 102,
      bodyFat: 0.15,
      legStrength: 0.92,
      trunkPower: 0.88,
      armCapacity: 0.90,
      armForceBias: 0.56,
      muscleMass: 0.76,
      flexibility: 0.72,
      fingerStrength: 0.78,
      spinTalent: 0.60,
      commandSkill: 0.55,
      armSlotDeg: 62,
      tissueAdaptation: 0.76,
    },
  },
  {
    id: 'high_spin_artisan',
    labelJa: '高回転スピン特化型',
    tagJa: '高BU・伸びる直球',
    descriptionJa: '高いBauer Units素質と指の弾きで2600rpm超。高めの伸びとカーブの落差が武器。',
    physique: {
      name: '匠（高回転スピン型）',
      heightM: 1.81,
      weightKg: 83,
      bodyFat: 0.12,
      legStrength: 0.72,
      trunkPower: 0.76,
      armCapacity: 0.74,
      armForceBias: 0.48,
      muscleMass: 0.58,
      flexibility: 0.86,
      fingerStrength: 0.92,
      spinTalent: 0.92,
      commandSkill: 0.76,
      armSlotDeg: 68,
      tissueAdaptation: 0.66,
    },
  },
  {
    id: 'sidearm_specialist',
    labelJa: 'サイドスロー変則型',
    tagJa: '低アングル・横変化',
    descriptionJa: '低い腕の角度から長いエクステンションで投じる。シンカー＆スイーパーの横変化が凶悪。',
    physique: {
      name: '隼（サイドスロー型）',
      heightM: 1.82,
      weightKg: 85,
      bodyFat: 0.14,
      legStrength: 0.78,
      trunkPower: 0.84,
      armCapacity: 0.70,
      armForceBias: 0.45,
      muscleMass: 0.60,
      flexibility: 0.84,
      fingerStrength: 0.76,
      spinTalent: 0.65,
      commandSkill: 0.82,
      armSlotDeg: 18,
      tissueAdaptation: 0.72,
    },
  },
  {
    id: 'overbulked_trap',
    labelJa: '筋肥大やりすぎビルド',
    tagJa: 'トレードオフ体験',
    descriptionJa: '上半身を過剰に筋肥大＋筋力偏重にした極端例。可動域低下と腕のキレ不足を体感できる。',
    physique: {
      name: '鉄雄（過剰筋肥大）',
      heightM: 1.84,
      weightKg: 108,
      bodyFat: 0.22,
      legStrength: 0.54,
      trunkPower: 0.62,
      armCapacity: 0.88,
      armForceBias: 0.84,
      muscleMass: 0.96,
      flexibility: 0.48,
      fingerStrength: 0.80,
      spinTalent: 0.50,
      commandSkill: 0.52,
      armSlotDeg: 55,
      tissueAdaptation: 0.65,
    },
  },
];

export const INITIAL_FATIGUE: FatigueState = {
  shortFatigue: 0,
  forearmFatigue: 0,
  dailyFatigue: 0.08,
  tissueDamage: 0.05,
  pitchCountSession: 0,
  injuryStage: 'healthy',
};

export const BATTER_ARCHETYPES: Record<BatterArchetypeId, BatterArchetype> = {
  power: {
    id: 'power',
    nameJa: '黒田 豪（強打者スラッガー）',
    subtitleJa: '甘め・低め強振／高めの伸びと緩急に隙あり',
    skill: 0.55,
    power: 0.90,
    aggression: 0.64,
    eyeDiscipline: 0.52,
    hotZone: { x: -0.05, z: 0.72 },
  },
  contact: {
    id: 'contact',
    nameJa: '白石 蓮（選球眼コンタクト型）',
    subtitleJa: 'ボール球を見極め空振りしにくい／トンネル配球が必須',
    skill: 0.85,
    power: 0.48,
    aggression: 0.50,
    eyeDiscipline: 0.86,
    hotZone: { x: 0.04, z: 0.80 },
  },
  aggressive: {
    id: 'aggressive',
    nameJa: '赤井 疾風（積極フリースインガー）',
    subtitleJa: '初球から強振・変化球にも食らいつく／外逃げで空振り狙い',
    skill: 0.62,
    power: 0.74,
    aggression: 0.84,
    eyeDiscipline: 0.34,
    hotZone: { x: 0.0, z: 0.84 },
  },
};

export interface TrainingMenu {
  id: string;
  nameJa: string;
  category: 'strength' | 'power' | 'mobility' | 'throwing' | 'recovery';
  descriptionJa: string;
  tradeoffNoteJa: string;
  dailyFatigueDelta: number;
  damageDelta: number;
  apply: (p: PitcherPhysique) => PitcherPhysique;
}

const cap01 = (v: number, min = 0.05, max = 1.0) => Math.max(min, Math.min(max, v));

export const TRAINING_MENUS: TrainingMenu[] = [
  {
    id: 'lower_strength',
    nameJa: '下半身スクワット＆ドライブ',
    category: 'strength',
    descriptionJa: '下半身筋力 +0.04 / 体重 +0.6kg / 組織適応 +0.02',
    tradeoffNoteJa: 'エクステンション伸長でリリース位置が少し下がる',
    dailyFatigueDelta: 0.16,
    damageDelta: 0.01,
    apply: (p) => ({
      ...p,
      legStrength: cap01(p.legStrength + 0.04),
      muscleMass: cap01(p.muscleMass + 0.015),
      weightKg: Math.min(115, +(p.weightKg + 0.6).toFixed(1)),
      tissueAdaptation: cap01(p.tissueAdaptation + 0.02),
    }),
  },
  {
    id: 'trunk_rotational',
    nameJa: '体幹メディシンボール回旋',
    category: 'power',
    descriptionJa: '体幹回旋力 +0.045 / 腕スピード側へ -0.02',
    tradeoffNoteJa: '運動連鎖の効率上限と球速が底上げされる',
    dailyFatigueDelta: 0.14,
    damageDelta: 0.01,
    apply: (p) => ({
      ...p,
      trunkPower: cap01(p.trunkPower + 0.045),
      armForceBias: cap01(p.armForceBias - 0.02, 0.15, 0.9),
    }),
  },
  {
    id: 'hypertrophy_bulk',
    nameJa: '上半身バルクアップ筋肥大',
    category: 'strength',
    descriptionJa: '筋肥大 +0.06 / 腕出力 +0.04 / 体重 +1.4kg',
    tradeoffNoteJa: '筋肥大0.65超で可動域低下・力偏重(+0.05)のリスク',
    dailyFatigueDelta: 0.18,
    damageDelta: 0.02,
    apply: (p) => ({
      ...p,
      muscleMass: cap01(p.muscleMass + 0.06),
      armCapacity: cap01(p.armCapacity + 0.04),
      armForceBias: cap01(p.armForceBias + 0.05, 0.15, 0.95),
      weightKg: Math.min(118, +(p.weightKg + 1.4).toFixed(1)),
    }),
  },
  {
    id: 'plyo_arm_speed',
    nameJa: 'プライオボール＆腕スピード',
    category: 'power',
    descriptionJa: '腕出力 +0.03 / 速度寄り調整(-0.06) / 組織適応 +0.03',
    tradeoffNoteJa: '肘への負荷がやや高く、連日実施はダメージ蓄積',
    dailyFatigueDelta: 0.17,
    damageDelta: 0.06,
    apply: (p) => ({
      ...p,
      armCapacity: cap01(p.armCapacity + 0.03),
      armForceBias: cap01(p.armForceBias - 0.06, 0.15, 0.9),
      tissueAdaptation: cap01(p.tissueAdaptation + 0.03),
    }),
  },
  {
    id: 'mobility_yoga',
    nameJa: '胸郭・肩甲骨モビリティ',
    category: 'mobility',
    descriptionJa: '柔軟性 +0.055 / 体脂肪率 -0.005 / 組織回復',
    tradeoffNoteJa: '筋肥大による可動域ペナルティを相殺し捻転差拡大',
    dailyFatigueDelta: -0.06,
    damageDelta: -0.04,
    apply: (p) => ({
      ...p,
      flexibility: cap01(p.flexibility + 0.055),
      bodyFat: cap01(p.bodyFat - 0.005, 0.08, 0.30),
    }),
  },
  {
    id: 'forearm_spin',
    nameJa: '前腕・指先スピン強化＆制球',
    category: 'throwing',
    descriptionJa: '指の力 +0.05 / 制球再現性 +0.035 / 組織適応 +0.02',
    tradeoffNoteJa: 'Bauer Units向上＋前腕の肘保護耐性アップ',
    dailyFatigueDelta: 0.11,
    damageDelta: 0.02,
    apply: (p) => ({
      ...p,
      fingerStrength: cap01(p.fingerStrength + 0.05),
      commandSkill: cap01(p.commandSkill + 0.035),
      tissueAdaptation: cap01(p.tissueAdaptation + 0.02),
    }),
  },
  {
    id: 'active_recovery',
    nameJa: '積極的休養＆ケア（回復）',
    category: 'recovery',
    descriptionJa: '中期疲労 -0.35 / 組織ダメージ -0.18 / 短期疲労リセット',
    tradeoffNoteJa: '張り・警告が出たら最優先。故障を未然に防ぐ',
    dailyFatigueDelta: -0.35,
    damageDelta: -0.18,
    apply: (p) => ({ ...p }),
  },
];

export interface LabMission {
  id: string;
  titleJa: string;
  targetDescJa: string;
  hintJa: string;
  requiredCount: number;
  check: (p: {
    gripId: PitchGripId;
    ivbCm: number;
    hbCm: number;
    speedKmh: number;
    isStrike: boolean;
    missDistCm: number;
    dTunnelCm?: number;
    tunnelScore?: number;
  }) => boolean;
}

export const LAB_MISSIONS: LabMission[] = [
  {
    id: 'high_ivb_fb',
    titleJa: '沈みにくい直球（IVB +42cm以上）',
    targetDescJa: '4シームで IVB +42cm以上 ＆ ストライクを 3球',
    hintJa: 'Tiltを12:30〜1:00、ジャイロ角を15°以下（高効率）にし、高出力で投げよう。',
    requiredCount: 3,
    check: (p) => p.gripId === 'fourSeam' && p.ivbCm >= 42 && p.isStrike,
  },
  {
    id: 'tunnel_master',
    titleJa: '魔球トンネル（D_tunnel 6cm以下）',
    targetDescJa: '連続する2球で 判断点距離 6cm以下 ＆ トンネルスコア 70点以上を 2回',
    hintJa: '1球目に4シーム、2球目にスライダーやチェンジアップを同じ狙い付近へ投じよう。',
    requiredCount: 2,
    check: (p) => (p.dTunnelCm ?? 99) <= 6.0 && (p.tunnelScore ?? 0) >= 70,
  },
  {
    id: 'precision_corner',
    titleJa: '精密コマンド（誤差12cm以内）',
    targetDescJa: '狙いから 12cm以内のストライクを 3球',
    hintJa: '出力を88〜92%に抑え、3拍タイミングを正確に合わせるとばらつき楕円が縮小する。',
    requiredCount: 3,
    check: (p) => p.isStrike && p.missDistCm <= 12.0,
  },
  {
    id: 'heavy_sinker_or_sweep',
    titleJa: '横変化マスター（|HB| 35cm以上）',
    targetDescJa: 'シンカー(+35cm以上) または スイーパー(-35cm以下) でストライクを 3球',
    hintJa: 'Tiltを2:15〜3:00または9:00付近に回し、SSWを活かそう。',
    requiredCount: 3,
    check: (p) => Math.abs(p.hbCm) >= 35 && p.isStrike,
  },
];
