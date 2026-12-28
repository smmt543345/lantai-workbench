import { useState } from 'react';
import '../workspace.css';
import { useToast } from '../components/workspace/common';
import PluginTabEcosystem from '../components/workspace/PluginTabEcosystem';
import PluginTabProfile from '../components/workspace/PluginTabProfile';
import PluginTabExternal from '../components/workspace/PluginTabExternal';
import PluginTabWorkflow from '../components/workspace/PluginTabWorkflow';
import PluginTabExport from '../components/workspace/PluginTabExport';

const TABS = [
  { id: 'ecosystem', label: '插件与批次' },
  { id: 'profile', label: 'Profile 与习惯配置' },
  { id: 'external', label: '外部应用与 AI' },
  { id: 'workflow', label: '工作流与质量复核' },
  { id: 'export', label: '导出与声明式配方' },
];

export default function PluginsView({ projectId, onOpenItem }: {
  projectId: string;
  onOpenItem?: (itemId: string, anchorId?: string) => void;
}) {
  const [tab, setTab] = useState<string>('ecosystem');
  const { push: notify, node: toastNode } = useToast();
  void onOpenItem;

  return (
    <div className="ws-root">
      {toastNode}
      <div>
        <h2 className="page-header" style={{ margin: 0 }}>插件生态、配置与复核</h2>
        <div className="ws-hint">开放扩展受可信内核约束：原文只读、出处锚点、来源追溯、核验状态隔离与批次可回滚。</div>
      </div>
      <div className="tabs ws-pill-tabs">
        {TABS.map((t) => (
          <button key={t.id} type="button" className={`tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'ecosystem' && <PluginTabEcosystem projectId={projectId} notify={notify} />}
      {tab === 'profile' && <PluginTabProfile projectId={projectId} notify={notify} />}
      {tab === 'external' && <PluginTabExternal projectId={projectId} notify={notify} />}
      {tab === 'workflow' && <PluginTabWorkflow projectId={projectId} notify={notify} />}
      {tab === 'export' && <PluginTabExport projectId={projectId} notify={notify} />}
    </div>
  );
}
