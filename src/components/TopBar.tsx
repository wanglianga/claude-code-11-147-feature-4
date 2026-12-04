import { ProjectMeta } from '../db';
import { ProjectState } from '../types';

interface Props {
  project: ProjectState;
  projectId: string | null;
  projectList: ProjectMeta[];
  canUndo: boolean;
  canRedo: boolean;
  saveNote: string;
  onSwitchProject: (id: string) => void;
  onNewProject: () => void;
  onDeleteProject: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

/** 顶栏：工程切换、整笔撤销/重做、版本与资格徽章。 */
export default function TopBar({
  project,
  projectId,
  projectList,
  canUndo,
  canRedo,
  saveNote,
  onSwitchProject,
  onNewProject,
  onDeleteProject,
  onUndo,
  onRedo,
}: Props) {
  const { cargoVersion, draftVersion, validation, confirmed, tolerance } = project;
  const valFresh = validation && validation.cargoVersion === cargoVersion && validation.draftVersion === draftVersion;
  const confFresh = confirmed && confirmed.cargoVersion === cargoVersion && confirmed.draftVersion === draftVersion;
  const tolAdopted = tolerance?.adopted ?? null;
  const tolFresh = tolAdopted && tolAdopted.status === 'adopted' && tolerance && tolAdopted.measVersion === tolerance.measVersion;
  return (
    <div className="topbar">
      <span className="title">三维装载</span>
      <select value={projectId ?? ''} onChange={(e) => e.target.value && onSwitchProject(e.target.value)}>
        {projectList.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        {projectId && !projectList.some((p) => p.id === projectId) && <option value={projectId}>{project.name}</option>}
      </select>
      <button onClick={onNewProject}>新建工程</button>
      <button onClick={onDeleteProject} disabled={!projectId}>
        删除
      </button>
      <span style={{ width: 10 }} />
      <button onClick={onUndo} disabled={!canUndo} title="撤销整笔变化（Ctrl+Z）">
        ↩ 撤销
      </button>
      <button onClick={onRedo} disabled={!canRedo} title="重做（Ctrl+Shift+Z / Ctrl+Y）">
        ↪ 重做
      </button>
      <span style={{ width: 10 }} />
      <span className="badge">货 v{cargoVersion}</span>
      <span className="badge">草 v{draftVersion}</span>
      <span className={`badge ${valFresh ? (validation!.ok ? 'ok' : 'err') : 'warn'}`}>
        {valFresh ? (validation!.ok ? '校验✓' : `校验✗${validation!.violationCount}`) : validation ? '校验已失效' : '未记录校验'}
      </span>
      <span className={`badge ${confFresh ? 'ok' : confirmed ? 'err' : ''}`}>
        {confFresh ? '确认✓有效' : confirmed ? '确认已失效' : '未确认'}
      </span>
      {tolerance && (
        <span
          className={`badge ${tolFresh ? 'ok' : tolAdopted?.status === 'revoked' ? 'err' : tolAdopted ? 'warn' : ''}`}
          title={tolAdopted?.revokeReason ?? '地板公差装载模式（z=0 不堆叠，区间最坏外廓保证）'}
        >
          {tolFresh ? '公差✓已采用' : tolAdopted?.status === 'revoked' ? '公差已撤销' : tolAdopted ? '公差待重判' : '公差模式'}
        </span>
      )}
      <span style={{ flex: 1 }} />
      <span className="badge">{saveNote}</span>
    </div>
  );
}
