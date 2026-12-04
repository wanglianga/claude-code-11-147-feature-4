import { useMemo } from 'react';
import { cargoColor } from '../colors';
import { Rat } from '../rational';
import { ORIENTATIONS } from '../types';
import {
  PlanEvidence,
  TolMeasurements,
  TolPlacement,
  parseTolAsset,
  worldIntervals,
} from '../tolerance';

export type TolViewMode = 'nominal' | 'max' | 'scenario';

interface Props {
  measurements: TolMeasurements;
  placements: TolPlacement[] | null;
  viewMode: TolViewMode;
  scenario: Record<string, [string, string, string]>;
  /** 稳健证据：用于叠加最坏间隔标注与瓶颈高亮（max 保证口径）。 */
  evidence: PlanEvidence | null;
  selectedPairKey: string | null;
  onSelectPair?: (key: string | null) => void;
}

function ratNum(s: string): number {
  try {
    const r = Rat.parse(s);
    return Number(r.num) / Number(r.den);
  } catch {
    return 0;
  }
}

interface BoxGeom {
  id: string;
  x: number; // 候选位置（世界 x 下界）
  y: number; // 候选位置（世界 y 下界）
  dx: number; // 世界 x 尺寸
  dy: number; // 世界 y 尺寸
  dz: number; // 世界 z 尺寸
}

const PLAN_W = 360;
const PLAN_H = 330;
const M_L = 60;
const M_T = 38;
const M_R = 18;
const M_B = 28;

const ELEV_W = 360;
const ELEV_H = 150;
const E_L = 46;
const E_T = 18;
const E_R = 16;
const E_B = 26;

/**
 * 公差模式专用 2D 图：
 * - 俯视图（y 水平、x 竖直向下，门端 x=0 在上方），可切名义 / 最大外廓 / 合法情景；
 * - 侧视 x–z 条带，表明所有箱 z=0 落地、不堆叠，最大箱高须落在保证 H 内；
 * - 逐对最坏间隔标注来自 PlanEvidence（上界口径），点击标注/箱对可选中瓶颈。
 * 情景尺寸只作预览，不改变证据中的区间保证。
 */
export default function TolPlanView({
  measurements,
  placements,
  viewMode,
  scenario,
  evidence,
  selectedPairKey,
  onSelectPair,
}: Props) {
  const L = ratNum(measurements.car.L);
  const W = ratNum(measurements.car.W);
  const H = ratNum(measurements.car.H);

  const boxes = useMemo<BoxGeom[]>(() => {
    if (!placements || placements.length === 0) return [];
    let asset;
    try {
      asset = parseTolAsset(measurements);
    } catch {
      return [];
    }
    const boxById = new Map(asset.boxes.map((b) => [b.id, b]));
    const out: BoxGeom[] = [];
    for (const p of placements) {
      const b = boxById.get(p.boxId);
      if (!b) continue;
      const w = worldIntervals(b, p.orientation);
      let dims: Rat[];
      if (viewMode === 'max') {
        dims = w.hi;
      } else if (viewMode === 'nominal') {
        dims = w.nom;
      } else {
        const raw = scenario[p.boxId];
        let src: Rat[];
        try {
          src = raw ? [Rat.parse(raw[0]), Rat.parse(raw[1]), Rat.parse(raw[2])] : w.nom;
        } catch {
          src = w.nom;
        }
        const perm = ORIENTATIONS[Math.max(0, ORIENTATIONS.findIndex((o) => o.key === p.orientation))].perm;
        dims = perm.map((s) => src[s]);
      }
      out.push({
        id: p.boxId,
        x: p.pos[0],
        y: p.pos[1],
        dx: Number(dims[0].num) / Number(dims[0].den),
        dy: Number(dims[1].num) / Number(dims[1].den),
        dz: Number(dims[2].num) / Number(dims[2].den),
      });
    }
    return out;
  }, [measurements, placements, viewMode, scenario]);

  const cw = PLAN_W - M_L - M_R;
  const ch = PLAN_H - M_T - M_B;
  const sY = cw / Math.max(W, 1e-9);
  const sX = ch / Math.max(L, 1e-9);
  const pxY = (y: number) => M_L + y * sY;
  const pyX = (x: number) => M_T + x * sX;

  const eCw = ELEV_W - E_L - E_R;
  const eCh = ELEV_H - E_T - E_B;
  const sEX = eCw / Math.max(L, 1e-9);
  const sEZ = eCh / Math.max(H, 1e-9);
  const ePx = (x: number) => E_L + x * sEX;
  const ePy = (z: number) => E_T + (H - z) * sEZ;

  const activePair = evidence?.pairs.find((p) => p.key === selectedPairKey) ?? null;
  const highlightIds = activePair ? new Set([activePair.a, activePair.b]) : null;

  const integerTicks = (max: number): number[] => {
    const n = Math.min(60, Math.ceil(max));
    return Array.from({ length: n + 1 }, (_, i) => i);
  };

  const modeLabel =
    viewMode === 'nominal' ? '名义尺寸（铭牌值）' : viewMode === 'max' ? '最大外廓（各轴区间上界同时取）' : '合法尺寸情景（预览，不替代区间保证）';

  return (
    <div className="tol-plan-view">
      <div className="tol-view-mode-note">{modeLabel}</div>
      <svg
        viewBox={`0 0 ${PLAN_W} ${PLAN_H}`}
        className="tol-svg"
        onClick={() => onSelectPair?.(null)}
        role="img"
        aria-label="公差装载俯视图"
      >
        {/* 车厢保证轮廓 */}
        <rect x={M_L} y={M_T} width={Math.max(1, W * sY)} height={Math.max(1, L * sX)} fill="#ffffff" stroke="#445566" strokeWidth={1.5} />
        {/* 整数刻度 */}
        {integerTicks(L).map((i) => (
          <g key={`tx${i}`}>
            <line x1={M_L - 4} y1={pyX(i)} x2={M_L} y2={pyX(i)} stroke="#9aa4ad" />
            <text x={M_L - 7} y={pyX(i) + 3} textAnchor="end" fontSize={9} fill="#888">
              {i}
            </text>
          </g>
        ))}
        {integerTicks(W).map((i) => (
          <g key={`ty${i}`}>
            <line x1={pxY(i)} y1={M_T + L * sX} x2={pxY(i)} y2={M_T + L * sX + 4} stroke="#9aa4ad" />
            <text x={pxY(i)} y={M_T + L * sX + 15} textAnchor="middle" fontSize={9} fill="#888">
              {i}
            </text>
          </g>
        ))}
        {/* 门端 x=0（上方绿色） */}
        <line x1={M_L} y1={M_T} x2={M_L + W * sY} y2={M_T} stroke="#2e9e4f" strokeWidth={4} />
        <text x={M_L} y={M_T - 12} fontSize={11} fontWeight={700} fill="#2e9e4f">
          门 / x=0
        </text>
        <text x={M_L + W * sY} y={M_T - 12} textAnchor="end" fontSize={10} fill="#666">
          车厢保证 {L}×{W}（x 长向下，y 宽向右）
        </text>

        {/* 箱 */}
        {boxes.map((b) => {
          const cx = pxY(b.y + b.dy / 2);
          const cy = pyX(b.x + b.dx / 2);
          const dim = highlightIds && !highlightIds.has(b.id);
          const hl = highlightIds?.has(b.id);
          return (
            <g key={b.id} opacity={dim ? 0.25 : 1}>
              <rect
                x={pxY(b.y)}
                y={pyX(b.x)}
                width={Math.max(2, b.dy * sY)}
                height={Math.max(2, b.dx * sX)}
                fill={cargoColor(b.id)}
                fillOpacity={viewMode === 'max' ? 0.32 : 0.62}
                stroke={hl ? '#d23c3c' : '#222'}
                strokeWidth={hl ? 3 : viewMode === 'max' ? 2 : 1.2}
                strokeDasharray={viewMode === 'max' ? '6 3' : undefined}
              />
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={b.dy * sY > 40 && b.dx * sX > 18 ? 12 : 9} fill="#111" fontWeight={700}>
                {b.id}
              </text>
            </g>
          );
        })}

        {/* 逐对最坏间隔标注（证据口径：上界） */}
        {evidence?.pairs.map((pair) => {
          const ae = pair.axes[pair.bottleneckAxis];
          if (!ae || pair.bottleneckAxis === 2) return null; // z 轴瓶颈在侧视条带体现
          const selected = selectedPairKey === pair.key;
          const color = selected ? '#d23c3c' : pair.pass ? '#1f6feb' : '#d23c3c';
          if (pair.bottleneckAxis === 0) {
            const ab = ae.direction === 'ab';
            const srcEnd = ab ? ae.posA + ratNum(ae.hiA) : ae.posB + ratNum(ae.hiB);
            const dstStart = ab ? ae.posB : ae.posA;
            const laneY = W / 2;
            const x1 = pyX(srcEnd);
            const x2 = pyX(dstStart);
            const y = pxY(laneY);
            const midY = (x1 + x2) / 2;
            const label = `最坏隙 ${pair.netGap}${pair.pass ? ' ≥g✓' : ' <g✗'}`;
            return (
              <g
                key={pair.key}
                className="tol-gap-marker"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectPair?.(selected ? null : pair.key);
                }}
              >
                <line x1={y} y1={x1} x2={y} y2={x2} stroke={color} strokeWidth={selected ? 3.5 : 2} />
                <line x1={y - 7} y1={x1} x2={y + 7} y2={x1} stroke={color} strokeWidth={2} />
                <line x1={y - 7} y1={x2} x2={y + 7} y2={x2} stroke={color} strokeWidth={2} />
                <line x1={y} y1={Math.min(x1, x2)} x2={y} y2={Math.max(x1, x2)} stroke="transparent" strokeWidth={16} />
                <text x={y + 10} y={midY + 4} fontSize={10.5} fontWeight={700} fill={color} stroke="#fff" strokeWidth={3} paintOrder="stroke">
                  {label}
                </text>
              </g>
            );
          }
          // axis === 1：沿 y 水平的间隔
          const ab = ae.direction === 'ab';
          const srcEnd = ab ? ae.posA + ratNum(ae.hiA) : ae.posB + ratNum(ae.hiB);
          const dstStart = ab ? ae.posB : ae.posA;
          const laneX = L / 2;
          const y1 = pxY(srcEnd);
          const y2 = pxY(dstStart);
          const x = pyX(laneX);
          const midX = (y1 + y2) / 2;
          const label = `最坏隙 ${pair.netGap}${pair.pass ? ' ≥g✓' : ' <g✗'}`;
          return (
            <g
              key={pair.key}
              className="tol-gap-marker"
              onClick={(e) => {
                e.stopPropagation();
                onSelectPair?.(selected ? null : pair.key);
              }}
            >
              <line x1={y1} y1={x} x2={y2} y2={x} stroke={color} strokeWidth={selected ? 3.5 : 2} />
              <line x1={y1} y1={x - 7} x2={y1} y2={x + 7} stroke={color} strokeWidth={2} />
              <line x1={y2} y1={x - 7} x2={y2} y2={x + 7} stroke={color} strokeWidth={2} />
              <line x1={Math.min(y1, y2)} y1={x} x2={Math.max(y1, y2)} y2={x} stroke="transparent" strokeWidth={16} />
              <text x={midX} y={x - 8} textAnchor="middle" fontSize={10.5} fontWeight={700} fill={color} stroke="#fff" strokeWidth={3} paintOrder="stroke">
                {label}
              </text>
            </g>
          );
        })}
      </svg>

      {/* 侧视 x–z：所有箱落地 z=0，不堆叠 */}
      <div className="tol-elev-caption">侧视 x–z：全部箱 z=0 地板支承、不堆叠；虚线/实框随视图模式取名义或上界</div>
      <svg viewBox={`0 0 ${ELEV_W} ${ELEV_H}`} className="tol-svg tol-svg-elev" role="img" aria-label="公差装载侧视图">
        <rect x={E_L} y={E_T} width={Math.max(1, L * sEX)} height={Math.max(1, H * sEZ)} fill="#ffffff" stroke="#445566" strokeWidth={1.5} />
        <line x1={E_L} y1={ePy(0)} x2={E_L + L * sEX} y2={ePy(0)} stroke="#445566" strokeWidth={2} />
        <text x={E_L - 6} y={ePy(0) + 4} textAnchor="end" fontSize={9} fill="#888">
          z=0 地板
        </text>
        <text x={E_L - 6} y={ePy(H) + 4} textAnchor="end" fontSize={9} fill="#888">
          H={H}
        </text>
        <text x={E_L + L * sEX} y={E_T - 4} textAnchor="end" fontSize={9} fill="#888">
          x 长 →
        </text>
        {boxes.map((b) => (
          <g key={`e-${b.id}`} opacity={highlightIds && !highlightIds.has(b.id) ? 0.25 : 1}>
            <rect
              x={ePx(b.x)}
              y={ePy(b.dz)}
              width={Math.max(2, b.dx * sEX)}
              height={Math.max(2, b.dz * sEZ)}
              fill={cargoColor(b.id)}
              fillOpacity={viewMode === 'max' ? 0.32 : 0.62}
              stroke={highlightIds?.has(b.id) ? '#d23c3c' : '#222'}
              strokeWidth={highlightIds?.has(b.id) ? 3 : 1.2}
              strokeDasharray={viewMode === 'max' ? '6 3' : undefined}
            />
            {b.dx * sEX > 34 && b.dz * sEZ > 14 && (
              <text x={ePx(b.x + b.dx / 2)} y={ePy(b.dz / 2)} textAnchor="middle" dominantBaseline="middle" fontSize={10} fontWeight={700} fill="#111">
                {b.id}
              </text>
            )}
          </g>
        ))}
        {activePair && activePair.bottleneckAxis === 2 && (
          <text x={E_L + L * sEX / 2} y={E_T + 12} textAnchor="middle" fontSize={10} fontWeight={700} fill="#d23c3c">
            瓶颈在 z 轴：{activePair.forming}
          </text>
        )}
      </svg>
      {!placements && <div className="small tol-empty-hint">运行枚举或选择候选后，此处按所选视图绘制固定箱位。</div>}
    </div>
  );
}
