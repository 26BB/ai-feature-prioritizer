'use client';

import { useState, useEffect, useMemo, useCallback, useRef, memo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import AuthModal from '@/app/components/AuthModal';
import { sanitizeCsvCell, getSprintBadgeClass } from '@/lib/scoring';
import styles from './page.module.css';

// Bolt optimization: Pre-instantiate static Intl.DateTimeFormat at module scope to eliminate per-card ICU locale initialization overhead on render
const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

// Bolt optimization: Single O(N) pass helper for sprint counting with fast-path uppercase comparison to avoid string allocations (.toUpperCase()) per render card
function getSprintCounts(features) {
  let now = 0;
  let next = 0;
  if (Array.isArray(features)) {
    for (let i = 0; i < features.length; i++) {
      const rawSprint = features[i]?.sprint;
      if (rawSprint === 'NOW') {
        now++;
      } else if (rawSprint === 'NEXT') {
        next++;
      } else if (typeof rawSprint === 'string') {
        const sprint = rawSprint.toUpperCase();
        if (sprint === 'NOW') now++;
        else if (sprint === 'NEXT') next++;
      }
    }
  }
  return { now, next };
}

// Bolt optimization: Memoized HistoryCard component prevents re-rendering history cards and running ICU locale date formatting on parent state updates (e.g. auth modal toggles)
const HistoryCard = memo(function HistoryCard({ item, onDelete, onExportCSV, onReopen }) {
  const parsedDate = item.createdAt ? new Date(item.createdAt) : null;
  const dateStr = parsedDate && !Number.isNaN(parsedDate.getTime())
    ? dateFormatter.format(parsedDate)
    : 'Recent';

  const { now: nowCount, next: nextCount } = getSprintCounts(item.features);

  return (
    <div className={`${styles.historyCard} glass-card`}>
      <div className={styles.cardTop}>
        <div>
          <div className={styles.sessionTitle}>{item.title}</div>
          <div className={styles.sessionMeta}>
            <span>📅 {dateStr}</span>
            <span>•</span>
            <span>🤖 {item.model || 'Multi-Provider AI'}</span>
          </div>
        </div>

        <div className={styles.pillsRow}>
          <span className={styles.pill}>{item.featureCount || (Array.isArray(item.features) ? item.features.length : 0)} Features</span>
          <span className="badge-now">{nowCount} NOW</span>
          <span className="badge-next">{nextCount} NEXT</span>
          <span className={styles.pill} style={{ borderColor: 'rgba(245, 158, 11, 0.3)', color: 'var(--primary-light)' }}>
            Top RICE: {item.topRice}
          </span>
        </div>
      </div>

      {/* Features preview */}
      {Array.isArray(item.features) && item.features.length > 0 && (
        <div className={styles.featurePreviewList}>
          {/* Bolt optimization: f.id || name_idx key prevents React reconciliation key collisions when features have duplicate names */}
          {item.features.filter((f) => f && typeof f === 'object' && !Array.isArray(f)).slice(0, 3).map((f, idx) => (
            <div key={f.id || `${f.name}_${idx}`} className={styles.previewItem}>
              <span className={styles.previewName}>{f.name}</span>
              <div className={styles.previewRight}>
                {/* Bolt optimization: getSprintBadgeClass avoids string allocations & .toLowerCase() on render */}
                <span className={getSprintBadgeClass(f.sprint)}>
                  {f.sprint || 'LATER'}
                </span>
                <span className={styles.previewScore}>{f.rice_score}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Actions */}
      <div className={styles.cardActions}>
        <button
          onClick={() => onDelete(item.id)}
          className="btn-ghost"
          style={{ padding: '6px 12px', fontSize: '12px', color: 'var(--danger)' }}
          aria-label={`Delete prioritization session ${item.title}`}
          title={`Delete session ${item.title}`}
        >
          🗑️ Delete
        </button>
        <button
          onClick={() => onExportCSV(item)}
          className="btn-ghost"
          style={{ padding: '6px 12px', fontSize: '12px' }}
          aria-label={`Export CSV for prioritization session ${item.title}`}
          title={`Export CSV for ${item.title}`}
        >
          ⬇ Export CSV
        </button>
        <button
          onClick={() => onReopen(item)}
          className="btn-primary"
          style={{ padding: '6px 16px', fontSize: '13px' }}
          aria-label={`Re-open prioritization session ${item.title}`}
          title={`Re-open session ${item.title}`}
        >
          🚀 Re-open Session →
        </button>
      </div>
    </div>
  );
});

export default function HistoryPage() {
  const router = useRouter();
  const { user, loading, logout, getUserHistory, deleteHistoryItem, isDemoMode } = useAuth();

  const [history, setHistory] = useState([]);
  const [fetching, setFetching] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const loadRequestIdRef = useRef(0);

  // Bolt optimization: Stable useCallback modal handler preserves React.memo equality for AuthModal
  const handleCloseAuthModal = useCallback(() => setIsAuthModalOpen(false), []);

  const loadHistory = useCallback(async () => {
    const requestId = ++loadRequestIdRef.current;
    if (user) {
      setFetching(true);
      setFetchError('');
      try {
        const data = await getUserHistory();
        if (requestId === loadRequestIdRef.current) {
          setHistory(Array.isArray(data) ? data : []);
        }
      } catch (err) {
        console.error('Failed to load history:', err);
        if (requestId === loadRequestIdRef.current) {
          setHistory([]);
          setFetchError('Unable to load your saved history right now. Please try again.');
        }
      } finally {
        if (requestId === loadRequestIdRef.current) {
          setFetching(false);
        }
      }
    } else {
      setHistory([]);
      setFetchError('');
      setFetching(false);
    }
  }, [user, getUserHistory]);

  useEffect(() => {
    loadHistory();
    return () => {
      loadRequestIdRef.current += 1;
    };
  }, [loadHistory]);

  const handleLogout = useCallback(async () => {
    try {
      await logout();
    } catch (err) {
      console.error('Failed to sign out:', err);
      alert('Failed to sign out. Please try again.');
    }
  }, [logout]);

  const hasValidFeatures = (features) =>
    Array.isArray(features) &&
    features.length > 0 &&
    features.every((f) => f && typeof f === 'object' && !Array.isArray(f));

  const handleReopen = useCallback((session) => {
    if (!session || !hasValidFeatures(session.features)) return;
    const resultData = {
      features: session.features,
      model: session.model || 'NVIDIA AI',
      isCached: true,
    };
    try {
      sessionStorage.setItem('priorityResults', JSON.stringify(resultData));
      router.push('/results');
    } catch {
      alert('Unable to open session in this browser session.');
    }
  }, [router]);

  const handleExportCSV = useCallback((session) => {
    if (!session || !hasValidFeatures(session.features)) return;
    const headers = ['Feature', 'RICE Score', 'Sprint', 'Reach', 'Impact', 'Confidence', 'Effort', 'Reasoning'];
    // Security: Sanitize all CSV fields to prevent CSV Formula Injection (CWE-1236)
    const rows = session.features.map((f) => [
      sanitizeCsvCell(f.name),
      sanitizeCsvCell(f.rice_score),
      sanitizeCsvCell(f.sprint),
      sanitizeCsvCell(f.reach),
      sanitizeCsvCell(f.impact),
      sanitizeCsvCell(f.confidence),
      sanitizeCsvCell(f.effort),
      sanitizeCsvCell(f.reasoning),
    ]);

    const csv = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const safeTitle = String(session.title || 'prioritization').toLowerCase().replace(/[^a-z0-9]/g, '_');
    const link = Object.assign(document.createElement('a'), {
      href: url,
      download: `${safeTitle}_results.csv`,
    });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  const handleDelete = useCallback(async (id) => {
    if (confirm('Are you sure you want to delete this prioritization from history?')) {
      try {
        await deleteHistoryItem(id);
        setHistory((prev) => prev.filter((item) => item.id !== id));
      } catch (err) {
        console.error('Failed to delete history item:', err);
        alert('Failed to delete this session. Please try again.');
      }
    }
  }, [deleteHistoryItem]);

  const totalSessions = history.length;
  // Bolt optimization: Memoize aggregate stats computation in a single pass to eliminate redundant .reduce traversals on non-history state changes
  const { totalFeaturesEvaluated, highestRiceScore } = useMemo(() => {
    let totalFeatures = 0;
    let maxScore = 0;
    for (let i = 0; i < history.length; i++) {
      const item = history[i];
      totalFeatures += item.featureCount || (Array.isArray(item.features) ? item.features.length : 0);
      const rice = Number(item.topRice);
      if (Number.isFinite(rice) && rice > maxScore) maxScore = rice;
    }
    return { totalFeaturesEvaluated: totalFeatures, highestRiceScore: maxScore };
  }, [history]);

  return (
    <div className={styles.page}>
      <div className="bg-pattern" />

      <AuthModal isOpen={isAuthModalOpen} onClose={handleCloseAuthModal} />

      {/* ── Navbar ── */}
      <nav className="navbar">
        <Link href="/" className={styles.logo}>
          <span className={styles.logoIcon}>◈</span>
          <span className={styles.logoText}>PriorityAI</span>
        </Link>
        <div className={styles.navRight}>
          <button
            onClick={() => router.push('/')}
            className="btn-ghost"
            style={{ fontSize: '13px', padding: '6px 14px' }}
            aria-label="Return to Dashboard home page"
            title="Return to Dashboard"
          >
            ← Dashboard
          </button>
          {user ? (
            <div className={styles.userBadge}>
              <span className={styles.userAvatar}>
                {(user.displayName?.[0] || user.email?.[0] || 'U').toUpperCase()}
              </span>
              <span>{user.displayName || user.email}</span>
              <button
                onClick={handleLogout}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', marginLeft: '4px' }}
                title="Sign out of account"
                aria-label="Sign out of account"
              >
                🚪
              </button>
            </div>
          ) : (
            <button onClick={() => setIsAuthModalOpen(true)} className="btn-primary" style={{ fontSize: '13px', padding: '6px 14px' }}>
              Sign In
            </button>
          )}
        </div>
      </nav>

      <main className="container">
        {/* Header */}
        <header className={styles.header}>
          <h1 className={styles.headerTitle}>My History</h1>
          <p className={styles.headerSub}>
            Saved RICE prioritizations and roadmaps for {user ? user.displayName || user.email : 'guest'}
          </p>
        </header>

        {loading || fetching ? (
          <div className="glass-card" style={{ padding: '40px', textAlign: 'center', color: 'var(--text-secondary)' }}>
            Loading your prioritization history...
          </div>
        ) : !user ? (
          /* Unauthenticated Banner */
          <div className={`${styles.authRequiredCard} glass-card-elevated`}>
            <div className={styles.authIcon}>🔒</div>
            <h2>Sign In Required</h2>
            <p className={styles.emptySub}>
              Sign in with Google or Email to save your prioritizations, view history, and export reports anytime.
            </p>
            {isDemoMode && (
              <p style={{ fontSize: '12px', color: '#047857', marginBottom: '16px', fontWeight: 600 }}>
                ⚡ Demo Mode active: Try instant mock login!
              </p>
            )}
            <button onClick={() => setIsAuthModalOpen(true)} className="btn-primary">
              Sign In / Sign Up →
            </button>
          </div>
        ) : fetchError ? (
          /* Fetch Error State */
          <div className={`${styles.emptyState} glass-card`} role="alert">
            <div className={styles.emptyIcon}>⚠️</div>
            <h3 className={styles.emptyTitle}>Could Not Load History</h3>
            <p className={styles.emptySub}>{fetchError}</p>
            <button onClick={() => loadHistory()} className="btn-primary">
              ↻ Retry
            </button>
          </div>
        ) : history.length === 0 ? (
          /* Empty History State */
          <div className={`${styles.emptyState} glass-card`}>
            <div className={styles.emptyIcon}>📋</div>
            <h3 className={styles.emptyTitle}>No History Found</h3>
            <p className={styles.emptySub}>
              You haven&apos;t saved any feature prioritization sessions yet. Run an analysis on the dashboard to save it.
            </p>
            <button onClick={() => router.push('/analyze')} className="btn-primary">
              + Prioritize Features Now
            </button>
          </div>
        ) : (
          /* History Content */
          <>
            {/* Stats Bar */}
            <div className={styles.statsBar}>
              <div className={`${styles.statCard} glass-card`}>
                <div className={styles.statVal}>{totalSessions}</div>
                <div className={styles.statLabel}>Saved Sessions</div>
              </div>
              <div className={`${styles.statCard} glass-card`}>
                <div className={styles.statVal}>{totalFeaturesEvaluated}</div>
                <div className={styles.statLabel}>Features Analyzed</div>
              </div>
              <div className={`${styles.statCard} glass-card`}>
                <div className={styles.statVal} style={{ color: 'var(--primary)' }}>{highestRiceScore}</div>
                <div className={styles.statLabel}>Highest RICE Score</div>
              </div>
            </div>

            {/* Session Cards */}
            <div className={styles.historyList}>
              {history.map((item) => (
                <HistoryCard
                  key={item.id}
                  item={item}
                  onDelete={handleDelete}
                  onExportCSV={handleExportCSV}
                  onReopen={handleReopen}
                />
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
