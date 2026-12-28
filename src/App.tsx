import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Command,
  Download,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Keyboard,
  Layers,
  LayoutGrid,
  Library,
  Lightbulb,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Plus,
  Puzzle,
  Quote,
  Search,
  Settings2,
  Shield,
  Target,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { api, formatError } from './api';
import type {
  ClaimRecord,
  EffectiveConfig,
  ExcerptCard,
  ProfileRecord,
  ProjectSummary,
} from './shared/types';
import {
  Field,
  Modal,
  Spinner,
  ToastProvider,
  useToast,
} from './components/common';
import ReaderView from './views/ReaderView';
import ClaimsView from './views/ClaimsView';
import CompareView from './views/CompareView';
import DraftView from './views/DraftView';
import PluginsView from './views/PluginsView';
import LibraryView from './views/LibraryView';
import ExcerptsView from './views/ExcerptsView';
import TestimoniesView from './views/TestimoniesView';
import GlobalSearchView from './views/GlobalSearchView';
import { LantaiMark, NAV_CUSTOM_ICONS } from './components/BrandIcons';
import { PaletteSwitcher } from './components/PaletteSwitcher';

type ViewKey =
  | 'library'
  | 'reader'
  | 'excerpts'
  | 'testimonies'
  | 'claims'
  | 'compare'
  | 'draft'
  | 'plugins'
  | 'search';

const VIEW_LABELS: Record<ViewKey, string> = {
  library: '材料库',
  reader: '阅读器',
  excerpts: '摘录库',
  testimonies: '证词库',
  claims: '论点与证据',
  compare: '对读考证台',
  draft: '写作与引注',
  plugins: '插件与扩展',
  search: '全局检索',
};

const NAV_ITEMS: Array<{ key: ViewKey }> = [
  { key: 'library' },
  { key: 'reader' },
  { key: 'excerpts' },
  { key: 'testimonies' },
  { key: 'claims' },
  { key: 'compare' },
  { key: 'draft' },
  { key: 'search' },
  { key: 'plugins' },
];

const NAV_GROUPS: Array<{ label: string; keys: ViewKey[] }> = [
  { label: '研读与收材', keys: ['library', 'reader', 'excerpts', 'testimonies'] },
  { label: '考证与写作', keys: ['claims', 'compare', 'draft', 'search'] },
  { label: '系统与扩展', keys: ['plugins'] },
];

const VALID_VIEWS = new Set<string>(Object.keys(VIEW_LABELS));

function policyLabel(policy: string): string {
  const map: Record<string, string> = {
    offline: '纯离线',
    allowlisted: '白名单网络',
    'metadata-only': '仅元数据联网',
    metadata_only: '仅元数据联网',
    full: '开放网络',
    online: '开放网络',
  };
  return map[policy] || policy || '白名单网络';
}

function unwrapProject(raw: unknown): ProjectSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const candidate = obj.project && typeof obj.project === 'object' ? (obj.project as ProjectSummary) : (raw as ProjectSummary);
  return candidate.id ? candidate : null;
}

function formatDate(s?: string): string {
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 16);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

interface CommandAction {
  id: string;
  label: string;
  sub?: string;
  group: string;
  keywords?: string;
  icon: typeof Library;
  navKey?: ViewKey;
  run: () => void;
}

function Workbench() {
  const toast = useToast();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [projectListError, setProjectListError] = useState('');
  const [project, setProject] = useState<ProjectSummary | null>(null);

  const [view, setView] = useState<ViewKey>('library');
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('hw.sidebar.collapsed') === '1');
  const [currentItemId, setCurrentItemId] = useState<string | null>(null);
  const [focusAnchorId, setFocusAnchorId] = useState<string | null>(null);
  const [readerRefreshToken, setReaderRefreshToken] = useState(0);

  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchNonce, setSearchNonce] = useState(0);
  const [initialClaimId, setInitialClaimId] = useState<string | null>(null);
  const [libraryCreateSignal, setLibraryCreateSignal] = useState(0);
  const [libraryImportSignal, setLibraryImportSignal] = useState(0);

  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [configValues, setConfigValues] = useState<Record<string, unknown>>({});
  const [activatingProfile, setActivatingProfile] = useState('');
  const [profileModalOpen, setProfileModalOpen] = useState(false);

  const [backupBusy, setBackupBusy] = useState(false);
  const [inspectorHint, setInspectorHint] = useState(() => localStorage.getItem('hw.inspector.hint') === '1');

  const [commandOpen, setCommandOpen] = useState(false);
  const [commandFilter, setCommandFilter] = useState('');
  const [commandIndex, setCommandIndex] = useState(0);

  const [quickClaimOpen, setQuickClaimOpen] = useState(false);
  const [quickClaimStatement, setQuickClaimStatement] = useState('');
  const [quickClaimScope, setQuickClaimScope] = useState('');
  const [quickClaimSaving, setQuickClaimSaving] = useState(false);

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTemplate, setNewTemplate] = useState<'blank' | 'demo'>('demo');
  const [createBusy, setCreateBusy] = useState(false);
  const [openPath, setOpenPath] = useState('');
  const [openName, setOpenName] = useState('');
  const [openBusy, setOpenBusy] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const defaultViewAppliedFor = useRef<string>('');

  const activeProfiles = useMemo(() => projects.filter((p) => !p.archived), [projects]);
  const activeProfile = profiles.find((p) => p.isActive) || profiles[0];

  const networkPolicy = useMemo(() => {
    const direct = configValues.networkPolicy ?? configValues['networkPolicy'];
    return String(direct || 'allowlisted');
  }, [configValues]);

  const refreshProjects = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoadingProjects(true);
    setProjectListError('');
    try {
      const list = await api.get<ProjectSummary[]>('/api/projects');
      const arr = Array.isArray(list) ? list : [];
      setProjects(arr);
      return arr;
    } catch (err) {
      setProjectListError(formatError(err));
      return [] as ProjectSummary[];
    } finally {
      if (showSpinner) setLoadingProjects(false);
    }
  }, []);

  const loadProfiles = useCallback(async () => {
    try {
      const list = await api.get<ProfileRecord[]>('/api/profiles');
      if (Array.isArray(list)) setProfiles(list);
    } catch {
      // Profiles are optional for basic project work.
    }
  }, []);

  const loadEffectiveConfig = useCallback(async (pid?: string) => {
    try {
      const cfg = await api.get<EffectiveConfig & { values: Record<string, unknown> }>(
        `/api/config/effective${api.qs({ projectId: pid })}`,
      );
      const values = cfg?.values || {};
      setConfigValues(values);
      return values;
    } catch {
      return {} as Record<string, unknown>;
    }
  }, []);

  const enterProject = useCallback(
    (p: ProjectSummary) => {
      setProject(p);
      localStorage.setItem('hw.lastProjectId', p.id);
      setView('library');
      setCurrentItemId(null);
      setFocusAnchorId(null);
      setInitialClaimId(null);
      defaultViewAppliedFor.current = '';
    },
    [],
  );

  useEffect(() => {
    void (async () => {
      setLoadingProjects(true);
      const list = await refreshProjects(false);
      await Promise.all([loadProfiles(), loadEffectiveConfig()]);
      const lastId = localStorage.getItem('hw.lastProjectId');
      const last = lastId ? list.find((p) => p.id === lastId && !p.archived) : undefined;
      if (last) enterProject(last);
      setLoadingProjects(false);
    })();
  }, [refreshProjects, loadProfiles, loadEffectiveConfig, enterProject]);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    void loadEffectiveConfig(project.id).then((values) => {
      if (cancelled || defaultViewAppliedFor.current === project.id) return;
      defaultViewAppliedFor.current = project.id;
      const layout = (values.layout && typeof values.layout === 'object' ? values.layout : {}) as Record<string, unknown>;
      const dv = String(layout.defaultView || values['layout.defaultView'] || '');
      if (VALID_VIEWS.has(dv) && dv !== 'reader') setView(dv as ViewKey);
    });
    api
      .get<ProjectSummary>(`/api/projects/${project.id}`)
      .then((detail) => {
        if (!cancelled && detail?.id) setProject((prev) => (prev && prev.id === detail.id ? { ...prev, ...detail } : prev));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [project?.id, loadEffectiveConfig]);

  useEffect(() => {
    localStorage.setItem('hw.sidebar.collapsed', collapsed ? '1' : '0');
  }, [collapsed]);

  useEffect(() => {
    localStorage.setItem('hw.inspector.hint', inspectorHint ? '1' : '0');
  }, [inspectorHint]);

  const openItem = useCallback((itemId: string, anchorId?: string) => {
    setCurrentItemId(itemId);
    setFocusAnchorId(anchorId ?? null);
    setView('reader');
  }, []);

  const navigate = useCallback(
    (next: ViewKey) => {
      if (next === 'reader' && !currentItemId) {
        toast.info('请先从材料库选择一份材料进入精读。');
        setView('library');
        return;
      }
      setView(next);
      if (next !== 'claims') setInitialClaimId(null);
    },
    [currentItemId, toast],
  );

  const openClaim = useCallback((claimId: string) => {
    setInitialClaimId(claimId);
    setView('claims');
  }, []);

  const submitTopSearch = () => {
    const q = searchInput.trim();
    if (!q || !project) return;
    setSearchQuery(q);
    setSearchNonce((n) => n + 1);
    setView('search');
  };

  const createProject = async () => {
    if (!newName.trim()) {
      toast.error('请为新研究项目起个名字');
      return;
    }
    setCreateBusy(true);
    try {
      const res = await api.post<ProjectSummary>('/api/projects', {
        name: newName.trim(),
        description: newDesc.trim(),
        template: newTemplate,
      });
      const created = unwrapProject(res);
      const list = await refreshProjects(false);
      const target = created ? list.find((p) => p.id === created.id) || created : undefined;
      if (target) {
        enterProject(target);
        toast.success(
          newTemplate === 'demo' ? `演示项目《${target.name}》已就绪，包含虚构教学史料` : `研究项目《${target.name}》已创建`,
        );
      } else {
        toast.error('项目已提交创建，但未能读取项目列表，请刷新页面重试。');
      }
      setNewName('');
      setNewDesc('');
    } catch (err) {
      toast.error(`创建项目失败：${formatError(err)}`);
    } finally {
      setCreateBusy(false);
    }
  };

  const openLocalProject = async () => {
    if (!openPath.trim()) {
      toast.error('请输入本地项目文件夹路径');
      return;
    }
    setOpenBusy(true);
    try {
      const res = await api.post<ProjectSummary>('/api/projects/open', {
        path: openPath.trim(),
        ...(openName.trim() ? { name: openName.trim() } : {}),
      });
      const opened = unwrapProject(res);
      const list = await refreshProjects(false);
      const target = opened
        ? list.find((p) => p.id === opened.id) || list.find((p) => p.path === opened.path) || opened
        : list.find((p) => p.path === openPath.trim());
      if (target) {
        enterProject(target);
        toast.success(`已打开项目《${target.name}》`);
      } else {
        toast.error('已提交打开请求，但未在列表中找到该项目，请检查路径。');
      }
      setOpenPath('');
      setOpenName('');
    } catch (err) {
      toast.error(`打开本地项目失败：${formatError(err)}`);
    } finally {
      setOpenBusy(false);
    }
  };

  const activateProfile = useCallback(
    async (profileId: string, quiet = false) => {
      if (!profileId || activatingProfile) return;
      setActivatingProfile(profileId);
      try {
        await api.post(`/api/profiles/${profileId}/activate`);
        await loadProfiles();
        await loadEffectiveConfig(project?.id);
        const target = profiles.find((p) => p.id === profileId);
        if (!quiet) toast.success(`已切换到 Profile：${target?.name || profileId}`);
      } catch (err) {
        toast.error(`切换 Profile 失败：${formatError(err)}`);
      } finally {
        setActivatingProfile('');
      }
    },
    [activatingProfile, loadProfiles, loadEffectiveConfig, project?.id, profiles, toast],
  );

  const quickOffline = useCallback(() => {
    if (networkPolicy === 'offline') {
      const nonOffline = profiles.find((p) => p.isActive && !p.patchYaml.includes('networkPolicy: offline')) || profiles.find((p) => !p.id.includes('offline'));
      if (nonOffline) void activateProfile(nonOffline.id);
      return;
    }
    const offline = profiles.find((p) => p.id === 'minimal-offline') || profiles.find((p) => p.name.includes('离线') && p.patchYaml.includes('offline'));
    void activateProfile(offline?.id || 'minimal-offline');
  }, [networkPolicy, profiles, activateProfile]);

  const runBackup = useCallback(async () => {
    if (!project || backupBusy) return;
    setBackupBusy(true);
    try {
      const res = await api.post<Record<string, unknown> | string>(`/api/projects/${project.id}/backup`);
      const path =
        typeof res === 'string'
          ? res
          : String(res?.path || res?.backupPath || res?.file || res?.filePath || res?.directory || '');
      toast.success(path ? `备份完成：${path}` : '项目数据备份已完成');
    } catch (err) {
      toast.error(`备份失败：${formatError(err)}`);
    } finally {
      setBackupBusy(false);
    }
  }, [project, backupBusy, toast]);

  const createQuickClaim = async () => {
    if (!project) return;
    if (!quickClaimStatement.trim()) {
      toast.error('请填写论点陈述');
      return;
    }
    setQuickClaimSaving(true);
    try {
      const created = await api.post<ClaimRecord>(`/api/projects/${project.id}/claims`, {
        statement: quickClaimStatement.trim(),
        scopeNote: quickClaimScope.trim(),
      });
      toast.success('论点已建立');
      setQuickClaimOpen(false);
      setQuickClaimStatement('');
      setQuickClaimScope('');
      setInitialClaimId(created.id || null);
      setView('claims');
    } catch (err) {
      toast.error(`创建论点失败：${formatError(err)}`);
    } finally {
      setQuickClaimSaving(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (project) {
          setCommandOpen((o) => !o);
          setCommandFilter('');
          setCommandIndex(0);
        }
        return;
      }
      const target = e.target as HTMLElement | null;
      const inEditable =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (e.key === '/' && !inEditable && !e.metaKey && !e.ctrlKey && !e.altKey && project) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [project]);

  const commands: CommandAction[] = useMemo(() => {
    if (!project) return [];
    const list: CommandAction[] = NAV_ITEMS.filter((n) => n.key !== 'reader' || currentItemId).map((n) => ({
      id: `nav-${n.key}`,
      label: `前往：${VIEW_LABELS[n.key]}`,
      sub: VIEW_LABELS[n.key],
      group: '导航',
      keywords: `nav ${n.key}`,
      icon: Search,
      navKey: n.key,
      run: () => navigate(n.key),
    }));
    list.push(
      {
        id: 'action-new-material',
        label: '新建文本材料',
        sub: '在材料库录入题名与正文',
        group: '操作',
        keywords: 'new source create 录入 材料',
        icon: FilePlus2,
        run: () => {
          setView('library');
          setLibraryCreateSignal((s) => s + 1);
        },
      },
      {
        id: 'action-import-files',
        label: '导入文件',
        sub: '选择 PDF、图像或文本批量导入',
        group: '操作',
        keywords: 'upload import 导入 文件',
        icon: Upload,
        run: () => {
          setView('library');
          setLibraryImportSignal((s) => s + 1);
        },
      },
      {
        id: 'action-new-claim',
        label: '新建论点',
        sub: '快速输入论点陈述与适用范围',
        group: '操作',
        keywords: 'claim thesis 论点',
        icon: Target,
        run: () => setQuickClaimOpen(true),
      },
      {
        id: 'action-inspector-hint',
        label: inspectorHint ? '关闭检查器提示' : '开启检查器提示',
        sub: '在右下角显示锚点与考证提示',
        group: '操作',
        keywords: 'inspector 检查器 提示',
        icon: Lightbulb,
        run: () => {
          setInspectorHint((v) => !v);
          toast.info(inspectorHint ? '已关闭检查器提示' : '已开启检查器提示');
        },
      },
      {
        id: 'action-backup',
        label: '立即备份项目数据',
        sub: '生成当前项目的数据快照',
        group: '操作',
        keywords: 'backup 备份',
        icon: HardDrive,
        run: () => void runBackup(),
      },
      {
        id: 'action-pure-offline',
        label: networkPolicy === 'offline' ? '切回默认联网策略 Profile' : '一键切到“纯离线”模式',
        sub: '快速切换网络策略 Profile',
        group: 'Profile 与策略',
        keywords: 'offline profile 纯离线 网络',
        icon: WifiOff,
        run: quickOffline,
      },
      {
        id: 'action-all-profiles',
        label: '管理并切换 Profile…',
        sub: '查看全部可用 Profile',
        group: 'Profile 与策略',
        keywords: 'profile settings 切换',
        icon: Settings2,
        run: () => setProfileModalOpen(true),
      },
    );
    for (const p of profiles) {
      list.push({
        id: `profile-${p.id}`,
        label: `切换 Profile：${p.name}`,
        sub: p.isActive ? '当前正在使用' : p.description || undefined,
        group: 'Profile 与策略',
        keywords: `profile ${p.name} ${p.id}`,
        icon: p.patchYaml.includes('networkPolicy: offline') ? WifiOff : Shield,
        run: () => void activateProfile(p.id),
      });
    }
    return list;
  }, [
    project,
    currentItemId,
    inspectorHint,
    networkPolicy,
    profiles,
    navigate,
    toast,
    runBackup,
    quickOffline,
    activateProfile,
  ]);

  const filteredCommands = useMemo(() => {
    const q = commandFilter.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => `${c.label} ${c.sub || ''} ${c.keywords || ''}`.toLowerCase().includes(q));
  }, [commands, commandFilter]);

  useEffect(() => {
    setCommandIndex(0);
  }, [commandFilter]);

  useEffect(() => {
    if (commandIndex >= filteredCommands.length) setCommandIndex(0);
  }, [filteredCommands.length, commandIndex]);

  const executeCommand = (cmd?: CommandAction) => {
    if (!cmd) return;
    setCommandOpen(false);
    setCommandFilter('');
    cmd.run();
  };

  if (loadingProjects) {
    return (
      <div className="landing" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="stack" style={{ alignItems: 'center' }}>
          <div className="seal-logo" style={{ width: 48, height: 48, fontSize: 26 }}>
            史
          </div>
          <Spinner size={22} />
          <div className="muted small">正在展开兰台……</div>
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="landing">
        <div className="landing-top">
          <div className="landing-brand">
            <LantaiMark size={54} />
            <div>
              <h1>兰台</h1>
              <p>LANTAI · 史证与治学工作台</p>
            </div>
          </div>
          <div className="chip-row">
            {networkPolicy === 'offline' ? <WifiOff size={14} className="muted" /> : <Wifi size={14} className="muted" />}
            <span className="small muted">当前网络策略：{policyLabel(networkPolicy)}</span>
          </div>
        </div>

        <div className="landing-grid">
          <section>
            <div className="landing-hero">
              <div className="landing-kicker">版本 · 锚点 · 互证 · 引注</div>
              <h2>让每一条论断，都能回到具体的字句与页码。</h2>
              <p className="landing-lead">
                面向历史考证的本地优先研究工作台。管理原件与版本，精读后建立锚点摘录、析出证词、检验证据独立性，再组织成可核验的论点与脚注。
              </p>
            </div>

            <div className="card" style={{ padding: 22 }}>
              <div className="section-title">新建研究项目</div>
              <div className="template-cards">
                <button
                  type="button"
                  className={`template-card ${newTemplate === 'blank' ? 'active' : ''}`}
                  onClick={() => setNewTemplate('blank')}
                >
                  <div className="template-card-title">
                    <span>空白研究项目</span>
                    {newTemplate === 'blank' && <Check size={16} color="#a33f30" />}
                  </div>
                  <p>从零开始整理自己的史料目录、摘录与论点，适合已有明确题目的研究。</p>
                </button>
                <button
                  type="button"
                  className={`template-card ${newTemplate === 'demo' ? 'active' : ''}`}
                  onClick={() => setNewTemplate('demo')}
                >
                  <div className="template-card-title">
                    <span>示例考证模板</span>
                    {newTemplate === 'demo' && <Check size={16} color="#a33f30" />}
                  </div>
                  <p>附教学演示用虚构文献、冲突记载、证词与证据链，便于快速熟悉完整工作流。</p>
                </button>
              </div>
              <div className="stack">
                <Field label="项目名称" required>
                  <input
                    className="input"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={newTemplate === 'demo' ? '如：明代江南赋役考证（演示）' : '如：清末地方自治档案研究'}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void createProject();
                    }}
                  />
                </Field>
                <Field label="研究简介 / 问题意识">
                  <textarea
                    className="textarea"
                    rows={3}
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                    placeholder="简述核心问题、时段与地域范围（选填）"
                  />
                </Field>
                <div>
                  <button type="button" className="btn btn-primary" onClick={() => void createProject()} disabled={createBusy}>
                    {createBusy ? <Spinner size={15} /> : <FolderPlus size={16} />}
                    {createBusy ? '正在建立项目……' : newTemplate === 'demo' ? '创建示例研究项目' : '创建空白项目'}
                  </button>
                </div>
              </div>
            </div>
          </section>

          <aside className="stack-lg">
            <div className="landing-card">
              <div className="section-title">
                <FolderOpen size={17} color="#a33f30" /> 打开本地项目文件夹
              </div>
              <p className="small muted" style={{ marginBottom: 14 }}>
                打开已有的工作台项目目录（包含 project.sqlite 的项目文件夹），或选择存放位置加载项目。
              </p>
              <div className="stack">
                <input
                  className="input"
                  value={openPath}
                  onChange={(e) => setOpenPath(e.target.value)}
                  placeholder="例如 D:\Research\my-project"
                />
                <input
                  className="input"
                  value={openName}
                  onChange={(e) => setOpenName(e.target.value)}
                  placeholder="项目显示名称（选填）"
                />
                <button type="button" className="btn" onClick={() => void openLocalProject()} disabled={openBusy}>
                  {openBusy ? <Spinner size={15} /> : <FolderOpen size={15} />} 打开本地项目
                </button>
              </div>
            </div>

            <div className="landing-card">
              <div className="row-gap" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                <div className="section-title" style={{ marginBottom: 0 }}>
                  <Archive size={17} color="#334d6e" /> 最近项目
                </div>
                <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} onClick={() => void refreshProjects(true)} title="刷新列表">
                  <ArrowRight size={14} />
                </button>
              </div>
              {projectListError ? (
                <div className="notice-banner">{projectListError}</div>
              ) : activeProfiles.length === 0 ? (
                <div className="small muted">还没有已登记的研究项目。新建一个项目或打开本地文件夹即可开始。</div>
              ) : (
                <div className="recent-list">
                  {activeProfiles.slice(0, 8).map((p) => (
                    <button key={p.id} type="button" className="recent-item" onClick={() => enterProject(p)} title={p.path}>
                      <div style={{ minWidth: 0 }}>
                        <div className="recent-name">{p.name}</div>
                        <div className="recent-meta">
                          本地研究项目{p.lastOpenedAt ? ` · 最近打开 ${formatDate(p.lastOpenedAt)}` : ''}
                        </div>
                        {p.counts && (
                          <div className="chip-row" style={{ marginTop: 5 }}>
                            <span className="badge badge-muted">材料 {p.counts.sources}</span>
                            <span className="badge badge-muted">摘录 {p.counts.excerpts}</span>
                            <span className="badge badge-muted">论点 {p.counts.claims}</span>
                          </div>
                        )}
                      </div>
                      <ChevronRight size={16} className="muted" style={{ flexShrink: 0 }} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    );
  }

  const pid = project.id;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
        <div className="sidebar-brand">
          <LantaiMark size={40} className="brand-seal-svg" />
          {!collapsed && (
            <div className="brand-text">
              <div className="brand-title">兰台</div>
              <div className="brand-sub">LANTAI ARCHIVE</div>
            </div>
          )}
        </div>

        {!collapsed ? (
          <div className="project-switcher">
            <div className="project-switcher-top">
              <span>当前项目</span>
              <Layers size={11} />
            </div>
            <select
              className="project-select-dark"
              value={pid}
              onChange={(e) => {
                const next = activeProfiles.find((p) => p.id === e.target.value);
                if (next) enterProject(next);
              }}
              title="切换研究项目"
            >
              {activeProfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              {!activeProfiles.some((p) => p.id === pid) && <option value={pid}>{project.name}</option>}
            </select>
            <button type="button" className="sidebar-projects-link" onClick={() => {
              localStorage.removeItem('hw.lastProjectId');
              setProject(null);
              setView('library');
            }}>
              <FolderOpen size={12} /> 所有项目 / 新建
            </button>
          </div>
        ) : (
          <div style={{ padding: '12px 0 6px', display: 'flex', justifyContent: 'center' }}>
            <button
              type="button"
              className="icon-btn"
              style={{ color: '#c8ceca' }}
              onClick={() => {
                localStorage.removeItem('hw.lastProjectId');
                setProject(null);
              }}
              title={`当前项目：${project.name}（点击切换项目）`}
            >
              <FolderOpen size={18} />
            </button>
          </div>
        )}

        <nav className="nav-list" aria-label="主导航">
          {NAV_GROUPS.map((group) => {
            const items = NAV_ITEMS.filter((item) => group.keys.includes(item.key) && (item.key !== 'reader' || currentItemId || view === 'reader'));
            if (!items.length) return null;
            return (
              <div key={group.label} className="nav-group">
                <div className="nav-group-label">{group.label}</div>
                {items.map((item) => {
                  const CustomIcon = NAV_CUSTOM_ICONS[item.key];
                  const active = view === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={`nav-item ${active ? 'active' : ''}`}
                      onClick={() => navigate(item.key)}
                      aria-label={VIEW_LABELS[item.key]}
                      title={collapsed ? VIEW_LABELS[item.key] : undefined}
                    >
                      <span className="nav-icon-slot"><CustomIcon size={21} active={active} /></span>
                      {!collapsed && <span className="nav-item-text">{VIEW_LABELS[item.key]}</span>}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="btn sidebar-backup btn-sm"
            onClick={() => void runBackup()}
            disabled={backupBusy}
            title="备份当前项目数据"
          >
            {backupBusy ? <Spinner size={14} /> : <HardDrive size={14} />}
            {!collapsed && <span>{backupBusy ? '备份中…' : '备份项目数据'}</span>}
          </button>
          {!collapsed && (
            <div className="sidebar-local-note" title="项目数据库与原始文件均保存在本机 data 目录">
              <Shield size={11} /> 本机存储 · 离线可用
            </div>
          )}
          <button type="button" className="sidebar-collapse-btn" onClick={() => setCollapsed((v) => !v)} title={collapsed ? '展开侧栏' : '收起侧栏'}>
            {collapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            {!collapsed && <span>收起导航栏</span>}
          </button>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-location" title={`${project.name} / ${VIEW_LABELS[view]}`}>
            <span className="crumb-project">{project.name}</span>
            <span className="crumb-sep">/</span>
            <span className="topbar-view">{VIEW_LABELS[view]}</span>
          </div>

          <div className="topbar-search">
            <div className="search-input-wrap">
              <Search size={15} />
              <input
                ref={searchInputRef}
                className="input"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitTopSearch();
                }}
                placeholder="全局搜索原文、摘录、证词、论点……"
              />
              <span className="kbd-hint">/ 检索</span>
            </div>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm topbar-cmd-btn"
              onClick={() => {
                setCommandOpen(true);
                setCommandFilter('');
                setCommandIndex(0);
              }}
              title="打开命令面板（Ctrl/Cmd + K）"
            >
              <Command size={14} />
              <span className="topbar-cmd-label">命令</span>
              <kbd className="topbar-kbd">Ctrl K</kbd>
            </button>
            <button
              type="button"
              className={`net-status-chip${networkPolicy === 'offline' ? ' is-offline' : ''}`}
              onClick={quickOffline}
              title="点击快速切换纯离线 / 常规网络策略"
            >
              {networkPolicy === 'offline' ? <WifiOff size={12} /> : <Shield size={12} />}
              <span>{policyLabel(networkPolicy)}</span>
            </button>
            <PaletteSwitcher />
            <div className="profile-select-wrap" title={activeProfile?.description || '切换工作 Profile'}>
              {activatingProfile ? <Spinner size={13} /> : <Settings2 size={14} />}
              <select
                value={activeProfile?.id || ''}
                onChange={(e) => void activateProfile(e.target.value)}
                disabled={Boolean(activatingProfile)}
                aria-label="切换 Profile"
              >
                {profiles.length === 0 && <option value="">默认配置</option>}
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </header>

        <main className={`main-scroll ${view === 'reader' ? 'reader-full' : ''}`}>
          <div className="view-container">
            {view === 'library' && (
              <LibraryView
                projectId={pid}
                onOpenItem={openItem}
                onCountsChanged={() => void refreshProjects(false)}
                createSignal={libraryCreateSignal}
                importSignal={libraryImportSignal}
              />
            )}
            {view === 'reader' && currentItemId && (
              <ReaderView
                projectId={pid}
                itemId={currentItemId}
                focusAnchorId={focusAnchorId}
                onBack={() => setView('library')}
                onOpenItem={openItem}
                onExcerptCreated={(_excerpt: ExcerptCard) => {
                  setReaderRefreshToken((t) => t + 1);
                  void refreshProjects(false);
                }}
                refreshToken={readerRefreshToken}
              />
            )}
            {view === 'excerpts' && <ExcerptsView projectId={pid} onOpenItem={openItem} />}
            {view === 'testimonies' && <TestimoniesView projectId={pid} onOpenItem={openItem} />}
            {view === 'claims' && (
              <ClaimsView projectId={pid} onOpenItem={openItem} initialClaimId={initialClaimId} />
            )}
            {view === 'compare' && <CompareView projectId={pid} onOpenItem={openItem} />}
            {view === 'draft' && <DraftView projectId={pid} onOpenItem={openItem} />}
            {view === 'plugins' && <PluginsView projectId={pid} onOpenItem={openItem} />}
            {view === 'search' && (
              <GlobalSearchView
                key={`${pid}:${searchQuery}:${searchNonce}`}
                projectId={pid}
                initialQuery={searchQuery}
                onOpenItem={openItem}
                onOpenClaim={openClaim}
              />
            )}
          </div>
        </main>
      </div>

      {inspectorHint && (
        <div className="inspector-hint">
          <div className="inspector-hint-head">
            <span>考证工作台提示</span>
            <button type="button" className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => setInspectorHint(false)}>
              <X size={13} />
            </button>
          </div>
          <ul>
            <li>摘录锚点记录引文、前后文与页码，原件按哈希固定版本。</li>
            <li>插件或 AI 提出的摘录与证词默认为“未核验”，采用后再计入证据。</li>
            <li>挂证据到论点时尽量填写推理担保，并留意来源依赖与独立性。</li>
          </ul>
          <div className="small muted" style={{ marginTop: 6 }}>
            快捷键：Ctrl/Cmd+K 命令面板 · / 聚焦搜索 · Esc 关闭弹窗
          </div>
        </div>
      )}

      <Modal
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        className="command-modal"
        width={620}
      >
        <div
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setCommandIndex((i) => (filteredCommands.length ? (i + 1) % filteredCommands.length : 0));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setCommandIndex((i) =>
                filteredCommands.length ? (i - 1 + filteredCommands.length) % filteredCommands.length : 0,
              );
            } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON') {
              e.preventDefault();
              executeCommand(filteredCommands[commandIndex]);
            }
          }}
        >
          <div className="command-input-row">
            <Command size={18} color="#a33f30" />
            <input
              autoFocus
              value={commandFilter}
              onChange={(e) => setCommandFilter(e.target.value)}
              placeholder="输入命令、页面名称或 Profile 名称……"
            />
            <button type="button" className="icon-btn" onClick={() => setCommandOpen(false)} aria-label="关闭命令面板">
              <X size={16} />
            </button>
          </div>
          <div className="command-list">
            {filteredCommands.length === 0 ? (
              <div className="empty-state" style={{ padding: '26px 16px', border: 'none', background: 'transparent' }}>
                <div className="empty-state-desc">没有匹配的命令</div>
              </div>
            ) : (
              (() => {
                let lastGroup = '';
                return filteredCommands.map((cmd, idx) => {
                  const showGroup = cmd.group !== lastGroup;
                  lastGroup = cmd.group;
                  const Icon = cmd.icon;
                  const NavIcon = cmd.navKey ? NAV_CUSTOM_ICONS[cmd.navKey] : null;
                  return (
                    <div key={cmd.id}>
                      {showGroup && <div className="command-group-label">{cmd.group}</div>}
                      <button
                        type="button"
                        className={`command-item ${idx === commandIndex ? 'active' : ''}`}
                        onMouseEnter={() => setCommandIndex(idx)}
                        onClick={() => executeCommand(cmd)}
                      >
                        <span className="command-item-main">
                          {NavIcon ? <NavIcon size={19} /> : <Icon size={16} />}
                          <span>
                            {cmd.label}
                            {cmd.sub && idx === commandIndex && <div className="command-item-sub">{cmd.sub}</div>}
                          </span>
                        </span>
                        {idx === commandIndex && <ArrowRight size={13} />}
                      </button>
                    </div>
                  );
                });
              })()
            )}
          </div>
          <div className="command-footer">
            <span>↑↓ 选择</span>
            <span>Enter 执行</span>
            <span>Esc 关闭</span>
          </div>
        </div>
      </Modal>

      <Modal
        open={quickClaimOpen}
        onClose={() => !quickClaimSaving && setQuickClaimOpen(false)}
        title="新建论点"
        width={540}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setQuickClaimOpen(false)} disabled={quickClaimSaving}>
              取消
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void createQuickClaim()} disabled={quickClaimSaving}>
              {quickClaimSaving && <Spinner size={15} />} 创建论点
            </button>
          </>
        }
      >
        <div className="stack-lg">
          <Field label="论点陈述" required>
            <textarea
              className="textarea"
              rows={3}
              autoFocus
              value={quickClaimStatement}
              onChange={(e) => setQuickClaimStatement(e.target.value)}
              placeholder="用可检验、可证伪的一句话写出判断……"
            />
          </Field>
          <Field label="适用范围（scopeNote）" hint="建议写明时空范围、适用条件或概念边界。">
            <input
              className="input"
              value={quickClaimScope}
              onChange={(e) => setQuickClaimScope(e.target.value)}
              placeholder="如：仅限明末苏松地区，万历末至崇祯初"
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        title="工作 Profile 与网络策略"
        width={600}
      >
        <div className="profile-list-modal">
          {profiles.map((p) => (
            <div key={p.id} className={`profile-option-card ${p.isActive ? 'active' : ''}`}>
              <div>
                <div className="row-gap">
                  <strong>{p.name}</strong>
                  {p.isActive && <span className="badge badge-green">当前使用</span>}
                  {p.patchYaml.includes('networkPolicy: offline') && <span className="badge badge-amber">纯离线</span>}
                </div>
                <div className="small muted" style={{ marginTop: 4 }}>
                  {p.description}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={p.isActive || Boolean(activatingProfile)}
                onClick={() => void activateProfile(p.id)}
              >
                {activatingProfile === p.id ? <Spinner size={13} /> : null} 激活
              </button>
            </div>
          ))}
          {profiles.length === 0 && <div className="muted small">未能加载 Profile 列表。</div>}
        </div>
      </Modal>
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <Workbench />
    </ToastProvider>
  );
}
