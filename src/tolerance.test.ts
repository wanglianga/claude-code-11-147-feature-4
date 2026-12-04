import { describe, expect, it } from 'vitest';
import { seedProject } from './project';
import { initAppState, reducer } from './store';
import type { ProjectState } from './types';
import { Rat } from './rational';
import {
  buildAdopted,
  checkTolPlan,
  defaultScenarioValues,
  diffMeasurements,
  enumerateTolPlans,
  evaluateScenario,
  exportToleranceJSON,
  importToleranceJSON,
  rankTolCandidates,
  paretoFront,
  reverifyToleranceExport,
  seedToleranceMeasurements,
  seedToleranceState,
  toleranceMeasurementsFromProject,
  nominalPlacementsFromProject,
  validateTolMeasurements,
  withUpdatedMeasurements,
  explainTolTradeoff,
  type TolCandidateSummary,
  type TolMeasurements,
  type TolPlacement,
  type TolPlanningRecord,
  type ToleranceState,
} from './tolerance';

const NOW = '2026-12-04T00:00:00.000Z';

function b3Placements(): TolPlacement[] {
  return [
    { boxId: 'TA', orientation: 'XYZ', pos: [0, 0] },
    { boxId: 'TB', orientation: 'XYZ', pos: [3, 0] },
  ];
}
function b4Placements(): TolPlacement[] {
  return [
    { boxId: 'TA', orientation: 'XYZ', pos: [0, 0] },
    { boxId: 'TB', orientation: 'XYZ', pos: [4, 0] },
  ];
}

function zeroWalls(): TolMeasurements['wallGap'] {
  return { xMinus: '0', xPlus: '0', yMinus: '0', yPlus: '0', zMinus: '0', zPlus: '0' };
}

async function sampleRecord(budget = 20000, criterion: 'length-first' | 'gap-first' = 'length-first'): Promise<TolPlanningRecord> {
  const m = seedToleranceMeasurements();
  const out = await enumerateTolPlans(m, { budget });
  return {
    measVersion: 1,
    ranAt: NOW,
    criterion,
    budget,
    checked: out.checked,
    totalCombos: out.totalCombos,
    exhausted: out.exhausted,
    aborted: out.aborted,
    complete: out.complete,
    feasibleCount: out.feasibleCount,
    infeasibleCount: out.infeasibleCount,
    candidates: out.candidates,
  };
}

describe('题目样例：7×1×1 双地板箱 [1,2]，g=1，占长上限6', () => {
  it('资产合法；B@3 占长5、最坏箱隙1（等于 g 通过）', () => {
    const m = seedToleranceMeasurements();
    expect(validateTolMeasurements(m)).toEqual([]);
    const r = checkTolPlan(m, b3Placements());
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.occupiedLength).toBe('5');
    expect(r.minPairGap).toBe('1');
    expect(r.pairs).toHaveLength(1);
    const pair = r.pairs[0];
    expect(pair.netGap).toBe('1');
    expect(pair.pass).toBe(true); // 等于 g 算通过
    expect(pair.bottleneckAxis).toBe(0);
    expect(pair.forming).toContain('x 轴');
    expect(pair.forming).toContain('3');
    expect(pair.forming).toContain('上界=2');
    // 六个壁每箱一条证据，共 12 条；横截恰好 1 与 W=H=1 共边，余量 0 且无附加隙
    expect(r.walls).toHaveLength(12);
    const yPlusB = r.walls.find((w) => w.boxId === 'TB' && w.wall === 'yPlus')!;
    expect(yPlusB.margin).toBe('0');
    expect(yPlusB.pass).toBe(true);
  });

  it('B@4 占长6、最坏箱隙2；两方案都保证可装', () => {
    const m = seedToleranceMeasurements();
    const r = checkTolPlan(m, b4Placements());
    expect(r.ok).toBe(true);
    expect(r.occupiedLength).toBe('6');
    expect(r.minPairGap).toBe('2');
    expect(r.pairs[0].netGap).toBe('2');
  });

  it('全量枚举穷尽 2 个组合；两准则分别推荐 B@3（占长优先）与 B@4（间隙优先+上限6）', async () => {
    const rec = await sampleRecord();
    expect(rec.totalCombos).toBe(2);
    expect(rec.complete).toBe(true);
    expect(rec.exhausted).toBe(false);
    expect(rec.feasibleCount).toBe(2);
    expect(rec.candidates).toHaveLength(2);

    const lenRank = rankTolCandidates(rec.candidates, 'length-first', Rat.parse('6'));
    expect(lenRank[0].placements.find((p) => p.boxId === 'TB')!.pos[0]).toBe(3);
    expect(lenRank[0].occupiedLength).toBe('5');

    const gapRank = rankTolCandidates(rec.candidates, 'gap-first', Rat.parse('6'));
    expect(gapRank[0].placements.find((p) => p.boxId === 'TB')!.pos[0]).toBe(4);
    expect(gapRank[0].minNetGap).toBe('2');

    const text = explainTolTradeoff(rec, 'length-first', seedToleranceMeasurements());
    expect(text).toContain('占长(最大外廓) 5');
    expect(text).toContain('最差箱隙 1');
    expect(text).toContain('占长(最大外廓) 6');
    expect(text).toContain('最差箱隙 2');
    expect(text).toContain('交换');
    expect(text).toContain('有限空间已穷尽');
  });

  it('间隙优先准则在更紧占长上限 5 内只选 B@3（B@4 占长6 被上限排除）', () => {
    const c3 = checkTolPlan(seedToleranceMeasurements(), b3Placements());
    const c4 = checkTolPlan(seedToleranceMeasurements(), b4Placements());
    const summaries = [
      { signature: c4.signature, placements: c4.placements, occupiedLength: c4.occupiedLength, minNetGap: c4.minPairGap, bottleneck: c4.bottleneck, capOk: true, vector: [0, 0, 0, 0, 4, 0] },
      { signature: c3.signature, placements: c3.placements, occupiedLength: c3.occupiedLength, minNetGap: c3.minPairGap, bottleneck: c3.bottleneck, capOk: true, vector: [0, 0, 0, 0, 3, 0] },
    ];
    const ranked = rankTolCandidates(summaries, 'gap-first', Rat.parse('5'));
    expect(ranked).toHaveLength(1);
    expect(ranked[0].occupiedLength).toBe('5');
  });

  it('Pareto 前沿保留“更短占长/更大余量”互不支配的交换点', () => {
    const mk = (sig: string, len: string, gap: string | null): TolCandidateSummary => ({
      signature: sig,
      placements: [],
      occupiedLength: len,
      minNetGap: gap,
      bottleneck: null,
      capOk: null,
      vector: [],
    });
    // 题目样例的两个交换点 (占长5,隙1) 与 (占长6,隙2) 互不支配，都在前沿
    const front = paretoFront([mk('s3', '5', '1'), mk('s4', '6', '2')]);
    expect(front.map((c) => c.signature).sort()).toEqual(['s3', 's4']);
    // 同占长但隙更大的 s5 支配 s3
    const dominated = paretoFront([mk('s3', '5', '1'), mk('s5', '5', '2')]);
    expect(dominated.map((c) => c.signature)).toEqual(['s5']);
  });

  it('枚举确定性：两次运行候选签名顺序一致', async () => {
    const a = await enumerateTolPlans(seedToleranceMeasurements());
    const b = await enumerateTolPlans(seedToleranceMeasurements());
    expect(a.candidates.map((c) => c.signature)).toEqual(b.candidates.map((c) => c.signature));
  });
});

describe('硬稳健条件：等于 g、壁余量、外廓越界', () => {
  it('箱隙恰好等于 g（含分数 g）判通过；小于 g 判失败', () => {
    const m: TolMeasurements = {
      car: { L: '10', W: '1', H: '1' },
      g: '1',
      wallGap: zeroWalls(),
      lengthCap: null,
      boxes: [
        { id: 'A', name: 'A', dims: [{ lo: '1', hi: '1' }, { lo: '1', hi: '1' }, { lo: '1', hi: '1' }], allowedOrientations: ['XYZ'], candidates: [[0, 0]] },
        { id: 'B', name: 'B', dims: [{ lo: '1', hi: '1' }, { lo: '1', hi: '1' }, { lo: '1', hi: '1' }], allowedOrientations: ['XYZ'], candidates: [[2, 0]] },
      ],
    };
    const plans: TolPlacement[] = [
      { boxId: 'A', orientation: 'XYZ', pos: [0, 0] },
      { boxId: 'B', orientation: 'XYZ', pos: [2, 0] },
    ];
    expect(checkTolPlan(m, plans).ok).toBe(true); // 2 − (0+1) = 1 = g
    m.g = '3/2';
    const r = checkTolPlan(m, plans);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'pair-gap-insufficient')).toBe(true);
    expect(r.pairs[0].forming).toContain('要求 ≥ g=3/2');
  });

  it('壁边余量不足：W=1 且箱 y 上界=1 贴壁，要求 yPlus 额外 g=1 时拒绝', () => {
    const m = seedToleranceMeasurements();
    m.wallGap.yPlus = '1';
    const r = checkTolPlan(m, b3Placements());
    expect(r.ok).toBe(false);
    const wallIssues = r.issues.filter((i) => i.code === 'wall-margin-insufficient');
    // W=1 时 A、B 的 y 上界都贴 yPlus=W 壁，两件都因额外隙 1 不足被标
    expect(wallIssues.length).toBe(2);
    expect(wallIssues.some((i) => i.boxIds.includes('TB'))).toBe(true);
    const yWall = r.walls.find((w) => w.boxId === 'TB' && w.wall === 'yPlus')!;
    expect(yWall.margin).toBe('0');
    expect(yWall.required).toBe('1');
    expect(yWall.pass).toBe(false);
    // 箱间最坏隙仍为 1（轴判定独立于壁附加隙）
    expect(r.pairs[0].pass).toBe(true);
  });

  it('壁余量恰好等于要求额外隙时通过（边界含等号）', () => {
    const m = seedToleranceMeasurements();
    m.wallGap.xPlus = '1'; // B@4 的 xPlus 余量 = 7-(4+2)=1
    const r = checkTolPlan(m, b4Placements());
    expect(r.ok).toBe(true);
    const w = r.walls.find((x) => x.boxId === 'TB' && x.wall === 'xPlus')!;
    expect(w.margin).toBe('1');
    expect(w.pass).toBe(true);
    m.wallGap.xPlus = '1.5';
    expect(checkTolPlan(m, b4Placements()).ok).toBe(false);
  });

  it('最大外廓越出保证车厢报 envelope-out-of-car（不自动放大车厢）', () => {
    const m = seedToleranceMeasurements();
    m.car.L = '5'; // B@4 最大 x 端 = 4+2 = 6 > 5
    const r = checkTolPlan(m, b4Placements());
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'envelope-out-of-car' && i.boxIds.includes('TB'))).toBe(true);
    // 资产本身合法（5 是正有理），只是方案不满足硬条件
    expect(validateTolMeasurements(m)).toEqual([]);
  });

  it('地板 z=0 接触不要求 g：H=1 且箱 z 上界=1 顶到顶壁也合法', () => {
    const m = seedToleranceMeasurements();
    m.wallGap.zPlus = '0';
    const r = checkTolPlan(m, b3Placements());
    expect(r.ok).toBe(true);
    const floor = r.walls.find((w) => w.wall === 'zMinus' && w.boxId === 'TA')!;
    expect(floor.margin).toBe('0');
    expect(floor.required).toBe('0');
    expect(floor.pass).toBe(true);
  });
});

describe('测量资产校验：区间端倒置、重复箱身份、非法输入', () => {
  it('区间端倒置（lo>hi）被拒绝且检查器不报合格', () => {
    const m = seedToleranceMeasurements();
    m.boxes[0].dims[0] = { nom: '1', lo: '2', hi: '1' };
    const issues = validateTolMeasurements(m);
    expect(issues.some((i) => i.code === 'interval-inverted')).toBe(true);
    const r = checkTolPlan(m, b3Placements());
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'interval-inverted')).toBe(true);
  });

  it('重复箱身份 id 被拒绝（重名允许、编号必须唯一）', () => {
    const m = seedToleranceMeasurements();
    m.boxes[1].id = 'TA';
    const issues = validateTolMeasurements(m);
    expect(issues.some((i) => i.code === 'duplicate-box-id' && i.boxIds[0] === 'TA')).toBe(true);
  });

  it('非法有理数/非正区间/空候选/非法姿态/车厢非正均报错', () => {
    const m = seedToleranceMeasurements();
    m.g = 'abc';
    expect(validateTolMeasurements(m).some((i) => i.code === 'bad-gap')).toBe(true);

    const m2 = seedToleranceMeasurements();
    m2.boxes[0].dims[1] = { lo: '0', hi: '1' };
    expect(validateTolMeasurements(m2).some((i) => i.code === 'interval-not-positive')).toBe(true);

    const m3 = seedToleranceMeasurements();
    m3.boxes[0].candidates = [];
    expect(validateTolMeasurements(m3).some((i) => i.code === 'empty-candidates')).toBe(true);

    const m4 = seedToleranceMeasurements();
    m4.boxes[0].allowedOrientations = ['NOPE' as never];
    expect(validateTolMeasurements(m4).some((i) => i.code === 'bad-orientation')).toBe(true);

    const m5 = seedToleranceMeasurements();
    m5.car.H = '-1';
    expect(validateTolMeasurements(m5).some((i) => i.code === 'bad-car-dim')).toBe(true);

    const m6 = seedToleranceMeasurements();
    m6.boxes[0].candidates = [[1.5, 0]];
    expect(validateTolMeasurements(m6).some((i) => i.code === 'bad-candidate')).toBe(true);
  });

  it('方案引用未声明位置/未知箱/非法姿态被独立检查标出', () => {
    const m = seedToleranceMeasurements();
    const badPos = b3Placements().map((p) => (p.boxId === 'TB' ? { ...p, pos: [9, 0] as [number, number] } : p));
    expect(checkTolPlan(m, badPos).issues.some((i) => i.code === 'placement-pos-not-declared')).toBe(true);
    const unknown: TolPlacement[] = [...b3Placements(), { boxId: 'GX', orientation: 'XYZ', pos: [0, 0] }];
    expect(checkTolPlan(m, unknown).issues.some((i) => i.code === 'placement-unknown-box')).toBe(true);
    const badOrient = b3Placements().map((p) => (p.boxId === 'TA' ? { ...p, orientation: 'YZX' as const } : p));
    expect(checkTolPlan(m, badOrient).issues.some((i) => i.code === 'placement-bad-orientation')).toBe(true);
    const missing = [b4Placements()[1]];
    expect(checkTolPlan(m, missing).issues.some((i) => i.code === 'missing-placement')).toBe(true);
  });
});

describe('姿态置换：区间轴随姿态重映射，结论随姿态改变', () => {
  const poseAsset = (): TolMeasurements => ({
    car: { L: '10', W: '3', H: '3' },
    g: '1',
    wallGap: zeroWalls(),
    lengthCap: null,
    boxes: [
      {
        id: 'PA', name: 'A',
        // 长边区间在源 y 轴
        dims: [{ nom: '1', lo: '1', hi: '1' }, { nom: '1', lo: '1', hi: '2' }, { nom: '1', lo: '1', hi: '1' }],
        allowedOrientations: ['XYZ', 'YXZ'],
        candidates: [[0, 0]],
      },
      {
        id: 'PB', name: 'B',
        dims: [{ nom: '1', lo: '1', hi: '1' }, { nom: '1', lo: '1', hi: '2' }, { nom: '1', lo: '1', hi: '1' }],
        allowedOrientations: ['XYZ', 'YXZ'],
        candidates: [[2, 0]],
      },
    ],
  });

  it('XYZ 时长边在 y（x 向短边），x 最坏隙 2−1=1=g 通过；YXZ 时长边置换到 x，隙 2−2=0 失败', () => {
    const m = poseAsset();
    const xyz: TolPlacement[] = [
      { boxId: 'PA', orientation: 'XYZ', pos: [0, 0] },
      { boxId: 'PB', orientation: 'XYZ', pos: [2, 0] },
    ];
    const yxz: TolPlacement[] = [
      { boxId: 'PA', orientation: 'YXZ', pos: [0, 0] },
      { boxId: 'PB', orientation: 'YXZ', pos: [2, 0] },
    ];
    const rXyz = checkTolPlan(m, xyz);
    expect(rXyz.ok).toBe(true);
    expect(rXyz.pairs[0].netGap).toBe('1');
    const rYxz = checkTolPlan(m, yxz);
    expect(rYxz.ok).toBe(false);
    expect(rYxz.issues.some((i) => i.code === 'pair-gap-insufficient')).toBe(true);
    expect(rYxz.pairs[0].netGap).toBe('0');
  });

  it('枚举把两种姿态都纳入：4 个姿态×候选组合中 2 个保证可装、2 个被硬条件排除', async () => {
    const out = await enumerateTolPlans(poseAsset(), { budget: 1000 });
    expect(out.totalCombos).toBe(4);
    expect(out.complete).toBe(true);
    expect(out.feasibleCount).toBe(2);
    expect(out.infeasibleCount).toBe(2);
    for (const c of out.candidates) {
      expect(checkTolPlan(poseAsset(), c.placements).ok).toBe(true);
    }
  });
});

describe('预算终止语义', () => {
  it('预算只够查 1/2 组合：exhausted、complete=false，已找到的 B@3 仍真实合格但不报最优', async () => {
    const out = await enumerateTolPlans(seedToleranceMeasurements(), { budget: 1 });
    expect(out.checked).toBe(2);
    expect(out.totalCombos).toBe(2);
    expect(out.exhausted).toBe(true);
    expect(out.complete).toBe(false);
    expect(out.candidates).toHaveLength(1);
    expect(out.candidates[0].placements.find((p) => p.boxId === 'TB')!.pos[0]).toBe(3);
    const rec = {
      candidates: out.candidates, complete: out.complete, exhausted: out.exhausted, aborted: out.aborted,
      checked: out.checked, totalCombos: out.totalCombos, budget: 1,
    };
    const text = explainTolTradeoff(rec, 'length-first', seedToleranceMeasurements());
    expect(text).toContain('未覆盖全部空间');
    expect(text).toContain('不报最优');
    expect(text).not.toContain('可证');
  });

  it('预算终止且预算内无合格候选：文案要求增大预算，不称无解', () => {
    const m = seedToleranceMeasurements();
    m.g = '10'; // 样例两方案最坏隙最多 2，全部不合格
    const rec = { candidates: [], complete: false, exhausted: true, aborted: false, checked: 1, totalCombos: 2, budget: 1 };
    const text = explainTolTradeoff(rec, 'length-first', m);
    expect(text).toContain('预算终止');
    expect(text).toContain('不能判定最优或无解');
  });

  it('空间穷尽且无候选时才报“在声明候选与区间下无解”，且引擎不改资产', async () => {
    const m = seedToleranceMeasurements();
    m.g = '10';
    const before = JSON.stringify(m);
    const out = await enumerateTolPlans(m, { budget: 100000 });
    expect(out.complete).toBe(true);
    expect(out.candidates).toHaveLength(0);
    expect(out.infeasibleCount).toBe(2);
    expect(JSON.stringify(m)).toBe(before); // 不自动缩箱/删件/放大车厢
    const text = explainTolTradeoff({ ...out, candidates: [] }, 'length-first', m);
    expect(text).toContain('没有满足硬稳健条件');
    expect(text).toContain('不会自动缩箱、删件或放大车厢');
  });

  it('取消信号使 complete=false（含开始前已取消与枚举中途取消）', async () => {
    // 开始前已置位：首个递归入口即退出
    const pre = await enumerateTolPlans(seedToleranceMeasurements(), { budget: 100000, signal: { aborted: true } });
    expect(pre.aborted).toBe(true);
    expect(pre.complete).toBe(false);
    expect(pre.candidates).toHaveLength(0);

    // 中途取消：构造 6 箱 × 4 候选 = 4096 组合，进度回调在第 2048 组合时置位
    const big = seedToleranceMeasurements();
    big.boxes = Array.from({ length: 6 }, (_, i): TolMeasurements['boxes'][number] => ({
      id: `TX${i + 1}`,
      name: `取消测试箱${i + 1}`,
      dims: [{ lo: '1', hi: '1' }, { lo: '1', hi: '1' }, { lo: '1', hi: '1' }],
      allowedOrientations: ['XYZ'],
      candidates: [[i, 0], [i + 10, 0], [i + 20, 0], [i + 30, 0]],
    }));
    const signal = { aborted: false };
    const mid = await enumerateTolPlans(big, {
      budget: 100000,
      signal,
      onProgress: () => {
        signal.aborted = true;
      },
    });
    expect(mid.aborted).toBe(true);
    expect(mid.complete).toBe(false);
  });
});

describe('确认资格与测量变更：扩大撤销、收紧可重判', () => {
  it('diffMeasurements 识别上界扩大/下界下移/车厢缩小/g 增大', () => {
    const base = seedToleranceMeasurements();
    const expanded = structuredClone(base);
    expanded.boxes[0].dims[0].hi = '3';
    expect(diffMeasurements(base, expanded).expanded).toBe(true);
    expect(diffMeasurements(base, expanded).reasons.join('；')).toContain('上界由 2 扩大到 3');

    const tightened = structuredClone(base);
    tightened.boxes[0].dims[0].hi = '1.5';
    tightened.boxes[1].dims[0].lo = '1';
    expect(diffMeasurements(base, tightened).expanded).toBe(false);

    const smallerCar = structuredClone(base);
    smallerCar.car.L = '6.5';
    expect(diffMeasurements(base, smallerCar).reasons.some((r) => r.includes('车厢保证尺寸 L'))).toBe(true);

    const biggerG = structuredClone(base);
    biggerG.g = '2';
    expect(diffMeasurements(base, biggerG).expanded).toBe(true);
  });

  it('采用 B@3 后扩大 A 纵长上界 → 资格 revoked；收紧回原区间 → stale，重新检查通过后可再采用', () => {
    let t = seedToleranceState();
    const report3 = checkTolPlan(t.measurements, b3Placements());
    expect(report3.ok).toBe(true);
    t = { ...t, adopted: buildAdopted(t, b3Placements(), 'length-first', report3, NOW) };
    expect(t.adopted!.status).toBe('adopted');

    // 扩大测量范围（A 上界 2→3）
    const expanded = structuredClone(t.measurements);
    expanded.boxes[0].dims[0].hi = '3';
    t = withUpdatedMeasurements(t, expanded);
    expect(t.measVersion).toBe(2);
    expect(t.adopted!.status).toBe('revoked');
    expect(t.adopted!.revokeReason).toContain('撤销');

    // 收紧到比采用快照更紧（A 上界 2→1.5）：相对 bound 不算扩大 → stale（可重判）
    const tightened = structuredClone(expanded);
    tightened.boxes[0].dims[0].hi = '1.5';
    t = withUpdatedMeasurements(t, tightened);
    expect(t.measVersion).toBe(3);
    expect(t.adopted!.status).toBe('stale');
    const recheck = checkTolPlan(t.measurements, t.adopted!.placements);
    expect(recheck.ok).toBe(true); // 更紧区间下 B@3 最坏隙 = 3-(0+1.5)=1.5 ≥ g=1
    t = { ...t, adopted: buildAdopted(t, t.adopted!.placements, 'length-first', recheck, NOW) };
    expect(t.adopted!.status).toBe('adopted');
    expect(t.adopted!.measVersion).toBe(3);
  });

  it('reducer 串联 tol/init → tol/planning → tol/adopt → tol/measurements 的持久化与撤销', async () => {
    let s = initAppState(seedProject());
    s = reducer(s, { type: 'tol/init', state: seedToleranceState() });
    expect(s.project.tolerance?.measurements.car.L).toBe('7');

    const rec = await sampleRecord();
    s = reducer(s, { type: 'tol/planning', record: rec });
    expect(s.project.tolerance?.planning?.candidates).toHaveLength(2);

    const report = checkTolPlan(s.project.tolerance!.measurements, b3Placements());
    const adopted = buildAdopted(s.project.tolerance!, b3Placements(), 'length-first', report, NOW);
    s = reducer(s, { type: 'tol/adopt', adopted });
    expect(s.project.tolerance?.adopted?.status).toBe('adopted');
    expect(s.project.tolerance?.evidence?.report.ok).toBe(true);

    // 刷新恢复等价：整个 ProjectState JSON 序列化后，公差四件套与逐对证据可重算通过
    const restored = JSON.parse(JSON.stringify(s.project)) as ProjectState;
    const rt = checkTolPlan(restored.tolerance!.measurements, restored.tolerance!.adopted!.placements);
    expect(rt.ok).toBe(true);
    expect(rt.pairs[0].netGap).toBe('1');
    expect(restored.tolerance!.planning?.candidates).toHaveLength(2);
    expect(restored.tolerance!.evidence?.report.pairs).toHaveLength(1);

    // 扩大区间经 reducer 提交 → 撤销资格；该动作可整笔 undo 回到 adopted
    const m2 = structuredClone(s.project.tolerance!.measurements);
    m2.boxes[0].dims[0].hi = '3';
    s = reducer(s, { type: 'tol/measurements', measurements: m2 });
    expect(s.project.tolerance!.adopted!.status).toBe('revoked');
    s = reducer(s, { type: 'undo' });
    expect(s.project.tolerance!.adopted!.status).toBe('adopted');
    expect(s.project.tolerance!.measVersion).toBe(1);

    // tol/adopt 本身也是一笔可撤销历史
    s = reducer(s, { type: 'undo' });
    expect(s.project.tolerance?.adopted).toBeNull();
  });
});

describe('导出 JSON 与独立复核', () => {
  async function builtState(): Promise<ToleranceState> {
    const t0 = seedToleranceState();
    const rec = await sampleRecord();
    const report = checkTolPlan(t0.measurements, b3Placements());
    const adopted = buildAdopted(t0, b3Placements(), 'length-first', report, NOW);
    return {
      ...t0,
      planning: rec,
      evidence: { signature: report.signature, measVersion: 1, ranAt: NOW, report },
      adopted,
    };
  }

  it('导出包含区间/姿态/固定位置/逐对证据；reverify 对全部方案独立重算通过', async () => {
    const t = await builtState();
    const json = exportToleranceJSON(t, NOW);
    const obj = JSON.parse(json);
    expect(obj.format).toBe('load3d-tolerance');
    expect(obj.measurements.boxes[0].dims[0].hi).toBe('2');
    expect(obj.planning.candidates.length).toBe(2);
    expect(obj.evidence.report.pairs[0].forming).toContain('上界=2');
    expect(obj.adopted.placements[1].pos).toEqual([3, 0]);

    const rev = reverifyToleranceExport(json);
    expect(rev.ok).toBe(true);
    // 证据/采用同为 B@3（签名去重），候选含 B@3 与 B@4 → 2 份不同方案报告，全部重算合格
    expect(rev.reports).toHaveLength(2);
    for (const r of rev.reports) expect(r.report.ok).toBe(true);
    const tbPos = rev.reports.map((r) => r.report.placements.find((p) => p.boxId === 'TB')!.pos[0]).sort((a, b) => a - b);
    expect(tbPos).toEqual([3, 4]);

    const imp = importToleranceJSON(json);
    expect(imp.ok).toBe(true);
    if (imp.ok) expect(imp.state.adopted?.status).toBe('stale'); // 文件标签不被直接信任
  });

  it('篡改 g 后独立复核失败；包内自带 ok 标签被忽略', async () => {
    const t = await builtState();
    const json = exportToleranceJSON(t, NOW);
    const tampered = JSON.parse(json);
    tampered.measurements.g = '100';
    const rev = reverifyToleranceExport(JSON.stringify(tampered));
    expect(rev.ok).toBe(false);
    expect(rev.errors.join('；')).toContain('硬问题');

    // 即使把文件里的证据/采用结论改成 ok，复核仍以重算为准（原样例数据未改 → 仍通过）
    const labeled = JSON.parse(json);
    labeled.adopted.evidence.ok = false;
    labeled.adopted.status = 'revoked';
    labeled.evidence.report.ok = false;
    const rev2 = reverifyToleranceExport(JSON.stringify(labeled));
    expect(rev2.ok).toBe(true);
  });

  it('导入拒绝非法格式与重复箱 id', () => {
    expect(importToleranceJSON('not-json').ok).toBe(false);
    expect(importToleranceJSON('{"format":"x"}').ok).toBe(false);
    const bad = seedToleranceState();
    bad.measurements.boxes[1].id = 'TA';
    const res = importToleranceJSON(exportToleranceJSON(bad, NOW));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('重复');
  });
});

describe('合法尺寸情景预览（不替代区间保证）', () => {
  it('默认情景取名义值；自定义情景值精确映射，检查器仍只认上界保证', () => {
    const m = seedToleranceMeasurements();
    const placements = b3Placements();
    const def = defaultScenarioValues(m);
    expect(def.TA[0]).toBe('1');
    const view = evaluateScenario(m, placements, def);
    // 名义纵长均 1：A 端 1、B@3 端 4 → 占长 4；情景 x 隙 = 3−(0+1)=2
    expect(view.occupiedLength).toBe('4');
    expect(view.pairGaps[0].gap).toBe('2');

    const custom = defaultScenarioValues(m);
    custom.TA[0] = '3/2'; // 合法区间 [1,2] 内
    const view2 = evaluateScenario(m, placements, custom);
    expect(view2.pairGaps[0].gap).toBe('3/2'); // 3 − 1.5
    // 区间保证结论不变：最坏（A 上界 2）隙仍为 1
    expect(checkTolPlan(m, placements).pairs[0].netGap).toBe('1');
  });
});

describe('与基础名义装载的关系：旧堆载不直接宣称公差合格', () => {
  it('名义并排布局（2×2×2，g=0）可经重新验证进入公差模式；堆叠投影到同位则失败', () => {
    const p = seedProject();
    // 先放入基础模式的“先最低堆高”并排草稿
    let s = initAppState(p);
    s = reducer(s, {
      type: 'draft/set',
      placements: [
        { cargoId: 'BX-01', pos: [0, 0, 0], orientation: 'XYZ', supportId: null },
        { cargoId: 'BX-02', pos: [2, 0, 0], orientation: 'XYZ', supportId: null },
      ],
    });
    const m = toleranceMeasurementsFromProject(s.project);
    expect(m.car).toEqual({ L: '6', W: '2', H: '4' });
    expect(m.boxes.map((b) => b.dims[0].lo)).toEqual(['2', '2']);
    expect(m.boxes.map((b) => b.candidates)).toEqual([[[0, 0]], [[2, 0]]]);
    const plans = nominalPlacementsFromProject(s.project);
    const r = checkTolPlan(m, plans);
    expect(r.ok).toBe(true); // 并排共面隙 0 ≥ g=0（接触允许）

    // 堆叠草稿（上层 z=2）映射为地板投影后两箱同位 → 公差硬条件失败
    const stacked = initAppState(seedProject());
    const s2 = reducer(stacked, {
      type: 'draft/set',
      placements: [
        { cargoId: 'BX-01', pos: [0, 0, 0], orientation: 'XYZ', supportId: null },
        { cargoId: 'BX-02', pos: [0, 0, 2], orientation: 'XYZ', supportId: 'BX-01' },
      ],
    });
    const m2 = toleranceMeasurementsFromProject(s2.project);
    const r2 = checkTolPlan(m2, nominalPlacementsFromProject(s2.project));
    expect(r2.ok).toBe(false);
    expect(r2.issues.some((i) => i.code === 'pair-gap-insufficient')).toBe(true);
  });
});
