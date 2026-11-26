import React, { useState } from 'react';
import {
  Layers,
  Plus,
  Play,
  Square,
  RotateCw,
  FileCode,
} from 'lucide-react';
import { Header } from '../components/Header';
import { StackSummary } from '../types';
import { api } from '../api/client';
import { STACK_STATE_RANK, rankOf, sorted, type SortMode } from '../utils/sort';
import ComposeStackModal, { ComposeStackSubmit } from '../components/ComposeStackModal';
import DeleteButton from '../components/DeleteButton';
import SortSelect from '../components/SortSelect';
import { getErrorMessage, useToast } from '../components/ToastProvider';

interface StacksProps {
  stacks: StackSummary[];
  onSelectStack: (name: string) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onSelectTab: (tab: string) => void;
}

export const Stacks: React.FC<StacksProps> = ({
  stacks,
  onSelectStack,
  onRefresh,
  isRefreshing,
  onSelectTab,
}) => {
  const { showToast } = useToast();
  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('state');
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);

  const filtered = sorted(
    stacks.filter((s) => {
      const term = search.toLowerCase();
      return (
        s.name.toLowerCase().includes(term) ||
        (s.description ?? '').toLowerCase().includes(term)
      );
    }),
    sortMode,
    {
      stateRank: rankOf(STACK_STATE_RANK),
      getState: (s) => s.status,
      getName: (s) => s.name,
    }
  );

  const handleAction = async (name: string, action: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setActionLoading(`${name}-${action}`);
    try {
      await api.triggerStackAction(name, action);
      onRefresh();
      showToast(`${action} completed for ${name}.`, 'success');
    } catch (err: unknown) {
      showToast(`Action failed: ${getErrorMessage(err, 'Unknown error')}`, 'error');
    } finally {
      setActionLoading(null);
    }
  };

  const handleDelete = async (name: string) => {
    try {
      const { volumes_removed } = await api.deleteStack(name);
      onRefresh();
      const volumes = volumes_removed?.length ?? 0;
      const volumeNote = volumes > 0 ? ` with ${volumes} volume${volumes === 1 ? '' : 's'}` : '';
      showToast(`Stack ${name} deleted${volumeNote}.`, 'success');
    } catch (err: unknown) {
      showToast(`Delete failed: ${getErrorMessage(err, 'Unknown error')}`, 'error');
    }
  };

  const handleCreate = async ({ name, compose, envContent }: ComposeStackSubmit) => {
    try {
      await api.createStack({
        name,
        compose_content: compose,
        env_content: envContent,
      });
      setShowCreateModal(false);
      onRefresh();
      onSelectStack(name);
      showToast(`Stack ${name} created.`, 'success');
      return true;
    } catch (err: unknown) {
      showToast(`Failed to create stack: ${getErrorMessage(err, 'Unknown error')}`, 'error');
      return false;
    }
  };

  return (
    <div>
      <Header
        title="Compose Stacks"
        subtitle="Manage compose projects stored on host filesystem"
        onRefresh={onRefresh}
        isRefreshing={isRefreshing}
        actions={
          <div style={{ display: 'flex', gap: 'var(--space-12)' }}>
            <button
              className="btn btn-secondary"
              onClick={() => onSelectTab('templates')}
            >
              <FileCode size={16} />
              <span>From Template</span>
            </button>
            <button
              className="btn btn-primary"
              onClick={() => setShowCreateModal(true)}
            >
              <Plus size={16} />
              <span>New Stack</span>
            </button>
          </div>
        }
      />

      <div className="page-toolbar">
        <div className="page-toolbar-left">
          <input
            type="text"
            placeholder="Search stacks..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <SortSelect value={sortMode} onChange={setSortMode} />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="card empty-state">
          <Layers size={32} style={{ opacity: 0.3, marginBottom: 'var(--space-12)' }} />
          <h3>No Stacks Found</h3>
          <p style={{ marginTop: 'var(--space-8)', marginBottom: 'var(--space-20)' }}>
            No compose projects found in your stack directory.
          </p>
          <button
            className="btn btn-primary"
            onClick={() => setShowCreateModal(true)}
          >
            <Plus size={16} />
            <span>Create Your First Stack</span>
          </button>
        </div>
      ) : (
        <div className="card" style={{ overflow: 'hidden', padding: 0 }}>
          {filtered.map((stack, idx) => {
            const name = stack.name;
            const isLast = idx === filtered.length - 1;
            return (
              <div
                key={name}
                onClick={() => onSelectStack(name)}
                className={`list-row${idx % 2 === 1 ? ' list-row-alt' : ''}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 'var(--space-16)',
                  flexWrap: 'wrap',
                  padding: 'var(--space-12) var(--space-16)',
                  cursor: 'pointer',
                  borderBottom: isLast ? 'none' : '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-12)', minWidth: 0 }}>
                  <div
                    style={{
                      width: '10px',
                      height: '10px',
                      borderRadius: 'var(--radius-circle)',
                      flexShrink: 0,
                      background:
                        stack.status === 'Running'
                          ? 'var(--status-running)'
                          : stack.status === 'Partial'
                          ? 'var(--status-warning)'
                          : 'var(--status-stopped)',
                    }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', minWidth: 0 }}>
                      <span style={{ fontSize: '1rem', fontWeight: 600, flexShrink: 0 }}>{name}</span>
                      {stack.external && (
                        <span className="badge badge-warning" style={{ fontSize: '0.7rem', flexShrink: 0 }}>
                          External
                        </span>
                      )}
                      {stack.description && (
                        <span
                          title={stack.description}
                          style={{
                            fontSize: '0.8rem',
                            color: 'var(--text-muted)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            minWidth: 0,
                          }}
                        >
                          {stack.description}
                        </span>
                      )}
                    </div>
                    <div
                      className="font-mono"
                      style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginTop: 'var(--space-2)' }}
                    >
                      {stack.external ? (
                        'Not managed by gisco'
                      ) : (
                        <>{stack.compose_file} {stack.has_env && '· .env'}</>
                      )}
                      {' · '}
                      <span>
                        {stack.running_services}/{stack.total_services} active
                      </span>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-12)', borderLeft: 'var(--border-width) solid var(--border-subtle)', paddingLeft: 'var(--space-16)', flexShrink: 0 }}>
                  <span
                    className={`badge ${
                      stack.status === 'Running'
                        ? 'badge-running'
                        : stack.status === 'Partial'
                        ? 'badge-partial'
                        : 'badge-stopped'
                    }`}
                  >
                    {stack.status}
                  </span>
                  <div style={{ display: 'flex', gap: 'var(--space-8)' }}>
                    {/* Up needs a compose file; externals are operated via -p only */}
                    {!stack.external && (
                      <button
                        className="btn btn-secondary btn-icon"
                        title="Up (Deploy / Start)"
                        disabled={actionLoading === `${name}-up`}
                        onClick={(e) => handleAction(name, 'up', e)}
                      >
                        <Play size={15} color="var(--status-running)" />
                      </button>
                    )}
                    <button
                      className="btn btn-secondary btn-icon"
                      title="Restart"
                      disabled={actionLoading === `${name}-restart`}
                      onClick={(e) => handleAction(name, 'restart', e)}
                    >
                      <RotateCw size={15} color="var(--primary)" />
                    </button>
                    <button
                      className="btn btn-secondary btn-icon"
                      title="Down (Stop & Remove)"
                      disabled={actionLoading === `${name}-down`}
                      onClick={(e) => handleAction(name, 'down', e)}
                    >
                      <Square size={15} color="var(--status-error)" />
                    </button>
                    <DeleteButton
                      title={stack.external ? 'Stop and remove stack containers' : 'Delete stack'}
                      confirmTitle={
                        stack.external
                          ? 'Click again to stop the stack and delete the volumes only it uses'
                          : 'Click again to delete the stack and the volumes only it uses'
                      }
                      size={15}
                      onConfirm={() => handleDelete(name)}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Stack Modal */}
      {showCreateModal && (
        <ComposeStackModal
          id="compose-create-stack"
          title="Create New Compose Stack"
          initialName=""
          initialCompose=""
          composeEditable
          submitLabel="Create & Save"
          onClose={() => setShowCreateModal(false)}
          onSubmit={handleCreate}
        />
      )}
    </div>
  );
};
