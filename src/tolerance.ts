/**
 * 地板公差装载模式（floor tolerance loading）领域引擎。
 *
 * 与基础堆载模式的根本区别：
 * - 不依赖轴载/吊移；本模式所有箱恒在 z=0、不堆叠（候选位置只声明世界 x/y 整数坐标）。
 * - 每箱三个源尺寸都是【正有理闭区间】[lo, hi]（nom 为铭牌名义值，仅用于“名义视图”，
 *   硬稳健判定只使用区间端点，且全部以 Rat 精确运算）。
 * - 允许姿态是区间轴的置换（复用 types.ts 的 6 种轴向置换约定）。
 * - 车厢给出的是正有理“最小保证”长宽高；箱的最大外廓（各轴上界同时取）必须落在保证车厢内。
 * - 箱位固定为各箱声明的有限整数候选；不允许看到实际尺寸后再临时移动。
 * - 任意两箱至少在一个轴上的最坏有向分离 ≥ 安全隙 g（g≥0，等于 g 算通过）。
 *   每对净隙 = 三轴“有向分离（用两箱各轴上界）”的最大值；判定始终基于同一套上界间隔，
 *   不为不同轴/不同对分别挑选端点来掩盖冲突。
 * - 壁边余量逐壁独立列出；用户可指定哪些壁需要额外 g；地板(z=0)接触不要求 g。
 * - 预算终止未查完时 complete=false，调用方不得宣称最优或无解。
 */
import { Rat } from './rational';
import {
  ORIENTATIONS,
  OrientationKey,
  isOrientationKey,
  orientationIndex,
} from './types';
import type { ProjectState } from './types';

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

export type TolCriterion = 'length-first' | 'gap-first';

export type WallKey = 'xMinus' | 'xPlus' | 'yMinus' | 'yPlus' | 'zMinus' | 'zPlus';

export const WALL_KEYS: WallKey[] = ['xMinus', 'xPlus', 'yMinus', 'yPlus', 'zMinus', 'zPlus'];

export const WALL_LABEL: Record<WallKey, string> = {
  xMinus: 'x=0 门端壁',
  xPlus: 'x=L 远端壁',
  yMinus: 'y=0 侧壁',
  yPlus: 'y=W 侧壁',
  zMinus: 'z=0 地板',
  zPlus: 'z=H 顶壁',
};

/** 一个尺寸的正有理闭区间；nom 为铭牌名义值（可选，缺省回退 lo）。均为 Rat 可解析字符串。 */
export interface TolInterval {
  nom?: string;
  lo: string;
  hi: string;
}

/** 测量资产中的一个箱：源三轴区间 + 允许姿态 + 声明的有限整数候选位置（世界 x,y，z 恒 0）。 */
export interface TolBox {
  id: string;
  name: string;
  dims: [TolInterval, TolInterval, TolInterval];
  allowedOrientations: OrientationKey[];
  candidates: Array<[number, number]>;
}

/** 测量资产（四件套之一）：车厢保证尺寸、安全隙、各壁附加隙、占长上限、箱清单。 */
export interface TolMeasurements {
  car: { L: string; W: string; H: string };
  /** 箱间安全隙 g，非负有理数。 */
  g: string;
  /** 各壁额外要求的安全隙（非负；zMinus 地板恒按 0 处理）。 */
  wallGap: Record<WallKey, string>;
  /** 按最大外廓算的 x 占长上限（可选）；gap-first 准则在该上限内择优。 */
  lengthCap?: string | null;
  boxes: TolBox[];
}

/** 固定方案中的一条放置：姿态 + 声明候选中的整数 (x,y)。 */
export interface TolPlacement {
  boxId: string;
  orientation: OrientationKey;
  pos: [number, number];
}

export type TolIssueCode =
  | 'bad-rational'
  | 'interval-not-positive'
  | 'interval-inverted'
  | 'nom-out-of-range'
  | 'empty-box-id'
  | 'duplicate-box-id'
  | 'bad-orientation'
  | 'empty-orientations'
  | 'bad-candidate'
  | 'empty-candidates'
  | 'bad-car-dim'
  | 'bad-gap'
  | 'bad-wall-gap'
  | 'bad-length-cap'
  | 'missing-placement'
  | 'duplicate-placement'
  | 'placement-unknown-box'
  | 'placement-bad-orientation'
  | 'placement-pos-not-declared'
  | 'envelope-out-of-car'
  | 'wall-margin-insufficient'
  | 'pair-gap-insufficient';

export interface TolIssue {
  code: TolIssueCode;
  boxIds: string[];
  message: string;
}

export interface AxisGapEvidence {
  axis: 0 | 1 | 2;
  axisName: 'x' | 'y' | 'z';
  posA: number;
  posB: number;
  /** 姿态映射后该轴两箱的区间端点（规范 Rat 串）。 */
  loA: string;
  hiA: string;
  nomA: string;
  loB: string;
  hiB: string;
  nomB: string;
  /** d(A→B) = posB − (posA + hiA)，以 A 在该轴上界形成的最坏朝向面隙。 */
  dirAB: string;
  /** d(B→A) = posA − (posB + hiB)。 */
  dirBA: string;
  /** 该轴有向分离标量 = max(dirAB, dirBA)（最坏间隔）。 */
  sep: string;
  /** 胜出朝向。 */
  direction: 'ab' | 'ba';
}

export interface PairEvidence {
  key: string;
  a: string;
  b: string;
  /** 每对净隙 = 三轴 sep 的最大值（Rat 规范串）。 */
  netGap: string;
  pass: boolean;
  bottleneckAxis: 0 | 1 | 2;
  axes: AxisGapEvidence[];
  /** 形成最坏间隔的可读算式，如 “x 轴 A→B：B.x=3 − (A.x=0 + A.x上界=2) = 1”。 */
  forming: string;
}

export interface WallEvidence {
  boxId: string;
  wall: WallKey;
  label: string;
  /** 最大外廓下该壁边余量（Rat 串；zMinus 为箱底 z 坐标，恒 0）。 */
  margin: string;
  /** 该壁要求的额外隙（地板恒 0）。 */
  required: string;
  pass: boolean;
  forming: string;
}

export interface EnvelopeEvidence {
  boxId: string;
  pos: [number, number, number];
  nom: [string, string, string];
  lo: [string, string, string];
  hi: [string, string, string];
}

export interface PlanEvidence {
  signature: string;
  placements: TolPlacement[];
  ok: boolean;
  issues: TolIssue[];
  pairs: PairEvidence[];
  walls: WallEvidence[];
  envelopes: EnvelopeEvidence[];
  /** 最大外廓 x 占长 = max(pos.x + hiWorldX)。 */
  occupiedLength: string;
  /** 全部箱对净隙的最小值；少于 2 箱为 null。 */
  minPairGap: string | null;
  bottleneck: { a: string; b: string; axis: 0 | 1 | 2; netGap: string } | null;
}

export interface TolCandidateSummary {
  signature: string;
  placements: TolPlacement[];
  occupiedLength: string;
  minNetGap: string | null;
  bottleneck: PlanEvidence['bottleneck'];
  /** 相对用户占长上限是否满足；未设上限为 null。 */
  capOk: boolean | null;
  /** 并列裁决向量（按箱号自然序的 姿态序号,x,y）。 */
  vector: number[];
}

export interface TolPlanningRecord {
  measVersion: number;
  ranAt: string;
  criterion: TolCriterion;
  budget: number;
  checked: number;
  totalCombos: number;
  exhausted: boolean;
  aborted: boolean;
  /** 有限空间是否全部查完（预算/取消时为 false，此时不报最优/无解）。 */
  complete: boolean;
  feasibleCount: number;
  infeasibleCount: number;
  candidates: TolCandidateSummary[];
}

export interface TolEvidenceRecord {
  signature: string;
  measVersion: number;
  ranAt: string;
  report: PlanEvidence;
}

export interface TolAdopted {
  measVersion: number;
  adoptedAt: string;
  criterion: TolCriterion;
  signature: string;
  placements: TolPlacement[];
  occupiedLength: string;
  minNetGap: string | null;
  status: 'adopted' | 'stale' | 'revoked';
  revokeReason?: string;
  /** 采用时绑定的测量资产快照，用于判定后续区间是否扩大。 */
  bound: TolMeasurements;
  /** 采用时由独立检查器重算的逐对证据快照。 */
  evidence: PlanEvidence;
}

/** 公差模式持久化切片：测量资产 / 候选规划 / 稳健证据 / 采用方案 四件套分别存放。 */
export interface ToleranceState {
  version: 1;
  measVersion: number;
  measurements: TolMeasurements;
  planning: TolPlanningRecord | null;
  evidence: TolEvidenceRecord | null;
  adopted: TolAdopted | null;
  /** 界面准则偏好（不属测量资产，修改不使资格失效）。 */
  criterion: TolCriterion;
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

export const TOL_FORMAT = 'load3d-tolerance';
export const TOL_FORMAT_VERSION = 1;

export function natCmp(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}

function ratOrNull(s: string | undefined | null): Rat | null {
  if (s === undefined || s === null) return null;
  try {
    return Rat.parse(String(s));
  } catch {
    return null;
  }
}

/** 区间的名义值：显式 nom 合法且落在 [lo,hi] 时用 nom，否则回退 lo。 */
export function nominalOf(iv: TolInterval, lo: Rat, hi: Rat): Rat {
  const n = ratOrNull(iv.nom);
  if (n && n.cmp(lo) >= 0 && n.cmp(hi) <= 0) return n;
  return lo;
}

/** 稳定序列化（对象键排序），用于签名/指纹，不含时间与随机量。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

/** 确定性指纹（djb2），用于资产/方案绑定核对。 */
export function fingerprint(value: unknown): string {
  const s = stableStringify(value);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return `fnv-${h.toString(16)}-${s.length}`;
}

export function placementSignature(placements: TolPlacement[]): string {
  const sorted = [...placements].sort((a, b) => natCmp(a.boxId, b.boxId));
  return sorted.map((p) => `${p.boxId}|${p.orientation}|${p.pos[0]},${p.pos[1]}`).join(';');
}

export function tolVector(placements: TolPlacement[]): number[] {
  const v: number[] = [];
  for (const p of [...placements].sort((a, b) => natCmp(a.boxId, b.boxId))) {
    v.push(orientationIndex(p.orientation), p.pos[0], p.pos[1]);
  }
  return v;
}

// ---------------------------------------------------------------------------
// 资产校验与解析
// ---------------------------------------------------------------------------

export interface ParsedInterval {
  nom: Rat;
  lo: Rat;
  hi: Rat;
}

export interface ParsedBox {
  id: string;
  name: string;
  dims: [ParsedInterval, ParsedInterval, ParsedInterval];
  orients: OrientationKey[];
  candidates: Array<[number, number]>;
}

export interface ParsedAsset {
  car: { L: Rat; W: Rat; H: Rat };
  g: Rat;
  wallGap: Record<WallKey, Rat>;
  lengthCap: Rat | null;
  boxes: ParsedBox[];
}

function issue(code: TolIssueCode, boxIds: string[], message: string): TolIssue {
  return { code, boxIds, message };
}

/**
 * 测量资产独立校验：有理数可解析、正区间、端不倒置、名义在区间内、
 * 箱 id 唯一、姿态合法非空、候选为有限整数且非空、车厢为正有理、g/壁隙非负。
 * 不修改任何输入（绝不自动缩箱/删件/放大车厢）。
 */
export function validateTolMeasurements(m: TolMeasurements): TolIssue[] {
  const issues: TolIssue[] = [];
  if (!m || typeof m !== 'object') return [issue('bad-rational', [], '测量资产缺失或不是对象')];

  // 车厢最小保证尺寸
  (['L', 'W', 'H'] as const).forEach((k) => {
    const r = ratOrNull(m.car?.[k]);
    if (!r || !r.isPositive()) {
      issues.push(issue('bad-car-dim', [], `车厢保证尺寸 ${k}="${m.car?.[k]}" 必须为正有理数`));
    }
  });

  const g = ratOrNull(m.g);
  if (!g || g.cmp(Rat.zero()) < 0) {
    issues.push(issue('bad-gap', [], `安全隙 g="${m.g}" 必须为非负有理数`));
  }

  for (const w of WALL_KEYS) {
    if (w === 'zMinus') continue; // 地板不要求 g
    const r = ratOrNull(m.wallGap?.[w]);
    if (!r || r.cmp(Rat.zero()) < 0) {
      issues.push(issue('bad-wall-gap', [], `壁 ${WALL_LABEL[w]} 的附加隙="${m.wallGap?.[w]}" 必须为非负有理数`));
    }
  }

  if (m.lengthCap !== undefined && m.lengthCap !== null && String(m.lengthCap).trim() !== '') {
    const cap = ratOrNull(m.lengthCap);
    if (!cap || !cap.isPositive()) {
      issues.push(issue('bad-length-cap', [], `占长上限="${m.lengthCap}" 必须为正有理数或留空`));
    }
  }

  if (!Array.isArray(m.boxes) || m.boxes.length === 0) {
    issues.push(issue('empty-candidates', [], '测量资产中没有任何箱'));
    return issues;
  }

  const seenIds = new Set<string>();
  for (const b of m.boxes) {
    if (!b || typeof b !== 'object') {
      issues.push(issue('bad-rational', [], '存在不是对象的箱记录'));
      continue;
    }
    const id = typeof b.id === 'string' ? b.id.trim() : '';
    if (!id) {
      issues.push(issue('empty-box-id', [], '存在缺少稳定编号 id 的箱'));
    } else if (seenIds.has(id)) {
      issues.push(issue('duplicate-box-id', [id], `箱身份重复：编号 ${id} 出现多次（重名允许，编号必须唯一）`));
    } else {
      seenIds.add(id);
    }

    if (!Array.isArray(b.dims) || b.dims.length !== 3) {
      issues.push(issue('bad-rational', [id], `箱 ${id || '?'} 的三个尺寸区间 dims 必须为 3 项`));
      continue;
    }
    b.dims.forEach((iv, axis) => {
      const tag = `箱 ${id || '?'} 源轴 ${'xyz'[axis]}`;
      const lo = ratOrNull(iv?.lo);
      const hi = ratOrNull(iv?.hi);
      if (!lo || !hi) {
        issues.push(issue('bad-rational', [id], `${tag} 区间端点 "${iv?.lo}" / "${iv?.hi}" 无法解析为有理数`));
        return;
      }
      if (!lo.isPositive() || !hi.isPositive()) {
        issues.push(issue('interval-not-positive', [id], `${tag} 区间端点必须为正有理数（得到 [${lo}, ${hi}]）`));
      }
      if (lo.cmp(hi) > 0) {
        issues.push(
          issue('interval-inverted', [id], `${tag} 区间端倒置：下界 ${lo} 大于上界 ${hi}（[${lo}, ${hi}] 不合法）`),
        );
      }
      if (iv?.nom !== undefined && String(iv.nom).trim() !== '') {
        const nom = ratOrNull(iv.nom);
        if (!nom) {
          issues.push(issue('bad-rational', [id], `${tag} 名义值 "${iv.nom}" 无法解析为有理数`));
        } else if (nom.cmp(lo) < 0 || nom.cmp(hi) > 0) {
          issues.push(issue('nom-out-of-range', [id], `${tag} 名义值 ${nom} 不在闭区间 [${lo}, ${hi}] 内`));
        }
      }
    });

    if (!Array.isArray(b.allowedOrientations) || b.allowedOrientations.length === 0) {
      issues.push(issue('empty-orientations', [id], `箱 ${id || '?'} 的允许姿态必须为非空子集`));
    } else {
      for (const o of b.allowedOrientations) {
        if (!isOrientationKey(o)) issues.push(issue('bad-orientation', [id], `箱 ${id || '?'} 含非法姿态 "${String(o)}"`));
      }
      if (new Set(b.allowedOrientations).size !== b.allowedOrientations.length) {
        // 重复姿态去重即可，不算错误
      }
    }

    if (!Array.isArray(b.candidates) || b.candidates.length === 0) {
      issues.push(issue('empty-candidates', [id], `箱 ${id || '?'} 未声明任何有限整数候选位置`));
    } else {
      for (const c of b.candidates) {
        if (
          !Array.isArray(c) ||
          c.length !== 2 ||
          typeof c[0] !== 'number' ||
          typeof c[1] !== 'number' ||
          !Number.isInteger(c[0]) ||
          !Number.isInteger(c[1])
        ) {
          issues.push(issue('bad-candidate', [id], `箱 ${id || '?'} 候选位置 ${JSON.stringify(c)} 必须是整数 [x,y]`));
        }
      }
    }
  }
  return issues;
}

/** 解析为 Rat 结构；调用前应已通过 validateTolMeasurements（否则抛错）。 */
export function parseTolAsset(m: TolMeasurements): ParsedAsset {
  const issues = validateTolMeasurements(m);
  if (issues.length > 0) throw new Error(`公差测量资产不合法：${issues[0].message}`);
  const wallGap = {} as Record<WallKey, Rat>;
  for (const w of WALL_KEYS) wallGap[w] = w === 'zMinus' ? Rat.zero() : Rat.parse(m.wallGap[w]);
  return {
    car: { L: Rat.parse(m.car.L), W: Rat.parse(m.car.W), H: Rat.parse(m.car.H) },
    g: Rat.parse(m.g),
    wallGap,
    lengthCap: m.lengthCap && String(m.lengthCap).trim() ? Rat.parse(m.lengthCap) : null,
    boxes: m.boxes.map((b) => ({
      id: b.id.trim(),
      name: b.name,
      dims: b.dims.map((iv) => {
        const lo = Rat.parse(iv.lo);
        const hi = Rat.parse(iv.hi);
        return { nom: nominalOf(iv, lo, hi), lo, hi };
      }) as [ParsedInterval, ParsedInterval, ParsedInterval],
      orients: [...new Set(b.allowedOrientations)].sort((a, b2) => orientationIndex(a) - orientationIndex(b2)),
      candidates: dedupeCandidates(b.candidates),
    })),
  };
}

function dedupeCandidates(cs: Array<[number, number]>): Array<[number, number]> {
  const seen = new Set<string>();
  const out: Array<[number, number]> = [];
  for (const c of cs) {
    const k = `${c[0]},${c[1]}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push([c[0], c[1]]);
  }
  return out;
}

/** 姿态置换后，源三轴区间映射到世界三轴（约定与 types.worldDims 一致）。 */
export function worldIntervals(box: ParsedBox, orient: OrientationKey): {
  nom: Rat[];
  lo: Rat[];
  hi: Rat[];
} {
  const perm = ORIENTATIONS[orientationIndex(orient)].perm;
  return {
    nom: perm.map((src) => box.dims[src].nom),
    lo: perm.map((src) => box.dims[src].lo),
    hi: perm.map((src) => box.dims[src].hi),
  };
}

// ---------------------------------------------------------------------------
// 独立稳健检查器
// ---------------------------------------------------------------------------

function axisName(a: number): 'x' | 'y' | 'z' {
  return a === 0 ? 'x' : a === 1 ? 'y' : 'z';
}

/**
 * 对一份固定方案做独立全量稳健检查。
 * 硬条件全部基于“每箱各轴上界同时取”的最大外廓（同一套有理间隔），
 * 不读取任何情景实际尺寸，也不修改资产或方案。
 */
export function checkTolPlan(m: TolMeasurements, placements: TolPlacement[]): PlanEvidence {
  const signature = placementSignature(placements);
  const assetIssues = validateTolMeasurements(m);
  const base: PlanEvidence = {
    signature,
    placements: placements.map((p) => ({ ...p, pos: [p.pos[0], p.pos[1]] as [number, number] })),
    ok: false,
    issues: [...assetIssues],
    pairs: [],
    walls: [],
    envelopes: [],
    occupiedLength: '0',
    minPairGap: null,
    bottleneck: null,
  };
  if (assetIssues.length > 0) return base;

  const asset = parseTolAsset(m);
  const boxById = new Map(asset.boxes.map((b) => [b.id, b]));
  const issues: TolIssue[] = [];

  // 1) 结构完整性：每箱恰一条放置；引用/姿态/候选必须合法
  const placementsByBox = new Map<string, TolPlacement[]>();
  for (const p of placements) {
    const arr = placementsByBox.get(p.boxId) ?? [];
    arr.push(p);
    placementsByBox.set(p.boxId, arr);
  }
  for (const b of asset.boxes) {
    const arr = placementsByBox.get(b.id) ?? [];
    if (arr.length === 0) issues.push(issue('missing-placement', [b.id], `缺件：${b.name}(${b.id}) 没有固定位置方案`));
    if (arr.length > 1) issues.push(issue('duplicate-placement', [b.id], `${b.name}(${b.id}) 被放置了 ${arr.length} 次（每箱只能一个固定候选位）`));
  }
  for (const p of placements) {
    const b = boxById.get(p.boxId);
    if (!b) {
      issues.push(issue('placement-unknown-box', [p.boxId], `方案放置指向不存在的箱 id=${p.boxId}`));
      continue;
    }
    if (!b.orients.includes(p.orientation)) {
      issues.push(issue('placement-bad-orientation', [p.boxId], `${b.name}(${p.boxId}) 的姿态 ${p.orientation} 不在声明允许列表 [${b.orients.join(', ')}]`));
    }
    if (!b.candidates.some((c) => c[0] === p.pos[0] && c[1] === p.pos[1])) {
      issues.push(issue('placement-pos-not-declared', [p.boxId], `${b.name}(${p.boxId}) 的位置 (${p.pos[0]},${p.pos[1]}) 不在其声明有限候选 [${b.candidates.map((c) => `(${c.join(',')})`).join(' ')}] 内`));
    }
  }

  // 取每箱第一条有效放置参与几何检查（重复放置已报 issue）
  const effective = new Map<string, { p: TolPlacement; box: ParsedBox; w: ReturnType<typeof worldIntervals> }>();
  for (const b of asset.boxes) {
    const p = placementsByBox.get(b.id)?.[0];
    if (!p) continue;
    if (!b.orients.includes(p.orientation)) continue;
    if (!b.candidates.some((c) => c[0] === p.pos[0] && c[1] === p.pos[1])) continue;
    effective.set(b.id, { p, box: b, w: worldIntervals(b, p.orientation) });
  }

  // 2) 最大外廓必须在保证车厢内 + 逐壁余量（含用户指定额外 g；地板不要求 g）
  let occupiedLength = Rat.zero();
  for (const [id, e] of effective) {
    const { p, w } = e;
    const pos3: [number, number, number] = [p.pos[0], p.pos[1], 0];
    base.envelopes.push({
      boxId: id,
      pos: pos3,
      nom: w.nom.map((r) => r.toString()) as [string, string, string],
      lo: w.lo.map((r) => r.toString()) as [string, string, string],
      hi: w.hi.map((r) => r.toString()) as [string, string, string],
    });
    const xEnd = Rat.of(p.pos[0]).add(w.hi[0]);
    if (xEnd.gt(occupiedLength)) occupiedLength = xEnd;

    const wallCheck = (wall: WallKey, margin: Rat, forming: string) => {
      const required = asset.wallGap[wall];
      const pass = margin.cmp(required) >= 0;
      base.walls.push({ boxId: id, wall, label: WALL_LABEL[wall], margin: margin.toString(), required: required.toString(), pass, forming });
      if (margin.cmp(Rat.zero()) < 0) {
        issues.push(issue('envelope-out-of-car', [id], `${e.box.name}(${id}) 最大外廓越出保证车厢：${forming}（余量 ${margin} < 0）`));
      } else if (!pass) {
        issues.push(issue('wall-margin-insufficient', [id], `${e.box.name}(${id}) ${WALL_LABEL[wall]} 壁边余量 ${margin} 小于要求额外隙 ${required}：${forming}`));
      }
    };

    // x=0 门端壁：余量 = pos.x
    wallCheck('xMinus', Rat.of(p.pos[0]), `x=0 壁余量 = 位置 x=${p.pos[0]}`);
    // x=L 远端壁：余量 = L − (pos.x + hiX)
    wallCheck('xPlus', asset.car.L.sub(Rat.of(p.pos[0]).add(w.hi[0])), `x=L 壁余量 = ${asset.car.L} − (x=${p.pos[0]} + x上界=${w.hi[0]})`);
    wallCheck('yMinus', Rat.of(p.pos[1]), `y=0 壁余量 = 位置 y=${p.pos[1]}`);
    wallCheck('yPlus', asset.car.W.sub(Rat.of(p.pos[1]).add(w.hi[1])), `y=W 壁余量 = ${asset.car.W} − (y=${p.pos[1]} + y上界=${w.hi[1]})`);
    // 地板 z=0：箱底恒在 z=0，余量 0，不要求 g
    base.walls.push({
      boxId: id, wall: 'zMinus', label: WALL_LABEL.zMinus, margin: '0', required: '0', pass: true,
      forming: '所有箱 z=0 落地，地板接触不要求安全隙',
    });
    // 顶壁 z=H：余量 = H − hiZ（z 位置恒 0）
    wallCheck('zPlus', asset.car.H.sub(w.hi[2]), `z=H 顶壁余量 = ${asset.car.H} − z上界=${w.hi[2]}`);
  }
  base.occupiedLength = occupiedLength.toString();

  // 3) 逐对三轴有向分离（上界）→ 净隙 = 三轴最大；硬条件 netGap ≥ g
  const ids = asset.boxes.map((b) => b.id).filter((id) => effective.has(id));
  const pairNets: Array<{ ev: PairEvidence; net: Rat }> = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const idA = ids[i];
      const idB = ids[j];
      const ea = effective.get(idA)!;
      const eb = effective.get(idB)!;
      const axes: AxisGapEvidence[] = [];
      for (let a = 0; a < 3; a++) {
        // 公差模式所有箱 z=0：z 轴位置恒为 0；x/y 取声明候选整数坐标
        const posA = a === 2 ? 0 : ea.p.pos[a as 0 | 1];
        const posB = a === 2 ? 0 : eb.p.pos[a as 0 | 1];
        const hiA = ea.w.hi[a];
        const hiB = eb.w.hi[a];
        const dirAB = Rat.of(posB).sub(Rat.of(posA).add(hiA));
        const dirBA = Rat.of(posA).sub(Rat.of(posB).add(hiB));
        const abWins = dirAB.cmp(dirBA) >= 0;
        const sep = abWins ? dirAB : dirBA;
        axes.push({
          axis: a as 0 | 1 | 2,
          axisName: axisName(a),
          posA,
          posB,
          loA: ea.w.lo[a].toString(),
          hiA: hiA.toString(),
          nomA: ea.w.nom[a].toString(),
          loB: eb.w.lo[a].toString(),
          hiB: hiB.toString(),
          nomB: eb.w.nom[a].toString(),
          dirAB: dirAB.toString(),
          dirBA: dirBA.toString(),
          sep: sep.toString(),
          direction: abWins ? 'ab' : 'ba',
        });
      }
      let best = axes[0];
      let bestRat = Rat.parse(best.sep);
      for (const ax of axes.slice(1)) {
        const r = Rat.parse(ax.sep);
        if (r.gt(bestRat)) {
          best = ax;
          bestRat = r;
        }
      }
      const pass = bestRat.cmp(asset.g) >= 0; // 等于 g 通过
      const dirBox = best.direction === 'ab' ? `${idA}→${idB}` : `${idB}→${idA}`;
      const srcHi = best.direction === 'ab' ? axes[best.axis].hiA : axes[best.axis].hiB;
      const srcPos = best.direction === 'ab' ? best.posA : best.posB;
      const dstPos = best.direction === 'ab' ? best.posB : best.posA;
      const forming =
        `${best.axisName} 轴 ${dirBox} 最坏间隔 = ${dstPos} − (` +
        `${best.direction === 'ab' ? idA : idB} 位置 ${srcPos} + ${best.direction === 'ab' ? idA : idB}.${best.axisName}轴上界=${srcHi}) = ${bestRat}；` +
        `要求 ≥ g=${asset.g}`;
      const ev: PairEvidence = {
        key: `${idA}⟷${idB}`,
        a: idA,
        b: idB,
        netGap: bestRat.toString(),
        pass,
        bottleneckAxis: best.axis,
        axes,
        forming,
      };
      base.pairs.push(ev);
      pairNets.push({ ev, net: bestRat });
      if (!pass) {
        issues.push(issue('pair-gap-insufficient', [idA, idB], `${idA} 与 ${idB} 的最坏箱隙 ${bestRat} < 安全隙 g=${asset.g}（瓶颈：${forming}）`));
      }
    }
  }

  // 4) 汇总最小净隙与瓶颈对
  if (pairNets.length > 0) {
    let min = pairNets[0];
    for (const pn of pairNets.slice(1)) if (pn.net.cmp(min.net) < 0) min = pn;
    base.minPairGap = min.net.toString();
    base.bottleneck = { a: min.ev.a, b: min.ev.b, axis: min.ev.bottleneckAxis, netGap: min.ev.netGap };
  }

  // 壁证据排序：箱 id 自然序 + WALL_KEYS 顺序
  base.walls.sort((x, y) => natCmp(x.boxId, y.boxId) || WALL_KEYS.indexOf(x.wall) - WALL_KEYS.indexOf(y.wall));
  base.pairs.sort((x, y) => natCmp(x.a, y.a) || natCmp(x.b, y.b));

  base.issues = issues;
  base.ok = issues.length === 0;
  return base;
}

// ---------------------------------------------------------------------------
// 合法尺寸情景预览（不参与保证）
// ---------------------------------------------------------------------------

export interface ScenarioBox {
  boxId: string;
  /** 情景实际世界三边（Rat 串），由源轴实际值经姿态置换得到。 */
  world: [string, string, string];
  source: [string, string, string];
}

export interface ScenarioView {
  boxes: ScenarioBox[];
  /** 情景下逐对轴间隙（用实际尺寸，非上界），仅预览。 */
  pairGaps: Array<{ a: string; b: string; axis: 0 | 1 | 2; gap: string }>;
  occupiedLength: string;
}

/** 生成默认情景：每轴取名义值。 */
export function defaultScenarioValues(m: TolMeasurements): Record<string, [string, string, string]> {
  const out: Record<string, [string, string, string]> = {};
  for (const b of m.boxes) {
    out[b.id] = [b.dims[0].nom ?? b.dims[0].lo, b.dims[1].nom ?? b.dims[1].lo, b.dims[2].nom ?? b.dims[2].lo];
  }
  return out;
}

/**
 * 计算某一合法尺寸情景：values[boxId] 为源 x/y/z 三轴的实际有理值（须在区间内，
 * 调用方/UI 负责约束；引擎仍做精确映射）。情景结果只用于预览，不能替代区间保证。
 */
export function evaluateScenario(
  m: TolMeasurements,
  placements: TolPlacement[],
  values: Record<string, [string, string, string]>,
): ScenarioView {
  const asset = parseTolAsset(m);
  const byId = new Map(placements.map((p) => [p.boxId, p]));
  const boxes: ScenarioBox[] = [];
  const worldOf = new Map<string, Rat[]>();
  let occ = Rat.zero();
  for (const b of asset.boxes) {
    const p = byId.get(b.id);
    if (!p) continue;
    const raw = values[b.id] ?? [b.dims[0].nom.toString(), b.dims[1].nom.toString(), b.dims[2].nom.toString()];
    const src = [Rat.parse(raw[0]), Rat.parse(raw[1]), Rat.parse(raw[2])];
    const perm = ORIENTATIONS[orientationIndex(p.orientation)].perm;
    const world = perm.map((s) => src[s]);
    worldOf.set(b.id, world);
    boxes.push({ boxId: b.id, source: raw, world: world.map((r) => r.toString()) as [string, string, string] });
    const xEnd = Rat.of(p.pos[0]).add(world[0]);
    if (xEnd.gt(occ)) occ = xEnd;
  }
  const pairGaps: ScenarioView['pairGaps'] = [];
  const ids = [...worldOf.keys()].sort(natCmp);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i];
      const b = ids[j];
      const pa = byId.get(a)!;
      const pb = byId.get(b)!;
      const wa = worldOf.get(a)!;
      const wb = worldOf.get(b)!;
      let bestAxis: 0 | 1 | 2 = 0;
      let bestGap = Rat.of(pb.pos[0]).sub(Rat.of(pa.pos[0]).add(wa[0]));
      for (let ax = 0; ax < 3; ax++) {
        const posA = ax === 2 ? 0 : pa.pos[ax as 0 | 1];
        const posB = ax === 2 ? 0 : pb.pos[ax as 0 | 1];
        const d1 = Rat.of(posB).sub(Rat.of(posA).add(wa[ax]));
        const d2 = Rat.of(posA).sub(Rat.of(posB).add(wb[ax]));
        const sep = d1.cmp(d2) >= 0 ? d1 : d2;
        if (sep.gt(bestGap)) {
          bestGap = sep;
          bestAxis = ax as 0 | 1 | 2;
        }
      }
      pairGaps.push({ a, b, axis: bestAxis, gap: bestGap.toString() });
    }
  }
  return { boxes, pairGaps, occupiedLength: occ.toString() };
}

// ---------------------------------------------------------------------------
// 候选枚举规划（有限空间 + 预算 + 双准则）
// ---------------------------------------------------------------------------

export interface EnumerateOptions {
  budget?: number;
  signal?: { aborted: boolean };
  onProgress?: (checked: number, total: number) => void;
}

export interface TolPlanOutcome {
  candidates: TolCandidateSummary[];
  checked: number;
  totalCombos: number;
  budget: number;
  exhausted: boolean;
  aborted: boolean;
  complete: boolean;
  feasibleCount: number;
  infeasibleCount: number;
}

/** 生成全部（姿态 × 声明候选）组合的确定性迭代器序列所需的总数。 */
export function countCombos(m: TolMeasurements): number {
  const issues = validateTolMeasurements(m);
  if (issues.length > 0) return 0;
  const asset = parseTolAsset(m);
  return asset.boxes.reduce((n, b) => n * b.orients.length * b.candidates.length, 1);
}

function summaryFromEvidence(ev: PlanEvidence, cap: Rat | null): TolCandidateSummary {
  return {
    signature: ev.signature,
    placements: ev.placements.map((p) => ({ ...p, pos: [p.pos[0], p.pos[1]] as [number, number] })),
    occupiedLength: ev.occupiedLength,
    minNetGap: ev.minPairGap,
    bottleneck: ev.bottleneck,
    capOk: cap ? Rat.parse(ev.occupiedLength).cmp(cap) <= 0 : null,
    vector: tolVector(ev.placements),
  };
}

/**
 * 枚举各箱声明的有限候选位 × 允许姿态，逐组合交给独立检查器。
 * 预算按“实际检查组合数”计；预算耗尽/取消时 complete=false，候选仍是真实合格方案，
 * 但绝不能据此宣称最优或无解。
 */
export async function enumerateTolPlans(
  m: TolMeasurements,
  opts: EnumerateOptions = {},
): Promise<TolPlanOutcome> {
  const budget = Math.max(1, Math.floor(opts.budget ?? 20000));
  const signal = opts.signal;
  const issues = validateTolMeasurements(m);
  const empty: TolPlanOutcome = {
    candidates: [], checked: 0, totalCombos: 0, budget,
    exhausted: false, aborted: !!signal?.aborted, complete: false,
    feasibleCount: 0, infeasibleCount: 0,
  };
  if (issues.length > 0) return empty;

  const asset = parseTolAsset(m);
  const totalCombos = countCombos(m);
  // 确定性枚举顺序：箱按 id 自然序；姿态按 ORIENTATIONS 序；候选按声明顺序
  const boxes = [...asset.boxes].sort((a, b) => natCmp(a.id, b.id));

  const candidates: TolCandidateSummary[] = [];
  let checked = 0;
  let feasibleCount = 0;
  let infeasibleCount = 0;
  let exhausted = false;
  let aborted = false;

  const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

  // 递归乘积枚举；每 2048 组合让出事件循环并上报进度，取消信号在递归入口检查
  const combo: TolPlacement[] = new Array(boxes.length);
  const walk = async (depth: number): Promise<boolean> => {
    if (signal?.aborted) {
      aborted = true;
      return false;
    }
    if (exhausted) return false;
    if (depth === boxes.length) {
      checked++;
      if (checked > budget) {
        exhausted = true;
        return false;
      }
      const ev = checkTolPlan(m, combo.map((p) => ({ ...p, pos: [p.pos[0], p.pos[1]] as [number, number] })));
      if (ev.ok) {
        feasibleCount++;
        candidates.push(summaryFromEvidence(ev, asset.lengthCap));
      } else {
        infeasibleCount++;
      }
      if (checked % 2048 === 0) {
        opts.onProgress?.(checked, totalCombos);
        await yieldToUi();
      }
      return true;
    }
    const b = boxes[depth];
    for (const orient of b.orients) {
      for (const [x, y] of b.candidates) {
        combo[depth] = { boxId: b.id, orientation: orient, pos: [x, y] };
        const cont = await walk(depth + 1);
        if (!cont) return false;
      }
    }
    return true;
  };

  await walk(0);
  if (signal?.aborted) aborted = true;
  opts.onProgress?.(checked, totalCombos);

  return {
    candidates,
    checked,
    totalCombos,
    budget,
    exhausted,
    aborted,
    complete: !exhausted && !aborted,
    feasibleCount,
    infeasibleCount,
  };
}

// ---------------------------------------------------------------------------
// 准则排序与取舍解释
// ---------------------------------------------------------------------------

/** 候选排序：length-first = 占长升序 → 最差箱隙降序 → 向量稳定裁决；
 *  gap-first = （设上限时仅保留占长≤上限）最差箱隙降序 → 占长升序 → 向量。 */
export function rankTolCandidates(
  summaries: TolCandidateSummary[],
  criterion: TolCriterion,
  cap?: Rat | null,
): TolCandidateSummary[] {
  const capRat = cap === undefined ? null : cap;
  const list = summaries.filter((c) => {
    if (criterion !== 'gap-first' || !capRat) return true;
    return Rat.parse(c.occupiedLength).cmp(capRat) <= 0;
  });
  const gapRat = (c: TolCandidateSummary): Rat => (c.minNetGap ? Rat.parse(c.minNetGap) : Rat.zero());
  return [...list].sort((a, b) => {
    if (criterion === 'length-first') {
      const l = Rat.parse(a.occupiedLength).cmp(Rat.parse(b.occupiedLength));
      if (l !== 0) return l;
      const g = gapRat(b).cmp(gapRat(a)); // 隙大优先
      if (g !== 0) return g;
    } else {
      const g = gapRat(b).cmp(gapRat(a));
      if (g !== 0) return g;
      const l = Rat.parse(a.occupiedLength).cmp(Rat.parse(b.occupiedLength));
      if (l !== 0) return l;
    }
    for (let i = 0; i < Math.min(a.vector.length, b.vector.length); i++) {
      if (a.vector[i] !== b.vector[i]) return a.vector[i] - b.vector[i];
    }
    return a.vector.length - b.vector.length;
  });
}

/** Pareto 前沿：占长更短且最差隙更大（互不支配）的候选，用于展示“空间↔余量”交换。 */
export function paretoFront(summaries: TolCandidateSummary[]): TolCandidateSummary[] {
  const pts = summaries.map((c) => ({ c, len: Rat.parse(c.occupiedLength), gap: c.minNetGap ? Rat.parse(c.minNetGap) : null }));
  return pts
    .filter((p) => !pts.some((q) => {
      if (p === q) return false;
      const lenLe = q.len.cmp(p.len) <= 0;
      const gapGe = q.gap === null || p.gap === null ? false : q.gap.cmp(p.gap) >= 0;
      const strict = q.len.cmp(p.len) < 0 || (q.gap !== null && p.gap !== null && q.gap.cmp(p.gap) > 0);
      return lenLe && gapGe && strict;
    }))
    .map((p) => p.c);
}

export interface TradeoffLine {
  text: string;
  signature: string;
  occupiedLength: string;
  minNetGap: string | null;
}

/** 生成两准则下的推荐与交换说明（题目样例：B@3 占长5隙1 vs B@4 占长6隙2）。 */
export function explainTolTradeoff(
  record: Pick<TolPlanningRecord, 'candidates' | 'complete' | 'exhausted' | 'aborted' | 'checked' | 'totalCombos' | 'budget'>,
  criterion: TolCriterion,
  m: TolMeasurements,
): string {
  if (record.candidates.length === 0) {
    if (record.aborted) return '枚举已取消，未得到候选；不代表无解。';
    if (record.exhausted || !record.complete)
      return `预算终止：已检查 ${record.checked.toLocaleString()}/${record.totalCombos.toLocaleString()} 个组合（预算 ${record.budget.toLocaleString()}），未查完全部有限空间；预算内没有合格候选，不能判定最优或无解，请增大预算或缩减候选。`;
    return '全部有限组合已查完，没有满足硬稳健条件（最大外廓在保证车厢内、壁余量、逐对最坏隙≥g）的方案；在声明候选与区间下无解。引擎不会自动缩箱、删件或放大车厢。';
  }
  const cap = m.lengthCap && String(m.lengthCap).trim() ? Rat.parse(m.lengthCap) : null;
  const byLength = rankTolCandidates(record.candidates, 'length-first', null);
  const byGap = rankTolCandidates(record.candidates, 'gap-first', cap);
  const lenBest = byLength[0];
  const gapBest = byGap[0] ?? byLength[0];
  const lines: string[] = [];
  lines.push(
    `共 ${record.candidates.length} 个保证可装候选（已检查 ${record.checked}/${record.totalCombos} 组合）。` +
      (record.complete ? '有限空间已穷尽，所列排序在声明候选内可证。' : '⚠ 预算/取消未查完，候选真实合格但未覆盖全部空间，不报最优。'),
  );
  const fmt = (c: TolCandidateSummary) =>
    `占长(最大外廓) ${c.occupiedLength}${c.minNetGap !== null ? `、最差箱隙 ${c.minNetGap}` : '、无箱对'}`;
  lines.push(`占长优先准则推荐：${fmt(lenBest)}（签名 ${lenBest.signature}）。`);
  if (gapBest.signature !== lenBest.signature) {
    lines.push(
      `间隙优先准则${cap ? `（占长上限 ${cap} 内）` : ''}推荐：${fmt(gapBest)}（签名 ${gapBest.signature}）。` +
        ` 两者硬稳健条件相同，差异是显示空间与最差余量的交换：后者多占长 ${Rat.parse(gapBest.occupiedLength).sub(Rat.parse(lenBest.occupiedLength)).toString()}，` +
        `最差箱隙多 ${gapBest.minNetGap && lenBest.minNetGap ? Rat.parse(gapBest.minNetGap).sub(Rat.parse(lenBest.minNetGap)).toString() : '—'}。`,
    );
  } else {
    lines.push('两种准则得到同一推荐，无空间/余量交换。');
  }
  lines.push(
    criterion === 'length-first'
      ? '当前应用准则：先压缩按最大尺寸算的占长，再扩大最差箱隙（并列按箱号序向量裁决）。'
      : `当前应用准则：${cap ? `在占长上限 ${cap} 内` : '不设上限'}先最大化最小净隙，再最小化占长。`,
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 题目样例与从名义工程生成
// ---------------------------------------------------------------------------

/** 题目样例：车厢 7×1×1（有理最小保证），两地板箱横截均 1，纵长区间 [1,2]；
 *  A 固定 x=0；B 候选 x=3/4；g=1；占长上限 6；无侧壁附加隙。 */
export function seedToleranceMeasurements(): TolMeasurements {
  const fixed1: TolInterval = { nom: '1', lo: '1', hi: '1' };
  const long12: TolInterval = { nom: '1', lo: '1', hi: '2' };
  return {
    car: { L: '7', W: '1', H: '1' },
    g: '1',
    wallGap: { xMinus: '0', xPlus: '0', yMinus: '0', yPlus: '0', zMinus: '0', zPlus: '0' },
    lengthCap: '6',
    boxes: [
      {
        id: 'TA',
        name: '箱A（固定 x=0）',
        dims: [{ ...long12 }, { ...fixed1 }, { ...fixed1 }],
        allowedOrientations: ['XYZ'],
        candidates: [[0, 0]],
      },
      {
        id: 'TB',
        name: '箱B（x 候选 3 或 4）',
        dims: [{ ...long12 }, { ...fixed1 }, { ...fixed1 }],
        allowedOrientations: ['XYZ'],
        candidates: [[3, 0], [4, 0]],
      },
    ],
  };
}

export function seedToleranceState(): ToleranceState {
  return {
    version: 1,
    measVersion: 1,
    measurements: seedToleranceMeasurements(),
    planning: null,
    evidence: null,
    adopted: null,
    criterion: 'length-first',
  };
}

/** 从基础（名义整数）工程生成公差测量资产：整数三边 → 点区间 [d,d]（名义 d）；
 *  候选位置取该箱当前草稿摆放的 (x,y) 地板投影（z>0 的堆叠不带入公差模式）。
 *  这只是测量资产的起点；旧堆载不会因此宣称公差合格，必须重新枚举/检查并显式晋升。 */
export function toleranceMeasurementsFromProject(p: ProjectState): TolMeasurements {
  const wallGap = { xMinus: '0', xPlus: '0', yMinus: '0', yPlus: '0', zMinus: '0', zPlus: '0' } as Record<WallKey, string>;
  const boxes: TolBox[] = p.cargo.map((c) => {
    const pl = p.draft.find((d) => d.cargoId === c.id);
    const pt: [number, number] = pl ? [pl.pos[0], pl.pos[1]] : [0, 0];
    return {
      id: c.id,
      name: c.name,
      dims: c.dims.map((d) => ({ nom: String(d), lo: String(d), hi: String(d) })) as [TolInterval, TolInterval, TolInterval],
      allowedOrientations: [...c.allowedOrientations],
      candidates: [pt],
    };
  });
  return {
    car: { L: String(p.container.L), W: String(p.container.W), H: String(p.container.H) },
    g: '0',
    wallGap,
    lengthCap: null,
    boxes,
  };
}

/** 把基础工程草稿映射为公差固定方案（仅 x/y；z 一律 0），供“重新验证名义装载”。 */
export function nominalPlacementsFromProject(p: ProjectState): TolPlacement[] {
  return p.draft
    .filter((pl) => p.cargo.some((c) => c.id === pl.cargoId))
    .map((pl) => ({ boxId: pl.cargoId, orientation: pl.orientation, pos: [pl.pos[0], pl.pos[1]] as [number, number] }));
}

// ---------------------------------------------------------------------------
// 测量变更与确认资格撤销
// ---------------------------------------------------------------------------

export interface ExpansionDiff {
  expanded: boolean;
  reasons: string[];
}

/** 比较两份测量资产中“影响稳健性的范围”是否扩大（车厢保证缩小、g/壁隙增大、
 *  区间上界上移或下界下移）。名义值、准则、预算不在比较内。 */
export function diffMeasurements(before: TolMeasurements, after: TolMeasurements): ExpansionDiff {
  const reasons: string[] = [];
  const cmpRat = (a: string, b: string): number | null => {
    const ra = ratOrNull(a);
    const rb = ratOrNull(b);
    if (!ra || !rb) return null;
    return ra.cmp(rb);
  };
  (['L', 'W', 'H'] as const).forEach((k) => {
    const c = cmpRat(before.car[k], after.car[k]);
    if (c !== null && c > 0) reasons.push(`车厢保证尺寸 ${k} 由 ${before.car[k]} 缩小为 ${after.car[k]}`);
  });
  const cg = cmpRat(before.g, after.g);
  if (cg !== null && cg < 0) reasons.push(`安全隙 g 由 ${before.g} 增大为 ${after.g}`);
  for (const w of WALL_KEYS) {
    if (w === 'zMinus') continue;
    const c = cmpRat(before.wallGap[w], after.wallGap[w]);
    if (c !== null && c < 0) reasons.push(`${WALL_LABEL[w]}附加隙由 ${before.wallGap[w]} 增大为 ${after.wallGap[w]}`);
  }
  const beforeById = new Map(before.boxes.map((b) => [b.id, b]));
  for (const ab of after.boxes) {
    const bb = beforeById.get(ab.id);
    if (!bb) {
      reasons.push(`新增箱 ${ab.id}（测量范围扩大）`);
      continue;
    }
    for (let ax = 0; ax < 3; ax++) {
      const tag = `箱 ${ab.id} 源轴 ${'xyz'[ax]}`;
      const hiC = cmpRat(bb.dims[ax].hi, ab.dims[ax].hi);
      if (hiC !== null && hiC < 0) reasons.push(`${tag} 区间上界由 ${bb.dims[ax].hi} 扩大到 ${ab.dims[ax].hi}`);
      const loC = cmpRat(bb.dims[ax].lo, ab.dims[ax].lo);
      if (loC !== null && loC > 0) reasons.push(`${tag} 区间下界由 ${bb.dims[ax].lo} 下移到 ${ab.dims[ax].lo}`);
    }
  }
  for (const bb of before.boxes) {
    if (!after.boxes.some((ab) => ab.id === bb.id)) reasons.push(`箱 ${bb.id} 被移除（原采用方案缺件）`);
  }
  return { expanded: reasons.length > 0, reasons };
}

/** 测量资产变更后的新切片：版本递增；按“相对采用时快照是否扩范围”撤销或置待重判。
 *  候选规划/证据记录保留但绑定旧 measVersion，由界面标注失效、需重跑。 */
export function withUpdatedMeasurements(t: ToleranceState, next: TolMeasurements): ToleranceState {
  const measVersion = t.measVersion + 1;
  let adopted = t.adopted;
  if (adopted) {
    const diff = diffMeasurements(adopted.bound, next);
    adopted = {
      ...adopted,
      status: diff.expanded ? 'revoked' : 'stale',
      revokeReason: diff.expanded
        ? `测量范围扩大，当前确认资格已撤销：${diff.reasons.join('；')}。须按新区间重新枚举/检查并重新采用。`
        : '测量资产已调整（区间收紧或候选/姿态/配置变化），原采用方案须重新验证后晋升。',
    };
  }
  return { ...t, measVersion, measurements: next, adopted };
}

/** 依据一次独立检查结果构造采用记录（状态恒为 adopted，绑定当前 measVersion）。 */
export function buildAdopted(
  t: ToleranceState,
  placements: TolPlacement[],
  criterion: TolCriterion,
  report: PlanEvidence,
  nowIso: string,
): TolAdopted {
  return {
    measVersion: t.measVersion,
    adoptedAt: nowIso,
    criterion,
    signature: report.signature,
    placements: placements.map((p) => ({ ...p, pos: [p.pos[0], p.pos[1]] as [number, number] })),
    occupiedLength: report.occupiedLength,
    minNetGap: report.minPairGap,
    status: 'adopted',
    bound: structuredClone(t.measurements), // 采用时资产快照，用于后续扩范围判定
    evidence: report,
  };
}

// ---------------------------------------------------------------------------
// 导出 / 导入与独立复核
// ---------------------------------------------------------------------------

export interface TolExportBundle {
  format: typeof TOL_FORMAT;
  formatVersion: typeof TOL_FORMAT_VERSION;
  exportedAt: string;
  disclaimer: string;
  criterion: TolCriterion;
  measurements: TolMeasurements;
  planning: TolPlanningRecord | null;
  evidence: TolEvidenceRecord | null;
  adopted: TolAdopted | null;
}

export const TOL_DISCLAIMER = '地板公差装载模式为虚构数据演示：区间保证基于有理数最坏外廓，不构成真实运输安全依据。';

export function exportToleranceJSON(t: ToleranceState, nowIso: string = new Date().toISOString()): string {
  const bundle: TolExportBundle = {
    format: TOL_FORMAT,
    formatVersion: TOL_FORMAT_VERSION,
    exportedAt: nowIso,
    disclaimer: TOL_DISCLAIMER,
    criterion: t.criterion,
    measurements: t.measurements,
    planning: t.planning,
    evidence: t.evidence,
    adopted: t.adopted,
  };
  return JSON.stringify(bundle, null, 2);
}

export type TolImportResult =
  | { ok: true; state: ToleranceState; bundle: TolExportBundle }
  | { ok: false; error: string };

/** 导入公差 JSON：结构与资产合法性校验；任何文件内“合格/已采用”标签都不被直接信任。 */
export function importToleranceJSON(text: string): TolImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `JSON 解析失败：${(e as Error).message}` };
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: '文件内容不是 JSON 对象' };
  const root = raw as Record<string, unknown>;
  if (root.format !== TOL_FORMAT) return { ok: false, error: `format 不是 ${TOL_FORMAT}` };
  if (root.formatVersion !== TOL_FORMAT_VERSION) return { ok: false, error: `不支持的 formatVersion：${String(root.formatVersion)}` };
  const measurements = root.measurements as TolMeasurements | undefined;
  if (!measurements || typeof measurements !== 'object') return { ok: false, error: '缺少 measurements 测量资产' };
  const assetIssues = validateTolMeasurements(measurements);
  if (assetIssues.length > 0) return { ok: false, error: `测量资产不合法：${assetIssues.map((i) => i.message).join('；')}` };

  const planning = (root.planning ?? null) as TolPlanningRecord | null;
  const adopted = (root.adopted ?? null) as TolAdopted | null;
  const state: ToleranceState = {
    version: 1,
    measVersion: 1,
    measurements,
    planning: planning && Array.isArray(planning.candidates) ? planning : null,
    // 导入后证据由独立复核重新生成（见 reverifyToleranceExport），不沿用文件报告
    evidence: null,
    // 导入的采用方案一律回到“待重判”，必须在本应用内重新检查并采用
    adopted: adopted ? { ...adopted, status: 'stale', revokeReason: '来自文件导入；已用当前检查器独立复核，请重新确认采用。' } : null,
    criterion: root.criterion === 'gap-first' ? 'gap-first' : 'length-first',
  };
  return { ok: true, state, bundle: root as unknown as TolExportBundle };
}

export interface ReverifyReport {
  label: string;
  signature: string;
  report: PlanEvidence;
}

/**
 * 独立复核导出包：对包内证据方案、采用方案、以及候选规划中的【每一个】方案
 * 重新运行检查器（所有上界外廓、壁余量、逐对证据），返回逐方案报告与总体结论。
 * 这是“导出 JSON → 独立检查所有上界外廓”的入口；不读取包内 ok 标签。
 */
export function reverifyToleranceExport(text: string): { ok: boolean; errors: string[]; reports: ReverifyReport[] } {
  const imp = importToleranceJSON(text);
  if (!imp.ok) return { ok: false, errors: [imp.error], reports: [] };
  const { bundle } = imp;
  const m = bundle.measurements;
  const reports: ReverifyReport[] = [];
  const errors: string[] = [];
  const seenSig = new Set<string>();
  const addPlan = (label: string, placements: TolPlacement[] | undefined | null) => {
    if (!Array.isArray(placements) || placements.length === 0) return;
    const sig = placementSignature(placements);
    if (seenSig.has(sig)) return;
    seenSig.add(sig);
    const report = checkTolPlan(m, placements);
    reports.push({ label, signature: sig, report });
    if (!report.ok) errors.push(`${label}（${sig}）存在 ${report.issues.length} 项硬问题`);
  };
  if (bundle.evidence?.report?.placements) addPlan('证据方案', bundle.evidence.report.placements);
  if (bundle.adopted?.placements) addPlan('采用方案', bundle.adopted.placements);
  if (bundle.planning?.candidates) {
    bundle.planning.candidates.forEach((c, i) => addPlan(`候选 ${i + 1}`, c.placements));
  }
  return { ok: errors.length === 0, errors, reports };
}
