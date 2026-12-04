import { useEffect, useMemo, useRef, useState } from 'react';
import { Rat } from '../rational';
import { Action } from '../store';
import { OrientationKey } from '../types';
import TolPlanView, { TolViewMode } from './TolPlanView';
import {
  buildAdopted,
  checkTolPlan,
  defaultScenarioValues,
  enumerateTolPlans,
  explainTolTradeoff,
  exportToleranceJSON,
  importToleranceJSON,
  rankTolCandidates,
  reverifyToleranceExport,
  seedToleranceMeasurements,
  seedToleranceState,
  toleranceMeasurementsFromProject,
  nominalPlacementsFromProject,
  validateTolMeasurements,
  WALL_KEYS,
  WALL_LABEL,
  type PairEvidence,
  type PlanEvidence,
  type TolBox,
  type TolCandidateSummary,
  type TolCriterion,
  type TolMeasurements,
  type ToleranceState,
  type WallKey,
} from '../tolerance';
import type { ProjectState } from '../types';

interface Props {
  project: ProjectState;
  dispatch: React.Dispatch<Action>;
}

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 有理数提交字段：失焦/回车时精确解析并规范化；非法输入标红且不提交。 */
function RatInput({
  label,
  value,
  onCommit,
  positive,
  nonNegative,
  allowEmpty,
  compact,
  title,
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
  positive?: boolean;
  nonNegative?: boolean;
  allowEmpty?: boolean;
  compact?: boolean;
  title?: string;
}) {
  const [text, setText] = useState(value);
  const [err, setErr] = useState(false);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const t = text.trim();
    if (allowEmpty && t === '') {
      setErr(false);
      onCommit('');
      return;
    }
    try {
      const r = Rat.parse(t);
      if (positive && !r.isPositive()) throw new Error('sign');
      if (nonNegative && r.cmp(Rat.zero()) < 0) throw new Error('sign');
      setErr(false);
      const canon = r.toString();
      if (canon !== value) onCommit(canon);
      else setText(canon);
    } catch {
      setErr(true);
    }
  };
  return (
    <div className={`field tol-rat-field${compact ? ' compact' : ''}`} title={title}>
      {label ? <label>{label}</label> : null}
      <input
        className={err ? 'invalid' : ''}
        value={text}
        inputMode="decimal"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
}

function TextCommitInput({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const t = text.trim();
    if (t && t !== value) onCommit(t);
    else setText(value);
  };
  return (
    <div className="field">
      <label>{label}</label>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
}

/** 有限整数候选位置编辑："0,0; 3,0; 4,0"。 */
function CandidatesInput({ value, onCommit }: { value: Array<[number, number]>; onCommit: (cs: Array<[number, number]>) => void }) {
  const canonText = (cs: Array<[number, number]>) => cs.map((c) => `${c[0]},${c[1]}`).join('; ');
  const [text, setText] = useState(canonText(value));
  const [err, setErr] = useState(false);
  useEffect(() => setText(canonText(value)), [value]);
  const commit = () => {
    const parts = text.split(/[;；]/).map((s) => s.trim()).filter(Boolean);
    const cs: Array<[number, number]> = [];
    for (const p of parts) {
      const m = p.match(/^(-?\d+)\s*[,，]\s*(-?\d+)$/);
      if (!m) {
        setErr(true);
        return;
      }
      cs.push([Number(m[1]), Number(m[2])]);
    }
    if (cs.length === 0) {
      setErr(true);
      return;
    }
    setErr(false);
    if (canonText(cs) !== canonText(value)) onCommit(cs);
    else setText(canonText(cs));
  };
  return (
    <div className="field tol-cand-field">
      <label>候选位 x,y</label>
      <input
        className={err ? 'invalid' : ''}
        value={text}
        placeholder="如 0,0; 3,0; 4,0"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      {err && <span className="tol-err">需为整数对，分号分隔</span>}
    </div>
  );
}

function BoxEditor({
  box,
  defaultOpen,
  onUpdate,
  onInterval,
  onCandidates,
  onToggleOrient,
  onRemove,
}: {
  box: TolBox;
  defaultOpen?: boolean;
  onUpdate: (patch: Partial<TolBox>) => void;
  onInterval: (axis: number, field: 'nom' | 'lo' | 'hi', v: string) => void;
  onCandidates: (cs: Array<[number, number]>) => void;
  onToggleOrient: (key: OrientationKey) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <div className={`tol-box-card${open ? ' open' : ''}`}>
      <button type="button" className="tol-box-head" onClick={() => setOpen((o) => !o)}>
        <span className="tol-box-title">
          <b>{box.id}</b> {box.name}
        </span>
        <span className="small tol-box-summary">
          {box.dims.map((iv) => `[${iv.lo},${iv.hi}]`).join(' ')} · 候选 {box.candidates.length} · 姿态 {box.allowedOrientations.length}
        </span>
        <span className="tol-chevron">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="tol-box-body">
          <TextCommitInput label="编号 id" value={box.id} onCommit={(id) => onUpdate({ id })} />
          <TextCommitInput label="名称" value={box.name} onCommit={(name) => onUpdate({ name })} />
          <div className="tol-interval-head">三边正有理闭区间（源 x/y/z；姿态为轴置换）</div>
          {[0, 1, 2].map((axis) => (
            <div className="tol-interval-row" key={axis}>
              <span className="tol-axis-tag">源 {'xyz'[axis]}</span>
              {(['nom', 'lo', 'hi'] as const).map((f) => (
                <span className="tol-iv-input" key={f} title={f === 'nom' ? '铭牌名义值（须在区间内，仅用于名义视图）' : f === 'lo' ? '区间下界（含，正有理数）' : '区间上界（含，正有理数）'}>
                  <span>{f === 'nom' ? '名义' : f === 'lo' ? '下界' : '上界'}</span>
                  <RatInput
                    label=""
                    compact
                    allowEmpty={f === 'nom'}
                    positive={f !== 'nom'}
                    value={box.dims[axis][f] ?? ''}
                    onCommit={(v) => onInterval(axis, f, v)}
                  />
                </span>
              ))}
            </div>
          ))}
          <div className="field" style={{ alignItems: 'flex-start' }}>
            <label>允许姿态</label>
            <div className="orient-grid">
              {(['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'] as OrientationKey[]).map((k) => (
                <label key={k}>
                  <input type="checkbox" checked={box.allowedOrientations.includes(k)} onChange={() => onToggleOrient(k)} />
                  {k}
                </label>
              ))}
            </div>
          </div>
          <CandidatesInput value={box.candidates} onCommit={onCandidates} />
          <div className="btn-row">
            <button className="danger" onClick={onRemove}>
              删除此箱
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function PairRow({ pair, active, onClick }: { pair: PairEvidence; active: boolean; onClick: () => void }) {
  return (
    <div className={`tol-pair-row${active ? ' active' : ''}`} onClick={onClick}>
      <div>
        <b>{pair.key}</b>{' '}
        <span style={{ color: pair.pass ? 'var(--ok)' : 'var(--danger)', fontWeight: 700 }}>
          净隙 {pair.netGap} {pair.pass ? '✓ ≥g' : '✗ <g'}
        </span>{' '}
        <span className="small">瓶颈轴 {'xyz'[pair.bottleneckAxis]}</span>
      </div>
      <div className="mono small">
        {pair.axes.map((a) => `${a.axisName}: sep=${a.sep}(${a.direction})`).join('　')}
      </div>
      <div className="small tol-forming">{pair.forming}</div>
    </div>
  );
}

function CandidateRow({
  c,
  index,
  recommended,
  active,
  adoptedSig,
  onInspect,
  onAdopt,
}: {
  c: TolCandidateSummary;
  index: number;
  recommended: boolean;
  active: boolean;
  adoptedSig: string | null;
  onInspect: (c: TolCandidateSummary) => void;
  onAdopt: (c: TolCandidateSummary) => void;
}) {
  return (
    <div className={`candidate${recommended ? ' best' : ''}${active ? ' tol-cand-active' : ''}`} onClick={() => onInspect(c)}>
      <div>
        <b>候选 #{index + 1}</b>
        {recommended && '（当前准则推荐）'}
        {adoptedSig === c.signature && <span style={{ color: 'var(--ok)', fontWeight: 700 }}> · 已采用</span>}
      </div>
      <div className="mono" style={{ margin: '4px 0' }}>
        {c.placements
          .slice()
          .sort((a, b) => a.boxId.localeCompare(b.boxId, undefined, { numeric: true }))
          .map((p) => `${p.boxId}@(${p.pos.join(',')})${p.orientation}`)
          .join('  ')}
      </div>
      <div className="small">
        占长(最大外廓) {c.occupiedLength} · 最差箱隙 {c.minNetGap ?? '—'}
        {c.capOk === false && <span style={{ color: 'var(--warn)' }}> · 超出占长上限</span>}
        {c.bottleneck && ` · 瓶颈 ${c.bottleneck.a}⟷${c.bottleneck.b}@${'xyz'[c.bottleneck.axis]}（${c.bottleneck.netGap}）`}
      </div>
      <div className="btn-row" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => onInspect(c)}>查看证据/图</button>
        <button className="primary" onClick={() => onAdopt(c)}>
          采用此方案
        </button>
      </div>
    </div>
  );
}

/** 公差地板装载工作台：测量资产、候选规划、稳健证据、采用方案四件套分别保存于 project.tolerance。 */
export default function TolerancePanel({ project, dispatch }: Props) {
  const tol = project.tolerance ?? null;
  const [budget, setBudget] = useState(20000);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ checked: 0, total: 0 });
  const abortRef = useRef<{ aborted: boolean } | null>(null);
  const [selectedSig, setSelectedSig] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<TolViewMode>('max');
  const [selectedPairKey, setSelectedPairKey] = useState<string | null>(null);
  const [openBoxId, setOpenBoxId] = useState<string | null>(null);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [scenario, setScenario] = useState<Record<string, [string, string, string]>>(() =>
    defaultScenarioValues(project.tolerance?.measurements ?? seedToleranceMeasurements()),
  );

  // 首次打开公差页：自动载入题目样例切片（仅一次；已有切片/恢复工程不覆盖）
  useEffect(() => {
    if (!project.tolerance) dispatch({ type: 'tol/init', state: seedToleranceState() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.tolerance]);

  const measurements: TolMeasurements = tol?.measurements ?? seedToleranceMeasurements();

  const assetIssues = useMemo(() => validateTolMeasurements(measurements), [measurements]);
  const assetValid = assetIssues.length === 0;

  const capRat = useMemo(() => {
    try {
      return measurements.lengthCap && String(measurements.lengthCap).trim() ? Rat.parse(measurements.lengthCap) : null;
    } catch {
      return null;
    }
  }, [measurements.lengthCap]);

  const ranked = useMemo(
    () => (tol?.planning ? rankTolCandidates(tol.planning.candidates, tol.criterion, capRat) : []),
    [tol?.planning, tol?.criterion, capRat],
  );
  const selectedSummary = ranked.find((c) => c.signature === selectedSig) ?? null;

  const inspectedReport: PlanEvidence | null = useMemo(() => {
    if (selectedSummary) {
      try {
        return checkTolPlan(measurements, selectedSummary.placements);
      } catch {
        return null;
      }
    }
    if (tol?.evidence) return tol.evidence.report;
    if (tol?.adopted) return tol.adopted.evidence;
    return null;
  }, [selectedSummary, measurements, tol?.evidence, tol?.adopted]);

  if (!tol) {
    return <div className="small" style={{ padding: 12 }}>正在初始化地板公差装载模式…</div>;
  }

  const planningFresh = tol.planning !== null && tol.planning.measVersion === tol.measVersion;
  const adoptedFresh = tol.adopted !== null && tol.adopted.status === 'adopted' && tol.adopted.measVersion === tol.measVersion;

  // ---------- 资产编辑 ----------
  const commitMeasurements = (next: TolMeasurements) => dispatch({ type: 'tol/measurements', measurements: next });
  const setCarDim = (k: 'L' | 'W' | 'H', v: string) =>
    commitMeasurements({ ...measurements, car: { ...measurements.car, [k]: v } });
  const setG = (v: string) => commitMeasurements({ ...measurements, g: v });
  const setWall = (w: WallKey, v: string) =>
    commitMeasurements({ ...measurements, wallGap: { ...measurements.wallGap, [w]: v } });
  const setCap = (v: string) =>
    commitMeasurements({ ...measurements, lengthCap: v.trim() === '' ? null : v });

  const updateBox = (id: string, patch: Partial<TolBox>) =>
    commitMeasurements({ ...measurements, boxes: measurements.boxes.map((b) => (b.id === id ? { ...b, ...patch, id: b.id } : b)) });

  const updateInterval = (boxId: string, axis: number, field: 'nom' | 'lo' | 'hi', v: string) => {
    const box = measurements.boxes.find((b) => b.id === boxId);
    if (!box) return;
    const dims = box.dims.map((iv, i) => {
      if (i !== axis) return iv;
      if (field === 'nom' && v.trim() === '') {
        const { nom: _nom, ...rest } = iv;
        void _nom;
        return rest;
      }
      return { ...iv, [field]: v };
    }) as TolBox['dims'];
    updateBox(boxId, { dims });
  };

  const toggleOrient = (boxId: string, key: OrientationKey) => {
    const box = measurements.boxes.find((b) => b.id === boxId);
    if (!box) return;
    const has = box.allowedOrientations.includes(key);
    const next = has ? box.allowedOrientations.filter((k) => k !== key) : [...box.allowedOrientations, key];
    if (next.length === 0) return; // 至少保留一种姿态
    updateBox(boxId, { allowedOrientations: next });
  };

  const addBox = () => {
    const ids = new Set(measurements.boxes.map((b) => b.id));
    let n = measurements.boxes.length + 1;
    let id = `TOL-${String(n).padStart(2, '0')}`;
    while (ids.has(id)) {
      n += 1;
      id = `TOL-${String(n).padStart(2, '0')}`;
    }
    const box: TolBox = {
      id,
      name: `公差箱${id}`,
      dims: [
        { nom: '1', lo: '1', hi: '1' },
        { nom: '1', lo: '1', hi: '1' },
        { nom: '1', lo: '1', hi: '1' },
      ],
      allowedOrientations: ['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'],
      candidates: [[0, 0]],
    };
    commitMeasurements({ ...measurements, boxes: [...measurements.boxes, box] });
    setOpenBoxId(id);
  };

  const removeBox = (id: string) => {
    if (!window.confirm(`删除公差箱 ${id}？规划/证据需重新运行；该操作可撤销。`)) return;
    commitMeasurements({ ...measurements, boxes: measurements.boxes.filter((b) => b.id !== id) });
  };

  const loadSample = () => {
    dispatch({ type: 'tol/init', state: seedToleranceState() });
    setSelectedSig(null);
    setSelectedPairKey(null);
    setImportMsg(null);
  };

  const bridgeFromProject = () => {
    const m = toleranceMeasurementsFromProject(project);
    const state: ToleranceState = {
      version: 1,
      measVersion: 1,
      measurements: m,
      planning: null,
      evidence: null,
      adopted: null,
      criterion: tol.criterion,
    };
    dispatch({ type: 'tol/init', state });
    setSelectedSig(null);
    setSelectedPairKey(null);
    // 若名义工程已有草稿，立即对其地板投影做一次独立复核并保存证据（不自动晋升采用）
    const plans = nominalPlacementsFromProject(project);
    if (plans.length > 0) {
      const report = checkTolPlan(m, plans);
      dispatch({
        type: 'tol/evidence',
        record: { signature: report.signature, measVersion: 1, ranAt: new Date().toISOString(), report },
      });
    }
  };

  const onImportFile = async (file: File) => {
    const text = await file.text();
    const res = importToleranceJSON(text);
    if (!res.ok) {
      setImportMsg(`导入失败：${res.error}`);
      return;
    }
    const rev = reverifyToleranceExport(text);
    const summary = `已导入公差资产（${res.state.measurements.boxes.length} 箱）；独立复核 ${rev.reports.length} 份方案：${
      rev.ok ? '所有上界外廓/壁余量/逐对证据均通过' : `发现 ${rev.errors.length} 类硬问题`
    }。文件中的采用标签不被信任，已置为待重判。`;
    if (!window.confirm(`${summary}\n\n将替换当前公差切片，是否继续？`)) {
      setImportMsg('已取消导入。');
      return;
    }
    dispatch({ type: 'tol/load', state: res.state });
    setImportMsg(summary);
    setSelectedSig(null);
    setSelectedPairKey(null);
  };

  // ---------- 枚举 / 检查 / 采用 ----------
  const run = async () => {
    if (!assetValid) {
      alert(`测量资产存在 ${assetIssues.length} 项错误，请先修正（见资产错误清单）。`);
      return;
    }
    setRunning(true);
    setProgress({ checked: 0, total: 0 });
    const signal = { aborted: false };
    abortRef.current = signal;
    try {
      const out = await enumerateTolPlans(measurements, {
        budget,
        signal,
        onProgress: (c, t) => setProgress({ checked: c, total: t }),
      });
      const rankedNow = rankTolCandidates(out.candidates, tol.criterion, capRat);
      const record = {
        measVersion: tol.measVersion,
        ranAt: new Date().toISOString(),
        criterion: tol.criterion,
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
      dispatch({ type: 'tol/planning', record });
      if (rankedNow[0]) {
        const top = rankedNow[0];
        setSelectedSig(top.signature);
        const report = checkTolPlan(measurements, top.placements);
        dispatch({
          type: 'tol/evidence',
          record: { signature: report.signature, measVersion: tol.measVersion, ranAt: new Date().toISOString(), report },
        });
      } else {
        setSelectedSig(null);
      }
    } catch (e) {
      alert(`公差枚举出错：${(e as Error).message}`);
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const inspectCandidate = (c: TolCandidateSummary) => {
    setSelectedSig(c.signature);
    const report = checkTolPlan(measurements, c.placements);
    dispatch({
      type: 'tol/evidence',
      record: { signature: c.signature, measVersion: tol.measVersion, ranAt: new Date().toISOString(), report },
    });
  };

  const adoptCandidate = (c: TolCandidateSummary) => {
    const report = checkTolPlan(measurements, c.placements);
    if (!report.ok) {
      alert('该候选未通过独立稳健检查，不能采用。');
      return;
    }
    dispatch({
      type: 'tol/adopt',
      adopted: buildAdopted(tol, c.placements, tol.criterion, report, new Date().toISOString()),
    });
    setSelectedPairKey(null);
  };

  const readoptCurrent = () => {
    if (!tol.adopted) return;
    const report = checkTolPlan(measurements, tol.adopted.placements);
    if (!report.ok) {
      alert(`当前采用方案在现行资产下仍有 ${report.issues.length} 项硬问题：\n${report.issues.map((i) => i.message).join('\n')}`);
      return;
    }
    dispatch({
      type: 'tol/adopt',
      adopted: buildAdopted(tol, tol.adopted.placements, tol.adopted.criterion, report, new Date().toISOString()),
    });
  };

  const presetScenario = (kind: 'nom' | 'lo' | 'hi') => {
    const next: Record<string, [string, string, string]> = {};
    for (const b of measurements.boxes) {
      next[b.id] = b.dims.map((iv) => (kind === 'nom' ? iv.nom ?? iv.lo : kind === 'lo' ? iv.lo : iv.hi)) as [
        string,
        string,
        string,
      ];
    }
    setScenario(next);
  };
  const setScenarioVal = (id: string, axis: number, v: string) => {
    setScenario((s) => {
      const base = s[id] ?? defaultScenarioValues(measurements)[id] ?? ['1', '1', '1'];
      const arr: [string, string, string] = [base[0], base[1], base[2]];
      arr[axis] = v;
      return { ...s, [id]: arr };
    });
  };

  const adoptedSig = tol.adopted?.signature ?? null;

  return (
    <div className="tol-panel">
      <div className="section">
        <h4>地板公差装载模式</h4>
        <div className="small">
          不依赖轴载/吊移：所有箱恒在 z=0、不堆叠。每箱三个尺寸为<b>正有理闭区间</b>，允许姿态是区间轴的置换，实际尺寸可在区间内独立变化；
          位置仅限各箱声明的<b>有限整数候选</b>，箱位固定。硬条件：最大外廓落在车厢“最小保证”尺寸内、逐壁余量（可指定附加 g，地板不要 g）、
          任意两箱至少一轴最坏有向分离 ≥ g（等于 g 通过）。预算未查完不报最优/无解；系统不自动缩箱、删件或放大车厢。
        </div>
        <div className="btn-row">
          <button onClick={loadSample}>载入题目样例 7×1×1</button>
          <button onClick={bridgeFromProject}>从当前名义工程生成资产</button>
          <button onClick={() => fileRef.current?.click()}>导入公差 JSON…</button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImportFile(f);
              e.target.value = '';
            }}
          />
        </div>
        {importMsg && <div className="ok-box">{importMsg}</div>}
      </div>

      <div className="section">
        <h4>方案视图（名义 / 最大外廓 / 合法情景）</h4>
        <div className="tol-view-switch">
          {(
            [
              ['nominal', '名义'],
              ['max', '最大外廓'],
              ['scenario', '合法尺寸情景'],
            ] as [TolViewMode, string][]
          ).map(([m, label]) => (
            <button key={m} className={viewMode === m ? 'active' : ''} onClick={() => setViewMode(m)}>
              {label}
            </button>
          ))}
        </div>
        {viewMode === 'scenario' && (
          <div className="tol-scenario-box">
            <div className="btn-row">
              <span className="small">情景取值（源轴实际尺寸）：</span>
              <button onClick={() => presetScenario('nom')}>全名义</button>
              <button onClick={() => presetScenario('lo')}>全下界</button>
              <button onClick={() => presetScenario('hi')}>全上界</button>
            </div>
            {measurements.boxes.map((b) => (
              <div className="tol-scenario-row" key={b.id}>
                <span className="mono">{b.id}</span>
                {[0, 1, 2].map((ax) => (
                  <input
                    key={ax}
                    className="tol-scenario-input"
                    value={scenario[b.id]?.[ax] ?? b.dims[ax].nom ?? b.dims[ax].lo}
                    onChange={(e) => setScenarioVal(b.id, ax, e.target.value)}
                    title={`${b.id} 源 ${'xyz'[ax]} 实际值（应在 [${b.dims[ax].lo}, ${b.dims[ax].hi}]）`}
                  />
                ))}
              </div>
            ))}
            <div className="small">情景仅为某一合法尺寸的预览，不能替代全部区间的最坏保证；保证结论始终按上界重算。</div>
          </div>
        )}
        <TolPlanView
          measurements={measurements}
          placements={inspectedReport?.placements ?? null}
          viewMode={viewMode}
          scenario={scenario}
          evidence={inspectedReport}
          selectedPairKey={selectedPairKey}
          onSelectPair={setSelectedPairKey}
        />
        <div className="small">点击图中隙标注或下方箱对行，可定位形成最坏间隔的具体箱对与上界。</div>
      </div>

      {assetIssues.length > 0 && (
        <div className="warn-box">
          <b>测量资产错误（{assetIssues.length}），枚举与采用已阻止：</b>
          <ul className="tol-issue-list">
            {assetIssues.slice(0, 12).map((i, idx) => (
              <li key={idx}>
                <span className="code">{i.code}</span> {i.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="section">
        <h4>测量资产 / 硬条件参数</h4>
        <div className="tol-config-grid">
          <RatInput label="车长 L" value={measurements.car.L} positive onCommit={(v) => setCarDim('L', v)} title="车厢正有理最小保证长（x）" />
          <RatInput label="车宽 W" value={measurements.car.W} positive onCommit={(v) => setCarDim('W', v)} title="车厢正有理最小保证宽（y）" />
          <RatInput label="车高 H" value={measurements.car.H} positive onCommit={(v) => setCarDim('H', v)} title="车厢正有理最小保证高（z）" />
          <RatInput label="安全隙 g" value={measurements.g} nonNegative onCommit={setG} title="任意两箱至少一轴最坏间隔不小于 g（等于 g 通过）" />
          <RatInput label="占长上限" value={measurements.lengthCap ?? ''} allowEmpty positive onCommit={setCap} title="按最大外廓算的 x 占长上限；间隙优先准则在该上限内择优，留空不限" />
        </div>
        <div className="tol-wall-grid">
          {WALL_KEYS.filter((w) => w !== 'zMinus').map((w) => (
            <RatInput
              key={w}
              label={WALL_LABEL[w]}
              value={measurements.wallGap[w]}
              nonNegative
              compact
              onCommit={(v) => setWall(w, v)}
              title="该壁需额外保留的安全隙（非负）；壁余量独立列出"
            />
          ))}
        </div>
        <div className="small" style={{ marginBottom: 6 }}>
          地板 z=0 接触不要求 g（所有箱落地）。
        </div>
        <div className="field">
          <label>应用准则</label>
          <select value={tol.criterion} onChange={(e) => dispatch({ type: 'tol/criterion', criterion: e.target.value as TolCriterion })}>
            <option value="length-first">占长优先：先压缩最大外廓占长，再扩大最差箱隙</option>
            <option value="gap-first">间隙优先：占长上限内先最大最小净隙，再最小占长</option>
          </select>
        </div>
        <div className="field">
          <label>枚举预算(组合数)</label>
          <input
            type="number"
            min={1}
            step={1000}
            value={budget}
            onChange={(e) => setBudget(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
          />
        </div>
        <div className="btn-row">
          {!running ? (
            <button className="primary" disabled={!assetValid} onClick={() => void run()}>
              开始枚举候选
            </button>
          ) : (
            <button className="danger" onClick={() => abortRef.current && (abortRef.current.aborted = true)}>
              取消枚举
            </button>
          )}
        </div>
        {running && (
          <>
            <div className="progress">
              <div style={{ width: `${progress.total ? Math.min(100, (progress.checked / progress.total) * 100) : 0}%` }} />
            </div>
            <div className="small">
              已查 {progress.checked.toLocaleString()} / {progress.total.toLocaleString()} 个组合
            </div>
          </>
        )}
        <div className="small">枚举空间 = 各箱（允许姿态数 × 声明候选数）的乘积；逐组合经独立检查器复核。</div>
      </div>

      <div className="section">
        <h4>箱测量资产（{measurements.boxes.length}）</h4>
        <div className="btn-row">
          <button onClick={addBox}>+ 添加公差箱</button>
          <button onClick={() => setOpenBoxId(measurements.boxes[0]?.id ?? null)}>展开首箱</button>
        </div>
        {measurements.boxes.map((b, i) => (
          <BoxEditor
            key={b.id}
            box={b}
            defaultOpen={i === 0 && openBoxId === null}
            onUpdate={(patch) => updateBox(b.id, patch)}
            onInterval={(ax, f, v) => updateInterval(b.id, ax, f, v)}
            onCandidates={(cs) => updateBox(b.id, { candidates: cs })}
            onToggleOrient={(k) => toggleOrient(b.id, k)}
            onRemove={() => removeBox(b.id)}
          />
        ))}
      </div>

      {tol.planning && (
        <div className="section">
          <h4>候选规划与取舍（覆盖记录）</h4>
          {!planningFresh && (
            <div className="warn-box">
              规划基于测量版本 v{tol.planning.measVersion}，当前资产为 v{tol.measVersion}：记录已失效，请重新枚举；旧候选不得直接采用。
            </div>
          )}
          <div className={tol.planning.complete ? 'ok-box tol-explain' : 'warn-box tol-explain'} style={{ whiteSpace: 'pre-line' }}>
            {explainTolTradeoff(tol.planning, tol.criterion, measurements)}
          </div>
          <div className="small" style={{ margin: '4px 0' }}>
            组合 {tol.planning.checked.toLocaleString()}/{tol.planning.totalCombos.toLocaleString()} · 合格 {tol.planning.feasibleCount} · 硬不合格{' '}
            {tol.planning.infeasibleCount} · 预算 {tol.planning.budget.toLocaleString()} ·{' '}
            {tol.planning.complete ? '空间穷尽' : tol.planning.aborted ? '已取消' : '预算终止（未查完，不报最优/无解）'}
          </div>
          {ranked.length === 0 && tol.planning.candidates.length > 0 && (
            <div className="warn-box">
              当前准则「{tol.criterion === 'gap-first' ? '间隙优先' : '占长优先'}」
              {capRat ? `与占长上限 ${capRat}` : ''} 下没有可排序候选；可切换准则或放宽上限。全部硬稳健候选仍在规划记录中，切回另一准则可见。
            </div>
          )}
          {ranked.map((c, i) => (
            <CandidateRow
              key={c.signature}
              c={c}
              index={i}
              recommended={i === 0}
              active={selectedSig === c.signature}
              adoptedSig={adoptedSig}
              onInspect={inspectCandidate}
              onAdopt={adoptCandidate}
            />
          ))}
        </div>
      )}

      {inspectedReport && (
        <div className="section">
          <h4>稳健证据（独立检查器，全部上界外廓）</h4>
          {!inspectedReport.ok && (
            <div className="warn-box">
              当前方案有 {inspectedReport.issues.length} 项硬问题，不能采用：
              <ul className="tol-issue-list">
                {inspectedReport.issues.slice(0, 10).map((i, idx) => (
                  <li key={idx}>
                    <span className="code">{i.code}</span> {i.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="kv">
            <b>占长（最大外廓）</b>
            <span className="mono">{inspectedReport.occupiedLength}</span>
            <b>最小对净隙</b>
            <span className="mono" style={{ color: inspectedReport.minPairGap && Rat.parse(inspectedReport.minPairGap).cmp(Rat.parse(measurements.g)) >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
              {inspectedReport.minPairGap ?? '无箱对'}（g={measurements.g}）
            </span>
            <b>瓶颈对</b>
            <span>{inspectedReport.bottleneck ? `${inspectedReport.bottleneck.a} ⟷ ${inspectedReport.bottleneck.b}（${'xyz'[inspectedReport.bottleneck.axis]} 轴，${inspectedReport.bottleneck.netGap}）` : '—'}</span>
          </div>
          <h5 className="tol-subhead">逐对净隙（三轴有向分离取最大；计算用两箱各轴上界）</h5>
          {inspectedReport.pairs.length === 0 && <div className="small">少于 2 箱，无箱对间隙条件。</div>}
          {inspectedReport.pairs.map((p) => (
            <PairRow key={p.key} pair={p} active={selectedPairKey === p.key} onClick={() => setSelectedPairKey(selectedPairKey === p.key ? null : p.key)} />
          ))}
          <h5 className="tol-subhead">壁边余量（独立列出；负=越界，小于附加隙=不足）</h5>
          <div className="tol-wall-list">
            {inspectedReport.walls.map((w) => (
              <div key={`${w.boxId}-${w.wall}`} className={`tol-wall-row${w.pass ? '' : ' bad'}`}>
                <span className="mono tol-wall-box">{w.boxId}</span>
                <span className="tol-wall-name">{w.label}</span>
                <span className="mono">余量 {w.margin}</span>
                <span className="mono">要求 {w.required}</span>
                <span className="tol-wall-flag">{w.pass ? '✓' : '✗'}</span>
              </div>
            ))}
          </div>
          <div className="btn-row">
            <button className="primary" onClick={() => download(`${project.name || 'tolerance'}-公差证据.json`, exportToleranceJSON(tol), 'application/json')}>
              导出尺寸区间/姿态/位置/逐对证据 JSON
            </button>
          </div>
          <div className="small">导出包可在任意环境用“导入公差 JSON”复核：导入后会对证据、采用方案与全部候选重新运行检查器，不沿用文件内合格标签。</div>
        </div>
      )}

      <div className="section">
        <h4>采用方案（单独保存，版本绑定）</h4>
        {tol.adopted ? (
          <div className={`tol-adopt-box ${tol.adopted.status}`}>
            <div>
              <b>状态：</b>
              {adoptedFresh ? (
                <span style={{ color: 'var(--ok)', fontWeight: 700 }}>✓ 已采用且与当前测量版本一致</span>
              ) : tol.adopted.status === 'revoked' ? (
                <span style={{ color: 'var(--danger)', fontWeight: 700 }}>✗ 确认资格已撤销（测量范围扩大）</span>
              ) : (
                <span style={{ color: 'var(--warn)', fontWeight: 700 }}>⚠ 待重新验证（资产已调整）</span>
              )}
            </div>
            <div className="mono" style={{ margin: '4px 0' }}>
              {tol.adopted.placements
                .slice()
                .sort((a, b) => a.boxId.localeCompare(b.boxId, undefined, { numeric: true }))
                .map((p) => `${p.boxId}@(${p.pos.join(',')})${p.orientation}`)
                .join('  ')}
            </div>
            <div className="small">
              占长 {tol.adopted.occupiedLength} · 最差箱隙 {tol.adopted.minNetGap ?? '—'} · 准则 {tol.adopted.criterion === 'length-first' ? '占长优先' : '间隙优先'} · 采用于{' '}
              {new Date(tol.adopted.adoptedAt).toLocaleString()}
            </div>
            {tol.adopted.revokeReason && <div className="warn-box" style={{ marginTop: 6 }}>{tol.adopted.revokeReason}</div>}
            <div className="btn-row">
              <button className="primary" onClick={readoptCurrent}>
                按现行资产重新验证并晋升
              </button>
              <button onClick={() => download(`${project.name || 'tolerance'}-采用方案.json`, exportToleranceJSON(tol), 'application/json')}>
                导出含证据 JSON
              </button>
            </div>
          </div>
        ) : (
          <div className="small">
            尚未采用。枚举后在候选卡片点“采用此方案”，系统会用独立检查器复核并保存方案与逐对证据；此后收紧区间可重新验证晋升，
            一旦扩大测量范围（区间端点外扩、车厢保证缩小、g/壁隙增大），当前确认资格立即撤销。
          </div>
        )}
      </div>
    </div>
  );
}
