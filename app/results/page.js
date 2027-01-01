'use client';
import { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import AuthModal from '@/app/components/AuthModal';
import { groupBySprint, getScoreColor, sanitizeCsvCell, getSprintBadgeClass } from '@/lib/scoring';
import styles from './page.module.css';

// ─── Constants ────────────────────────────────────────────────────────────────
const TABS = ['Score Cards', 'Matrix Chart', 'Roadmap'];
const TAB_ICONS = ['🃏', '📊', '🗺️'];

/** Sprint lanes config — drives the Roadmap tab rendering */
const SPRINT_LANES = [
  { key: 'NOW',   icon: '⚡', label: 'NOW — This Sprint',  cssClass: 'laneNow'   },
  { key: 'NEXT',  icon: '🔜', label: 'NEXT — Next Sprint', cssClass: 'laneNext'  },
  { key: 'LATER', icon: '📋', label: 'LATER — Backlog',    cssClass: 'laneLater' },
];

/** RICE component definitions for the score card bars */
const RICE_BARS = [
  { label: 'Reach',      field: 'reach',      max: 10,  suffix: '',  inverse: false },
  { label: 'Impact',     field: 'impact',     max: 10,  suffix: '',  inverse: false },
  { label: 'Confidence', field: 'confidence', max: 100, suffix: '%', inverse: false },
  { label: 'Effort',     field: 'effort',     max: 10,  suffix: '',  inverse: true  },
];

/** Roadmap card mini stats definitions (Bolt optimization: avoids inline array allocations & uppercase string transforms on render) */
const ROADMAP_MINI_STATS = [
  { key: 'reach',  label: 'R' },
  { key: 'impact', label: 'I' },
  { key: 'effort', label: 'E' },
];

/** Module-level flag to avoid redundant Chart.js plugin registration on repeated tab toggles */
let isChartRegistered = false;

/** Amber-theme colors for chart bubbles — mirrors globals.css tokens */
const BUBBLE_COLORS = {
  NOW:   { bg: 'rgba(16,185,129,0.45)',  border: '#10b981' },
  NEXT:  { bg: 'rgba(245,158,11,0.45)', border: '#f59e0b' },
  LATER: { bg: 'rgba(120,113,108,0.35)', border: '#78716c' },
};

/** Stats bar config — colors stay in sync with the amber theme */
const buildStats = (data, groups) => {
  let topRice = 0;
  for (let i = 0; i < data.features.length; i++) {
    const score = Number(data.features[i]?.rice_score);
    if (Number.isFinite(score) && score > topRice) topRice = score;
  }
  return [
    { label: 'Total Features', val: data.features.length,           color: 'var(--text-primary)'  },
    { label: 'NOW',            val: groups.NOW.length,              color: '#047857'               },
    { label: 'NEXT',           val: groups.NEXT.length,             color: '#b45309'               },
    { label: 'LATER',          val: groups.LATER.length,            color: '#524941'               },
    { label: 'Top RICE',       val: topRice,                        color: 'var(--primary)'       },
    { label: 'AI Source',      val: data.isCached ? '⚡ Cached (0 Cost)' : (data.model || 'Multi-Provider AI'), color: data.isCached ? '#0369a1' : 'var(--accent)' },
  ];
};

// Bolt optimization: Memoized ScoreCard component prevents re-rendering feature cards on parent state changes (e.g. saveStatus, modal toggles)
const ScoreCard = memo(function ScoreCard({ feature, index }) {
  return (
    <div
      className={`${styles.scoreCard} glass-card animate-fade-in`}
      style={{ animationDelay: `${index * 0.08}s` }}
    >
      <div className={styles.cardTop}>
        <h3 className={styles.featureName}>{feature.name}</h3>
        {/* Bolt optimization: getSprintBadgeClass avoids string allocations & .toLowerCase() on render */}
        <span className={getSprintBadgeClass(feature.sprint)}>
          {feature.sprint ?? 'LATER'}
        </span>
      </div>

      <div className={styles.riceScore}>
        <span className="score-number">{feature.rice_score}</span>
        <span className={styles.riceLabel}>RICE</span>
      </div>

      {/* RICE component mini-bars */}
      <div className={styles.riceComponents}>
        {RICE_BARS.map((bar) => {
          const rawVal = Number(feature[bar.field]);
          const widthPct = Number.isFinite(rawVal) && bar.max > 0
            ? Math.max(0, Math.min(100, (rawVal / bar.max) * 100))
            : 0;
          return (
            <div key={bar.label} className={styles.component}>
              <div className={styles.componentHeader}>
                <span className={styles.componentLabel}>{bar.label}</span>
                <span className={styles.componentVal}>{feature[bar.field]}{bar.suffix}</span>
              </div>
              <div className={styles.componentBar}>
                <div
                  className={styles.componentFill}
                  style={{
                    width: `${widthPct}%`,
                    background: bar.inverse
                      ? (rawVal > 6 ? 'var(--danger)' : 'var(--secondary)')
                      : 'var(--gradient-primary)',
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {feature.reasoning && <p className={styles.reasoning}>&quot;{feature.reasoning}&quot;</p>}

      {Array.isArray(feature.risks) && feature.risks.length > 0 && (
        <div className={styles.risks}>
          {feature.risks.slice(0, 3).map((r, i) => (
            <span key={`${String(r)}_${i}`} className="tag-risk">⚠ {r}</span>
          ))}
        </div>
      )}
    </div>
  );
});

// Bolt optimization: Memoized RoadmapCard component prevents re-rendering swimlane cards on parent state changes
const RoadmapCard = memo(function RoadmapCard({ feature }) {
  return (
    <div className={`${styles.roadmapCard} glass-card`}>
      <div className={styles.roadmapTop}>
        <span className={styles.roadmapName}>{feature.name}</span>
        <span
          className={styles.roadmapScore}
          style={{ color: getScoreColor(feature.rice_score) }}
        >
          {feature.rice_score}
        </span>
      </div>

      {/* Mini R / I / E chips (Bolt optimization: uses pre-allocated mini stat config) */}
      <div className={styles.roadmapComponents}>
        {ROADMAP_MINI_STATS.map((s) => (
          <div key={s.key} className={styles.miniStat}>
            <span className={styles.miniLabel}>{s.label}</span>
            <span className={styles.miniVal}>{feature[s.key]}</span>
          </div>
        ))}
      </div>

      {feature.reasoning && <p className={styles.roadmapReason}>&quot;{feature.reasoning}&quot;</p>}

      {Array.isArray(feature.risks) && feature.risks.length > 0 && (
        <div className={styles.risks}>
          {feature.risks.slice(0, 2).map((r, i) => (
            <span key={`${String(r)}_${i}`} className="tag-risk">⚠ {r}</span>
          ))}
        </div>
      )}
    </div>
  );
});

// ─── Component ────────────────────────────────────────────────────────────────
export default function Results() {
  const router = useRouter();
  const { user, loading: authLoading, saveSessionToHistory } = useAuth();

  const [data, setData]           = useState(null);
  const [activeTab, setActiveTab] = useState(0);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [pendingSave, setPendingSave] = useState(false);
  const [saveStatus, setSaveStatus] = useState('idle'); // 'idle' | 'saving' | 'saved' | 'error'
  const [csvExported, setCsvExported] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [chartError, setChartError] = useState('');
  const chartRef                  = useRef(null);
  const chartInstance             = useRef(null);
  const tabRefs                   = useRef([]);
  const csvTimerRef               = useRef(null);
  const copyTimerRef              = useRef(null);
  const isSavingRef               = useRef(false);

  useEffect(() => {
    return () => {
      if (csvTimerRef.current) clearTimeout(csvTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Bolt optimization: Memoized tab navigation keyboard handler preserves function reference stability across re-renders
  const handleTabKeyDown = useCallback((e, index) => {
    let newIndex = index;
    if (e.key === 'ArrowRight') {
      newIndex = (index + 1) % TABS.length;
    } else if (e.key === 'ArrowLeft') {
      newIndex = (index - 1 + TABS.length) % TABS.length;
    } else if (e.key === 'Home') {
      newIndex = 0;
    } else if (e.key === 'End') {
      newIndex = TABS.length - 1;
    } else {
      return;
    }
    e.preventDefault();
    setActiveTab(newIndex);
    tabRefs.current[newIndex]?.focus();
  }, []);


  // ─── Load results from sessionStorage on mount (ensures SSR hydration safety) ───
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('priorityResults');
      if (!raw) {
        router.push('/');
        return;
      }
      const parsed = JSON.parse(raw);
      // Security: Validate schema structure to prevent component crashes/state tampering from malformed web storage
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !Array.isArray(parsed.features) ||
        parsed.features.length === 0 ||
        !parsed.features.every((f) => f && typeof f === 'object' && !Array.isArray(f))
      ) {
        throw new Error('Invalid session data structure');
      }
      setData(parsed);
    } catch {
      // Corrupt or inaccessible sessionStorage data — send user back to start
      try {
        sessionStorage.removeItem('priorityResults');
      } catch {
        // Ignore storage errors
      }
      router.push('/');
    }
  }, [router]);

  // ─── Draw Chart.js bubble chart when Matrix tab is active ─────────────────
  useEffect(() => {
    if (activeTab !== 1 || !data || !chartRef.current) return;
    let cancelled = false;
    setChartError('');

    async function drawChart() {
      const { Chart, registerables } = await import('chart.js');
      if (cancelled || !chartRef.current) return;

      if (!isChartRegistered) {
        Chart.register(...registerables);
        isChartRegistered = true;
      }

      // Destroy previous instance to avoid canvas reuse errors
      if (chartInstance.current) {
        chartInstance.current.destroy();
        chartInstance.current = null;
      }

      const datasets = data.features.map((f) => {
        const sprintKey    = typeof f.sprint === 'string' ? f.sprint.trim().toUpperCase() : 'LATER';
        const colors       = BUBBLE_COLORS[sprintKey] ?? BUBBLE_COLORS.LATER;
        const score        = Number(f.rice_score);
        const effortVal    = Number(f.effort);
        const impactVal    = Number(f.impact);
        // ponytail: bubble radius is a linear approximation of RICE score; not log-scaled
        const bubbleRadius = Number.isFinite(score) ? Math.max(8, Math.min(30, score / 40)) : 8;

        return {
          label:           f.name || 'Untitled Feature',
          // Bolt optimization: attach feature reference on data point for O(1) tooltip lookup
          data:            [{
            x: Number.isFinite(effortVal) ? effortVal : 0,
            y: Number.isFinite(impactVal) ? impactVal : 0,
            r: bubbleRadius,
            feature: f,
          }],
          backgroundColor: colors.bg,
          borderColor:     colors.border,
          borderWidth:     2,
        };
      });

      const AXIS_COLOR  = '#524941'; // matches --text-secondary in vintage light theme
      const GRID_COLOR  = 'rgba(26, 22, 19, 0.08)';

      chartInstance.current = new Chart(chartRef.current, {
        type: 'bubble',
        data: { datasets },
        options: {
          responsive:          true,
          maintainAspectRatio: false,
          scales: {
            x: {
              min: 0, max: 11,
              title: { display: true, text: 'Effort (person-months)', color: AXIS_COLOR },
              grid:  { color: GRID_COLOR },
              ticks: { color: AXIS_COLOR },
            },
            y: {
              min: 0, max: 11,
              title: { display: true, text: 'Impact (1–10)', color: AXIS_COLOR },
              grid:  { color: GRID_COLOR },
              ticks: { color: AXIS_COLOR },
            },
          },
          plugins: {
            legend: {
              position: 'right',
              labels: { color: AXIS_COLOR, padding: 16, boxWidth: 12 },
            },
            tooltip: {
              callbacks: {
                label: (ctx) => {
                  // Bolt optimization: O(1) direct property access instead of O(N) Array.prototype.find search on hover
                  const f = ctx.raw?.feature;
                  return f
                    ? [f.name, `RICE: ${f.rice_score}`, `Sprint: ${f.sprint}`]
                    : [];
                },
              },
            },
          },
        },
      });
    }

    drawChart().catch((err) => {
      if (!cancelled) {
        console.error('Failed to render matrix chart:', err);
        setChartError('Unable to render the chart right now.');
      }
    });

    // Cleanup: cancel pending import and destroy chart when tab changes or component unmounts
    return () => {
      cancelled = true;
      if (chartInstance.current) {
        chartInstance.current.destroy();
        chartInstance.current = null;
      }
    };
  }, [activeTab, data]);

  // ─── CSV export & Copy Summary ───────────────────────────────────────────
  const exportCSV = useCallback(() => {
    if (!data) return;

    const headers = ['Feature', 'RICE Score', 'Sprint', 'Reach', 'Impact', 'Confidence', 'Effort', 'Reasoning'];
    // Security: Sanitize all CSV fields to prevent CSV Formula Injection (CWE-1236)
    const rows    = data.features
      .filter((f) => f && typeof f === 'object')
      .map((f) => [
        sanitizeCsvCell(f.name),
        sanitizeCsvCell(f.rice_score),
        sanitizeCsvCell(f.sprint),
        sanitizeCsvCell(f.reach),
        sanitizeCsvCell(f.impact),
        sanitizeCsvCell(f.confidence),
        sanitizeCsvCell(f.effort),
        sanitizeCsvCell(f.reasoning),
      ]);

    const csv  = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const url  = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: 'priority-ai-results.csv' });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    setCsvExported(true);
    if (csvTimerRef.current) clearTimeout(csvTimerRef.current);
    csvTimerRef.current = setTimeout(() => {
      csvTimerRef.current = null;
      setCsvExported(false);
    }, 2000);
  }, [data]);

  const copySummary = useCallback(async () => {
    if (!data?.features || !navigator.clipboard?.writeText) return;
    const listText = data.features
      .filter((f) => f && typeof f === 'object')
      .map((f, i) => `${i + 1}. ${f.name} — RICE: ${f.rice_score} [${f.sprint || 'LATER'}]`)
      .join('\n');
    const fullText = `📊 PriorityAI RICE Scorecard Summary:\n\n${listText}`;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopiedSummary(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedSummary(false);
      }, 2000);
    } catch {
      // Clipboard write may fail if permission is denied or page is unfocused
    }
  }, [data]);

  // Bolt optimization: Stable useCallback modal handlers preserve React.memo equality for AuthModal
  const handleCloseAuthModal = useCallback(() => setIsAuthModalOpen(false), []);
  const handleAuthSuccess = useCallback(() => setPendingSave(true), []);

  // ─── Save session to history ─────────────────────────────────────────────
  const handleSaveToHistory = useCallback(async () => {
    if (authLoading || isSavingRef.current) return;
    if (!user) {
      setIsAuthModalOpen(true);
      return;
    }
    isSavingRef.current = true;
    setSaveStatus('saving');
    try {
      await saveSessionToHistory(data);
      setSaveStatus('saved');
    } catch (err) {
      console.error('Failed to save session:', err);
      setSaveStatus('error');
    } finally {
      isSavingRef.current = false;
    }
  }, [authLoading, user, data, saveSessionToHistory]);

  // Trigger pending save once AuthContext propagates the newly signed-in user
  useEffect(() => {
    if (pendingSave && user && data) {
      setPendingSave(false);
      handleSaveToHistory();
    }
  }, [pendingSave, user, data, handleSaveToHistory]);

  // ─── Derived data (Bolt optimization: memoized to prevent recalculation on tab switches / re-renders) ───
  const groups = useMemo(() => (data ? groupBySprint(data.features) : { NOW: [], NEXT: [], LATER: [] }), [data]);
  const stats  = useMemo(() => (data ? buildStats(data, groups) : []), [data, groups]);

  // ─── Loading fallback (before sessionStorage resolves) ──────────────────
  if (!data) {
    return (
      <div className={styles.loading}>
        <div className="bg-pattern" />
        <div className={styles.loadingText}>Loading results...</div>
      </div>
    );
  }

  // ─── Render ──────────────────────────────────────────────────────────────
  return (
    <div className={styles.page}>
      <div className="bg-pattern" />

      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={handleCloseAuthModal}
        onSuccess={handleAuthSuccess}
      />

      {/* ── Navbar ── */}
      <nav className="navbar">
        <Link href="/" className={styles.logo}>
          <span className={styles.logoIcon}>◈</span>
          <span className={styles.logoText}>PriorityAI</span>
        </Link>
        <div className={styles.breadcrumb}>
          <Link href="/" className={styles.breadcrumbLink}>Home</Link>
          <span className={styles.breadcrumbSep}>/</span>
          <Link href="/analyze" className={styles.breadcrumbLink}>Workspace</Link>
          <span className={styles.breadcrumbSep}>/</span>
          <Link href="/history" className={styles.breadcrumbLink}>My History</Link>
          <span className={styles.breadcrumbSep}>/</span>
          <span className={styles.breadcrumbCurrent}>
            Results · {data.features.length} features analyzed
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <button
            onClick={handleSaveToHistory}
            className="btn-primary"
            style={{ padding: '6px 14px', fontSize: '13px' }}
            disabled={saveStatus === 'saving' || saveStatus === 'saved'}
            aria-label={
              saveStatus === 'saving'
                ? 'Saving session to history'
                : saveStatus === 'saved'
                ? 'Session saved to history'
                : saveStatus === 'error'
                ? 'Failed to save session. Retry saving to history'
                : 'Save prioritization session to history'
            }
            title={
              saveStatus === 'saved'
                ? 'Session saved to history'
                : saveStatus === 'error'
                ? 'Failed to save session — click to retry'
                : 'Save prioritization session to history'
            }
          >
            {saveStatus === 'saving'
              ? 'Saving...'
              : saveStatus === 'saved'
              ? '✓ Saved'
              : saveStatus === 'error'
              ? '⚠ Retry Save'
              : '💾 Save History'}
          </button>
          <button
            onClick={copySummary}
            className="btn-ghost"
            style={{ padding: '6px 14px', fontSize: '13px' }}
            aria-label={copiedSummary ? 'Copied summary to clipboard' : 'Copy summary to clipboard'}
            title="Copy prioritization summary to clipboard"
          >
            <span role="status" aria-live="polite">
              {copiedSummary ? '✓ Copied!' : '📋 Copy'}
            </span>
          </button>
          <button
            onClick={exportCSV}
            className="btn-ghost"
            style={{ padding: '6px 14px', fontSize: '13px' }}
            aria-label={csvExported ? 'Exported results as CSV file' : 'Export results as CSV file'}
            title="Export results as CSV file"
          >
            <span role="status" aria-live="polite">
              {csvExported ? '✓ Exported!' : '⬇ CSV'}
            </span>
          </button>
        </div>
      </nav>

      {/* ── Stats bar ── */}
      <div className={styles.statsBar}>
        <div className="container">
          <div className={styles.statsRow}>
            {stats.map((s) => (
              <div key={s.label} className={styles.statItem}>
                <div className={styles.statVal} style={{ color: s.color }}>{s.val}</div>
                <div className={styles.statLabel}>{s.label}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── Tab bar ── */}
      <div className={styles.tabBar}>
        <div className="container">
          <div className={styles.tabs} role="tablist" aria-label="Analysis views">
            {TABS.map((label, i) => (
              <button
                key={label}
                ref={(el) => {
                  tabRefs.current[i] = el;
                }}
                id={`tab-${i}`}
                role="tab"
                tabIndex={activeTab === i ? 0 : -1}
                aria-selected={activeTab === i}
                aria-controls={`tabpanel-${i}`}
                onClick={() => setActiveTab(i)}
                onKeyDown={(e) => handleTabKeyDown(e, i)}
                className={`${styles.tab} ${activeTab === i ? styles.tabActive : ''}`}
              >
                {TAB_ICONS[i]} {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* ── Tab content ── */}
      <main className={styles.main}>
        <div className="container">

          {/* Tab 0 — Score Cards */}
          {activeTab === 0 && (
            <div id="tabpanel-0" role="tabpanel" aria-labelledby="tab-0" className={styles.cardsGrid}>
              {/* Bolt optimization: f.id || name_index key prevents React reconciliation key collisions when features have duplicate names */}
              {data.features.map((f, i) => (
                <ScoreCard key={f.id || `${f.name}_${i}`} feature={f} index={i} />
              ))}
            </div>
          )}

          {/* Tab 1 — Matrix Chart */}
          {activeTab === 1 && (
            <div id="tabpanel-1" role="tabpanel" aria-labelledby="tab-1" className={`${styles.chartSection} glass-card`}>
              <div className={styles.chartHeader}>
                <h2>Effort vs Impact Matrix</h2>
                <p className={styles.chartSubtitle}>Bubble size = RICE score magnitude</p>
              </div>
              <div className={styles.quadrantLabels}>
                <span className={`${styles.ql} ${styles.qlTL}`}>⚡ Quick Wins</span>
                <span className={`${styles.ql} ${styles.qlTR}`}>🚀 Big Bets</span>
                <span className={`${styles.ql} ${styles.qlBL}`}>🔧 Fill-ins</span>
                <span className={`${styles.ql} ${styles.qlBR}`}>💸 Money Pit</span>
              </div>
              <div className={styles.chartContainer}>
                {chartError && (
                  <div role="alert" style={{ padding: '40px', textAlign: 'center', color: 'var(--danger)' }}>
                    {chartError}
                  </div>
                )}
                <canvas ref={chartRef} style={{ display: chartError ? 'none' : 'block' }} />
              </div>
            </div>
          )}

          {/* Tab 2 — Roadmap */}
          {activeTab === 2 && (
            <div id="tabpanel-2" role="tabpanel" aria-labelledby="tab-2" className={styles.roadmap}>
              {SPRINT_LANES.map(({ key, icon, label, cssClass }) => (
                <div key={key} className={styles.swimLane}>
                  <div className={`${styles.laneHeader} ${styles[cssClass]}`}>
                    <span>{icon}</span>
                    <span>{label}</span>
                    <span className={styles.laneCount}>{groups[key].length}</span>
                  </div>

                  <div className={styles.laneCards}>
                    {groups[key].length === 0 ? (
                      <div className={styles.emptyLane}>No features in this sprint</div>
                    ) : (
                      /* Bolt optimization: f.id || name_index key prevents React reconciliation key collisions when features have duplicate names */
                      groups[key].map((f, i) => (
                        <RoadmapCard key={f.id || `${f.name}_${i}`} feature={f} />
                      ))
                    )}
                  </div>
                </div>
              ))}

              <div className={styles.roadmapActions}>
                <button
                  onClick={exportCSV}
                  className="btn-primary"
                  aria-label="Export roadmap results as CSV file"
                  title="Export roadmap results as CSV file"
                >
                  ⬇ Export CSV
                </button>
                <button
                  onClick={() => router.push('/analyze')}
                  className="btn-ghost"
                  aria-label="Start a new feature analysis"
                  title="Start a new feature analysis"
                >
                  ← New Analysis
                </button>
              </div>
            </div>
          )}

        </div>
      </main>
    </div>
  );
}
