// @vitest-environment jsdom
import { useReducer } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import App from './App';
import TolerancePanel from './components/TolerancePanel';
import { seedProject } from './project';
import { initAppState, reducer } from './store';
import { seedToleranceState } from './tolerance';

afterEach(cleanup);

/** 带预置公差切片的 reducer 外壳（不经过 IndexedDB）。 */
function PanelHarness() {
  const [state, dispatch] = useReducer(reducer, undefined, () => {
    const base = initAppState(seedProject());
    return reducer(base, { type: 'tol/init', state: seedToleranceState() });
  });
  return <TolerancePanel project={state.project} dispatch={dispatch} />;
}

describe('TolerancePanel 工作台（jsdom）', () => {
  it('样例枚举 → 准则切换取舍 → 查看瓶颈证据/情景视图 → 采用 → 扩区间撤销 → 收紧重判晋升', async () => {
    render(<PanelHarness />);

    // 样例资产渲染（7×1×1、TA/TB）
    await waitFor(() => expect(document.body.textContent).toContain('箱A（固定 x=0）'));
    expect(document.body.textContent).toContain('车厢保证');

    // 运行枚举：样例 2 个组合全部合格
    fireEvent.click(screen.getByRole('button', { name: '开始枚举候选' }));
    await waitFor(() => expect(document.querySelectorAll('.candidate').length).toBe(2), { timeout: 15000 });

    // 默认占长优先：推荐 B@3（占长 5、隙 1）
    let best = document.querySelector('.candidate.best') as HTMLElement;
    expect(best.textContent).toContain('占长(最大外廓) 5');
    expect(best.textContent).toContain('最差箱隙 1');

    // 点击逐对箱对行 → 高亮 active（与 SVG 瓶颈标注联动）
    const pairRow = document.querySelector('.tol-pair-row') as HTMLElement;
    expect(pairRow.textContent).toContain('TA⟷TB');
    fireEvent.click(pairRow);
    await waitFor(() => expect(document.querySelector('.tol-pair-row.active')).not.toBeNull());
    expect(document.querySelector('.tol-pair-row.active')!.textContent).toContain('上界=2');

    // 视图切换到合法情景：每箱 3 个源轴输入（共 6）
    fireEvent.click(screen.getByRole('button', { name: '合法尺寸情景' }));
    expect(document.querySelectorAll('.tol-scenario-input').length).toBe(6);
    fireEvent.click(screen.getByRole('button', { name: '最大外廓' }));

    // 切间隙优先（上限 6）：推荐变为 B@4（占长 6、隙 2）
    const criterion = screen.getByRole('combobox') as HTMLSelectElement;
    fireEvent.change(criterion, { target: { value: 'gap-first' } });
    await waitFor(() => {
      const b = document.querySelector('.candidate.best') as HTMLElement;
      expect(b.textContent).toContain('占长(最大外廓) 6');
      expect(b.textContent).toContain('最差箱隙 2');
    });

    // 采用当前准则推荐（B@4）
    best = document.querySelector('.candidate.best') as HTMLElement;
    fireEvent.click(within(best).getByRole('button', { name: '采用此方案' }));
    await waitFor(() => expect(document.body.textContent).toContain('✓ 已采用且与当前测量版本一致'));

    // 扩大 TA 源 x 区间上界 2 → 3：测量范围扩大，确认资格立即撤销
    const taCard = document.querySelectorAll('.tol-box-card')[0] as HTMLElement;
    const xRow = taCard.querySelectorAll('.tol-interval-row')[0] as HTMLElement;
    const hiInput = xRow.querySelectorAll('input')[2] as HTMLInputElement;
    fireEvent.change(hiInput, { target: { value: '3' } });
    fireEvent.blur(hiInput);
    await waitFor(() => expect(document.body.textContent).toContain('确认资格已撤销'));
    expect(document.querySelector('.tol-adopt-box.revoked')).not.toBeNull();

    // 收紧到 1.5（相对采用快照上界 2 为收紧）→ 状态变待重判
    const hiInput2 = (document.querySelectorAll('.tol-box-card')[0] as HTMLElement)
      .querySelectorAll('.tol-interval-row')[0]
      .querySelectorAll('input')[2] as HTMLInputElement;
    fireEvent.change(hiInput2, { target: { value: '1.5' } });
    fireEvent.blur(hiInput2);
    await waitFor(() => expect(document.body.textContent).toContain('待重新验证'));

    // 按现行资产重新验证并晋升（B@4 在更紧区间下仍满足）
    fireEvent.click(screen.getByRole('button', { name: '按现行资产重新验证并晋升' }));
    await waitFor(() => expect(document.body.textContent).toContain('✓ 已采用且与当前测量版本一致'));
    expect(document.querySelector('.tol-adopt-box.stale')).toBeNull();
  }, 30000);

  it('资产端倒置时阻止枚举并显示错误清单', async () => {
    render(<PanelHarness />);
    await waitFor(() => expect(document.body.textContent).toContain('箱A（固定 x=0）'));
    // TA 源 x 下界改为 9（> 上界 2 → 端倒置）
    const taCard = document.querySelectorAll('.tol-box-card')[0] as HTMLElement;
    const xRow = taCard.querySelectorAll('.tol-interval-row')[0] as HTMLElement;
    const loInput = xRow.querySelectorAll('input')[1] as HTMLInputElement;
    fireEvent.change(loInput, { target: { value: '9' } });
    fireEvent.blur(loInput);
    await waitFor(() => expect(document.body.textContent).toContain('区间端倒置'));
    const runBtn = screen.getByRole('button', { name: '开始枚举候选' }) as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
  }, 20000);
});

describe('App 集成：公差页签与顶栏资格徽章', () => {
  it('打开“公差地板”页自动载入样例，枚举并采用后顶栏出现“公差✓已采用”', async () => {
    render(<App />);
    await waitFor(() => expect(document.querySelectorAll('.cargo-row').length).toBe(2));

    fireEvent.click(screen.getByRole('button', { name: '公差地板' }));
    await waitFor(() => expect(document.body.textContent).toContain('箱A（固定 x=0）'));

    fireEvent.click(screen.getByRole('button', { name: '开始枚举候选' }));
    await waitFor(() => expect(document.querySelectorAll('.candidate').length).toBe(2), { timeout: 15000 });

    const best = document.querySelector('.candidate.best') as HTMLElement;
    fireEvent.click(within(best).getByRole('button', { name: '采用此方案' }));
    await waitFor(() => expect(screen.getByText('公差✓已采用')).toBeTruthy());
  }, 30000);
});
