import React, { useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react';
import {
  ArrowLeft,
  Play,
  Hammer,
  Square,
  RotateCw,
  Download,
  Save,
  Terminal,
  FileText,
  Box,
  HardDrive,
} from 'lucide-react';
import {
  BindMountWarning,
  StackDetails,
  StackContainerInfo,
  ContainerMetrics,
  DockerVolume,
} from '../types';
import { api } from '../api/client';
import { CodeEditor } from '../components/CodeEditor';
import { ContainerTable } from '../components/ContainerTable';
import DeleteButton from '../components/DeleteButton';
import StackContainerDetail from '../components/StackContainerDetail';
import { getErrorMessage, useToast } from '../components/ToastProvider';
import { extractEnvVars } from '../utils/composeEnv';
import { formatBytes } from '../utils/docker';
import { appendTerminalOutput } from '../utils/terminalOutput';

interface StackDetailProps {
  stackName: string;
  onBack: () => void;
  onOpenTerminal: (containerId: string, containerName: string, command?: string, interactive?: boolean) => void;
  onOpenLogs: (containerId: string, containerName: string) => void;
  /** Re-sync the app-level stack list/status after a compose action. */
  onRefresh?: () => void;
  /**
   * Increments on each global refresh. The stack's details are fetched here
   * rather than by the app-level poll, so without this the containers it
   * showed — and the modules they matched — froze at whatever was true on
   * mount.
   */
  refreshToken?: number;
}

const DEFAULT_EDITOR_SPLIT = 60; // 3:2 compose-to-env ratio
const MIN_EDITOR_SPLIT = 25;
const MAX_EDITOR_SPLIT = 75;
const EDITOR_DIVIDER_WIDTH = 10;
// Chrome between the top of the editor grid and the top of the editor itself:
// card padding + meta row + its margin + card bottom padding.
const EDITOR_CARD_CHROME = 64;
// Breathing room so the editors never butt against the bottom of the viewport.
const EDITOR_BOTTOM_GAP = 24;
const MIN_EDITOR_HEIGHT = 160;

const clampEditorSplit = (value: number) =>
  Math.min(MAX_EDITOR_SPLIT, Math.max(MIN_EDITOR_SPLIT, value));

interface EditorSplitDrag {
  pointerId: number;
  gridLeft: number;
  contentWidth: number;
}

interface ActionHistoryItem {
  id: number;
  action: string;
  status: 'running' | 'success' | 'error';
  startedAt: string;
  finishedAt?: string;
}

const countLines = (value: string) => (value.length === 0 ? 0 : value.split(/\r?\n/).length);

export const StackDetail: React.FC<StackDetailProps> = ({
  stackName,
  onBack,
  onOpenTerminal,
  onOpenLogs,
  onRefresh,
  refreshToken,
}) => {
  const { showToast } = useToast();
  const [details, setDetails] = useState<StackDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [composeText, setComposeText] = useState('');
  const [envText, setEnvText] = useState('');
  const [lastSavedCompose, setLastSavedCompose] = useState('');
  const [lastSavedEnv, setLastSavedEnv] = useState('');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'files' | 'containers' | 'volumes' | 'logs'>('files');
  const [stackVolumes, setStackVolumes] = useState<DockerVolume[]>([]);
  const [volumesLoading, setVolumesLoading] = useState(false);
  const [actionLogs, setActionLogs] = useState<string[]>([]);
  const [actionHistory, setActionHistory] = useState<ActionHistoryItem[]>([]);
  const [isRunningAction, setIsRunningAction] = useState(false);
  const [metrics, setMetrics] = useState<Record<string, ContainerMetrics>>({});
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [moduleActionLoading, setModuleActionLoading] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Bind mounts that will not resolve, as reported by the last save.
  const [bindWarnings, setBindWarnings] = useState<BindMountWarning[]>([]);
  const [editorSplit, setEditorSplit] = useState(DEFAULT_EDITOR_SPLIT);
  const [isEditorResizing, setIsEditorResizing] = useState(false);
  const [editorMaxHeight, setEditorMaxHeight] = useState(360);
  const actionWsRef = useRef<WebSocket | null>(null);
  const actionFailedRef = useRef(false);
  const logsEndRef = useRef<HTMLDivElement | null>(null);
  const editorGridRef = useRef<HTMLDivElement | null>(null);
  const editorDragRef = useRef<EditorSplitDrag | null>(null);

  const isDirty = composeText !== lastSavedCompose || envText !== lastSavedEnv;
  const missingEnvVars = useMemo(() => {
    const definedNames = new Set(
      envText
        .split(/\r?\n/)
        .map((line) => line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1])
        .filter((name): name is string => Boolean(name))
    );
    return extractEnvVars(composeText).filter(
      (variable) => !variable.auto && !variable.defaultValue && !definedNames.has(variable.name)
    );
  }, [composeText, envText]);

  useEffect(() => {
    return () => {
      if (actionWsRef.current) {
        actionWsRef.current.onclose = null;
        actionWsRef.current.onerror = null;
        actionWsRef.current.close();
        actionWsRef.current = null;
      }
    };
  }, [stackName]);

  const fetchDetails = async (
    resetEditorSplit = false,
    savedAt?: string,
    keepEditor = false
  ) => {
    try {
      setLoading(true);
      const data = await api.getStack(stackName);
      setDetails(data);
      // A background re-sync must not throw away edits the user has not saved
      // yet, so the editor keeps what is on screen unless it is clean.
      if (!keepEditor) {
        setComposeText(data.compose_content);
        setEnvText(data.env_content || '');
        setLastSavedCompose(data.compose_content);
        setLastSavedEnv(data.env_content || '');
      }
      if (resetEditorSplit) {
        setLastSavedAt(null);
      }
      if (savedAt) {
        setLastSavedAt(savedAt);
      }
      if (resetEditorSplit) {
        setEditorSplit(data.env_content?.trim() ? DEFAULT_EDITOR_SPLIT : MAX_EDITOR_SPLIT);
      }
      if (data.external) setActiveTab('containers');
    } catch (err: unknown) {
      showToast(`Error loading stack: ${getErrorMessage(err, 'Unknown error')}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setActionHistory([]);
    setActionLogs([]);
    fetchDetails(true);
  }, [stackName]);

  // Re-sync on the app's global refresh, so the containers shown here — and the
  // modules they match — keep up with reality. The editor is left alone: a
  // background refresh must not discard unsaved changes.
  useEffect(() => {
    void fetchDetails(false, undefined, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  useEffect(() => {
    if (activeTab === 'logs' && logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [actionLogs, activeTab]);

  const fetchStackVolumes = async () => {
    setVolumesLoading(true);
    try {
      const list = await api.listVolumes();
      const filtered = list.filter((v) => v.Labels?.['com.docker.compose.project'] === stackName);
      setStackVolumes(filtered);
      // Pull sizes/refs the same way the Volumes page does.
      try {
        const usage = await api.getVolumeUsage();
        setStackVolumes((vs) =>
          vs.map((v) => ({ ...v, UsageData: usage.values[v.Name] ?? v.UsageData }))
        );
        if (usage.pending) {
          window.setTimeout(() => void fetchStackVolumes(), 1500);
        }
      } catch {
        /* sizes optional */
      }
    } catch {
      setStackVolumes([]);
    } finally {
      setVolumesLoading(false);
    }
  };
  useEffect(() => {
    void fetchStackVolumes();
  }, [stackName]);
  useEffect(() => {
    if (activeTab === 'volumes') void fetchStackVolumes();
  }, [activeTab]);

  // Poll metrics for running containers in this stack
  useEffect(() => {
    if (!details) return;

    const runningIds = details.containers
      .filter((c) => c.state === 'running')
      .map((c) => c.id);

    if (runningIds.length === 0) return;

    const fetchAllMetrics = async () => {
      try {
        const { metrics: batch } = await api.getContainerMetricsBulk(runningIds);
        if (Object.keys(batch).length > 0) {
          setMetrics((prev) => ({ ...prev, ...batch }));
        }
      } catch {
        // Ignore a transient metrics failure; the next tick retries.
      }
    };

    void fetchAllMetrics();
    const interval = setInterval(() => void fetchAllMetrics(), 4000);
    return () => clearInterval(interval);
  }, [details]);

  // Check bind mounts against the stack directory as the user types, so
  // the warning appears while the file is still being written rather than
  // only after a save - or, worse, only as a failure from inside the
  // container.
  useEffect(() => {
    if (!composeText.trim()) {
      setBindWarnings([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .checkBindMounts(stackName, composeText)
        .then((res) => {
          if (!cancelled) setBindWarnings(res.warnings ?? []);
        })
        .catch(() => {
          // A failed check must not disturb the editor.
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [composeText, stackName]);

  const handleSave = async () => {
    if (saving) return;
    try {
      setSaving(true);
      const saved = await api.updateStack(stackName, {
        compose_content: composeText,
        env_content: envText,
      });
      const savedAt = new Date().toISOString();
      setLastSavedCompose(composeText);
      setLastSavedEnv(envText);
      setLastSavedAt(savedAt);
      const warnings = saved.warnings ?? [];
      setBindWarnings(warnings);
      if (warnings.length > 0) {
        showToast(
          `Saved with ${warnings.length} bind mount ${warnings.length === 1 ? "issue" : "issues"} \u2014 see the bind mount warning below.`,
          'warning'
        );
      } else {
        showToast('Stack saved successfully.', 'success');
      }
      await fetchDetails(false, savedAt);
    } catch (err: unknown) {
      showToast(`Save failed: ${getErrorMessage(err, 'Unknown error')}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  // Per-container actions, matching the Containers page so a container can be
  // driven from either view. Refreshing the stack re-reads container state.
  const handleContainerAction = async (
    id: string,
    action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause'
  ) => {
    setActionLoading(`${id}-${action}`);
    try {
      await api.containerAction(id, action);
      await fetchDetails();
      showToast(`${action} completed.`, 'success');
    } catch (err: unknown) {
      showToast(`Action failed: ${getErrorMessage(err, 'Unknown error')}`, 'error');
    } finally {
      setActionLoading(null);
    }
  };

  const handleModuleAction = async (
    id: string,
    moduleId: string,
    action: { id: string; label: string }
  ) => {
    setModuleActionLoading(`${id}:${moduleId}`);
    try {
      const result = await api.runModuleAction(id, moduleId, action.id);
      const detail = result.output?.trim();
      if (result.ok) {
        showToast(
          detail ? `${action.label} — ${detail}` : `${action.label} completed.`,
          'success'
        );
      } else {
        showToast(
          detail
            ? `${action.label} failed: ${detail}`
            : `${action.label} failed${result.exit_code !== null ? ` (exit ${result.exit_code})` : ''}.`,
          'error'
        );
      }
    } catch (err: unknown) {
      showToast(
        `${action.label} failed: ${getErrorMessage(err, 'Unknown error')}`,
        'error'
      );
    } finally {
      setModuleActionLoading(null);
    }
  };

  const handleDeleteContainer = async (id: string) => {
    try {
      await api.removeContainer(id, true);
      await fetchDetails();
      showToast('Container deleted.', 'success');
    } catch (err: unknown) {
      showToast(`Delete failed: ${getErrorMessage(err, 'Unknown error')}`, 'error');
    }
  };

  /**
   * Delete the stack and return to the list. `keepVolumes` moves the stack's
   * named and project-labelled volumes to the Volumes page's care instead of
   * removing them with the stack.
   */
  const handleDeleteStack = async (keepVolumes: boolean) => {
    setDeleting(true);
    try {
      const { volumes_removed } = await api.deleteStack(stackName, { keepVolumes });
      const removed = volumes_removed?.length ?? 0;
      showToast(
        keepVolumes
          ? `Stack ${stackName} deleted; its volumes were kept.`
          : `Stack ${stackName} deleted${removed ? ` with ${removed} volume${removed === 1 ? '' : 's'}` : ''}.`,
        'success'
      );
      onRefresh?.();
      onBack();
    } catch (err: unknown) {
      showToast(`Delete failed: ${getErrorMessage(err, 'Unknown error')}`, 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleEditorSplitPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const grid = editorGridRef.current;
    if (!grid || event.button !== 0) return;

    const gridRect = grid.getBoundingClientRect();
    editorDragRef.current = {
      pointerId: event.pointerId,
      gridLeft: gridRect.left,
      contentWidth: Math.max(1, gridRect.width - EDITOR_DIVIDER_WIDTH),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsEditorResizing(true);
    event.preventDefault();
  };

  const handleEditorSplitPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = editorDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const composeWidth = event.clientX - drag.gridLeft - EDITOR_DIVIDER_WIDTH / 2;
    const nextSplit = (composeWidth / drag.contentWidth) * 100;
    setEditorSplit(clampEditorSplit(nextSplit));
  };

  const stopEditorSplitDrag = () => {
    editorDragRef.current = null;
    setIsEditorResizing(false);
  };

  const handleEditorSplitKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 5 : 2;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setEditorSplit((split) => clampEditorSplit(split - step));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setEditorSplit((split) => clampEditorSplit(split + step));
    }
  };

  // Size the editors against the space actually left below the grid instead of
  // guessing with viewport math. Guessing (100vh - Npx) overflows as soon as
  // the stack header wraps or the toolbar grows, which is what pushed the
  // compose file past the bottom of the page.
  useLayoutEffect(() => {
    if (activeTab !== 'files') return;
    const grid = editorGridRef.current;
    if (!grid) return;

    const measure = () => {
      // Document-relative top so scrolling does not resize the editors.
      const gridTop = grid.getBoundingClientRect().top + window.scrollY;
      const available =
        window.innerHeight - gridTop - EDITOR_CARD_CHROME - EDITOR_BOTTOM_GAP;
      setEditorMaxHeight(Math.max(MIN_EDITOR_HEIGHT, Math.floor(available)));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [activeTab, details?.name]);

  // Ctrl/Cmd+S saves from the editors without scrolling to the header.
  useEffect(() => {
    if (details?.external || activeTab !== 'files') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleActionStream = (action: string) => {
    const runId = Date.now();
    actionFailedRef.current = false;
    setActionHistory((current) => [
      ...current,
      { id: runId, action, status: 'running', startedAt: new Date().toISOString() },
    ]);
    setActiveTab('logs');
    setIsRunningAction(true);
    setActionLogs((prev) =>
      appendTerminalOutput(prev, `\r\n--- Executing 'docker compose ${action}' on ${stackName} ---`)
    );
    showToast(`Running docker compose ${action} for ${stackName}…`, 'info');

    if (actionWsRef.current) {
      actionWsRef.current.onclose = null;
      actionWsRef.current.onerror = null;
      actionWsRef.current.close();
    }

    const wsUrl = api.getStackActionWsUrl(stackName, action);
    const ws = new WebSocket(wsUrl);
    actionWsRef.current = ws;

    ws.onmessage = (event) => {
      if (actionWsRef.current === ws && typeof event.data === 'string') {
        if (event.data.includes('[gisco] Error:')) {
          actionFailedRef.current = true;
          setActionHistory((current) =>
            current.map((item) =>
              item.id === runId ? { ...item, status: 'error' } : item
            )
          );
          showToast(event.data.replace('[gisco] Error: ', ''), 'error');
        }
        setActionLogs((prev) => appendTerminalOutput(prev, event.data));
      }
    };

    ws.onclose = () => {
      if (actionWsRef.current !== ws) return;
      actionWsRef.current = null;
      setIsRunningAction(false);
      setActionHistory((current) =>
        current.map((item) =>
          item.id === runId
            ? {
                ...item,
                status: actionFailedRef.current ? 'error' : 'success',
                finishedAt: new Date().toISOString(),
              }
            : item
        )
      );
      if (!actionFailedRef.current) showToast(`docker compose ${action} completed.`, 'success');
      // Compose mutates the host: refresh this stack and the app-level list so
      // the stack list shows the new state when the user navigates back.
      fetchDetails();
      onRefresh?.();
    };

    ws.onerror = () => {
      if (actionWsRef.current !== ws) return;
      setActionLogs((prev) => appendTerminalOutput(prev, `[WebSocket Error: could not stream action]`));
      setIsRunningAction(false);
      setActionHistory((current) =>
        current.map((item) =>
          item.id === runId
            ? { ...item, status: 'error', finishedAt: new Date().toISOString() }
            : item
        )
      );
      showToast('The action stream connection failed.', 'error');
    };
  };

  // Ctrl/Cmd+U and Ctrl/Cmd+D mirror the header's Up and Down buttons, with
  // Ctrl/Cmd+Shift+U/D as a fallback for browsers that keep the unshifted
  // pair for view-source/bookmark. Ignored while an action is streaming,
  // while typing (the compose editor is contenteditable), and in a terminal's
  // hidden textarea where Ctrl+U must keep its shell meaning.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable]')) return;
      const key = e.key.toLowerCase();
      if (key !== 'u' && key !== 'd') return;
      // `up` needs a compose file; external projects only support down.
      if (key === 'u' && details?.external) return;
      if (isRunningAction || deleting) return;
      // Ctrl+U (view source) and Ctrl+D (bookmark) are browser shortcuts.
      e.preventDefault();
      handleActionStream(key === 'u' ? 'up' : 'down');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (loading && !details) {
    return (
      <div style={{ padding: 'var(--space-32)', textAlign: 'center', color: 'var(--text-muted)' }}>
        Loading stack {stackName}...
      </div>
    );
  }

  return (
    <div>
      {/* Navigation & Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-12)', marginBottom: 'var(--space-16)', flexWrap: 'wrap' }}>
        <button className="btn btn-secondary btn-icon" onClick={onBack}>
          <ArrowLeft size={18} />
        </button>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-12)' }}>
            <h2>{stackName}</h2>
            <span
              className={`badge ${
                details?.status === 'Running'
                  ? 'badge-running'
                  : details?.status === 'Partial'
                  ? 'badge-partial'
                  : 'badge-stopped'
              }`}
            >
              {details?.status}
            </span>
            {details?.external && (
              <span className="badge badge-warning" style={{ fontSize: '0.7rem' }}>
                External
              </span>
            )}
          </div>
          <div className="font-mono" style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginTop: 'var(--space-4)' }}>
            {details?.external
              ? 'External compose project · not managed by gisco'
              : <>{details?.path} · Owner UID: {details?.file_uid}:{details?.file_gid}</>}
          </div>
          {details?.description && (
            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: 'var(--space-4)' }}>
              {details.description}
            </div>
          )}
        </div>

        {/* Action Controls */}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 'var(--space-12)', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {!details?.external && (
            <button
              className="btn btn-primary"
              onClick={() => handleActionStream('up')}
              disabled={isRunningAction}
              title="Deploy stack (docker compose up -d) · Ctrl+U or Ctrl+Shift+U"
            >
              <Play size={15} />
              <span>Up</span>
            </button>
          )}
            {!details?.external && details?.has_build && (
              <button
                className="btn btn-secondary"
                onClick={() => handleActionStream('up-build')}
                disabled={isRunningAction}
                title="Rebuild images, then deploy (docker compose up -d --build)"
              >
                <Hammer size={15} />
                <span>Up (build)</span>
              </button>
            )}
          <button
            className="btn btn-secondary"
            onClick={() => handleActionStream('restart')}
            disabled={isRunningAction}
            title="Restart stack containers"
          >
            <RotateCw size={15} />
            <span>Restart</span>
          </button>
          {!details?.external && (
            <button
              className="btn btn-secondary"
              onClick={() => handleActionStream('pull')}
              disabled={isRunningAction}
              title="Pull updated images"
            >
              <Download size={15} />
              <span>Pull</span>
            </button>
          )}
          <button
            className="btn btn-danger"
            onClick={() => handleActionStream('down')}
            disabled={isRunningAction}
            title="Stop and remove containers (docker compose down) · Ctrl+D or Ctrl+Shift+D"
          >
            <Square size={15} />
            <span>Down</span>
          </button>
          <DeleteButton
            label="Delete"
            variant="danger"
            size={15}
            disabled={isRunningAction || deleting}
            title="Delete stack, its containers and the volumes only it uses"
            confirmTitle="Click again to delete the stack and the volumes only it uses"
            onConfirm={() => handleDeleteStack(false)}
          />
          <DeleteButton
            label="Delete, keep volumes"
            size={15}
            disabled={isRunningAction || deleting}
            title="Delete stack and its containers, keeping its volumes"
            confirmTitle="Click again to delete the stack, keeping its volumes"
            onConfirm={() => handleDeleteStack(true)}
          />
        </div>
      </div>

      {/* Tabs */}
      <div
        style={{
          display: 'flex',
          gap: 'var(--space-8)',
          borderBottom: 'var(--border-width) solid var(--border-subtle)',
          marginBottom: 'var(--space-20)',
        }}
      >
        {!details?.external && (
          <button
            className={`nav-item ${activeTab === 'files' ? 'active' : ''}`}
            style={{ borderRadius: 'var(--radius-md) var(--radius-md) 0 0' }}
            onClick={() => setActiveTab('files')}
          >
            <FileText size={16} />
            <span>Files</span>
          </button>
        )}
        <button
          className={`nav-item ${activeTab === 'containers' ? 'active' : ''}`}
          style={{ borderRadius: 'var(--radius-md) var(--radius-md) 0 0' }}
          onClick={() => setActiveTab('containers')}
        >
          <Box size={16} />
          <span>Containers ({details?.containers.length ?? 0})</span>
        </button>
        <button
          className={`nav-item ${activeTab === 'logs' ? 'active' : ''}`}
          style={{ borderRadius: 'var(--radius-md) var(--radius-md) 0 0' }}
          onClick={() => setActiveTab('logs')}
        >
          <Terminal size={16} />
          <span>Action Stream {isRunningAction && '●'}</span>
        </button>
        <button
          className={`nav-item ${activeTab === 'volumes' ? 'active' : ''}`}
          style={{ borderRadius: 'var(--radius-md) var(--radius-md) 0 0' }}
          onClick={() => setActiveTab('volumes')}
        >
          <HardDrive size={16} />
          <span>Volumes ({stackVolumes.length})</span>
        </button>
      </div>

      {/* Tab Contents */}
      {activeTab === 'files' && (
        <>
          <div className="stack-files-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-12)', flexWrap: 'wrap' }}>
              <span className={`file-state-dot ${isDirty ? 'dirty' : ''}`} />
              <span style={{ fontSize: '0.8rem', color: isDirty ? 'var(--status-warning)' : 'var(--status-running)' }}>
                {isDirty ? 'Unsaved changes' : 'All changes saved'}
              </span>
              {lastSavedAt && (
                <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
                  Saved {new Date(lastSavedAt).toLocaleTimeString()}
                </span>
              )}
              <span
                className={`file-check ${missingEnvVars.length > 0 ? 'warning' : ''}`}
                title="Checks whether required variables referenced by the compose file are defined in .env"
              >
                {missingEnvVars.length > 0
                  ? `Missing env: ${missingEnvVars.map((variable) => variable.name).join(', ')}`
                  : 'Environment references resolved'}
              </span>
            </div>
            <button
              className="btn btn-primary"
              onClick={handleSave}
              disabled={saving || !isDirty}
              title={saving ? 'Saving...' : isDirty ? 'Save stack files (Ctrl+S)' : 'No changes to save'}
            >
              <Save size={14} />
              <span>{saving ? 'Saving...' : 'Save changes'}</span>
            </button>
          </div>
          <div
            ref={editorGridRef}
          className="stack-file-grid"
          data-resizing={isEditorResizing ? 'true' : undefined}
          style={{
            gridTemplateColumns: `minmax(0, ${editorSplit}fr) ${EDITOR_DIVIDER_WIDTH}px minmax(0, ${100 - editorSplit}fr)`,
          }}
        >
          <div className="card" style={{ padding: 'var(--space-16)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-12)', marginBottom: 'var(--space-8)', fontSize: '0.8rem', color: 'var(--text-dim)' }}>
              <span>{details?.compose_file || 'compose.yml'}</span>
              <span>{countLines(composeText)} lines · Compose specification</span>
                  <span
                    className={`file-check ${bindWarnings.length > 0 ? 'warning' : ''}`}
                    title={
                      bindWarnings.length > 0
                        ? bindWarnings.map((w) => w.message).join('\n\n')
                        : 'Checks that relative bind mount sources exist in the stack directory'
                    }
                  >
                    {bindWarnings.length > 0
                      ? `Bind mount: ${bindWarnings.map((w) => w.source).join(', ')} not found`
                      : 'Bind mount sources resolved'}
                  </span>
            </div>
            <CodeEditor
              value={composeText}
              onChange={setComposeText}
              language="yaml"
              height="auto"
              maxHeight={`${editorMaxHeight}px`}
            />
          </div>

          <div
            className="stack-file-divider"
            role="separator"
            aria-label="Resize compose and environment editors"
            aria-orientation="vertical"
            aria-valuemin={MIN_EDITOR_SPLIT}
            aria-valuemax={MAX_EDITOR_SPLIT}
            aria-valuenow={Math.round(editorSplit)}
            aria-valuetext={`${Math.round(editorSplit)} percent for compose, ${Math.round(100 - editorSplit)} percent for environment`}
            tabIndex={0}
            title="Drag to resize · double-click to reset to 3:2"
            data-active={isEditorResizing ? 'true' : undefined}
            onPointerDown={handleEditorSplitPointerDown}
            onPointerMove={handleEditorSplitPointerMove}
            onPointerUp={stopEditorSplitDrag}
            onPointerCancel={stopEditorSplitDrag}
            onLostPointerCapture={stopEditorSplitDrag}
            onDoubleClick={() => setEditorSplit(DEFAULT_EDITOR_SPLIT)}
            onKeyDown={handleEditorSplitKeyDown}
          />

          <div className="card" style={{ padding: 'var(--space-16)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-12)', marginBottom: 'var(--space-8)', fontSize: '0.8rem', color: 'var(--text-dim)' }}>
              <span>.env</span>
              <span>{countLines(envText)} lines · Environment variables</span>
            </div>
            <CodeEditor
              value={envText}
              onChange={setEnvText}
              language="env"
              height="auto"
              maxHeight={`${editorMaxHeight}px`}
              placeholder="# KEY=value"
            />
            {!envText && (
              <div style={{ marginTop: 'var(--space-8)', color: 'var(--text-dim)', fontSize: '0.75rem' }}>
                No environment variables are currently defined.
              </div>
            )}
          </div>
        </div>
        </>
      )}

      {activeTab === 'containers' && (
        <div>
          <ContainerTable
            containers={details?.containers || []}
            metrics={metrics}
            onOpenTerminal={onOpenTerminal}
            onOpenLogs={onOpenLogs}
            onContainerAction={handleContainerAction}
            onDeleteContainer={handleDeleteContainer}
            actionLoading={actionLoading}
            onModuleAction={handleModuleAction}
            moduleActionLoading={moduleActionLoading}
            isStackView={true}
            showStackColumn={false}
            groupByStack={false}
            showTraefik={true}
            refreshToken={refreshToken}
            detailRenderer={(c) => <StackContainerDetail container={c as StackContainerInfo} />}
          />
        </div>
      )}

      {activeTab === 'volumes' && (
        <div>
          {stackVolumes.length === 0 && !volumesLoading ? (
            <div className="card empty-state">
              <HardDrive size={32} style={{ opacity: 0.3, marginBottom: 'var(--space-12)' }} />
              <h3>No Volumes Found</h3>
              <p>This stack has no tagged volumes.</p>
            </div>
          ) : (
            <div className="table-container">
              <table className="volume-table">
                <thead>
                  <tr>
                    <th>Volume Name</th>
                    <th>Driver</th>
                    <th>Size</th>
                    <th>References</th>
                    <th>Scope</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {stackVolumes.map((volume) => (
                    <tr key={volume.Name}>
                      <td style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>{volume.Name}</div>
                        {volume.CreatedAt && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
                            Created: {new Date(volume.CreatedAt).toLocaleDateString()}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className="badge badge-neutral">{volume.Driver || 'local'}</span>
                      </td>
                      <td className="font-mono" style={{ fontSize: '0.85rem' }}>
                        {formatBytes(volume.UsageData?.Size ?? -1)}
                      </td>
                      <td>
                        {volume.UsageData?.RefCount === undefined || volume.UsageData.RefCount < 0 ? (
                          <span className="badge badge-neutral">Unknown</span>
                        ) : (
                          <span className={`badge ${volume.UsageData.RefCount === 0 ? 'badge-warning' : 'badge-running'}`}>
                            {volume.UsageData.RefCount} container{volume.UsageData.RefCount === 1 ? '' : 's'}
                          </span>
                        )}
                      </td>
                      <td>{volume.Scope || 'local'}</td>
                      <td>
                        <DeleteButton
                          title="Delete Volume"
                          onConfirm={async () => {
                            try {
                              await api.removeVolume(volume.Name, true);
                              await fetchStackVolumes();
                              showToast(`Volume ${volume.Name} deleted.`, 'success');
                            } catch (err: unknown) {
                              showToast(`Delete failed: ${getErrorMessage(err, 'Unknown error')}`, 'error');
                            }
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === 'logs' && (
        <div className="terminal-window" style={{ minHeight: '400px' }}>
          <div className="terminal-header">
            <span style={{ fontSize: '0.8rem', color: 'var(--text-dim)' }}>
              Docker Compose Command Output
            </span>
            {isRunningAction && (
              <span style={{ fontSize: '0.75rem', color: 'var(--primary)' }}>
                Executing...
              </span>
            )}
          </div>
          {actionHistory.length > 0 && (
            <div className="action-history">
              {actionHistory.slice(-5).reverse().map((item) => (
                <div key={item.id} className="action-history-row">
                  <span className="font-mono" style={{ color: 'var(--text-dim)' }}>
                    {new Date(item.startedAt).toLocaleTimeString()}
                  </span>
                  <span style={{ flex: 1 }}>docker compose {item.action}</span>
                  <span className={`badge ${item.status === 'success' ? 'badge-running' : item.status === 'error' ? 'badge-error' : 'badge-warning'}`}>
                    {item.status === 'running' ? 'Running' : item.status === 'success' ? 'Completed' : 'Failed'}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div
            className="terminal-body font-mono"
            style={{
              maxHeight: '500px',
              overflowY: 'auto',
              fontSize: '0.85rem',
              color: 'var(--primary)',
              whiteSpace: 'pre-wrap',
              fontFamily: "'Iosevka Term', 'JetBrains Mono', monospace",
            }}
          >
            {actionLogs.length === 0 ? (
              <span style={{ color: 'var(--text-dim)' }}>
                Ready. Trigger an action (Up, Down, Restart, Pull) to stream output here.
              </span>
            ) : (
              actionLogs.map((line, idx) => <div key={idx}>{line}</div>)
            )}
            <div ref={logsEndRef} />
          </div>
        </div>
      )}

    </div>
  );
};
