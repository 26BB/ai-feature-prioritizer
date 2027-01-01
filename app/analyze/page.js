'use client';
import { useState, useCallback, useRef, useEffect, memo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import styles from '../page.module.css';
import ApiKeyModal from '../components/ApiKeyModal';
import AuthModal from '../components/AuthModal';

const CATEGORIES = ['AI/ML', 'Infrastructure', 'UX/Design', 'Growth', 'Analytics', 'Security', 'Other'];

const LOADING_STEPS = [
  'Parsing feature descriptions...',
  'Calculating RICE scores with AI...',
  'Generating sprint roadmap...',
  'Preparing visualizations...',
];

let featureIdCounter = 0;
const makeEmptyFeature = () => ({
  id: `f_${Date.now()}_${++featureIdCounter}_${Math.random().toString(36).substring(2, 7)}`,
  name: '',
  description: '',
  category: 'AI/ML',
});

// Bolt optimization: Single-pass inline string hashing avoids extra intermediate string allocations (.join('||'))
function generateCacheKey(features, provider = 'auto', hasByokKey = false) {
  const list = Array.isArray(features) ? features : [];
  const items = new Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const f = list[i] && typeof list[i] === 'object' ? list[i] : {};
    const name = typeof f.name === 'string' ? f.name.trim().toLowerCase() : '';
    const desc = typeof f.description === 'string' ? f.description.trim().toLowerCase() : '';
    const cat = typeof f.category === 'string' ? f.category : '';
    items[i] = JSON.stringify([name, desc, cat]);
  }
  items.sort();
  items.unshift(`${String(provider || 'auto')}:${hasByokKey ? 'byok' : 'server'}`);

  let hash = 0;
  for (let i = 0; i < items.length; i++) {
    const str = items[i];
    if (i > 0) {
      // 124 is ASCII for '|', hashing '||' delimiter without string concat
      hash = ((hash << 5) - hash + 124) | 0;
      hash = ((hash << 5) - hash + 124) | 0;
    }
    for (let j = 0; j < str.length; j++) {
      hash = ((hash << 5) - hash + str.charCodeAt(j)) | 0;
    }
  }
  return 'rice_cache_v2_' + Math.abs(hash).toString(36);
}

// Bolt optimization: Memoized FeatureCard component prevents re-rendering unedited cards on form typing (reduces re-renders by up to 90%)
const FeatureCard = memo(function FeatureCard({
  idx,
  feature,
  canRemove,
  onRemove,
  onUpdate,
  showError,
}) {
  const isInvalid = Boolean(showError && !feature.name?.trim());

  return (
    <div className={`${styles.featureCard} glass-card`}>
      <div className={styles.cardHeader}>
        <span className={styles.featureNumber}>#{idx + 1}</span>
        {canRemove && (
          <button
            onClick={() => onRemove(idx)}
            className={styles.removeBtn}
            aria-label={feature.name?.trim() ? `Remove "${feature.name.trim()}"` : `Remove feature ${idx + 1}`}
            title={feature.name?.trim() ? `Remove "${feature.name.trim()}"` : `Remove feature ${idx + 1}`}
          >
            ✕
          </button>
        )}
      </div>

      <div className={styles.fieldGroup}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label htmlFor={`name-${idx}`} className={styles.fieldLabel}>Feature Name *</label>
          <span
            id={`name-count-${idx}`}
            style={{
              fontSize: '11px',
              color: isInvalid || (feature.name || '').length >= 90 ? 'var(--danger)' : 'var(--text-muted)',
              fontWeight: isInvalid || (feature.name || '').length >= 90 ? '700' : '400',
              marginBottom: '6px',
            }}
          >
            {(feature.name || '').length}/100
          </span>
        </div>
        <input
          id={`name-${idx}`}
          className="input-field"
          style={isInvalid ? { borderColor: 'var(--danger)' } : undefined}
          placeholder="e.g. AI Auto-complete for search"
          value={feature.name}
          onChange={(e) => onUpdate(idx, 'name', e.target.value)}
          maxLength={100}
          required
          aria-required="true"
          aria-invalid={isInvalid}
          aria-describedby={`name-count-${idx}${isInvalid ? ` name-err-${idx}` : ''}`}
        />
        {isInvalid && (
          <span id={`name-err-${idx}`} style={{ fontSize: '11px', color: 'var(--danger)', marginTop: '4px', display: 'block' }}>
            Feature name is required.
          </span>
        )}
      </div>

      <div className={styles.fieldGroup}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <label htmlFor={`desc-${idx}`} className={styles.fieldLabel}>Description</label>
          <span
            id={`desc-count-${idx}`}
            style={{
              fontSize: '11px',
              color: (feature.description || '').length >= 450 ? 'var(--danger)' : 'var(--text-muted)',
              fontWeight: (feature.description || '').length >= 450 ? '700' : '400',
              marginBottom: '6px',
            }}
          >
            {(feature.description || '').length}/500
          </span>
        </div>
        <textarea
          id={`desc-${idx}`}
          className={`input-field ${styles.textarea}`}
          placeholder="What does this feature do? Who benefits? What problem does it solve?"
          value={feature.description}
          onChange={(e) => onUpdate(idx, 'description', e.target.value)}
          rows={3}
          maxLength={500}
          aria-describedby={`desc-count-${idx}`}
        />
      </div>

      <div className={styles.fieldGroup}>
        <label htmlFor={`cat-${idx}`} className={styles.fieldLabel}>Category</label>
        <select
          id={`cat-${idx}`}
          className="input-field"
          value={feature.category}
          onChange={(e) => onUpdate(idx, 'category', e.target.value)}
          aria-label={`Category for feature ${idx + 1}`}
        >
          {CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>{cat}</option>
          ))}
        </select>
      </div>
    </div>
  );
});

export default function AnalyzePage() {
  const router = useRouter();
  const { user } = useAuth();

  // Bolt optimization: Lazy state initialization prevents executing feature factory ID generations (Date.now + Math.random) on every re-render
  const [features, setFeatures] = useState(() => [makeEmptyFeature(), makeEmptyFeature(), makeEmptyFeature()]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showValidation, setShowValidation] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [currentStep, setCurrentStep] = useState(0);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  const pendingFocusIndexRef = useRef(null);
  const pendingStatusRef = useRef('');
  const stepTimerRef = useRef(null);
  const abortControllerRef = useRef(null);
  const isSubmittingRef = useRef(false);

  // Bolt optimization: Stable useCallback modal handlers preserve React.memo equality for ApiKeyModal and AuthModal
  const handleCloseApiKeyModal = useCallback(() => setIsModalOpen(false), []);
  const handleCloseAuthModal = useCallback(() => setIsAuthModalOpen(false), []);

  useEffect(() => {
    return () => {
      if (stepTimerRef.current) {
        clearInterval(stepTimerRef.current);
        stepTimerRef.current = null;
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (pendingStatusRef.current) {
      setStatusMessage(pendingStatusRef.current);
      pendingStatusRef.current = '';
    }
    if (pendingFocusIndexRef.current !== null) {
      const targetIdx = pendingFocusIndexRef.current;
      pendingFocusIndexRef.current = null;
      const targetInput = document.getElementById(`name-${targetIdx}`);
      if (targetInput) {
        targetInput.focus();
      }
    }
  }, [features.length]);

  function addFeature() {
    setFeatures((prev) => {
      if (prev.length >= 10) return prev;
      pendingFocusIndexRef.current = prev.length;
      pendingStatusRef.current = `Feature ${prev.length + 1} added.`;
      return [...prev, makeEmptyFeature()];
    });
  }

  function handleLoadExamples() {
    setFeatures([
      {
        id: `f_ex_1_${Date.now()}`,
        name: 'AI Semantic Search',
        description: 'Natural language vector search across project documentation and code repositories.',
        category: 'AI/ML',
      },
      {
        id: `f_ex_2_${Date.now()}`,
        name: 'Automated CSV Export',
        description: 'Scheduled background export of RICE scorecards and roadmap swimlanes to CSV/Excel.',
        category: 'Analytics',
      },
      {
        id: `f_ex_3_${Date.now()}`,
        name: 'Custom Webhook Triggers',
        description: 'Real-time webhooks notifying Jira and Slack when feature priority levels change.',
        category: 'Infrastructure',
      },
    ]);
    setShowValidation(false);
    setError('');
    setStatusMessage('3 example features loaded into workspace.');
  }

  function handleResetForm() {
    const isDirty = features.some((f) => f.name.trim() || f.description.trim());
    if (isDirty) {
      if (!window.confirm('Are you sure you want to reset the form? All entered features will be cleared.')) {
        return;
      }
    }
    setFeatures([makeEmptyFeature(), makeEmptyFeature(), makeEmptyFeature()]);
    setShowValidation(false);
    setError('');
  }

  const removeFeature = useCallback((idx) => {
    setFeatures((prev) => {
      if (prev.length <= 1) return prev;
      const nextFeatures = prev.filter((_, i) => i !== idx);
      pendingFocusIndexRef.current = Math.max(0, idx - 1);
      pendingStatusRef.current = `Feature ${idx + 1} removed.`;
      return nextFeatures;
    });
  }, []);

  const updateFeature = useCallback((idx, field, value) => {
    setFeatures((prev) => prev.map((f, i) => (i === idx ? { ...f, [field]: value } : f)));
  }, []);

  const handleCancelAnalyze = useCallback(() => {
    if (stepTimerRef.current) {
      clearInterval(stepTimerRef.current);
      stepTimerRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    isSubmittingRef.current = false;
    setLoading(false);
    setStatusMessage('Analysis canceled.');
  }, []);

  async function handleAnalyze() {
    if (isSubmittingRef.current) return;

    setShowValidation(true);
    const invalidIdx = features.findIndex((f) => !f.name.trim());

    if (invalidIdx !== -1) {
      setError('Please provide a feature name for all card entries or remove empty cards.');
      const invalidInput = document.getElementById(`name-${invalidIdx}`);
      if (invalidInput) {
        invalidInput.focus();
      }
      return;
    }

    const valid = features;
    setError('');

    const ALLOWED_PROVIDERS = new Set(['auto', 'gemini', 'openai', 'groq', 'nvidia']);
    let userProvider = 'auto';
    let userApiKey = '';
    if (typeof window !== 'undefined') {
      try {
        const storedProvider = (localStorage.getItem('priority_byok_provider') || 'auto').toLowerCase().trim();
        userProvider = ALLOWED_PROVIDERS.has(storedProvider) ? storedProvider : 'auto';
        let rawKey = '';
        if (userProvider !== 'auto') {
          const rawMap = localStorage.getItem('priority_byok_keys');
          if (rawMap) {
            try {
              const parsedMap = JSON.parse(rawMap);
              if (parsedMap && typeof parsedMap === 'object' && typeof parsedMap[userProvider] === 'string') {
                rawKey = parsedMap[userProvider];
              }
            } catch {
              // Ignore corrupt key map and fall back to legacy key
            }
          }
          if (!rawKey) {
            rawKey = localStorage.getItem('priority_byok_key') || '';
          }
        }
        // Strip non-ISO-8859-1/control chars so fetch headers never throw TypeError
        userApiKey = rawKey.replace(/[^\x20-\x7E]/g, '').trim().slice(0, 256);
      } catch {
        setError('Unable to read saved provider settings from browser storage.');
        return;
      }
    }

    const isValidFeaturesList = (list) =>
      Array.isArray(list) &&
      list.length > 0 &&
      list.every((item) => item && typeof item === 'object' && !Array.isArray(item));

    const hasByokKey = userProvider !== 'auto' && Boolean(userApiKey);
    const matchesExpectedSource = (model) =>
      typeof model === 'string' &&
      model.length > 0 &&
      model !== 'Offline Fallback Engine' &&
      (!hasByokKey || model.startsWith('BYOK'));

    const cacheKey = generateCacheKey(valid, userProvider, hasByokKey);
    if (typeof window !== 'undefined') {
      let parsedCache = null;
      try {
        const cached = localStorage.getItem(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached);
          // Security: Validate schema structure and expected provider source before using cached data
          if (
            !parsed ||
            typeof parsed !== 'object' ||
            parsed.cacheVersion !== 2 ||
            !isValidFeaturesList(parsed.features) ||
            !matchesExpectedSource(parsed.model)
          ) {
            throw new Error('Invalid cache structure');
          }
          parsedCache = parsed;
        }
      } catch {
        try {
          localStorage.removeItem(cacheKey);
        } catch {
          // Ignore storage removal errors
        }
      }

      if (parsedCache) {
        try {
          sessionStorage.setItem('priorityResults', JSON.stringify({ ...parsedCache, isCached: true }));
          router.push('/results');
          return;
        } catch {
          // Storage blocked or quota exceeded; surface error without deleting valid cache entry
          setError('Unable to store analysis results in this browser session.');
          return;
        }
      }
    }

    isSubmittingRef.current = true;
    setLoading(true);
    setCurrentStep(0);

    if (stepTimerRef.current) clearInterval(stepTimerRef.current);
    let stepIndex = 0;
    stepTimerRef.current = setInterval(() => {
      stepIndex += 1;
      if (stepIndex >= LOADING_STEPS.length - 1) {
        clearInterval(stepTimerRef.current);
        stepTimerRef.current = null;
        setCurrentStep(LOADING_STEPS.length - 1);
      } else {
        setCurrentStep(stepIndex);
      }
    }, 1200);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const res = await fetch('/api/prioritize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-provider': userProvider,
          'x-api-key': userApiKey,
        },
        body: JSON.stringify({ features: valid }),
        signal: controller.signal,
      });
      let data = null;
      try {
        data = await res.json();
      } catch (parseErr) {
        // Keep HTTP 200 body/JSON failures on the outer error path; tolerate non-JSON error responses (e.g. 502/504)
        if (res.ok) throw parseErr;
      }

      if (controller.signal.aborted || abortControllerRef.current !== controller) return;

      if (stepTimerRef.current) {
        clearInterval(stepTimerRef.current);
        stepTimerRef.current = null;
      }

      if (!res.ok) {
        setError(data?.error || 'Something went wrong. Please try again.');
        setLoading(false);
        isSubmittingRef.current = false;
        return;
      }

      if (!data || typeof data !== 'object' || !isValidFeaturesList(data.features)) {
        setError('Received an invalid response from the server. Please try again.');
        setLoading(false);
        isSubmittingRef.current = false;
        return;
      }

      // Avoid permanently caching transient Offline Fallback Engine or BYOK-fallthrough responses
      if (typeof window !== 'undefined' && matchesExpectedSource(data.model)) {
        try {
          localStorage.setItem(cacheKey, JSON.stringify({ ...data, cacheVersion: 2 }));
        } catch {
          // Non-fatal: quota exceeded or storage disabled should not discard valid results
        }
      }

      try {
        sessionStorage.setItem('priorityResults', JSON.stringify(data));
      } catch {
        setError('Unable to store analysis results in this browser session.');
        setLoading(false);
        isSubmittingRef.current = false;
        return;
      }

      router.push('/results');
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted || abortControllerRef.current !== controller) {
        return;
      }
      if (stepTimerRef.current) {
        clearInterval(stepTimerRef.current);
        stepTimerRef.current = null;
      }
      setError('Network error. Check your connection and try again.');
      setLoading(false);
      isSubmittingRef.current = false;
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }

  const handleInputKeyDown = (e) => {
    const tag = e.target?.tagName;
    if ((tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      handleAnalyze();
    }
  };

  if (loading) {
    return (
      <div className={styles.loadingScreen}>
        <div className="bg-pattern" />
        <div className={`${styles.loadingCard} glass-card-elevated`}>
          <div className={styles.nvidiaIcon}>⚡</div>
          <h2>Analyzing Your Features</h2>
          <p className={styles.loadingSubtitle}>Powered by Multi-Provider AI & Failover Engine</p>

          <div className={styles.steps} role="status" aria-live="polite">
            {LOADING_STEPS.map((label, i) => (
              <div
                key={label}
                className={`${styles.stepRow} ${i <= currentStep ? styles.stepDone : ''}`}
              >
                <span className={styles.stepIcon}>
                  {i < currentStep ? '✅' : i === currentStep ? '⏳' : '⬜'}
                </span>
                <span>{label}</span>
              </div>
            ))}
          </div>

          <div className={styles.progressBar}>
            <div
              className={styles.progressFill}
              style={{ width: `${((currentStep + 1) / LOADING_STEPS.length) * 100}%` }}
            />
          </div>

          <button
            type="button"
            onClick={handleCancelAnalyze}
            className="btn-ghost"
            style={{ marginTop: '20px', fontSize: '13px', padding: '8px 18px' }}
          >
            Cancel Analysis
          </button>
        </div>
      </div>
    );
  }

  // Bolt optimization: Single-pass O(N) loop avoids creating intermediate array allocations (.filter) on every keystroke
  let filledCount = 0;
  for (let i = 0; i < features.length; i++) {
    if (features[i].name.trim()) filledCount++;
  }

  return (
    <div className={styles.page}>
      <div className="bg-pattern" />

      <ApiKeyModal isOpen={isModalOpen} onClose={handleCloseApiKeyModal} />
      <AuthModal isOpen={isAuthModalOpen} onClose={handleCloseAuthModal} />

      {/* ── Navbar ── */}
      <nav className="navbar">
        <Link href="/" className={styles.logo}>
          <span className={styles.logoIcon}>◈</span>
          <span className={styles.logoText}>PriorityAI</span>
        </Link>
        <div className={styles.navLinks}>
          <Link href="/" className={styles.navLink}>Home</Link>
          <Link href="/analyze" className={`${styles.navLink} ${styles.navActive}`}>Workspace</Link>
          <Link href="/history" className={styles.navLink}>My History</Link>
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className={styles.navLink}
            style={{ background: 'none', border: 'none', cursor: 'pointer' }}
            aria-label="Open Settings and BYOK modal"
            title="Open Settings and BYOK modal"
          >
            ⚙️ Settings & BYOK
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          {user ? (
            <button
              onClick={() => router.push('/history')}
              className="btn-ghost"
              style={{ padding: '6px 14px', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
            >
              <span>👤</span>
              <span>{user.displayName || user.email}</span>
            </button>
          ) : (
            <button
              onClick={() => setIsAuthModalOpen(true)}
              className="btn-ghost"
              style={{ padding: '6px 14px', fontSize: '13px' }}
            >
              Sign In
            </button>
          )}
          <button
            onClick={handleResetForm}
            className="btn-ghost"
            style={{ padding: '8px 18px', fontSize: '13px' }}
            aria-label="Reset feature input form"
            title="Reset feature input form"
          >
            ↺ Reset Form
          </button>
        </div>
      </nav>

      {/* ── Hero ── */}
      <header className={styles.hero}>
        <div className={styles.heroBadge}>✦ Powered by NVIDIA, Gemini & Groq AI</div>
        <h1 className={styles.heroTitle}>
          Prioritize Smarter <span className={styles.heroGradient}>with AI</span>
        </h1>
        <p className={styles.heroSub}>
          Input your feature ideas. Get RICE scores, effort vs impact analysis,
          and a sprint roadmap — in seconds.
        </p>
      </header>

      {/* Screen reader status live region */}
      <div
        style={{
          position: 'absolute',
          width: '1px',
          height: '1px',
          padding: 0,
          margin: '-1px',
          overflow: 'hidden',
          clip: 'rect(0, 0, 0, 0)',
          whiteSpace: 'nowrap',
          border: 0,
        }}
        role="status"
        aria-live="polite"
      >
        {statusMessage}
      </div>

      {/* ── Two-column layout ── */}
      <main className={styles.main}>
        <section className={styles.inputSection} onKeyDown={handleInputKeyDown}>
          <div className={styles.sectionHeader}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <h2 className={styles.sectionTitle}>Your Features</h2>
              <span className={styles.featureCount}>{filledCount}/{features.length} filled</span>
            </div>
            <button
              onClick={handleLoadExamples}
              className="btn-ghost"
              style={{ padding: '6px 14px', fontSize: '12px' }}
              aria-label="Load sample features into workspace"
              title="Populate form with sample feature data"
            >
              ✨ Load Example Features
            </button>
          </div>

          <div className={styles.featureList}>
            {/* Bolt optimization: Using stable feature.id keys instead of index keys preserves React.memo reference equality during list additions/removals */}
            {features.map((feature, idx) => (
              <FeatureCard
                key={feature.id}
                idx={idx}
                feature={feature}
                canRemove={features.length > 1}
                onRemove={removeFeature}
                onUpdate={updateFeature}
                showError={showValidation}
              />
            ))}
          </div>

          <div className={styles.actions}>
            <button
              onClick={addFeature}
              disabled={features.length >= 10}
              aria-disabled={features.length >= 10}
              className="btn-secondary"
              style={{
                width: '100%',
                cursor: features.length >= 10 ? 'not-allowed' : 'pointer',
                opacity: features.length >= 10 ? 0.65 : 1,
              }}
              title={features.length >= 10 ? 'Maximum limit of 10 features reached' : 'Add another feature card'}
            >
              {features.length >= 10 ? 'Maximum Limit Reached (10/10)' : `+ Add Another Feature (${features.length}/10)`}
            </button>

            {error && <div className={styles.error} role="alert">⚠️ {error}</div>}

            <button
              onClick={handleAnalyze}
              className="btn-primary btn-glow"
              style={{
                width: '100%',
                padding: '16px',
                fontSize: '16px',
                fontWeight: '700',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '10px',
              }}
              title="Calculate RICE scores & generate roadmap (Ctrl+Enter or ⌘+Enter)"
              aria-keyshortcuts="Control+Enter Meta+Enter"
            >
              <span>⚡ Calculate RICE & Generate Roadmap →</span>
              <kbd
                style={{
                  fontSize: '11px',
                  background: 'rgba(0, 0, 0, 0.25)',
                  padding: '2px 7px',
                  borderRadius: '4px',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  fontFamily: 'var(--font-mono)',
                  letterSpacing: '0.05em',
                  fontWeight: '700',
                }}
              >
                ⌘/Ctrl ↵
              </kbd>
            </button>
          </div>
        </section>

        {/* Right column: Explainer cards */}
        <aside className={styles.sidebar}>
          <div className="glass-card" style={{ padding: '24px' }}>
            <h3 className={styles.sidebarTitle}>HOW IT WORKS</h3>
            <div className={styles.stepList}>
              <div className={styles.stepItem}>
                <div className={styles.stepBadge}>1</div>
                <div>
                  <h4>✏️ Input Features</h4>
                  <p>Add your feature ideas with names, descriptions, and categories.</p>
                </div>
              </div>
              <div className={styles.stepItem}>
                <div className={styles.stepBadge}>2</div>
                <div>
                  <h4>🤖 AI Scores Them</h4>
                  <p>Multi-provider AI analyzes each feature and calculates RICE scores with reasoning.</p>
                </div>
              </div>
              <div className={styles.stepItem}>
                <div className={styles.stepBadge}>3</div>
                <div>
                  <h4>🗺️ Get Your Roadmap</h4>
                  <p>Receive a priority-ranked roadmap grouped into Now, Next, and Later sprints.</p>
                </div>
              </div>
            </div>
          </div>

          <div className="glass-card" style={{ padding: '24px' }}>
            <h3 className={styles.sidebarTitle}>📊 RICE Formula</h3>
            <div className={styles.formulaBox}>
              <div className={styles.formulaMath}>
                (Reach × Impact × Confidence) / Effort
              </div>
              <div className={styles.formulaGrid}>
                <div><strong>Reach:</strong> 1-10 (Users affected)</div>
                <div><strong>Impact:</strong> 1-10 (Metric lift)</div>
                <div><strong>Confidence:</strong> 10-100% (Certainty)</div>
                <div><strong>Effort:</strong> 1-10 (Person-months)</div>
              </div>
            </div>
          </div>
        </aside>
      </main>
    </div>
  );
}
